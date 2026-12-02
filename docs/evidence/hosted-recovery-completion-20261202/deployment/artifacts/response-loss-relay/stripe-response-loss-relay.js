var __defProp = Object.defineProperty;
var __name = (target, value) => __defProp(target, "name", { value, configurable: true });

// ../../src/stripe-response-loss-relay.ts
import { DurableObject } from "cloudflare:workers";
var FIXED_API_VERSION = "2026-11-18.endive";
var EXPECTED_ACCOUNT = "acct_1QNKKrGbPfXt7ec5";
var RESPONSE_DELAY_MS = 1e4;
function dispatchWindowOpen(env) {
  const expiresAt = Date.parse(env.LAB_EFFECT_EXPIRES_AT ?? "");
  return Number.isFinite(expiresAt) && Date.now() < expiresAt;
}
__name(dispatchWindowOpen, "dispatchWindowOpen");
function emptyState(operationId) {
  return { operationId, phase: "not_started", relayRequests: 0, forwardAttempts: 0, witness: null, observations: [] };
}
__name(emptyState, "emptyState");
function observe(state, event, details = {}) {
  state.observations.push({ sequence: state.observations.length + 1, at: (/* @__PURE__ */ new Date()).toISOString(), event, ...details });
}
__name(observe, "observe");
var ResponseLossWitness = class extends DurableObject {
  static {
    __name(this, "ResponseLossWitness");
  }
  instanceId = crypto.randomUUID();
  async change(update) {
    return this.ctx.storage.transaction(async (txn) => {
      const state = await txn.get("witness") ?? emptyState(this.env.LAB_OPERATION_ID);
      update(state);
      await txn.put("witness", state);
      return state;
    });
  }
  async fetch(request) {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/witness") {
      const state = await this.ctx.storage.get("witness") ?? emptyState(this.env.LAB_OPERATION_ID);
      return Response.json({
        ...state,
        instanceId: this.instanceId,
        responseDelayMs: RESPONSE_DELAY_MS,
        requestApiVersion: FIXED_API_VERSION,
        versionMetadata: this.env.CF_VERSION_METADATA ?? null
      });
    }
    if (request.method !== "POST" || url.pathname !== "/payment") return new Response("Not found", { status: 404 });
    let payload;
    try {
      payload = await request.json();
    } catch {
      return Response.json({ error: "Invalid JSON" }, { status: 400 });
    }
    if (!payload || !/^lab-[a-z0-9-]{1,70}$/.test(this.env.LAB_OPERATION_ID ?? "") || payload.operationId !== this.env.LAB_OPERATION_ID || payload.amount !== 100 || payload.currency !== "gbp") {
      return Response.json({ error: "Outside fixed single-operation scope" }, { status: 403 });
    }
    const key = this.env.STRIPE_TEST_SECRET_KEY;
    if (!/^sk_test_[A-Za-z0-9]{16,}$/.test(key ?? "") || this.env.STRIPE_API_VERSION !== FIXED_API_VERSION) {
      return Response.json({ error: "Pinned test credential/version unavailable" }, { status: 503 });
    }
    if (!dispatchWindowOpen(this.env)) {
      return Response.json({ error: "Test dispatch window closed" }, { status: 503 });
    }
    const admitted = await this.ctx.storage.transaction(async (txn) => {
      const state = await txn.get("witness") ?? emptyState(this.env.LAB_OPERATION_ID);
      state.relayRequests++;
      const fresh = state.phase === "not_started";
      if (fresh) {
        state.phase = "attempt_reserved";
        observe(state, "attempt_reserved");
      } else observe(state, "duplicate_admission_held");
      await txn.put("witness", state);
      return fresh;
    });
    if (!admitted) {
      return Response.json({
        operationId: this.env.LAB_OPERATION_ID,
        status: "attempt_committed",
        id: null,
        mode: "stripe-test",
        livemode: false,
        error: "Reserved; no further provider POST permitted"
      }, { status: 409 });
    }
    const work = this.forwardAndWithhold(key);
    this.ctx.waitUntil(work.then(() => void 0, () => void 0));
    return work;
  }
  async forwardAndWithhold(key) {
    const operationId = this.env.LAB_OPERATION_ID;
    const headers = { authorization: "Bearer " + key, "stripe-version": FIXED_API_VERSION };
    let witness;
    try {
      const get = /* @__PURE__ */ __name(async (route) => {
        const response2 = await fetch("https://api.stripe.com/v1/" + route, {
          headers,
          redirect: "manual",
          signal: AbortSignal.timeout(1e4)
        });
        if (!response2.ok) throw new Error("Stripe preflight " + route + " HTTP " + response2.status);
        return response2.json();
      }, "get");
      const account = await get("account");
      if (account.id !== EXPECTED_ACCOUNT) throw new Error("Wrong Stripe account");
      const balance = await get("balance");
      if (balance.livemode !== false) throw new Error("Wrong Stripe mode");
      if (!dispatchWindowOpen(this.env)) throw new Error("Test dispatch window closed before provider POST");
      await this.change((state) => {
        state.accountVerification = { accountId: EXPECTED_ACCOUNT, livemode: false };
        observe(state, "account_and_test_mode_verified", { accountId: EXPECTED_ACCOUNT });
        if (state.forwardAttempts !== 0) throw new Error("Provider forwarding already reserved");
        state.forwardAttempts = 1;
        state.phase = "provider_post_reserved";
        observe(state, "provider_post_reserved", {
          requestApiVersion: FIXED_API_VERSION,
          idempotencyKey: "pi-crash-hosted-v1-" + operationId
        });
      });
      if (!dispatchWindowOpen(this.env)) throw new Error("Test dispatch window closed before provider POST");
      const response = await fetch("https://api.stripe.com/v1/payment_intents", {
        method: "POST",
        redirect: "manual",
        signal: AbortSignal.timeout(15e3),
        headers: {
          ...headers,
          "content-type": "application/x-www-form-urlencoded",
          "idempotency-key": "pi-crash-hosted-v1-" + operationId
        },
        body: new URLSearchParams({
          amount: "100",
          currency: "gbp",
          payment_method: "pm_card_visa",
          confirm: "true",
          "automatic_payment_methods[enabled]": "true",
          "automatic_payment_methods[allow_redirects]": "never",
          "metadata[lab_operation]": operationId
        })
      });
      const data = await response.json();
      if (!response.ok || data.livemode !== false || data.amount !== 100 || data.amount_received !== 100 || data.currency !== "gbp" || data.status !== "succeeded" || !data.id?.startsWith("pi_") || data.metadata?.lab_operation !== operationId) throw new Error("Stripe payment response unproven");
      witness = {
        operationId,
        id: data.id,
        status: "succeeded",
        mode: "stripe-test",
        livemode: false,
        amount: 100,
        amount_received: 100,
        currency: "gbp",
        metadata: { lab_operation: operationId },
        accountId: EXPECTED_ACCOUNT,
        providerCreated: typeof data.created === "number" ? data.created : null,
        requestId: response.headers.get("request-id"),
        requestApiVersion: FIXED_API_VERSION,
        responseApiVersion: response.headers.get("stripe-version"),
        observedAt: (/* @__PURE__ */ new Date()).toISOString()
      };
      await this.change((state) => {
        state.witness = witness;
        state.phase = "provider_success_withheld";
        observe(state, "provider_success_withheld", {
          paymentIntentId: witness.id,
          requestId: witness.requestId,
          requestApiVersion: FIXED_API_VERSION,
          responseApiVersion: witness.responseApiVersion,
          responseDelayMs: RESPONSE_DELAY_MS
        });
      });
    } catch (error) {
      await this.change((state) => {
        state.phase = state.forwardAttempts === 0 ? "preflight_failed" : "provider_outcome_unknown";
        state.diagnostic = error instanceof Error ? error.message : "Unknown provider error";
        observe(state, state.phase, { diagnostic: state.diagnostic });
      });
      return Response.json({ error: "Provider outcome unproven; no automatic forwarding retry" }, { status: 502 });
    }
    const delay = new Promise((resolve) => setTimeout(resolve, RESPONSE_DELAY_MS));
    this.ctx.waitUntil(delay);
    await delay;
    await this.change((state) => {
      state.phase = "response_delay_completed";
      observe(state, "response_delay_completed", { paymentIntentId: witness.id });
    });
    const responseHeaders = new Headers();
    if (witness.requestId) responseHeaders.set("request-id", witness.requestId);
    if (witness.responseApiVersion) responseHeaders.set("stripe-version", witness.responseApiVersion);
    return Response.json(witness, { headers: responseHeaders });
  }
};
var stripe_response_loss_relay_default = {
  async fetch(request, env) {
    if (!/^lab-[a-z0-9-]{1,70}$/.test(env.LAB_OPERATION_ID ?? "")) return new Response("Disabled", { status: 503 });
    return env.RESPONSE_LOSS_WITNESS.getByName(env.LAB_OPERATION_ID).fetch(request);
  }
};
export {
  ResponseLossWitness,
  stripe_response_loss_relay_default as default
};
//# sourceMappingURL=stripe-response-loss-relay.js.map
