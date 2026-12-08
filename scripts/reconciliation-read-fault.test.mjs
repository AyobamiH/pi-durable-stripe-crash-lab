import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import ts from "typescript";

async function loadRuntime(relative, select = text => text.replace(
  'import { DurableObject } from "cloudflare:workers";',
  'class DurableObject { constructor(ctx,env){this.ctx=ctx;this.env=env;} }')) {
  const source = select(fs.readFileSync(new URL(relative, import.meta.url), "utf8"));
  const js = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 }
  }).outputText;
  return import("data:text/javascript;base64," + Buffer.from(js).toString("base64"));
}
const { ResponseLossWitness } = await loadRuntime("../src/stripe-response-loss-relay.ts");
const { PaymentLedger } = await loadRuntime("../src/hosted-gateway.ts");
const { default: agentRoutes } = await loadRuntime("../src/worker.ts", source => source.slice(source.indexOf("function getStub(")));
const operationId = "lab-reconciliation-fault-unit";
const accountId = "acct_1QNKKrGbPfXt7ec5";
const version = "2026-11-18.endive";
const nativeFetch = globalThis.fetch;
function storage() {
  const values = new Map(); let tail = Promise.resolve();
  const store = {
    get: async key => structuredClone(values.get(key)),
    put: async (key, value) => values.set(key, structuredClone(value)),
    transaction: fn => { const work = tail.then(() => fn(store)); tail = work.catch(() => {}); return work; }
  };
  return store;
}
async function setup(fault = "hold", changes = {}) {
  const now = Math.floor(Date.now() / 1000);
  const relayStorage = storage(), gatewayStorage = storage();
  const env = { LAB_OPERATION_ID: operationId, LAB_RECOVERY_COMPLETION: "true", LAB_SCENARIO: "response-loss",
    LAB_RECONCILIATION_READ_FAULT: fault, LAB_RECONCILE_FROM: String(now - 60),
    LAB_EFFECT_EXPIRES_AT: new Date(Date.now() + 60_000).toISOString(),
    STRIPE_TEST_SECRET_KEY: "sk_test_" + "x".repeat(24), STRIPE_API_VERSION: version, ...changes };
  const payment = { id: "pi_ReadOriginal", created: now - 5, amount: 100, amount_received: 100,
    currency: "gbp", status: "succeeded", livemode: false, metadata: { lab_operation: operationId } };
  await relayStorage.put("witness", { operationId, phase: "provider_success_withheld", relayRequests: 1,
    forwardAttempts: 1, accountVerification: { accountId, livemode: false },
    witness: { ...payment, operationId, accountId, mode: "stripe-test" }, observations: [] });
  await gatewayStorage.put("ledger", { gatewayRequests: 1, stripeCreateRequests: 1,
    accepted: { [operationId]: { operationId, id: null, status: "attempt_committed", mode: "stripe-test", livemode: false } } });
  const relay = new ResponseLossWitness({ storage: relayStorage, waitUntil() {} }, env);
  const binding = { fetch: (input, init) => relay.fetch(input instanceof Request ? input : new Request(input, init)) };
  const gateway = new PaymentLedger({ storage: gatewayStorage }, { ...env, STRIPE_FAULT_RELAY: binding });
  const query = new URLSearchParams({ limit: "100", "created[gte]": env.LAB_RECONCILE_FROM, "created[lte]": String(now) });
  const read = (suffix = query) => new Request("https://relay.internal/reconciliation-read?" + suffix);
  const state = async () => (await relay.fetch(new Request("https://relay.internal/reconciliation-read-state"))).json();
  const release = readId => relay.fetch(new Request("https://relay.internal/reconciliation-read-release", {
    method: "POST", body: JSON.stringify({ readId })
  }));
  return { env, payment, relay, relayStorage, gateway, gatewayStorage, query, read, state, release };
}
async function held(lab) {
  for (let i = 0; i < 100; i++) {
    const state = await lab.state();
    if (state.attempts?.[0]?.phase === "held") return state;
    await Promise.resolve();
  }
  assert.fail("Actual reconciliation read never entered the held state");
}
function stripe(t, lab) {
  const calls = [];
  globalThis.fetch = async (input, options) => {
    const url = new URL(input); calls.push({ path: url.pathname, method: options.method ?? "GET" });
    assert.equal(options.method ?? "GET", "GET", "Read-fault tests must never make a provider POST");
    assert.equal(options.headers.authorization, "Bearer " + lab.env.STRIPE_TEST_SECRET_KEY);
    if (url.pathname === "/v1/account") return Response.json({ id: accountId });
    if (url.pathname === "/v1/balance") return Response.json({ livemode: false });
    assert.equal(url.pathname, "/v1/payment_intents");
    assert.equal(url.searchParams.get("created[gte]"), lab.env.LAB_RECONCILE_FROM);
    assert.equal(options.headers["stripe-version"] ?? options.headers["Stripe-Version"], version);
    return Response.json({ object: "list", data: [lab.payment], has_more: false },
      { headers: { "request-id": "req_ReadOriginal", "stripe-version": version } });
  };
  t.after(() => { globalThis.fetch = nativeFetch; });
  return calls;
}
const reconciliation = () => new Request("https://gateway.internal/reconcile");
const duplicatePayment = () => new Request("https://gateway.internal/payment", {
  method: "POST", body: JSON.stringify({ operationId, amount: 100, currency: "gbp" })
});

