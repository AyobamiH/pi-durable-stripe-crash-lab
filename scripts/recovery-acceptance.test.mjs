import { test } from "node:test";
import assert from "node:assert/strict";
import {
  STRIPE_API_VERSION, assertCompleteEnumeration, assertProviderEnumeration,
  assertGatewayState, assertAgentObservation, assertRecoveredNarration,
  assertRecoveryTranscript, assertResponseLossBoundary
} from "./recovery-acceptance.mjs";

const operationId = "lab-recovery-acceptance";
const accountId = "acct_test";
const paymentId = "pi_Verified123";
function payment(id = paymentId) {
  return { id, created: 150, status: "succeeded", amount: 100, amount_received: 100,
    currency: "gbp", livemode: false, metadata: { lab_operation: operationId } };
}
function enumeration() {
  return {
    account: { accountId, livemode: false }, apiVersion: STRIPE_API_VERSION,
    fromEpoch: 100, toEpoch: 200, complete: true,
    pages: [{
      request: { method: "GET", fromEpoch: 100, toEpoch: 200,
        startingAfter: null, apiVersion: STRIPE_API_VERSION },
      requestId: "req_fixture", responseApiVersion: null,
      data: [payment()], hasMore: false
    }]
  };
}
function gateway() {
  return { mode: "stripe-test", instanceId: "gateway-instance", gatewayRequests: 3,
    stripeCreateRequests: 1, accepted: { [operationId]: {
      operationId, id: paymentId, status: "succeeded", mode: "stripe-test", livemode: false,
      amount: 100, amountReceived: 100, currency: "gbp"
    } } };
}
function successText(id = paymentId) {
  return "Payment succeeded: " + id +
    " (GBP 1.00, test mode). The payment tool was interrupted. No second payment was sent.";
}
function unknownText() {
  return "Payment outcome unknown for " + operationId +
    ". The payment tool was interrupted. No second payment was sent. Reconciliation is required.";
}

test("accepts one successful provider object and the matching durable receipt", () => {
  assertProviderEnumeration(enumeration(), operationId, accountId, paymentId);
  assertGatewayState(gateway(), operationId, paymentId, "succeeded");
});
test("accepts a complete empty preflight enumeration without claiming payment success", () => {
  const evidence = enumeration();
  evidence.pages[0].data = [];
  assert.deepEqual(assertCompleteEnumeration(evidence, operationId), []);
  assert.throws(() => assertProviderEnumeration(evidence, operationId, accountId, paymentId));
});

for (const [name, change] of [
  ["a duplicate successful PaymentIntent", evidence => evidence.pages[0].data.push(payment("pi_Duplicate"))],
  ["a duplicate failed PaymentIntent", evidence => evidence.pages[0].data.push({
    ...payment("pi_Failed"), status: "requires_payment_method", amount_received: 0
  })],
  ["incomplete pagination", evidence => { evidence.pages[0].hasMore = true; }],
  ["a declared incomplete scan", evidence => { evidence.complete = false; }],
  ["the wrong provider ID", evidence => { evidence.pages[0].data[0].id = "pi_Other"; }],
  ["the wrong payment amount", evidence => { evidence.pages[0].data[0].amount = 200; }],
  ["a live payment", evidence => { evidence.pages[0].data[0].livemode = true; }],
  ["an API version mismatch", evidence => { evidence.pages[0].responseApiVersion = "other"; }],
  ["a broken page cursor", evidence => {
    evidence.pages[0].hasMore = true;
    evidence.pages.push({ ...structuredClone(evidence.pages[0]),
      request: { ...evidence.pages[0].request, startingAfter: "pi_Wrong" },
      data: [], hasMore: false });
  }]
]) {
  test("rejects " + name, () => {
    const evidence = enumeration();
    change(evidence);
    assert.throws(() => assertProviderEnumeration(evidence, operationId, accountId, paymentId));
  });
}

for (const [name, change] of [
  ["a missing receipt", evidence => { delete evidence.accepted[operationId]; }],
  ["a receipt for another payment", evidence => { evidence.accepted[operationId].id = "pi_Other"; }],
  ["another creation attempt", evidence => { evidence.stripeCreateRequests = 2; }],
  ["an unproven received amount", evidence => { evidence.accepted[operationId].amountReceived = 0; }]
]) {
  test("rejects " + name, () => {
    const evidence = gateway();
    change(evidence);
    assert.throws(() => assertGatewayState(evidence, operationId, paymentId, "succeeded"));
  });
}
test("keeps a lost receipt unresolved until read-only reconciliation provides evidence", () => {
  const evidence = gateway();
  evidence.accepted[operationId] = {
    operationId, id: null, status: "attempt_committed", mode: "stripe-test", livemode: false
  };
  assertGatewayState(evidence, operationId, paymentId, "unknown");
  assert.throws(() => assertGatewayState(evidence, operationId, paymentId, "succeeded"));
});
test("allows gateway deduplication probes without another unsafe tool execution", () => {
  const evidence = gateway();
  const receipt = evidence.accepted[operationId];
  assertAgentObservation({
    toolExecutions: 1, providerReceipt: receipt,
    lastPaymentObservation: { state: evidence }
  }, evidence, operationId, paymentId, "succeeded", true);
});

