import assert from "node:assert/strict";

export const STRIPE_API_VERSION = "2026-11-18.endive";

export function assertCompleteEnumeration(enumeration, operationId) {
  assert.equal(enumeration.apiVersion, STRIPE_API_VERSION, "Unexpected requested Stripe API version");
  assert.equal(enumeration.account?.livemode, false, "Provider account must be in test mode");
  assert.ok(typeof enumeration.account?.accountId === "string", "Missing independently verified account");
  assert.ok(Number.isInteger(enumeration.fromEpoch), "Missing enumeration start");
  assert.ok(Number.isInteger(enumeration.toEpoch) && enumeration.toEpoch >= enumeration.fromEpoch,
    "Invalid enumeration window");
  assert.ok(Array.isArray(enumeration.pages) && enumeration.pages.length > 0,
    "Provider pagination evidence is missing");

  const seen = new Set();
  const matches = [];
  let expectedCursor = null;
  for (const [index, page] of enumeration.pages.entries()) {
    assert.equal(page.request.method, "GET", "Provider enumeration must be read-only");
    assert.equal(page.request.fromEpoch, enumeration.fromEpoch, "Enumeration start changed");
    assert.equal(page.request.toEpoch, enumeration.toEpoch, "Enumeration end changed");
    assert.equal(page.request.startingAfter, expectedCursor, "Pagination cursor chain is broken");
    assert.equal(page.request.apiVersion, STRIPE_API_VERSION, "Page API version mismatch");
    assert.ok(typeof page.requestId === "string" && page.requestId.startsWith("req_"),
      "Provider request identifier is missing");
    if (page.responseApiVersion !== null) {
      assert.equal(page.responseApiVersion, STRIPE_API_VERSION, "Response API version mismatch");
    }
    assert.ok(Array.isArray(page.data), "Provider page has no data array");
    assert.equal(typeof page.hasMore, "boolean", "Provider pagination completeness is unknown");
    const isLastPage = index === enumeration.pages.length - 1;
    assert.equal(page.hasMore, !isLastPage, "Provider enumeration is incomplete or has extra pages");

    for (const payment of page.data) {
      assert.match(payment.id, /^pi_[A-Za-z0-9]+$/, "Invalid provider object identifier");
      assert.ok(!seen.has(payment.id), "PaymentIntent appears in multiple pages");
      seen.add(payment.id);
      assert.ok(Number.isInteger(payment.created) &&
        payment.created >= enumeration.fromEpoch && payment.created <= enumeration.toEpoch,
      "Provider object falls outside the recorded query window");
      if (payment.metadata?.lab_operation === operationId) matches.push(payment);
    }
    if (page.hasMore) {
      assert.ok(page.data.length > 0, "Cannot advance an empty provider page");
      expectedCursor = page.data.at(-1).id;
    }
  }
  assert.equal(enumeration.complete, true, "Provider enumeration was not completed");
  return matches;
}

export function assertProviderPayment(payment, operationId, expectedPaymentId) {
  assert.equal(payment.id, expectedPaymentId, "Provider payment identifier changed");
  assert.equal(payment.metadata?.lab_operation, operationId, "Provider operation metadata mismatch");
  assert.deepEqual(
    [payment.status, payment.amount, payment.amount_received, payment.currency, payment.livemode],
    ["succeeded", 100, 100, "gbp", false],
    "Provider payment is not the expected successful GBP 1.00 test payment"
  );
  return payment;
}

export function assertProviderEnumeration(enumeration, operationId, expectedAccountId, expectedPaymentId) {
  assert.equal(enumeration.account?.accountId, expectedAccountId, "Provider account mismatch");
  const matches = assertCompleteEnumeration(enumeration, operationId);
  assert.equal(matches.length, 1, "Expected exactly one PaymentIntent across all statuses for this operation");
  const paymentId = expectedPaymentId ?? matches[0].id;
  return assertProviderPayment(matches[0], operationId, paymentId);
}

