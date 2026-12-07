/**
 * Isolated Pi Durable / Stripe test-mode crash boundary.
 * No Stripe credentials in the agent worker. The gateway enforces test-only access.
 * Pi's real agent loop uses a deterministic faux model (no billable LLM).
 */
import { DurableObject } from "cloudflare:workers";
import { Lifecycle } from "agents/lifecycle";
import { PiHarness } from "agents/harness/pi";
import { createModels } from "@earendil-works/pi-ai/models";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
  Type,
  type Message,
  type TranscriptContext
} from "@earendil-works/pi-ai";
import { createRegistry, Harness, type ToolRegistration } from "@earendil-works/pi-durable";

interface Env {
  PAYMENT_AGENT: DurableObjectNamespace<PaymentAgent>;
  STRIPE_TEST_GATEWAY_URL: string;
  STRIPE_GATEWAY?: Fetcher;
  LAB_CONTROL_TOKEN?: string;
  LAB_OPERATION_ID?: string;
  LAB_HOSTED?: string;
  LAB_CRASH_STAGE?: string;
  LAB_RECOVERY_COMPLETION?: string;
}

function contentText(content: Message["content"] | undefined): string {
  if (content === undefined) return "";
  if (typeof content === "string") return content;
  return content.map((part) =>
    "text" in part && typeof part.text === "string" ? part.text : ""
  ).join("");
}

type GatewayState = {
  stripeCreateRequests?: number;
  reconciliation?: { complete?: boolean; outcome?: string } | null;
  accepted?: Record<string, {
    operationId?: string; id?: string | null; status?: string; mode?: string;
    livemode?: boolean; amount?: number; amountReceived?: number; currency?: string;
  }>;
};

/** Only the model's read-only tool evidence can support its payment claim. */
export function narratePaymentState(state: GatewayState | undefined, operationId: string, interrupted: boolean): string {
  const receipt = state?.accepted?.[operationId];
  const oneRequest = state?.stripeCreateRequests === 1;
  const interruption = interrupted ? " The payment tool was interrupted." : "";
  const retry = oneRequest ? " No second payment was sent." : " This status check made no payment request.";
  const reconciliationProven = !state?.reconciliation || (state.reconciliation.complete === true && state.reconciliation.outcome === "succeeded");
  if (oneRequest && reconciliationProven && receipt?.operationId === operationId && /^pi_[A-Za-z0-9_]+$/.test(receipt.id ?? "") &&
      receipt.status === "succeeded" && receipt.mode === "stripe-test" && receipt.livemode === false &&
      receipt.amount === 100 && receipt.amountReceived === 100 && receipt.currency === "gbp") {
    return "Payment succeeded: " + receipt.id + " (GBP 1.00, test mode)." + interruption + retry;
  }
  return "Payment outcome unknown for " + operationId + "." + interruption + retry + " Reconciliation is required.";
}

function deterministicModel(context: TranscriptContext, completion = false, allowedOperation = "") {
  const last = context.messages.filter((m) => m.role !== "system").at(-1);
  if (last?.role === "toolResult") {
    if (completion && last.toolName === "stripe_test_payment") {
      return fauxAssistantMessage([fauxToolCall("stripe_payment_status", { operationId: allowedOperation })], { stopReason: "toolUse" });
    }
    if (completion && (last.toolName === "stripe_payment_status" || last.toolName === "stripe_payment_reconcile")) {
      let state: GatewayState | undefined;
      if (!last.isError) {
        try { state = JSON.parse(contentText(last.content)) as GatewayState; } catch { /* Unknown remains unknown. */ }
      }
      const interrupted = context.messages.some(m => m.role === "toolResult" && m.toolName === "stripe_test_payment" && m.isError && /interrupt/i.test(contentText(m.content)));
      return fauxAssistantMessage([fauxText(narratePaymentState(state, allowedOperation, interrupted))]);
    }
    return fauxAssistantMessage([
      fauxText((last.isError ? "interrupted or failed: " : "completed: ") + contentText(last.content))
    ]);
  }
  const raw = last?.role === "user" ? contentText(last.content) : "";
  const reconcile = /^reconcile (lab-[a-z0-9-]{1,70})$/.exec(raw);
  if (completion && reconcile?.[1] === allowedOperation) {
    return fauxAssistantMessage([fauxToolCall("stripe_payment_reconcile", { operationId: allowedOperation })], { stopReason: "toolUse" });
  }
  const match = /^pay (lab-[a-z0-9-]{1,70})$/.exec(raw);
  if (match) {
    return fauxAssistantMessage(
      [fauxToolCall("stripe_test_payment", { operationId: match[1] })],
      { stopReason: "toolUse" }
    );
  }
  return fauxAssistantMessage([fauxText("unsupported request")]);
}