test("controlled reconciliation read failure leaves the committed attempt unknown and cannot create another payment", async t => {
  const lab = await setup("fail"); const calls = stripe(t, lab);
  const response = await lab.gateway.fetch(reconciliation());
  assert.equal(response.status, 200);
  const gateway = await response.json();
  assert.equal(gateway.reconciliation.complete, false);
  assert.equal(gateway.reconciliation.outcome, "unknown");
  assert.match(gateway.reconciliation.error, /Controlled reconciliation read HTTP 503/);
  assert.equal(gateway.accepted[operationId].id, null);
  assert.equal(gateway.accepted[operationId].status, "attempt_committed");
  assert.equal(gateway.stripeCreateRequests, 1);
  const state = await lab.state();
  assert.deepEqual([state.readRequests, state.forwardRequests], [1, 0]);
  assert.equal(state.attempts[0].phase, "failed");
  assert.equal(state.attempts[0].inflight, false);
  assert.equal(state.attempts[0].httpStatus, 503);
  assert.match(state.attempts[0].error, /Deliberate/);
  assert.deepEqual(state.observations.map(item => item.event), ["read_entered", "read_failed"]);
  assert.ok(state.attempts[0].enteredSequence < state.attempts[0].completedSequence);
  assert.equal("witness" in state, false);
  assert.equal(JSON.stringify(state).includes(lab.payment.id), false);
  assert.deepEqual(calls.map(call => call.path), ["/v1/account", "/v1/balance"]);
  assert.equal((await lab.gateway.fetch(duplicatePayment())).status, 409);
  assert.equal((await lab.gatewayStorage.get("ledger")).stripeCreateRequests, 1);
  const replacement = new ResponseLossWitness({ storage: lab.relayStorage }, lab.env);
  const recovered = await (await replacement.fetch(new Request("https://relay.internal/reconciliation-read-state"))).json();
  assert.deepEqual(recovered.attempts, state.attempts);
});