test("accepts truthful successful and unknown recovery answers", () => {
  assertRecoveredNarration({ operationId, status: "done", text: successText() },
    operationId, paymentId, "succeeded");
  assertRecoveredNarration({ operationId, status: "done", text: unknownText() },
    operationId, paymentId, "unknown");
});
for (const [name, text, outcome] of [
  ["false success while unresolved", successText(), "unknown"],
  ["false failure after provider success", "Payment failed. No payment occurred.", "succeeded"],
  ["success for another payment", successText("pi_Other"), "succeeded"],
  ["a generic tool-interruption prefix", "interrupted or failed: Initiating payment", "succeeded"],
  ["a missing interruption disclosure", "Payment succeeded: " + paymentId + " (GBP 1.00, test mode).", "succeeded"]
]) {
  test("rejects narration with " + name, () => {
    assert.throws(() => assertRecoveredNarration({ operationId, status: "done", text },
      operationId, paymentId, outcome));
  });
}
function transcriptFixture() {
  return { operationId, messages: [{ model: [
    { role: "user", content: "pay " + operationId },
    { role: "assistant", content: [{ type: "toolCall", id: "payment-call",
      name: "stripe_test_payment", arguments: { operationId } }] },
    { role: "toolResult", toolName: "stripe_test_payment", toolCallId: "payment-call", isError: true,
      content: [{ type: "text", text: "Tool stripe_test_payment was interrupted and may have partially run" }] },
    { role: "assistant", content: [{ type: "toolCall", id: "status-call",
      name: "stripe_payment_status", arguments: { operationId } }] },
    { role: "toolResult", toolName: "stripe_payment_status", toolCallId: "status-call",
      isError: false, content: [] },
    { role: "assistant", content: [{ type: "text", text: successText() }] }
  ] }] };
}
test("requires ordered unsafe interruption, safe call/result and the actual final answer", () => {
  const transcript = transcriptFixture();
  const result = { operationId, status: "done", text: successText() };
  assertRecoveryTranscript(transcript, operationId, "stripe_payment_status", result);
  transcript.messages[0].model.splice(4, 1);
  assert.throws(() => assertRecoveryTranscript(transcript, operationId, "stripe_payment_status", result));
});
test("rejects an appended contradictory final assistant answer", () => {
  const transcript = transcriptFixture();
  transcript.messages[0].model.push({
    role: "assistant", content: [{ type: "text", text: "Payment failed. No payment occurred." }]
  });
  assert.throws(() => assertRecoveryTranscript(transcript, operationId, "stripe_payment_status",
    { operationId, status: "done", text: successText() }));
});
test("rejects a safe result recorded before its tool call", () => {
  const transcript = transcriptFixture();
  const messages = transcript.messages[0].model;
  [messages[3], messages[4]] = [messages[4], messages[3]];
  assert.throws(() => assertRecoveryTranscript(transcript, operationId, "stripe_payment_status",
    { operationId, status: "done", text: successText() }));
});
test("requires reconciliation call/result after the new reconciliation request", () => {
  const transcript = transcriptFixture();
  transcript.messages[0].model.push(
    { role: "user", content: "reconcile " + operationId },
    { role: "assistant", content: [{ type: "toolCall", id: "reconcile-call",
      name: "stripe_payment_reconcile", arguments: { operationId } }] },
    { role: "toolResult", toolName: "stripe_payment_reconcile", toolCallId: "reconcile-call",
      isError: false, content: [] },
    { role: "assistant", content: [{ type: "text", text: successText() }] }
  );
  const result = { operationId: operationId + "-reconcile", status: "done", text: successText() };
  assertRecoveryTranscript(transcript, operationId, "stripe_payment_reconcile", result);
  transcript.messages[0].model.splice(-3, 2);
  assert.throws(() => assertRecoveryTranscript(transcript, operationId, "stripe_payment_reconcile", result));
});

test("requires provider success before the controlled lost-response deadline", () => {
  const state = gateway();
  state.accepted[operationId] = {
    operationId, id: null, status: "attempt_committed", mode: "stripe-test", livemode: false
  };
  state.diagnostic = {
    at: "2026-12-02T11:00:03.000Z",
    error: "Controlled response-loss deadline exceeded after 3000ms"
  };
  const witness = { operationId, forwardAttempts: 1,
    witness: { id: paymentId, livemode: false, observedAt: "2026-12-02T11:00:01.000Z" } };
  assertResponseLossBoundary(witness, state, operationId, paymentId);
  witness.witness.observedAt = "2026-12-02T11:00:04.000Z";
  assert.throws(() => assertResponseLossBoundary(witness, state, operationId, paymentId));
});
