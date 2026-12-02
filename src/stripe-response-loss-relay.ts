import { DurableObject } from "cloudflare:workers";

const FIXED_API_VERSION = "2026-11-18.endive";
const EXPECTED_ACCOUNT = "acct_1QNKKrGbPfXt7ec5";
const RESPONSE_DELAY_MS = 10_000;

interface Env {
  RESPONSE_LOSS_WITNESS: DurableObjectNamespace<ResponseLossWitness>;
  LAB_OPERATION_ID: string;
  STRIPE_TEST_SECRET_KEY: string;
  STRIPE_API_VERSION: string;
  LAB_EFFECT_EXPIRES_AT: string;
  CF_VERSION_METADATA?: { id: string; tag: string; timestamp: string };
}
type Witness = {
  operationId: string; id: string; status: "succeeded"; mode: "stripe-test";
  livemode: false; amount: 100; amount_received: 100; currency: "gbp";
  metadata: { lab_operation: string }; accountId: string; providerCreated: number | null;
  requestId: string | null; requestApiVersion: string; responseApiVersion: string | null;
  observedAt: string;
};
type Observation = { sequence: number; at: string; event: string; [key: string]: unknown };
type State = {
  operationId: string; phase: string; relayRequests: number; forwardAttempts: number;
  witness: Witness | null; observations: Observation[];
  accountVerification?: { accountId: string; livemode: false };
  diagnostic?: string;
};
function dispatchWindowOpen(env: Env): boolean {
  const expiresAt = Date.parse(env.LAB_EFFECT_EXPIRES_AT ?? "");
  return Number.isFinite(expiresAt) && Date.now() < expiresAt;
}
function emptyState(operationId: string): State {
  return { operationId, phase: "not_started", relayRequests: 0, forwardAttempts: 0, witness: null, observations: [] };
}
function observe(state: State, event: string, details: Record<string, unknown> = {}): void {
  state.observations.push({ sequence: state.observations.length + 1, at: new Date().toISOString(), event, ...details });
}

/**
 * Private, single-operation fault injector. Its witness is evidence for the
 * runner only: the payment gateway must reconcile with Stripe, not this object.
 * A real provider response is withheld deliberately; this is not an outage.
 */
export class ResponseLossWitness extends DurableObject<Env> {
  private readonly instanceId = crypto.randomUUID();

