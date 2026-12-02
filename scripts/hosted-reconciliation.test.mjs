import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import ts from "typescript";
const source = fs.readFileSync(new URL("../src/hosted-gateway.ts", import.meta.url), "utf8")
  .replace('import { DurableObject } from "cloudflare:workers";', 'class DurableObject { constructor(ctx,env){this.ctx=ctx;this.env=env;} }');
const js = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 } }).outputText;
const { PaymentLedger } = await import("data:text/javascript;base64," + Buffer.from(js).toString("base64"));
const id = "lab-reconcile-unit";
const now = Math.floor(Date.now() / 1000);
const target = (extra = {}) => ({ id: "pi_original", created: now - 5, amount: 100, amount_received: 100,
  currency: "gbp", livemode: false, status: "succeeded", metadata: { lab_operation: id }, ...extra });
function setup({ attempted = true } = {}) {
  const values = new Map(); let tail = Promise.resolve();
  const storage = { get: async key => structuredClone(values.get(key)),
    put: async (key, value) => values.set(key, structuredClone(value)),
    transaction: fn => { const p = tail.then(() => fn(storage)); tail = p.catch(() => {}); return p; } };
  if (attempted) values.set("ledger", { gatewayRequests: 1, stripeCreateRequests: 1, accepted: {
    [id]: { operationId: id, id: null, status: "attempt_committed", mode: "stripe-test", livemode: false }
  } });
  const env = { LAB_OPERATION_ID: id, LAB_RECOVERY_COMPLETION: "true", LAB_SCENARIO: "receipt",
    LAB_RECONCILE_FROM: String(now - 60), LAB_EFFECT_EXPIRES_AT: new Date(Date.now() + 60000).toISOString(),
    STRIPE_API_VERSION: "2026-11-18.endive", STRIPE_TEST_SECRET_KEY: "sk_test_" + "x".repeat(24) };
  const object = new PaymentLedger({ storage }, env);
  const request = (route = "reconcile") => new Request("https://gateway.internal/" + route);
  const duplicate = (op = id) => new Request("https://gateway.internal/payment", { method: "POST",
    body: JSON.stringify({ operationId: op, amount: 100, currency: "gbp" }) });
  return { values, storage, env, object, request, duplicate };
}
async function withReads(page, fn) {
  const old = globalThis.fetch; const calls = []; let pageNumber = 0;
  globalThis.fetch = async (url, options) => {
    assert.notEqual(options?.method, "POST", "Reconciliation must never create a provider effect");
    assert.equal(options.headers["Stripe-Version"], "2026-11-18.endive");
    const u = new URL(url); calls.push(u.pathname + u.search);
    if (u.pathname === "/v1/account") return Response.json({ id: "acct_1QNKKrGbPfXt7ec5" });
    if (u.pathname === "/v1/balance") return Response.json({ livemode: false });
    assert.equal(u.pathname, "/v1/payment_intents");
    assert.equal(u.searchParams.get("created[gte]"), String(now - 60));
    const number = pageNumber++;
    const body = await page(u, number);
    return body instanceof Response ? body : Response.json(body, { headers: { "request-id": "req_page" + number, "stripe-version": "2026-11-18.endive" } });
  };
  try { return await fn(calls); } finally { globalThis.fetch = old; }
}
test("complete paginated reconciliation finds original effect and attributes its matching page", async () => {
  const { object, request, storage } = setup();
  await withReads((url, number) => {
    if (number === 0) { assert.equal(url.searchParams.has("starting_after"), false); return { object: "list", data: [target()], has_more: true }; }
    assert.equal(url.searchParams.get("starting_after"), "pi_original");
    return { object: "list", data: [target({ id: "pi_other", metadata: {} })], has_more: false };
  }, async calls => {
    const response = await object.fetch(request()); assert.equal(response.status, 200);
    const state = await response.json();
    assert.equal(state.reconciliation.complete, true); assert.equal(state.reconciliation.outcome, "succeeded");
    assert.equal(state.reconciliation.pages.length, 2); assert.equal(state.accepted[id].id, "pi_original");
    assert.equal(state.accepted[id].requestId, "req_page0");
    assert.equal(state.stripeCreateRequests, 1); assert.equal(state.gatewayRequests, 1);
    assert.equal(calls.length, 4); assert.equal((await storage.get("ledger")).accepted[id].amountReceived, 100);
  });
});