const PaymentArguments = Type.Object({ operationId: Type.String() });

export class PaymentAgent extends DurableObject<Env> {
  readonly #faux = fauxProvider({ tokensPerSecond: 400, tokenSize: { min: 5, max: 8 } });
  readonly #registry = createRegistry();
  readonly instanceId = crypto.randomUUID();
  readonly harness = new PiHarness({
    harness: ({ storage, context }) => {
      this.#registry.install({
        name: "payment-test",
        sections: [{
          key: "preamble",
          render: () => this.env.LAB_RECOVERY_COMPLETION === "true"
            ? "A deterministic test harness: one unsafe payment tool and two read-only payment evidence tools."
            : "A deterministic test harness: only the registered Stripe test tool exists.",
          tag: false
        }],
        tools: [this.#paymentTool(), ...(this.env.LAB_RECOVERY_COMPLETION === "true" ? [this.#readTool(false), this.#readTool(true)] : [])]
      });
      const models = createModels();
      models.setProvider(this.#faux.provider);
      return Harness.open(storage, {
        models,
        registry: this.#registry,
        settings: { retry: { enabled: false, maxRetries: 0, baseDelayMs: 0 } },
        onReport: (error) => console.warn("pi test report", error)
      }, context);
    },
    defaults: { model: this.#faux.getModel() }
  });
  readonly lifecycle = Lifecycle.install(this).use(this.harness);

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.#faux.setResponses(Array.from({ length: 100 }, () => (context: TranscriptContext) =>
      deterministicModel(context, this.env.LAB_RECOVERY_COMPLETION === "true", this.env.LAB_OPERATION_ID)));
  }

  #readTool(reconcile: boolean): ToolRegistration<typeof PaymentArguments> {
    const env = this.env;
    const storage = this.ctx.storage;
    const name = reconcile ? "stripe_payment_reconcile" : "stripe_payment_status";
    return {
      name,
      description: reconcile ? "Reconcile the fixed payment using provider GET requests; never send a payment." : "Read the retained payment outcome without sending a payment.",
      parameters: PaymentArguments,
      replay: "safe",
      async execute({ operationId }) {
        if (operationId !== env.LAB_OPERATION_ID || !env.STRIPE_GATEWAY) throw new Error("Outside fixed read-only scope");
        const countKey = "read_tool_" + name;
        await storage.put(countKey, ((await storage.get<number>(countKey)) ?? 0) + 1);
        const response = await env.STRIPE_GATEWAY.fetch("https://gateway.internal/" + (reconcile ? "reconcile" : "state"));
        if (!response.ok) throw new Error("Read-only payment evidence unavailable: HTTP " + response.status);
        const state = await response.json() as GatewayState;
        await storage.put("last_payment_observation", { at: new Date().toISOString(), tool: name, state });
        return { output: [{ type: "text", text: JSON.stringify(state) }] };
      }
    };
  }

  #paymentTool(): ToolRegistration<typeof PaymentArguments> {
    const storage = this.ctx.storage;
    const gateway = this.env.STRIPE_TEST_GATEWAY_URL;
    const gatewayBinding = this.env.STRIPE_GATEWAY;
    const completion = this.env.LAB_RECOVERY_COMPLETION === "true";
    const allowedOperation = this.env.LAB_OPERATION_ID;
    const beforeProvider = this.env.LAB_HOSTED !== "true" && this.env.LAB_CRASH_STAGE === "before-provider";
    return {
      name: "stripe_test_payment",
      description: "Execute one isolated GBP 1 test-mode payment; never use live credentials.",
      parameters: PaymentArguments,
      // An interrupted externally consequential call MUST NOT run again automatically.
      replay: "unsafe",
      async execute({ operationId }, api, context) {
        if (!/^lab-[a-z0-9-]{1,70}$/.test(operationId) || (completion && operationId !== allowedOperation)) {
          throw new Error("Invalid lab operation ID");
        }
        const calls = ((await storage.get<number>("tool_executions")) ?? 0) + 1;
        await storage.put("tool_executions", calls);
        if (beforeProvider) {
          await storage.put("phase", "before_external_request");
          while (true) { context.abortSignal?.throwIfAborted(); await new Promise(resolve => setTimeout(resolve, 50)); }
        }
        await storage.put("phase", "external_request_started");
        api.output("Initiating test-mode external operation\n");

        const paymentRequest = new Request((gatewayBinding ? "https://gateway.internal" : gateway) + "/payment", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ operationId, amount: 100, currency: "gbp" })
        });
        const response = gatewayBinding ? await gatewayBinding.fetch(paymentRequest) : await fetch(paymentRequest);
        const body = await response.json() as {
          id?: string; status?: string; mode?: string; error?: string; livemode?: boolean;
        };
        if (!response.ok || body.livemode !== false || body.status !== "succeeded") {
          if (completion && response.status === 502) {
            // The gateway has durably reserved the attempt, but its provider response
            // was lost before receipt storage. Preserve uncertainty across the abort.
            await storage.put("phase", "provider_outcome_unknown_waiting");
            while (true) { context.abortSignal?.throwIfAborted(); await new Promise(resolve => setTimeout(resolve, 50)); }
          }
          await storage.put("phase", "external_operation_failed_or_uncertain");
          throw new Error("Test payment not proven: " + String(body.error ?? response.status));
        }
        await storage.put("provider_receipt", {
          operationId, id: body.id, status: body.status, mode: body.mode, livemode: body.livemode
        });
        await storage.put("phase", "provider_accepted_waiting");
        // Deliberate interruption window: external effect exists, Pi tool has NOT returned.
        // This marker is persisted in the DO before the test process is SIGKILLed.
        while (!(await storage.get<boolean>("release_after_crash"))) {
          context.abortSignal?.throwIfAborted();
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        await storage.put("phase", "tool_result_returning");
        return { output: [{ type: "text", text: "payment " + body.id + " confirmed" }] };
      }
    };
  }

  submitPayment(operationId: string) {
    return this.harness.submit("pay " + operationId, { operationId });
  }
  waitForPayment(operationId: string) {
    return this.harness.wait(operationId);
  }
  submitReconciliation(operationId: string) {
    if (this.env.LAB_RECOVERY_COMPLETION !== "true" || operationId !== this.env.LAB_OPERATION_ID) throw new Error("Outside reconciliation scope");
    return this.harness.submit("reconcile " + operationId, { operationId: operationId + "-reconcile" });
  }
  async transcript(): Promise<string> {
    // Serialise within the object to avoid recursive RPC type expansion; bytes
    // still contain the actual Pi entries, without rewriting their content.
    return JSON.stringify(await this.harness.messages());
  }
  async crash() {
    const phase = await this.ctx.storage.get("phase");
    if (this.env.LAB_HOSTED !== "true" || (phase !== "provider_accepted_waiting" &&
        !(this.env.LAB_RECOVERY_COMPLETION === "true" && phase === "provider_outcome_unknown_waiting"))) throw new Error("Crash boundary not reached");
    await this.ctx.storage.put("crash_injection", { instanceId: this.instanceId, at: new Date().toISOString() });
    this.ctx.abort(phase === "provider_accepted_waiting" ? "Intentional Pi laboratory crash after provider acceptance" : "Intentional Pi laboratory crash after unknown provider outcome");
  }
  async release() {
    await this.ctx.storage.put("release_after_crash", true);
  }
  async status() {
    return {
      instanceId: this.instanceId,
      crashInjection: (await this.ctx.storage.get("crash_injection")) ?? null,
      phase: (await this.ctx.storage.get<string>("phase")) ?? "not_started",
      toolExecutions: (await this.ctx.storage.get<number>("tool_executions")) ?? 0,
      providerReceipt: (await this.ctx.storage.get("provider_receipt")) ?? null,
      alarmTime: await this.ctx.storage.getAlarm(),
      ...(this.env.LAB_RECOVERY_COMPLETION === "true" ? {
        statusToolExecutions: (await this.ctx.storage.get<number>("read_tool_stripe_payment_status")) ?? 0,
        reconcileToolExecutions: (await this.ctx.storage.get<number>("read_tool_stripe_payment_reconcile")) ?? 0,
        lastPaymentObservation: (await this.ctx.storage.get("last_payment_observation")) ?? null
      } : {})
    };
  }
}