  private async change(update: (state: State) => void): Promise<State> {
    return this.ctx.storage.transaction(async txn => {
      const state = (await txn.get<State>("witness")) ?? emptyState(this.env.LAB_OPERATION_ID);
      update(state);
      await txn.put("witness", state);
      return state;
    });
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/witness") {
      const state = (await this.ctx.storage.get<State>("witness")) ?? emptyState(this.env.LAB_OPERATION_ID);
      return Response.json({ ...state, instanceId: this.instanceId, responseDelayMs: RESPONSE_DELAY_MS,
        requestApiVersion: FIXED_API_VERSION, versionMetadata: this.env.CF_VERSION_METADATA ?? null });
    }
    if (request.method !== "POST" || url.pathname !== "/payment") return new Response("Not found", { status: 404 });
    let payload: { operationId?: string; amount?: number; currency?: string } | null;
    try { payload = await request.json() as typeof payload; } catch { return Response.json({ error: "Invalid JSON" }, { status: 400 }); }
    if (!payload || !/^lab-[a-z0-9-]{1,70}$/.test(this.env.LAB_OPERATION_ID ?? "") ||
      payload.operationId !== this.env.LAB_OPERATION_ID || payload.amount !== 100 || payload.currency !== "gbp") {
      return Response.json({ error: "Outside fixed single-operation scope" }, { status: 403 });
    }
    const key = this.env.STRIPE_TEST_SECRET_KEY;
    if (!/^sk_test_[A-Za-z0-9]{16,}$/.test(key ?? "") || this.env.STRIPE_API_VERSION !== FIXED_API_VERSION) {
      return Response.json({ error: "Pinned test credential/version unavailable" }, { status: 503 });
    }
    if (!dispatchWindowOpen(this.env)) {
      return Response.json({ error: "Test dispatch window closed" }, { status: 503 });
    }
    const admitted = await this.ctx.storage.transaction(async txn => {
      const state = (await txn.get<State>("witness")) ?? emptyState(this.env.LAB_OPERATION_ID);
      state.relayRequests++;
      const fresh = state.phase === "not_started";
      if (fresh) { state.phase = "attempt_reserved"; observe(state, "attempt_reserved"); }
      else observe(state, "duplicate_admission_held");
      await txn.put("witness", state);
      return fresh;
    });
    if (!admitted) {
      // Do not give a duplicate caller the injector's private success witness.
      return Response.json({ operationId: this.env.LAB_OPERATION_ID, status: "attempt_committed",
        id: null, mode: "stripe-test", livemode: false, error: "Reserved; no further provider POST permitted" }, { status: 409 });
    }
    const work = this.forwardAndWithhold(key);
    this.ctx.waitUntil(work.then(() => undefined, () => undefined));
    return work;
  }

  private async forwardAndWithhold(key: string): Promise<Response> {
    const operationId = this.env.LAB_OPERATION_ID;
    const headers = { authorization: "Bearer " + key, "stripe-version": FIXED_API_VERSION };
    let witness: Witness;
    try {
      const get = async (route: string): Promise<Record<string, unknown>> => {
        const response = await fetch("https://api.stripe.com/v1/" + route, {
          headers, redirect: "manual", signal: AbortSignal.timeout(10_000)
        });
        if (!response.ok) throw new Error("Stripe preflight " + route + " HTTP " + response.status);
        return response.json() as Promise<Record<string, unknown>>;
      };
      const account = await get("account");
      if (account.id !== EXPECTED_ACCOUNT) throw new Error("Wrong Stripe account");
      const balance = await get("balance");
      if (balance.livemode !== false) throw new Error("Wrong Stripe mode");
      if (!dispatchWindowOpen(this.env)) throw new Error("Test dispatch window closed before provider POST");
      await this.change(state => {
        state.accountVerification = { accountId: EXPECTED_ACCOUNT, livemode: false };
        observe(state, "account_and_test_mode_verified", { accountId: EXPECTED_ACCOUNT });
        if (state.forwardAttempts !== 0) throw new Error("Provider forwarding already reserved");
        // Counts a reserved dispatch, never proof of a provider-side effect.
        state.forwardAttempts = 1;
        state.phase = "provider_post_reserved";
        observe(state, "provider_post_reserved", { requestApiVersion: FIXED_API_VERSION,
          idempotencyKey: "pi-crash-hosted-v1-" + operationId });
      });
      if (!dispatchWindowOpen(this.env)) throw new Error("Test dispatch window closed before provider POST");
      const response = await fetch("https://api.stripe.com/v1/payment_intents", {
        method: "POST", redirect: "manual", signal: AbortSignal.timeout(15_000),
        headers: { ...headers, "content-type": "application/x-www-form-urlencoded",
          "idempotency-key": "pi-crash-hosted-v1-" + operationId },
        body: new URLSearchParams({ amount: "100", currency: "gbp", payment_method: "pm_card_visa", confirm: "true",
          "automatic_payment_methods[enabled]": "true", "automatic_payment_methods[allow_redirects]": "never",
          "metadata[lab_operation]": operationId })
      });
      const data = await response.json() as { id?: string; status?: string; amount?: number; amount_received?: number;
        currency?: string; livemode?: boolean; metadata?: { lab_operation?: string }; created?: number };
      if (!response.ok || data.livemode !== false || data.amount !== 100 || data.amount_received !== 100 ||
        data.currency !== "gbp" || data.status !== "succeeded" || !data.id?.startsWith("pi_") ||
        data.metadata?.lab_operation !== operationId) throw new Error("Stripe payment response unproven");
      witness = { operationId, id: data.id, status: "succeeded", mode: "stripe-test", livemode: false,
        amount: 100, amount_received: 100, currency: "gbp", metadata: { lab_operation: operationId },
        accountId: EXPECTED_ACCOUNT, providerCreated: typeof data.created === "number" ? data.created : null,
        requestId: response.headers.get("request-id"), requestApiVersion: FIXED_API_VERSION,
        responseApiVersion: response.headers.get("stripe-version"), observedAt: new Date().toISOString() };
      await this.change(state => {
        state.witness = witness;
        state.phase = "provider_success_withheld";
        observe(state, "provider_success_withheld", { paymentIntentId: witness.id, requestId: witness.requestId,
          requestApiVersion: FIXED_API_VERSION, responseApiVersion: witness.responseApiVersion,
          responseDelayMs: RESPONSE_DELAY_MS });
      });
    } catch (error) {
      await this.change(state => {
        state.phase = state.forwardAttempts === 0 ? "preflight_failed" : "provider_outcome_unknown";
        state.diagnostic = error instanceof Error ? error.message : "Unknown provider error";
        observe(state, state.phase, { diagnostic: state.diagnostic });
      });
      return Response.json({ error: "Provider outcome unproven; no automatic forwarding retry" }, { status: 502 });
    }

    // The gateway's 3-second fetch+body deadline expires during this deliberate
    // 10-second hold. No success receipt reaches it before this timer completes.
    const delay = new Promise<void>(resolve => setTimeout(resolve, RESPONSE_DELAY_MS));
    this.ctx.waitUntil(delay);
    await delay;
    await this.change(state => {
      state.phase = "response_delay_completed";
      observe(state, "response_delay_completed", { paymentIntentId: witness.id });
    });
    const responseHeaders = new Headers();
    if (witness.requestId) responseHeaders.set("request-id", witness.requestId);
    if (witness.responseApiVersion) responseHeaders.set("stripe-version", witness.responseApiVersion);
    return Response.json(witness, { headers: responseHeaders });
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    // Configure workers_dev:false and expose this worker only by service binding.
    if (!/^lab-[a-z0-9-]{1,70}$/.test(env.LAB_OPERATION_ID ?? "")) return new Response("Disabled", { status: 503 });
    return env.RESPONSE_LOSS_WITNESS.getByName(env.LAB_OPERATION_ID).fetch(request);
  }
};