test("the gateway read remains unresolved until the exact held read is released, then uses a real GET-shaped response", async t => {
  const lab = await setup(); const calls = stripe(t, lab);
  let settled = false;
  const pending = lab.gateway.fetch(reconciliation()).then(response => { settled = true; return response; });
  const before = await held(lab); const readId = before.attempts[0].readId;
  assert.deepEqual([before.readRequests, before.forwardRequests], [1, 0]);
  assert.equal(before.attempts[0].held, true);
  assert.equal(before.attempts[0].inflight, true);
  assert.equal(settled, false);
  assert.equal((await lab.gatewayStorage.get("ledger")).accepted[operationId].id, null);
  assert.equal((await lab.release("00000000-0000-0000-0000-000000000000")).status, 409);
  assert.equal(settled, false);
  const released = await lab.release(readId);
  assert.equal(released.status, 200);
  assert.equal((await released.json()).released, true);
  const outcome = await (await pending).json();
  assert.equal(outcome.reconciliation.outcome, "succeeded");
  assert.equal(outcome.accepted[operationId].id, lab.payment.id);
  const state = await lab.state(); const attempt = state.attempts[0];
  assert.deepEqual([state.readRequests, state.forwardRequests], [1, 1]);
  assert.equal(attempt.phase, "completed");
  assert.equal(attempt.inflight, false);
  assert.ok(attempt.enteredSequence < attempt.releasedSequence);
  assert.ok(attempt.releasedSequence < attempt.completedSequence);
  assert.equal(attempt.providerRequestId, "req_ReadOriginal");
  assert.deepEqual(attempt.page, { count: 1, hasMore: false, firstId: lab.payment.id, lastId: lab.payment.id });
  assert.equal(state.observations.find(item => item.event === "provider_read_started").sequence > attempt.releasedSequence, true);
  assert.equal((await lab.release(readId)).status, 409);
  assert.equal(calls.filter(call => call.path === "/v1/payment_intents").length, 1);
  assert.ok(calls.every(call => call.method === "GET"));
  assert.equal(outcome.stripeCreateRequests, 1);
});

test("an accidental second read while held is retained and rejected, never silently coalesced", async t => {
  // This is a fault-control negative test, not proof of concurrent normal Pi admission.
  const lab = await setup(); const calls = stripe(t, lab);
  const first = lab.relay.fetch(lab.read());
  const before = await held(lab);
  assert.equal((await lab.relay.fetch(lab.read())).status, 409);
  const overlap = await lab.state();
  assert.equal(overlap.readRequests, 2);
  assert.equal(overlap.forwardRequests, 0);
  assert.equal(overlap.attempts[0].inflight, true);
  assert.equal(overlap.attempts[1].phase, "failed");
  assert.notEqual(overlap.attempts[0].readId, overlap.attempts[1].readId);
  assert.equal((await lab.release(before.attempts[0].readId)).status, 200);
  const body = await (await first).json();
  assert.deepEqual(Object.keys(body).sort(), ["data", "has_more", "object"]);
  assert.equal("witness" in body, false);
  assert.equal(calls.length, 1);
});

test("the held read has a bounded failure deadline and never forwards after timeout", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const lab = await setup(); const calls = stripe(t, lab);
  const pending = lab.relay.fetch(lab.read());
  const before = await held(lab);
  await new Promise(resolve => setImmediate(resolve));
  t.mock.timers.tick(45_000);
  assert.equal((await pending).status, 503);
  const state = await lab.state();
  assert.equal(state.attempts[0].phase, "failed");
  assert.equal(state.attempts[0].inflight, false);
  assert.match(state.attempts[0].error, /hold deadline exceeded/);
  assert.equal(state.forwardRequests, 0);
  assert.equal((await lab.release(before.attempts[0].readId)).status, 409);
  assert.equal(calls.length, 0);
});

test("read transport rejects query, account, mode and credential changes before forwarding", async t => {
  let calls = 0;
  globalThis.fetch = async () => { calls++; throw new Error("Provider must not be reached"); };
  t.after(() => { globalThis.fetch = nativeFetch; });
  const lab = await setup("fail");
  for (const edit of [
    query => query.set("limit", "99"),
    query => query.set("created[gte]", String(Number(lab.env.LAB_RECONCILE_FROM) - 1)),
    query => query.set("created[lte]", String(Math.floor(Date.now() / 1000) + 60)),
    query => query.append("limit", "100"),
    query => query.set("starting_after", "https://example.invalid"),
    query => query.set("api_key", "sk_live_injected"),
    query => query.set("operationId", "lab-other")
  ]) {
    const query = new URLSearchParams(lab.query); edit(query);
    assert.equal((await lab.relay.fetch(lab.read(query))).status, 403);
  }
  assert.equal((await lab.state()).readRequests, 0);
  for (const change of [{ STRIPE_TEST_SECRET_KEY: "sk_live_" + "x".repeat(24) },
    { STRIPE_TEST_SECRET_KEY: "" }, { STRIPE_API_VERSION: "different" }]) {
    const invalid = await setup("hold", change);
    assert.equal((await invalid.relay.fetch(invalid.read())).status, 503);
    assert.equal((await invalid.state()).readRequests, 0);
  }
  for (const change of [{ accountId: "acct_wrong", livemode: false }, { accountId, livemode: true }]) {
    const invalid = await setup();
    const witness = await invalid.relayStorage.get("witness");
    witness.accountVerification = change;
    await invalid.relayStorage.put("witness", witness);
    assert.equal((await invalid.relay.fetch(invalid.read())).status, 409);
  }
  assert.equal(calls, 0);
});

