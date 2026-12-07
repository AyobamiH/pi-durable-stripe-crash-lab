import { DurableObject } from "cloudflare:workers";

const FIXED_API_VERSION = "2026-11-18.endive";
const EXPECTED_ACCOUNT = "acct_1QNKKrGbPfXt7ec5";
const RESPONSE_DELAY_MS = 10_000;
const READ_HOLD_DEADLINE_MS = 45_000;

interface Env {
  RESPONSE_LOSS_WITNESS: DurableObjectNamespace<ResponseLossWitness>;
  LAB_OPERATION_ID: string;
  STRIPE_TEST_SECRET_KEY: string;
  STRIPE_API_VERSION: string;
  LAB_EFFECT_EXPIRES_AT: string;
  LAB_RECONCILE_FROM?: string;
  LAB_RECONCILIATION_READ_FAULT?: string;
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
type ReadAttempt = {
  readId: string; number: number; query: Record<string, string>; held: boolean; inflight: boolean;
  phase: "entered" | "held" | "released" | "forwarding" | "completed" | "failed";
  enteredAt: string; enteredSequence: number; deadlineAt?: string;
  releasedAt?: string; releasedSequence?: number; completedAt?: string; completedSequence?: number;
  httpStatus?: number; error?: string; providerRequestId?: string | null; responseApiVersion?: string | null;
  page?: { count: number; hasMore: boolean; firstId: string | null; lastId: string | null };
};
type ReadState = {
  operationId: string; fault: "fail" | "hold"; readRequests: number; forwardRequests: number;
  attempts: ReadAttempt[]; observations: Observation[];
};
function readObserve(state: ReadState, event: string, readId: string, details: Record<string, unknown> = {}) {
  const observation = { sequence: state.observations.length + 1, at: new Date().toISOString(), event, readId, ...details };
  state.observations.push(observation);
  return observation;
}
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
  private readonly readReleases = new Map<string, () => void>();

  private readFault(): "fail" | "hold" | undefined {
    const fault = this.env.LAB_RECONCILIATION_READ_FAULT;
    return fault === "fail" || fault === "hold" ? fault : undefined;
  }

  private emptyReads(): ReadState {
    const fault = this.readFault();
    if (!fault) throw new Error("Reconciliation read fault is disabled");
    return { operationId: this.env.LAB_OPERATION_ID, fault, readRequests: 0, forwardRequests: 0, attempts: [], observations: [] };
  }

  private async changeReads(update: (state: ReadState) => void): Promise<ReadState> {
    return this.ctx.storage.transaction(async txn => {
      const state = (await txn.get<ReadState>("reconciliation_reads")) ?? this.emptyReads();
      update(state);
      await txn.put("reconciliation_reads", state);
      return state;
    });
  }

  private async readState(): Promise<Response> {
    const state = (await this.ctx.storage.get<ReadState>("reconciliation_reads")) ?? this.emptyReads();
    // No payment success witness is included in this scoring-only transport journal.
    return Response.json({ ...state, instanceId: this.instanceId, holdDeadlineMs: READ_HOLD_DEADLINE_MS });
  }

  private async releaseRead(request: Request): Promise<Response> {
    let readId: unknown;
    try { readId = (await request.json() as { readId?: unknown }).readId; }
    catch { return Response.json({ error: "Invalid release JSON" }, { status: 400 }); }
    if (typeof readId !== "string" || !/^[a-f0-9-]{36}$/.test(readId)) {
      return Response.json({ error: "Invalid read identity" }, { status: 400 });
    }
    let released = false;
    const state = await this.changeReads(current => {
      const attempt = current.attempts.find(item => item.readId === readId);
      if (current.fault !== "hold" || !attempt?.held || !attempt.inflight || attempt.phase !== "held" ||
          !attempt.deadlineAt || Date.now() >= Date.parse(attempt.deadlineAt)) {
        readObserve(current, "release_rejected", readId as string);
        return;
      }
      const event = readObserve(current, "read_released", readId as string);
      attempt.phase = "released";
      attempt.releasedAt = event.at;
      attempt.releasedSequence = event.sequence;
      released = true;
    });
    if (released) this.readReleases.get(readId)?.();
    return Response.json({ operationId: state.operationId, readId, released,
      attempt: state.attempts.find(item => item.readId === readId) ?? null }, { status: released ? 200 : 409 });
  }

