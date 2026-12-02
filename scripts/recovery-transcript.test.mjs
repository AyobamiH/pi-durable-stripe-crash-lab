import { test } from "node:test";
import assert from "node:assert/strict";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxProvider, fauxAssistantMessage, fauxToolCall, fauxText, Type } from "@earendil-works/pi-ai";
import { Harness, MemoryStorage, createRegistry } from "@earendil-works/pi-durable";
import { assertRecoveryTranscript, assertRecoveredNarration } from "./recovery-acceptance.mjs";

test("validates raw EntryRecord ordering and final narration against the pinned Pi runtime",
  { timeout: 10000 }, async context => {
    // The unsafe fixture throws an inert error. This test establishes the actual
    // transcript schema and narrative contract, with zero provider or crash effects.
    const previousFetch = globalThis.fetch;
    let networkRequests = 0;
    globalThis.fetch = async () => {
      networkRequests++;
      throw new Error("Network forbidden in transcript-schema test");
    };
    let harness;
    try {
      const operationId = "lab-raw-schema-smoke";
      const paymentId = "pi_SchemaOnly";
      const success = "Payment succeeded: " + paymentId +
        " (GBP 1.00, test mode). The payment tool was interrupted. No second payment was sent.";
      const registry = createRegistry();
      const parameters = Type.Object({ operationId: Type.String() });
      registry.install({
        name: "raw-transcript-schema-test",
        tools: [
          {
            name: "stripe_test_payment", description: "Inert schema fixture", parameters,
            replay: "unsafe",
            execute: async () => {
              throw new Error("Tool stripe_test_payment was interrupted and may have partially run");
            }
          },
          ...["stripe_payment_status", "stripe_payment_reconcile"].map(name => ({
            name, description: "Inert read-only schema fixture", parameters, replay: "safe",
            execute: async () => ({
              output: [{ type: "text", text: JSON.stringify({ fixture: true, paymentId }) }]
            })
          }))
        ]
      });
      const text = message => typeof message.content === "string" ? message.content :
        message.content.filter(part => part.type === "text").map(part => part.text).join("");
      const faux = fauxProvider({ tokensPerSecond: 10000 });
      faux.setResponses(Array.from({ length: 20 }, () => request => {
        const last = request.messages.filter(message => message.role !== "system").at(-1);
        if (last?.role === "toolResult") {
          if (last.toolName === "stripe_test_payment") {
            return fauxAssistantMessage([fauxToolCall("stripe_payment_status", { operationId })],
              { stopReason: "toolUse" });
          }
          return fauxAssistantMessage([fauxText(success)]);
        }
        const name = last?.role === "user" && text(last).startsWith("reconcile ")
          ? "stripe_payment_reconcile" : "stripe_test_payment";
        return fauxAssistantMessage([fauxToolCall(name, { operationId })], { stopReason: "toolUse" });
      }));
      const models = createModels();
      models.setProvider(faux.provider);
      harness = await Harness.open(new MemoryStorage(), {
        models, registry, settings: { retry: { enabled: false, maxRetries: 0, baseDelayMs: 0 } }
      }, BACKGROUND_CONTEXT);
      const conversation = await harness.root(BACKGROUND_CONTEXT, {
        agent: { model: { provider: faux.getModel().provider, modelId: faux.getModel().id } }
      });
      const observations = [];
      for (const [request, tool, expectedOperationId] of [
        ["pay " + operationId, "stripe_payment_status", operationId],
        ["reconcile " + operationId, "stripe_payment_reconcile", operationId + "-reconcile"]
      ]) {
        const admission = await conversation.submit({ type: "input", content: request }, BACKGROUND_CONTEXT);
        const settled = await admission.wait(BACKGROUND_CONTEXT);
        assert.equal(settled.status, "done");
        const view = await conversation.context(BACKGROUND_CONTEXT);
        const answer = view.messages.findLast(message => message.role === "assistant");
        const terminal = { operationId: expectedOperationId, status: settled.status, text: text(answer) };
        assertRecoveredNarration(terminal, expectedOperationId, paymentId, "succeeded");
        assertRecoveryTranscript({ operationId, messages: view.entries }, operationId, tool, terminal);
        observations.push({
          tool,
          entryKinds: view.entries.map(entry => entry.kind),
          toolResults: view.entries.flatMap(entry => entry.model ?? [])
            .filter(message => message.role === "toolResult")
            .map(message => ({ name: message.toolName, isError: message.isError }))
        });
      }
      assert.equal(networkRequests, 0);
      context.diagnostic(JSON.stringify({ observations, networkRequests, providerEffects: 0 }));
    } finally {
      try {
        await harness?.close(BACKGROUND_CONTEXT);
      } finally {
        globalThis.fetch = previousFetch;
      }
    }
  });