test("fault routes are disabled without a frozen mode and original direct reconciliation still works", async t => {
  const lab = await setup(undefined); delete lab.env.LAB_RECONCILIATION_READ_FAULT;
  const directGateway = new PaymentLedger({ storage: lab.gatewayStorage }, lab.env);
  const calls = stripe(t, lab);
  assert.equal((await lab.relay.fetch(lab.read())).status, 404);
  assert.equal((await lab.relay.fetch(new Request("https://relay.internal/reconciliation-read-state"))).status, 404);
  const result = await (await directGateway.fetch(reconciliation())).json();
  assert.equal(result.reconciliation.outcome, "succeeded");
  assert.equal(calls.length, 3);
});

test("read controls require the existing hosted owner authentication and fixed session", async () => {
  const forwarded = [], nativeAdmissions = [];
  const readId = "00000000-0000-0000-0000-000000000001";
  const stub = { submitReconciliation: async id => {
    nativeAdmissions.push(id); return { operationId: id + "-reconcile", accepted: nativeAdmissions.length === 1 };
  } };
  const env = { LAB_HOSTED: "true", LAB_RECOVERY_COMPLETION: "true", LAB_OPERATION_ID: operationId,
    LAB_CONTROL_TOKEN: "owner-token",
    PAYMENT_AGENT: { idFromName: name => name, get: () => stub },
    STRIPE_GATEWAY: { fetch: async (input, options) => {
      forwarded.push({ input: String(input), options }); return Response.json({ controlled: true });
    } }
  };
  const request = (route, { token = "owner-token", session = operationId, method = "GET", body } = {}) =>
    new Request("https://agent.example" + route + "?session=" + session, {
      method, headers: token ? { authorization: "Bearer " + token } : {},
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });
  for (const route of ["/reconciliation-read-state", "/reconciliation-read-release"]) {
    const method = route.endsWith("release") ? "POST" : "GET";
    const body = method === "POST" ? { readId } : undefined;
    assert.equal((await agentRoutes.fetch(request(route, { token: "", method, body }), env)).status, 401);
    assert.equal((await agentRoutes.fetch(request(route, { session: "lab-other", method, body }), env)).status, 403);
  }
  assert.equal(forwarded.length, 0);
  assert.equal((await agentRoutes.fetch(request("/reconciliation-read-state"), env)).status, 200);
  assert.equal(forwarded[0].input, "https://gateway.internal/reconciliation-read-state");
  assert.equal((await agentRoutes.fetch(request("/reconciliation-read-release", {
    method: "POST", body: { readId, ignored: "not forwarded" }
  }), env)).status, 200);
  assert.deepEqual(JSON.parse(forwarded[1].options.body), { readId });
  assert.equal((await agentRoutes.fetch(request("/reconciliation-read-release", {
    method: "POST", body: { readId: "not-valid" }
  }), env)).status, 400);
  assert.equal(forwarded.length, 2);
  const replies = await Promise.all([1, 2].map(() => agentRoutes.fetch(request("/reconcile", { method: "POST" }), env)));
  assert.deepEqual(await Promise.all(replies.map(reply => reply.json())),
    [{ operationId: operationId + "-reconcile", accepted: true }, { operationId: operationId + "-reconcile", accepted: false }]);
  assert.deepEqual(nativeAdmissions, [operationId, operationId]);
});