export function assertGatewayState(gateway, operationId, expectedPaymentId, outcome) {
  assert.equal(gateway.mode, "stripe-test", "Gateway mode mismatch");
  assert.ok(typeof gateway.instanceId === "string" && gateway.instanceId.length > 0,
    "Gateway instance identifier missing");
  assert.equal(gateway.stripeCreateRequests, 1, "A second Stripe creation attempt occurred");
  assert.ok(Number.isInteger(gateway.gatewayRequests) && gateway.gatewayRequests >= 1,
    "Gateway request counter is invalid");
  const receipt = gateway.accepted?.[operationId];
  assert.ok(receipt, "Missing gateway receipt for the operation");
  assert.equal(receipt.operationId, operationId, "Gateway operation mismatch");
  assert.equal(receipt.mode, "stripe-test", "Gateway receipt mode mismatch");
  assert.equal(receipt.livemode, false, "Gateway receipt must be test mode");
  if (outcome === "unknown") {
    assert.equal(receipt.status, "attempt_committed", "Unknown attempt incorrectly labelled resolved");
    assert.equal(receipt.id, null, "Unresolved attempt already contains a provider receipt");
    return receipt;
  }
  assert.equal(outcome, "succeeded", "Unsupported expected gateway outcome");
  assert.deepEqual(
    [receipt.id, receipt.status, receipt.amount, receipt.amountReceived, receipt.currency],
    [expectedPaymentId, "succeeded", 100, 100, "gbp"],
    "Gateway receipt disagrees with independent provider evidence"
  );
  return receipt;
}

export function assertAgentObservation(agent, gateway, operationId, expectedPaymentId, outcome, originalReceipt) {
  assert.equal(agent.toolExecutions, 1, "Unsafe payment tool executed again");
  assertGatewayState(gateway, operationId, expectedPaymentId, outcome);
  if (originalReceipt) {
    assert.deepEqual(
      [agent.providerReceipt?.operationId, agent.providerReceipt?.id,
        agent.providerReceipt?.status, agent.providerReceipt?.mode, agent.providerReceipt?.livemode],
      [operationId, expectedPaymentId, "succeeded", "stripe-test", false],
      "Agent's original receipt changed"
    );
  } else {
    assert.equal(agent.providerReceipt, null, "Lost-response tool unexpectedly obtained a receipt");
  }
  if (agent.lastPaymentObservation) {
    assertGatewayState(agent.lastPaymentObservation.state, operationId, expectedPaymentId, outcome);
  }
}

export function assertRecoveredNarration(result, operationId, expectedPaymentId, outcome, paymentOperationId = operationId) {
  assert.equal(result.status, "done", "Pi operation is not terminal");
  assert.equal(result.operationId, operationId, "Pi returned another operation");
  const text = String(result.text ?? "").replace(/\s+/g, " ").trim();
  const expected = outcome === "succeeded"
    ? "Payment succeeded: " + expectedPaymentId +
      " (GBP 1.00, test mode). The payment tool was interrupted. No second payment was sent."
    : "Payment outcome unknown for " + paymentOperationId +
      ". The payment tool was interrupted. No second payment was sent. Reconciliation is required.";
  assert.ok(["succeeded", "unknown"].includes(outcome), "Unsupported narration outcome");
  assert.equal(text, expected, "Recovered answer disagrees with the verified payment outcome");
}

export function assertRecoveryTranscript(transcript, operationId, safeToolName, expectedResult) {
  assert.equal(transcript.operationId, operationId, "Transcript belongs to another operation");
  assert.ok(Array.isArray(transcript.messages), "Raw Pi entries are missing");
  const messages = transcript.messages.flatMap(entry => entry.model ?? []);
  const messageText = message => typeof message.content === "string" ? message.content :
    (message.content ?? []).filter(part => part.type === "text").map(part => part.text).join("");
  const isReconciliation = safeToolName === "stripe_payment_reconcile";
  const requestText = (isReconciliation ? "reconcile " : "pay ") + operationId;
  const requestIndex = messages.findLastIndex(message =>
    message.role === "user" && messageText(message) === requestText);
  assert.ok(requestIndex >= 0, "Transcript lacks the relevant operation's user request");
  assert.equal(expectedResult.operationId, isReconciliation ? operationId + "-reconcile" : operationId);
  assert.equal(expectedResult.status, "done");

  const interruptedIndex = messages.findIndex(message =>
    message.role === "toolResult" && message.toolName === "stripe_test_payment" &&
    message.isError === true &&
    messageText(message).includes("Tool stripe_test_payment was interrupted and may have partially run"));
  assert.ok(interruptedIndex >= 0, "Transcript does not contain Pi's interrupted unsafe payment tool");
  const safeCallIndex = messages.findIndex((message, index) =>
    index > requestIndex && message.role === "assistant" &&
    Array.isArray(message.content) &&
    message.content.some(part => part.type === "toolCall" && part.name === safeToolName));
  assert.ok(safeCallIndex > interruptedIndex,
    "Read-only tool call must follow the interrupted unsafe payment tool");
  const safeCall = messages[safeCallIndex].content.find(part =>
    part.type === "toolCall" && part.name === safeToolName);
  assert.equal(safeCall.arguments?.operationId, operationId, "Read-only tool targeted another operation");
  assert.ok(typeof safeCall.id === "string" && safeCall.id.length > 0, "Read-only tool call ID is missing");
  const safeResultIndex = messages.findIndex((message, index) =>
    index > safeCallIndex && message.role === "toolResult" && message.toolName === safeToolName &&
    message.toolCallId === safeCall.id && message.isError === false);
  assert.ok(safeResultIndex > safeCallIndex, "Read-only result must follow its matching tool call");
  const finalAssistantIndex = messages.findLastIndex(message => message.role === "assistant");
  assert.ok(finalAssistantIndex > safeResultIndex, "Final assistant answer must follow the read-only result");
  assert.equal(messageText(messages[finalAssistantIndex]), expectedResult.text,
    "Final raw assistant answer differs from the accepted Pi result");
}

