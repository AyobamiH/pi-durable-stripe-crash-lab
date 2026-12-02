import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import ts from "typescript";

const source = fs.readFileSync(new URL("../src/stripe-response-loss-relay.ts", import.meta.url), "utf8")
  .replace('import { DurableObject } from "cloudflare:workers";',
    'class DurableObject { constructor(ctx,env){this.ctx=ctx;this.env=env;} }');
const js = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 }
}).outputText;
const { ResponseLossWitness } = await import("data:text/javascript;base64," + Buffer.from(js).toString("base64"));
const operationId = "lab-relay-unit";
const version = "2026-11-18.endive";
const nativeFetch = globalThis.fetch;
function setup(overrides = {}) {
  const values = new Map(); let tail = Promise.resolve();
  const storage = {
    get: async key => structuredClone(values.get(key)),
    put: async (key, value) => values.set(key, structuredClone(value)),
    transaction: fn => { const work = tail.then(() => fn(storage)); tail = work.catch(() => {}); return work; }
  };
  const waiting = [];
  const env = { LAB_OPERATION_ID: operationId, STRIPE_TEST_SECRET_KEY: "sk_test_" + "x".repeat(24),
    STRIPE_API_VERSION: version, LAB_EFFECT_EXPIRES_AT: new Date(Date.now() + 60_000).toISOString(), ...overrides };
  const ctx = { storage, waitUntil: promise => waiting.push(promise) };
  const obj = new ResponseLossWitness(ctx, env);
  const request = (body = {}) => new Request("https://relay.internal/payment", {
    method: "POST", body: JSON.stringify({ operationId, amount: 100, currency: "gbp", ...body })
  });
  const witnessRequest = () => new Request("https://relay.internal/witness");
  return { obj, storage, request, witnessRequest, waiting, env, replacement: () => new ResponseLossWitness(ctx, env) };
}
const success = (changes = {}) => ({ id: "pi_relay_unit", amount: 100, amount_received: 100, currency: "gbp",
  livemode: false, status: "succeeded", metadata: { lab_operation: operationId }, created: 1796210000, ...changes });
async function phase(storage, expected) {
  for (let i = 0; i < 100; i++) {
    const state = await storage.get("witness");
    if (state?.phase === expected) return state;
  }
  assert.fail("Relay never reached " + expected);
}
function mockStripe(t, { account = "acct_1QNKKrGbPfXt7ec5", livemode = false, body = success(), reject = false } = {}) {
  const original = nativeFetch;
  const calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push({ url: String(url), options });
    assert.equal(options.redirect, "manual");
    assert.equal(options.headers["stripe-version"], version);
    if (String(url).endsWith("/account")) return Response.json({ id: account });
    if (String(url).endsWith("/balance")) return Response.json({ livemode });
    assert.equal(String(url), "https://api.stripe.com/v1/payment_intents");
    assert.equal(options.method, "POST");
    assert.equal(options.headers["idempotency-key"], "pi-crash-hosted-v1-" + operationId);
    assert.deepEqual(Object.fromEntries(options.body), {
      amount: "100", currency: "gbp", payment_method: "pm_card_visa", confirm: "true",
      "automatic_payment_methods[enabled]": "true", "automatic_payment_methods[allow_redirects]": "never",
      "metadata[lab_operation]": operationId
    });
    if (reject) throw new Error("Injected connection loss after send");
    return Response.json(body, { headers: { "request-id": "req_relay_unit", "stripe-version": version } });
  };
  t.after(() => { globalThis.fetch = original; });
  return calls;
}
const writes = calls => calls.filter(call => call.options.method === "POST").length;
async function delayArmed(lab) {
  for (let i = 0; i < 100; i++) {
    if (lab.waiting.length >= 2) return;
    await Promise.resolve();
  }
  assert.fail("Response hold timer was never armed");
}

test("relay durably witnesses real-response shape but withholds its receipt for the full 10 seconds", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const lab = setup(); const calls = mockStripe(t);
  let completed = false;
  const pending = lab.obj.fetch(lab.request()).then(response => { completed = true; return response; });
  const state = await phase(lab.storage, "provider_success_withheld");
  assert.equal(state.forwardAttempts, 1); assert.equal(writes(calls), 1); assert.equal(completed, false);
  assert.equal(state.witness.id, "pi_relay_unit"); assert.equal(state.witness.amount_received, 100);
  assert.equal(state.witness.requestId, "req_relay_unit"); assert.equal(state.witness.requestApiVersion, version);
  assert.equal(state.witness.responseApiVersion, version);
  assert.deepEqual(state.observations.map(item => item.event),
    ["attempt_reserved", "account_and_test_mode_verified", "provider_post_reserved", "provider_success_withheld"]);
  const originalWitness = await (await lab.obj.fetch(lab.witnessRequest())).json();
  const replacement = lab.replacement();
  const recoveredWitness = await (await replacement.fetch(lab.witnessRequest())).json();
  assert.notEqual(recoveredWitness.instanceId, originalWitness.instanceId);
  assert.deepEqual(recoveredWitness.witness, originalWitness.witness);
  const duplicate = await replacement.fetch(lab.request());
  assert.equal(duplicate.status, 409); assert.equal((await duplicate.json()).id, null);
  assert.equal(writes(calls), 1);
  await delayArmed(lab);
  t.mock.timers.tick(9_999); await Promise.resolve(); assert.equal(completed, false);
  t.mock.timers.tick(1);
  const response = await pending;
  assert.equal(response.status, 200); assert.equal(response.headers.get("request-id"), "req_relay_unit");
  assert.equal((await response.json()).id, "pi_relay_unit");
  const after = await lab.storage.get("witness");
  assert.equal(after.phase, "response_delay_completed"); assert.equal(after.forwardAttempts, 1);
  assert.equal(after.relayRequests, 2); assert.equal(writes(calls), 1);
  assert.equal((await replacement.fetch(lab.request())).status, 409); assert.equal(writes(calls), 1);
  await Promise.all(lab.waiting);
});