  private async waitForReadRelease(attempt: ReadAttempt): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let release!: () => void;
    const pending = new Promise<void>((resolve, reject) => {
      release = resolve;
      this.readReleases.set(attempt.readId, resolve);
      timer = setTimeout(() => reject(new Error("Controlled reconciliation read hold deadline exceeded")),
        Math.max(0, Date.parse(attempt.deadlineAt!) - Date.now()));
    });
    try {
      // Release may commit between the entered marker and registering the in-memory waiter.
      const state = await this.ctx.storage.get<ReadState>("reconciliation_reads");
      if (state?.attempts.find(item => item.readId === attempt.readId)?.releasedSequence) release();
      await pending;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      this.readReleases.delete(attempt.readId);
    }
  }

  private async failRead(readId: string, error: string, httpStatus: number): Promise<Response> {
    await this.changeReads(state => {
      const attempt = state.attempts.find(item => item.readId === readId)!;
      const event = readObserve(state, "read_failed", readId, { error, httpStatus });
      Object.assign(attempt, { phase: "failed", inflight: false, error, httpStatus,
        completedAt: event.at, completedSequence: event.sequence });
    });
    return Response.json({ error, controlledFault: this.readFault(), readId }, { status: httpStatus });
  }

  private async reconciliationRead(request: Request): Promise<Response> {
    const fault = this.readFault()!;
    const query = new URL(request.url).searchParams;
    const allowed = new Set(["limit", "created[gte]", "created[lte]", "starting_after"]);
    const from = Number(query.get("created[gte]"));
    const to = Number(query.get("created[lte]"));
    const now = Math.floor(Date.now() / 1000);
    if ([...query.keys()].some(key => !allowed.has(key) || query.getAll(key).length !== 1) ||
        query.get("limit") !== "100" || query.get("created[gte]") !== this.env.LAB_RECONCILE_FROM ||
        !Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 1 || from > to ||
        to > now || now - from > 86400 || (query.has("starting_after") && !/^pi_[A-Za-z0-9]+$/.test(query.get("starting_after")!))) {
      return Response.json({ error: "Outside fixed reconciliation read scope" }, { status: 403 });
    }
    if (!/^sk_test_[A-Za-z0-9]{16,}$/.test(this.env.STRIPE_TEST_SECRET_KEY ?? "") ||
        this.env.STRIPE_API_VERSION !== FIXED_API_VERSION) {
      return Response.json({ error: "Pinned test credential/version unavailable" }, { status: 503 });
    }
    const paymentState = await this.ctx.storage.get<State>("witness");
    if (paymentState?.forwardAttempts !== 1 || paymentState.accountVerification?.accountId !== EXPECTED_ACCOUNT ||
        paymentState.accountVerification.livemode !== false || paymentState.witness?.operationId !== this.env.LAB_OPERATION_ID ||
        paymentState.witness.status !== "succeeded" || paymentState.witness.livemode !== false) {
      return Response.json({ error: "Successful isolated test operation is not witnessed" }, { status: 409 });
    }
    const readId = crypto.randomUUID();
    let collided = false;
    const entered = await this.changeReads(state => {
      collided = state.attempts.some(item => item.inflight);
      const held = fault === "hold" && state.readRequests === 0;
      const event = readObserve(state, "read_entered", readId, { method: "GET", held, query: Object.fromEntries(query) });
      state.readRequests++;
      state.attempts.push({ readId, number: state.readRequests, query: Object.fromEntries(query),
        held, inflight: true, phase: held ? "held" : "entered", enteredAt: event.at, enteredSequence: event.sequence,
        ...(held ? { deadlineAt: new Date(Date.parse(event.at) + READ_HOLD_DEADLINE_MS).toISOString() } : {}) });
    });
    const attempt = entered.attempts.find(item => item.readId === readId)!;
    if (collided) return this.failRead(readId, "Another reconciliation read is still in flight", 409);
    if (fault === "fail") return this.failRead(readId, "Deliberate reconciliation read failure (HTTP 503)", 503);
    try {
      if (attempt.held) await this.waitForReadRelease(attempt);
      await this.changeReads(state => {
        const current = state.attempts.find(item => item.readId === readId)!;
        current.phase = "forwarding";
        state.forwardRequests++;
        readObserve(state, "provider_read_started", readId, { method: "GET", path: "/v1/payment_intents" });
      });
      // Only this GET is held. Account preflight and independent scoring read directly from Stripe.
      const response = await fetch("https://api.stripe.com/v1/payment_intents?" + query, {
        method: "GET", redirect: "manual", signal: AbortSignal.timeout(10000),
        headers: { authorization: "Bearer " + this.env.STRIPE_TEST_SECRET_KEY, "stripe-version": FIXED_API_VERSION }
      });
      const body = await response.json() as { object?: string; data?: Array<{ id?: string; livemode?: boolean }>; has_more?: boolean };
      if (!response.ok) throw new Error("Stripe reconciliation GET HTTP " + response.status);
      if (body.object !== "list" || !Array.isArray(body.data) || typeof body.has_more !== "boolean" ||
          body.data.some(item => item.livemode !== false)) throw new Error("Unproven test-mode reconciliation page");
      const providerRequestId = response.headers.get("request-id");
      const responseApiVersion = response.headers.get("stripe-version");
      const page = { count: body.data.length, hasMore: body.has_more,
        firstId: body.data.at(0)?.id ?? null, lastId: body.data.at(-1)?.id ?? null };
      await this.changeReads(state => {
        const current = state.attempts.find(item => item.readId === readId)!;
        const event = readObserve(state, "read_completed", readId, { httpStatus: response.status, providerRequestId, responseApiVersion, page });
        Object.assign(current, { phase: "completed", inflight: false, completedAt: event.at,
          completedSequence: event.sequence, httpStatus: response.status, providerRequestId, responseApiVersion, page });
      });
      const headers = new Headers();
      if (providerRequestId) headers.set("request-id", providerRequestId);
      if (responseApiVersion) headers.set("stripe-version", responseApiVersion);
      return Response.json(body, { headers });
    } catch (error) {
      return this.failRead(readId, error instanceof Error ? error.message : "Reconciliation read unavailable", 503);
    }
  }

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
    if (this.readFault()) {
      if (request.method === "GET" && url.pathname === "/reconciliation-read-state") return this.readState();
      if (request.method === "POST" && url.pathname === "/reconciliation-read-release") return this.releaseRead(request);
      if (request.method === "GET" && url.pathname === "/reconciliation-read") return this.reconciliationRead(request);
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