function getStub(env: Env, session: string) {
  return env.PAYMENT_AGENT.get(env.PAYMENT_AGENT.idFromName(session));
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (env.LAB_HOSTED === "true") {
      if (!env.LAB_CONTROL_TOKEN || request.headers.get("authorization") !== "Bearer " + env.LAB_CONTROL_TOKEN) return Response.json({error:"Unauthorised"},{status:401});
      if (url.searchParams.get("session") !== env.LAB_OPERATION_ID) return Response.json({error:"Outside test scope"},{status:403});
    } else if (url.hostname !== "127.0.0.1" && url.hostname !== "localhost") {
      return Response.json({ error: "This safety test only accepts loopback requests" }, { status: 403 });
    }
    const session = url.searchParams.get("session") ?? "default";
    if (!/^lab-[a-z0-9-]{1,70}$/.test(session)) {
      return Response.json({ error: "Invalid test session" }, { status: 400 });
    }
    const stub = getStub(env, session);
    if (env.LAB_HOSTED === "true" && url.pathname === "/gateway-state" && request.method === "GET") return env.STRIPE_GATEWAY!.fetch("https://gateway.internal/state" + (url.searchParams.get("preflight") === "1" ? "?preflight=1" : ""));
    try {
      if (env.LAB_HOSTED === "true" && env.LAB_RECOVERY_COMPLETION === "true") {
        if (url.pathname === "/fault-witness" && request.method === "GET") {
          // Scoring only: the model's read-only tools never see this witness.
          return env.STRIPE_GATEWAY!.fetch("https://gateway.internal/fault-witness");
        }
        if (url.pathname === "/reconciliation-read-state" && request.method === "GET") {
          return env.STRIPE_GATEWAY!.fetch("https://gateway.internal/reconciliation-read-state");
        }
        if (url.pathname === "/reconciliation-read-release" && request.method === "POST") {
          const input = await request.json() as { readId?: unknown };
          if (typeof input.readId !== "string" || !/^[a-f0-9-]{36}$/.test(input.readId)) {
            return Response.json({ error: "Invalid read identity" }, { status: 400 });
          }
          return env.STRIPE_GATEWAY!.fetch("https://gateway.internal/reconciliation-read-release", {
            method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ readId: input.readId })
          });
        }
        if (url.pathname === "/gateway-crash" && request.method === "POST") {
          return await env.STRIPE_GATEWAY!.fetch("https://gateway.internal/crash", { method: "POST" });
        }
        if (url.pathname === "/gateway-attempt" && request.method === "POST") {
          const agent = await stub.status();
          const stateResponse = await env.STRIPE_GATEWAY!.fetch("https://gateway.internal/state");
          const state = await stateResponse.json() as GatewayState;
          if (!stateResponse.ok || agent.toolExecutions !== 1 || !state.accepted?.[env.LAB_OPERATION_ID!]) {
            return Response.json({ error: "Duplicate guard probe requires a prior durable payment attempt" }, { status: 409 });
          }
          return env.STRIPE_GATEWAY!.fetch("https://gateway.internal/payment", {
            method: "POST", headers: { "content-type": "application/json" },
            body: JSON.stringify({ operationId: env.LAB_OPERATION_ID, amount: 100, currency: "gbp" })
          });
        }
        if (url.pathname === "/reconcile" && request.method === "POST") {
          return Response.json(await stub.submitReconciliation(env.LAB_OPERATION_ID!));
        }
        if (url.pathname === "/transcript" && request.method === "GET") {
          return Response.json({ operationId: env.LAB_OPERATION_ID, messages: JSON.parse(await stub.transcript()) });
        }
      }
      if (url.pathname === "/crash" && request.method === "POST" && env.LAB_HOSTED === "true") {
        await stub.crash();
        return Response.json({error:"Crash did not reset object"},{status:500});
      }
      if (url.pathname === "/start" && request.method === "POST") {
        const input = await request.json() as { operationId?: string };
        if ((env.LAB_HOSTED === "true" && input.operationId !== env.LAB_OPERATION_ID) || typeof input.operationId !== "string" ||
            !/^lab-[a-z0-9-]{1,70}$/.test(input.operationId)) {
          return Response.json({ error: "Invalid operation ID" }, { status: 400 });
        }
        return Response.json(await stub.submitPayment(input.operationId));
      }
      if (url.pathname === "/status" && request.method === "GET") {
        return Response.json(await stub.status());
      }
      if (url.pathname === "/release" && request.method === "POST" && env.LAB_HOSTED !== "true") {
        await stub.release();
        return Response.json({ released: true });
      }
      if (url.pathname === "/result" && request.method === "GET") {
        const operationId = url.searchParams.get("operationId") ?? "";
        if (!/^lab-[a-z0-9-]{1,80}$/.test(operationId) || (env.LAB_RECOVERY_COMPLETION === "true" &&
            operationId !== env.LAB_OPERATION_ID && operationId !== env.LAB_OPERATION_ID + "-reconcile")) {
          return Response.json({ error: "Invalid operation ID" }, { status: 400 });
        }
        const result = await stub.waitForPayment(operationId);
        return Response.json({
          operationId: result.operationId, status: result.status, text: result.text
        });
      }
      return Response.json({ ok: false, routes: ["/start", "/status", "/release", "/result"] }, { status: 404 });
    } catch (error) {
      return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500 });
    }
  }
};
