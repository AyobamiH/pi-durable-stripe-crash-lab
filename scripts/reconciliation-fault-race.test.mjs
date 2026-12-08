import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  assertRecoveredNarration, assertUniqueReconciliationTranscript
} from "./recovery-acceptance.mjs";

// Immutable, already-completed 2 December evidence supplies the actual pinned
// Pi EntryRecord schema. These local negative controls make no provider calls.
const retained = JSON.parse(fs.readFileSync(new URL(
  "../docs/evidence/hosted-recovery-completion-20261202/response-loss/result.json",
  import.meta.url), "utf8"));
const paymentOperationId = retained.operationId;
const recoveryOperationId = paymentOperationId + "-reconcile";
const paymentId = retained.providerId;
function fixture() {
  return structuredClone({
    transcript: retained.reconciliation.transcript,
    terminal: retained.reconciliation.terminal
  });
}
function unknownText(operationId = paymentOperationId) {
  return "Payment outcome unknown for " + operationId +
    ". The payment tool was interrupted. No second payment was sent. Reconciliation is required.";
}
function reconciliationEntries(value) {
  const entries = value.transcript.messages;
  const requestIndex = entries.findIndex(entry => entry.model?.some(message =>
    message.role === "user" && message.content === "reconcile " + paymentOperationId));
  return { requestIndex, entries, request: entries[requestIndex],
    call: entries[requestIndex + 1], result: entries[requestIndex + 2],
    final: entries[requestIndex + 3] };
}
function unknownFixture() {
  const value = fixture();
  const { result, final } = reconciliationEntries(value);
  const state = JSON.parse(result.model[0].content[0].text);
  state.accepted[paymentOperationId] = {
    operationId: paymentOperationId, status: "attempt_committed",
    id: null, mode: "stripe-test", livemode: false
  };
  state.reconciliation = {
    operationId: paymentOperationId, method: "GET", complete: false, outcome: "unknown",
    pages: [], matches: [], error: "Injected read-only reconciliation transport failure"
  };
  result.model[0].content[0].text = JSON.stringify(state);
  value.terminal.text = unknownText();
  final.model[0].content[0].text = value.terminal.text;
  return value;
}
function verify(value) {
  return assertUniqueReconciliationTranscript(value.transcript, paymentOperationId, value.terminal);
}

test("counts one committed final recovery entry without claiming message delivery", () => {
  const value = fixture();
  const proof = verify(value);
  assert.deepEqual({
    request: proof.requestEntryId, call: proof.callEntryId,
    result: proof.resultEntryId, final: proof.finalEntryId
  }, { request: 20, call: 23, result: 25, final: 27 });
  assert.equal(proof.finalAssistantCount, 1);
  assert.equal(proof.deliveryVerified, false);
  assert.equal(proof.toolEvidence.reconciliation.outcome, "succeeded");
  assertRecoveredNarration(value.terminal, recoveryOperationId, paymentId, "succeeded");
});

test("accepts a successful safe-tool result containing failed reconciliation and explicit unknown", () => {
  const value = unknownFixture();
  assertRecoveredNarration(value.terminal, recoveryOperationId, paymentId, "unknown", paymentOperationId);
  const proof = verify(value);
  assert.equal(proof.toolResultIsError, false);
  assert.equal(proof.toolEvidence.reconciliation.outcome, "unknown");
  assert.equal(proof.toolEvidence.reconciliation.complete, false);
  assert.equal(proof.toolEvidence.accepted[paymentOperationId].id, null);
  assert.equal(proof.finalAssistantCount, 1);
});

test("retains error tool records without fabricating successful JSON evidence", () => {
  const value = unknownFixture();
  const { result } = reconciliationEntries(value);
  result.model[0].isError = true;
  result.model[0].content[0].text = "Read-only payment evidence unavailable: HTTP 503";
  const proof = verify(value);
  assert.equal(proof.toolResultIsError, true);
  assert.equal(proof.toolEvidence, null);
});

test("old four-argument narration contract still verifies original-operation unknown", () => {
  assertRecoveredNarration(
    { operationId: paymentOperationId, status: "done", text: unknownText() },
    paymentOperationId, paymentId, "unknown");
});

for (const [name, mutate] of [
  ["a second final assistant entry with a distinct identity", value => {
    const { entries, final } = reconciliationEntries(value);
    entries.push({ ...structuredClone(final), id: 29, byTaskId: 28 });
  }],
  ["a second reconciliation user request with a distinct identity", value => {
    const { entries, request } = reconciliationEntries(value);
    entries.push({ ...structuredClone(request), id: 28 });
  }],
  ["a second safe tool call", value => {
    const { call } = reconciliationEntries(value);
    call.model[0].content.push({ ...structuredClone(call.model[0].content[0]), id: "another-call" });
  }],
  ["a missing safe tool result", value => {
    const { entries, requestIndex } = reconciliationEntries(value);
    entries.splice(requestIndex + 2, 1);
  }],
  ["a duplicated safe tool result", value => {
    const { result } = reconciliationEntries(value);
    result.model.push(structuredClone(result.model[0]));
  }],
  ["a mismatched result tool-call identity", value => {
    reconciliationEntries(value).result.model[0].toolCallId = "unrelated-call";
  }],
  ["a raw duplicate EntryRecord identity", value => {
    const { final, result } = reconciliationEntries(value);
    final.id = result.id;
  }],
  ["a mixed conversation", value => {
    reconciliationEntries(value).final.conversationId = 2;
  }],
  ["missing task attribution", value => {
    delete reconciliationEntries(value).final.byTaskId;
  }],
  ["a final answer before its tool result", value => {
    const { entries, requestIndex, result, final } = reconciliationEntries(value);
    const earlyFinal = structuredClone(final);
    earlyFinal.id = result.id;
    earlyFinal.byTaskId = result.byTaskId;
    const lateResult = structuredClone(result);
    lateResult.id = final.id;
    lateResult.byTaskId = final.byTaskId;
    entries.splice(requestIndex + 2, 2, earlyFinal, lateResult);
  }],
  ["an extra unsafe call within recovery", value => {
    const { call } = reconciliationEntries(value);
    call.model[0].content.push({
      type: "toolCall", id: "unsafe-again", name: "stripe_test_payment",
      arguments: { operationId: paymentOperationId }
    });
  }],
  ["a final entry different from the returned result", value => {
    reconciliationEntries(value).final.model[0].content[0].text = "Payment failed.";
  }]
]) {
  test("rejects " + name, () => {
    const value = fixture();
    mutate(value);
    assert.throws(() => verify(value));
  });
}

test("rejects unknown wording that names the recovery ID instead of the original payment", () => {
  const value = unknownFixture();
  value.terminal.text = unknownText(recoveryOperationId);
  assert.throws(() => assertRecoveredNarration(
    value.terminal, recoveryOperationId, paymentId, "unknown", paymentOperationId));
});

test("failed reconciliation cannot guess payment success or payment failure", () => {
  const value = unknownFixture();
  for (const text of ["Payment succeeded: " + paymentId, "Payment failed. No payment occurred."]) {
    value.terminal.text = text;
    assert.throws(() => assertRecoveredNarration(
      value.terminal, recoveryOperationId, paymentId, "unknown", paymentOperationId));
  }
});