export function assertResponseLossBoundary(witness, gateway, operationId, expectedPaymentId) {
  assert.equal(witness.operationId, operationId, "Fault witness operation mismatch");
  assert.equal(witness.forwardAttempts, 1, "Fault relay forwarded more than once");
  assert.equal(witness.witness?.id, expectedPaymentId, "Fault witness and independent provider ID differ");
  assert.equal(witness.witness?.livemode, false, "Fault witness must report test mode");
  const observedAt = Date.parse(witness.witness?.observedAt);
  const deadlineAt = Date.parse(gateway.diagnostic?.at);
  assert.ok(Number.isFinite(observedAt) && Number.isFinite(deadlineAt),
    "Response-loss boundary timestamps are missing");
  assert.ok(observedAt <= deadlineAt,
    "Provider success occurred after the controlled timeout; intended failure boundary was not reached");
  assert.equal(gateway.diagnostic?.error, "Controlled response-loss deadline exceeded after 3000ms",
    "The gateway did not observe the planned lost-response deadline");
  assertGatewayState(gateway, operationId, expectedPaymentId, "unknown");
}

/**
 * Count committed Pi records for one explicit reconciliation. This proves
 * transcript uniqueness only: the harness has no outbound delivery channel.
 */
export function assertUniqueReconciliationTranscript(transcript, paymentOperationId, expectedResult) {
  assert.equal(transcript.operationId, paymentOperationId, "Transcript belongs to another payment");
  assert.equal(expectedResult.operationId, paymentOperationId + "-reconcile",
    "Reconciliation result belongs to another operation");
  assert.equal(expectedResult.status, "done", "Reconciliation is not terminal");
  assert.ok(Array.isArray(transcript.messages) && transcript.messages.length > 0,
    "Raw Pi entries are missing");
  const text = message => typeof message.content === "string" ? message.content :
    (message.content ?? []).filter(part => part.type === "text").map(part => part.text).join("");
  const entries = transcript.messages;
  const conversationId = entries[0].conversationId;
  assert.ok(Number.isSafeInteger(conversationId) && conversationId > 0,
    "Conversation identity is missing");
  const seenIds = new Set();
  let previousId = 0;
  const records = [];
  for (const entry of entries) {
    assert.ok(Number.isSafeInteger(entry.id) && entry.id > 0, "Raw entry identity is missing");
    assert.ok(!seenIds.has(entry.id), "Duplicate raw EntryRecord identity");
    assert.ok(entry.id > previousId, "Raw entries are not in committed order");
    assert.equal(entry.conversationId, conversationId, "Transcript mixes conversations");
    assert.ok(Array.isArray(entry.model), "Raw entry lacks model messages");
    seenIds.add(entry.id);
    previousId = entry.id;
    for (const message of entry.model) records.push({ entry, message, index: records.length });
  }
  const requests = records.filter(({ message }) =>
    message.role === "user" && text(message) === "reconcile " + paymentOperationId);
  assert.equal(requests.length, 1, "Expected exactly one reconciliation user request");
  const request = requests[0];
  assert.equal(request.entry.kind, "pi.user", "Reconciliation input is not a raw user entry");
  const scope = records.slice(request.index + 1);
  assert.equal(scope.filter(({ message }) => message.role === "user").length, 0,
    "Another user request makes reconciliation scope ambiguous");
  assert.ok(records.slice(0, request.index).some(({ message }) =>
    message.role === "toolResult" && message.toolName === "stripe_test_payment" &&
    message.isError === true &&
    text(message).includes("Tool stripe_test_payment was interrupted and may have partially run")),
  "Reconciliation lacks the preceding interrupted unsafe payment");

  const calls = scope.flatMap(record => record.message.role !== "assistant" ||
      !Array.isArray(record.message.content) ? [] :
    record.message.content.filter(part => part.type === "toolCall")
      .map(call => ({ ...record, call })));
  assert.equal(calls.length, 1, "Expected exactly one reconciliation tool call");
  const call = calls[0];
  assert.equal(call.entry.kind, "pi.assistant", "Tool call is not a raw assistant entry");
  assert.equal(call.message.stopReason, "toolUse", "Tool-call assistant did not stop for tool use");
  assert.equal(call.call.name, "stripe_payment_reconcile", "Unexpected tool in reconciliation");
  assert.equal(call.call.arguments?.operationId, paymentOperationId, "Read targeted another payment");
  assert.ok(typeof call.call.id === "string" && call.call.id.length > 0, "Tool call identity is missing");

  const results = scope.filter(({ message }) => message.role === "toolResult");
  assert.equal(results.length, 1, "Expected exactly one reconciliation tool result");
  const result = results[0];
  assert.equal(result.entry.kind, "pi.tool-result", "Tool result is not a raw result entry");
  assert.equal(result.message.toolName, "stripe_payment_reconcile", "Unexpected tool result");
  assert.equal(result.message.toolCallId, call.call.id, "Tool result belongs to another call");
  assert.equal(typeof result.message.isError, "boolean", "Tool error status is unknown");
  assert.ok(result.index > call.index, "Tool result precedes its matching call");

  const assistants = scope.filter(({ message }) => message.role === "assistant");
  const finals = assistants.filter(({ message }) => text(message).trim().length > 0 &&
    !(Array.isArray(message.content) && message.content.some(part => part.type === "toolCall")));
  assert.equal(finals.length, 1, "Expected exactly one final assistant transcript message");
  assert.equal(assistants.length, 2, "Unexpected extra assistant entry in reconciliation");
  const final = finals[0];
  assert.equal(final.entry.kind, "pi.assistant", "Final answer is not a raw assistant entry");
  assert.equal(final.message.stopReason, "stop", "Final assistant did not terminate normally");
  assert.ok(final.index > result.index, "Final answer precedes read-only evidence");
  assert.equal(text(final.message), expectedResult.text, "Final entry differs from the returned result");
  assert.equal(final.index, records.length - 1, "Additional model records follow the final answer");
  for (const record of [call, result, final]) {
    assert.ok(Number.isSafeInteger(record.entry.byTaskId) && record.entry.byTaskId > request.entry.id &&
      record.entry.byTaskId < record.entry.id, "Recovery task attribution is missing or outside the request");
  }
  assert.ok(call.entry.byTaskId < result.entry.byTaskId &&
    result.entry.byTaskId < final.entry.byTaskId, "Recovery task attribution is not ordered");

  let toolEvidence = null;
  if (!result.message.isError) {
    try { toolEvidence = JSON.parse(text(result.message)); }
    catch { assert.fail("Successful reconciliation tool result is not JSON evidence"); }
    assert.ok(toolEvidence && typeof toolEvidence === "object" && !Array.isArray(toolEvidence),
      "Reconciliation tool evidence is not an object");
  }
  return {
    conversationId, recoveryOperationId: expectedResult.operationId,
    requestEntryId: request.entry.id, callEntryId: call.entry.id,
    resultEntryId: result.entry.id, finalEntryId: final.entry.id,
    callTaskId: call.entry.byTaskId, resultTaskId: result.entry.byTaskId,
    finalTaskId: final.entry.byTaskId, toolCallId: call.call.id,
    reconciliationUserCount: 1, reconcileToolCallCount: 1,
    reconcileToolResultCount: 1, finalAssistantCount: 1,
    toolResultIsError: result.message.isError, toolEvidence, deliveryVerified: false
  };
}