const unproven = [
  ["empty provider result", () => ({ object: "list", data: [], has_more: false })],
  ["two matching provider objects", () => ({ object: "list", data: [target(), target({ id: "pi_duplicate" })], has_more: false })],
  ["malformed enumeration", () => ({ object: "list", data: [target()] })],
  ["non-progressing pagination", () => ({ object: "list", data: [], has_more: true })],
  ["partial page followed by unavailable readback", (_, n) => n === 0 ? { object: "list", data: [target()], has_more: true } : Response.json({ error: "unavailable" }, { status: 503 })],
  ["provider read error", () => { throw new Error("Simulated GET transport failure"); }],
  ["invalid received amount", () => ({ object: "list", data: [target({ amount_received: 0 })], has_more: false })],
  ["unsettled provider status", () => ({ object: "list", data: [target({ status: "processing" })], has_more: false })],
  ["live object", () => ({ object: "list", data: [target({ livemode: true })], has_more: false })],
  ["object outside the frozen time window", () => ({ object: "list", data: [target({ created: now - 3600 })], has_more: false })],
  ["repeated object across pages", () => ({ object: "list", data: [target()], has_more: true })]
];
for (const [label, page] of unproven) test(label + " keeps unknown and blocks another payment after reconstruction", async () => {
  const { object, request, duplicate, storage, env } = setup();
  await withReads(page, async () => {
    const state = await (await object.fetch(request())).json();
    assert.equal(state.reconciliation.outcome, "unknown");
    assert.equal(state.accepted[id].id, null); assert.equal(state.accepted[id].status, "attempt_committed");
    const replacement = new PaymentLedger({ storage }, env);
    assert.equal((await replacement.fetch(duplicate())).status, 409);
    const after = await storage.get("ledger");
    assert.equal(after.stripeCreateRequests, 1); assert.equal(after.gatewayRequests, 2);
    assert.equal(after.accepted[id].id, null);
  });
});
test("unattempted and wrong-scope operations fail before any provider read", async () => {
  const { object, request, duplicate } = setup({ attempted: false }); const old = globalThis.fetch;
  globalThis.fetch = () => { throw new Error("Unexpected provider access"); };
  try {
    assert.equal((await object.fetch(request())).status, 409);
    assert.equal((await object.fetch(duplicate("lab-wrong"))).status, 403);
  } finally { globalThis.fetch = old; }
});
test("concurrent read-only reconciliation and duplicate probes preserve identity and counters", async () => {
  const { object, request, duplicate, storage } = setup();
  await withReads(() => ({ object: "list", data: [target()], has_more: false }), async () => {
    const replies = await Promise.all([object.fetch(request()), object.fetch(duplicate()), object.fetch(request()), object.fetch(duplicate())]);
    assert.ok(replies.every(response => [200, 409].includes(response.status)));
    const state = await storage.get("ledger");
    assert.equal(state.stripeCreateRequests, 1); assert.equal(state.gatewayRequests, 3);
    assert.equal(state.accepted[id].id, "pi_original");
    assert.equal((await object.fetch(duplicate())).status, 200);
    assert.equal((await storage.get("ledger")).gatewayRequests, 4);
  });
});
test("a conflicting later readback is retained as unknown without replacing the original receipt", async () => {
  const { object, request, storage } = setup();
  await withReads(() => ({ object: "list", data: [target()], has_more: false }), async () => {
    assert.equal((await (await object.fetch(request())).json()).reconciliation.outcome, "succeeded");
  });
  await withReads(() => ({ object: "list", data: [target({ id: "pi_conflict" })], has_more: false }), async () => {
    const state = await (await object.fetch(request())).json();
    assert.equal(state.reconciliation.outcome, "unknown");
    assert.equal(state.accepted[id].id, "pi_original");
    assert.equal((await storage.get("ledger")).stripeCreateRequests, 1);
  });
});
