import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import ts from "typescript";
// Compile the actual pure narration function from the owning worker. These
// negative controls test claims against evidence, not a duplicate implementation.
const source = fs.readFileSync(new URL("../src/worker.ts", import.meta.url), "utf8");
const ast = ts.createSourceFile("worker.ts", source, ts.ScriptTarget.Latest, true);
const node = ast.statements.find(n => ts.isFunctionDeclaration(n) && n.name?.text === "narratePaymentState");
assert.ok(node);
const js = ts.transpileModule(node.getText(ast).replace("export function", "function"), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 }
}).outputText;
const narrate = new Function(js + "; return narratePaymentState;")();
const operationId = "lab-narration-unit";
const good = () => ({ stripeCreateRequests: 1, gatewayRequests: 7, accepted: { [operationId]: {
  operationId, id: "pi_original", status: "succeeded", mode: "stripe-test", livemode: false,
  amount: 100, amountReceived: 100, currency: "gbp"
} } });
test("confirmed payment remains successful despite an interrupted tool", () => {
  const text = narrate(good(), operationId, true);
  assert.match(text, /^Payment succeeded: pi_original \(GBP 1\.00, test mode\)\./);
  assert.match(text, /payment tool was interrupted/);
  assert.match(text, /No second payment was sent/);
  assert.doesNotMatch(text, /payment failed|tool completed/i);
});
test("unknown outcome is neither payment failure nor permission to retry", () => {
  const state = { stripeCreateRequests: 1, accepted: { [operationId]: { operationId, id: null, status: "attempt_committed" } } };
  const text = narrate(state, operationId, true);
  assert.match(text, /^Payment outcome unknown/);
  assert.match(text, /Reconciliation is required/);
  assert.doesNotMatch(text, /Payment succeeded|payment failed|retrying/i);
});
test("unavailable status evidence cannot assert a no-second-payment fact", () => {
  const text = narrate(undefined, operationId, true);
  assert.match(text, /^Payment outcome unknown/);
  assert.match(text, /status check made no payment request/);
  assert.doesNotMatch(text, /Payment succeeded|No second payment was sent/);
});
test("success narration rejects mismatched provider evidence", () => {
  const mutations = [
    s => s.stripeCreateRequests = 2,
    s => s.accepted[operationId].id = null,
    s => s.accepted[operationId].operationId = "lab-other",
    s => s.accepted[operationId].livemode = true,
    s => s.accepted[operationId].status = "processing",
    s => s.accepted[operationId].amount = 200,
    s => s.accepted[operationId].amountReceived = 0,
    s => s.accepted[operationId].currency = "usd",
    s => delete s.accepted[operationId].amountReceived,
    s => s.accepted[operationId].mode = "mock",
    s => s.reconciliation = { complete: true, outcome: "unknown" },
    s => s.reconciliation = { complete: false, outcome: "succeeded" }
  ];
  for (const mutate of mutations) {
    const state = good(); mutate(state);
    assert.match(narrate(state, operationId, true), /^Payment outcome unknown/);
  }
});