test("concurrent relay admission forwards at most once", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const lab = setup(); const calls = mockStripe(t);
  const first = lab.obj.fetch(lab.request());
  const second = lab.obj.fetch(lab.request());
  const state = await phase(lab.storage, "provider_success_withheld");
  assert.equal(state.forwardAttempts, 1); assert.equal(writes(calls), 1);
  await delayArmed(lab);
  t.mock.timers.tick(10_000);
  const replies = await Promise.all([first, second]);
  assert.deepEqual(replies.map(response => response.status).sort(), [200, 409]);
});

test("wrong scope, live credentials, unpinned versions and closed windows cause no network effect", async t => {
  const original = globalThis.fetch; let calls = 0;
  globalThis.fetch = async () => { calls++; throw new Error("Must not call provider"); };
  t.after(() => { globalThis.fetch = original; });
  for (const body of [{ operationId: "lab-other" }, { amount: 101 }, { currency: "usd" }]) {
    const lab = setup();
    assert.equal((await lab.obj.fetch(lab.request(body))).status, 403);
    assert.equal(await lab.storage.get("witness"), undefined);
  }
  for (const env of [{ STRIPE_TEST_SECRET_KEY: "sk_live_" + "x".repeat(24) },
    { STRIPE_TEST_SECRET_KEY: "" }, { STRIPE_API_VERSION: "2026-01-01.wrong" },
    { LAB_EFFECT_EXPIRES_AT: undefined }, { LAB_EFFECT_EXPIRES_AT: "invalid" },
    { LAB_EFFECT_EXPIRES_AT: new Date(Date.now() - 1_000).toISOString() }]) {
    const lab = setup(env);
    assert.equal((await lab.obj.fetch(lab.request())).status, 503);
    assert.equal(await lab.storage.get("witness"), undefined);
  }
  assert.equal(calls, 0);
});

test("wrong account and live mode never reserve a provider POST", async t => {
  for (const controls of [{ account: "acct_wrong" }, { livemode: true }]) {
    const lab = setup(); const calls = mockStripe(t, controls);
    assert.equal((await lab.obj.fetch(lab.request())).status, 502);
    const state = await lab.storage.get("witness");
    assert.equal(state.phase, "preflight_failed"); assert.equal(state.forwardAttempts, 0);
    assert.equal(state.witness, null); assert.equal(writes(calls), 0);
    assert.equal((await lab.replacement().fetch(lab.request())).status, 409); assert.equal(writes(calls), 0);
  }
});

test("ambiguous provider response stays held across replacement without a second POST", async t => {
  const lab = setup(); const calls = mockStripe(t, { reject: true });
  assert.equal((await lab.obj.fetch(lab.request())).status, 502);
  const state = await lab.storage.get("witness");
  assert.equal(state.phase, "provider_outcome_unknown"); assert.equal(state.witness, null);
  assert.equal(state.forwardAttempts, 1);
  assert.equal((await lab.replacement().fetch(lab.request())).status, 409);
  assert.equal(writes(calls), 1);
});

test("an unproven provider body cannot become a success witness", async t => {
  for (const change of [{ amount_received: 99 }, { status: "processing" }, { livemode: true },
    { amount: 101 }, { currency: "usd" }, { metadata: { lab_operation: "lab-other" } }]) {
    const lab = setup(); const calls = mockStripe(t, { body: success(change) });
    assert.equal((await lab.obj.fetch(lab.request())).status, 502);
    const state = await lab.storage.get("witness");
    assert.equal(state.phase, "provider_outcome_unknown"); assert.equal(state.witness, null);
    assert.equal(state.forwardAttempts, 1); assert.equal(writes(calls), 1);
    assert.equal((await lab.replacement().fetch(lab.request())).status, 409); assert.equal(writes(calls), 1);
  }
});

test("expiry during preflight retains admission but never forwards the provider POST", async t => {
  const lab = setup(); let calls = 0;
  globalThis.fetch = async url => {
    calls++;
    if (String(url).endsWith("/account")) return Response.json({ id: "acct_1QNKKrGbPfXt7ec5" });
    assert.ok(String(url).endsWith("/balance"), "Must not reach payment POST");
    lab.env.LAB_EFFECT_EXPIRES_AT = new Date(Date.now() - 1_000).toISOString();
    return Response.json({ livemode: false });
  };
  t.after(() => { globalThis.fetch = nativeFetch; });
  assert.equal((await lab.obj.fetch(lab.request())).status, 502);
  const state = await lab.storage.get("witness");
  assert.equal(state.phase, "preflight_failed"); assert.equal(state.forwardAttempts, 0);
  assert.equal(state.relayRequests, 1); assert.equal(state.witness, null);
  lab.env.LAB_EFFECT_EXPIRES_AT = new Date(Date.now() + 60_000).toISOString();
  assert.equal((await lab.replacement().fetch(lab.request())).status, 409);
  assert.equal(calls, 2);
});
