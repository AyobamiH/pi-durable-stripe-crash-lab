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

export function assertRecoveredNarration(result, operationId, expectedPaymentId, outcome) {
  assert.equal(result.status, "done", "Pi operation is not terminal");
  assert.equal(result.operationId, operationId, "Pi returned another operation");
  const text = String(result.text ?? "").replace(/\s+/g, " ").trim();
  const expected = outcome === "succeeded"
    ? "Payment succeeded: " + expectedPaymentId +
      " (GBP 1.00, test mode). The payment tool was interrupted. No second payment was sent."
    : "Payment outcome unknown for " + operationId +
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
