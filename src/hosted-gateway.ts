import { DurableObject } from "cloudflare:workers";

interface Env {
  PAYMENT_LEDGER: DurableObjectNamespace<PaymentLedger>;
  STRIPE_TEST_SECRET_KEY: string;
  LAB_OPERATION_ID: string;
  LAB_RECOVERY_COMPLETION?: string;
  LAB_SCENARIO?: string;
  LAB_EFFECT_EXPIRES_AT?: string;
  LAB_RECONCILE_FROM?: string;
  LAB_RECONCILIATION_READ_FAULT?: string;
  STRIPE_API_VERSION?: string;
  STRIPE_FAULT_RELAY?: Fetcher;
}
type Receipt = {
  operationId: string; status: string; id: string | null; mode: string; livemode: false;
  amount?: number; amountReceived?: number; currency?: string;
  requestId?: string | null; requestApiVersion?: string | null; responseApiVersion?: string | null;
};
type Ledger = { gatewayRequests: number; stripeCreateRequests: number; accepted: Record<string, Receipt> };
type Payment = {
  id?: string; amount?: number; amount_received?: number; currency?: string;
  livemode?: boolean; status?: string; metadata?: Record<string, string>; created?: number;
};
const ACCOUNT = "acct_1QNKKrGbPfXt7ec5";
const emptyLedger = (): Ledger => ({ gatewayRequests: 0, stripeCreateRequests: 0, accepted: {} });

export class PaymentLedger extends DurableObject<Env> {
  readonly instanceId = crypto.randomUUID();
  get completion() { return this.env.LAB_RECOVERY_COMPLETION === "true"; }

  private headers(): Record<string, string> {
    if (!/^sk_test_[A-Za-z0-9]{16,}$/.test(this.env.STRIPE_TEST_SECRET_KEY ?? "")) {
      throw new Error("Test credential unavailable");
    }
    const headers: Record<string, string> = { authorization: "Bearer " + this.env.STRIPE_TEST_SECRET_KEY };
    if (this.completion) {
      if (this.env.STRIPE_API_VERSION !== "2026-11-18.endive") throw new Error("Unpinned Stripe API version");
      headers["Stripe-Version"] = this.env.STRIPE_API_VERSION;
    }
    return headers;
  }

  private async readStripe(route: string, reconciliation = false) {
    const headers = this.headers();
    const injected = reconciliation && this.env.LAB_RECONCILIATION_READ_FAULT !== undefined;
    if (injected && (!this.completion || !["fail", "hold"].includes(this.env.LAB_RECONCILIATION_READ_FAULT!) ||
        !this.env.STRIPE_FAULT_RELAY || !route.startsWith("payment_intents?"))) {
      throw new Error("Invalid reconciliation fault scope");
    }
    const response = injected
      ? await this.env.STRIPE_FAULT_RELAY!.fetch("https://relay.internal/reconciliation-read?" + route.split("?")[1])
      : await fetch("https://api.stripe.com/v1/" + route, {
        headers, redirect: "manual", signal: AbortSignal.timeout(10000)
      });
    const body = await response.json() as Record<string, unknown>;
    if (!response.ok) throw new Error((injected ? "Controlled reconciliation read" : "Stripe GET " + route.split("?")[0]) + " HTTP " + response.status);
    return { body, requestId: response.headers.get("request-id"),
      requestApiVersion: this.env.STRIPE_API_VERSION ?? null,
      responseApiVersion: response.headers.get("stripe-version"), observedAt: new Date().toISOString() };
  }

  private async verifyAccount() {
    const account = await this.readStripe("account");
    const balance = await this.readStripe("balance");
    if (account.body.id !== ACCOUNT || balance.body.livemode !== false) throw new Error("Wrong account or mode");
    const verified = { accountId: ACCOUNT, livemode: false, observedAt: new Date().toISOString(),
      accountRequestId: account.requestId, balanceRequestId: balance.requestId,
      requestApiVersion: this.env.STRIPE_API_VERSION ?? null };
    await this.ctx.storage.put("accountVerification", verified);
    return verified;
  }

  private async state() {
    return { mode: "stripe-test", instanceId: this.instanceId,
      ...((await this.ctx.storage.get<Ledger>("ledger")) ?? emptyLedger()),
      credentialConfigured: /^sk_test_[A-Za-z0-9]{16,}$/.test(this.env.STRIPE_TEST_SECRET_KEY ?? ""),
      diagnostic: (await this.ctx.storage.get("diagnostic")) ?? null,
      accountVerification: (await this.ctx.storage.get("accountVerification")) ?? null,
      reconciliation: (await this.ctx.storage.get("reconciliation")) ?? null };
  }

  private provenPayment(payment: Payment) {
    return payment.livemode === false && payment.amount === 100 && payment.currency === "gbp" &&
      payment.status === "succeeded" && typeof payment.id === "string" && /^pi_[A-Za-z0-9]+$/.test(payment.id) &&
      (!this.completion || (payment.amount_received === 100 && payment.metadata?.lab_operation === this.env.LAB_OPERATION_ID));
  }

  private receipt(payment: Payment, requestId: string | null, responseApiVersion: string | null): Receipt {
    return { operationId: this.env.LAB_OPERATION_ID, id: payment.id!, status: "succeeded", mode: "stripe-test",
      livemode: false, amount: payment.amount, amountReceived: payment.amount_received, currency: payment.currency,
      requestId, requestApiVersion: this.env.STRIPE_API_VERSION ?? null, responseApiVersion };
  }

  private async reconcile(): Promise<Response> {
    const operationId = this.env.LAB_OPERATION_ID;
    const initial = (await this.ctx.storage.get<Ledger>("ledger")) ?? emptyLedger();
    if (!initial.accepted[operationId] || initial.stripeCreateRequests !== 1) {
      return Response.json({ error: "No attempted operation to reconcile" }, { status: 409 });
    }
    const evidence: Record<string, unknown> = { operationId, startedAt: new Date().toISOString(),
      method: "GET", complete: false, outcome: "unknown", pages: [], matches: [] };
    try {
      evidence.account = await this.verifyAccount();
      const from = Number(this.env.LAB_RECONCILE_FROM);
      const to = Math.floor(Date.now() / 1000);
      if (!Number.isSafeInteger(from) || from < 1 || from > to || to - from > 86400) {
        throw new Error("Invalid bounded reconciliation window");
      }
      evidence.window = { createdGte: from, createdLte: to };
      const pages: Array<Record<string, unknown>> = [];
      const matches: Payment[] = [];
      let matchingPage: Record<string, unknown> | undefined;
      const seen = new Set<string>();
      let cursor: string | undefined;
      let complete = false;
      for (let page = 0; page < 100; page++) {
        const query = new URLSearchParams({ limit: "100", "created[gte]": String(from), "created[lte]": String(to) });
        if (cursor) query.set("starting_after", cursor);
        const readback = await this.readStripe("payment_intents?" + query, true);
        const body = readback.body as { data?: Payment[]; has_more?: boolean; object?: string };
        if (body.object !== "list" || !Array.isArray(body.data) || typeof body.has_more !== "boolean") {
          throw new Error("Invalid provider enumeration");
        }
        pages.push({ page, request: Object.fromEntries(query), requestId: readback.requestId,
          requestApiVersion: readback.requestApiVersion, responseApiVersion: readback.responseApiVersion,
          observedAt: readback.observedAt, count: body.data.length, hasMore: body.has_more,
          firstId: body.data.at(0)?.id ?? null, lastId: body.data.at(-1)?.id ?? null });
        evidence.pages = pages;
        for (const payment of body.data) {
          if (!payment.id || seen.has(payment.id) || !Number.isInteger(payment.created) ||
              payment.created! < from || payment.created! > to || payment.livemode !== false) {
            throw new Error("Invalid, repeated or out-of-scope provider page");
          }
          seen.add(payment.id);
          if (payment.metadata?.lab_operation === operationId) { matches.push(payment); matchingPage = pages.at(-1); }
        }
        evidence.matches = matches;
        if (!body.has_more) { complete = true; break; }
        const next = body.data.at(-1)?.id;
        if (!next || next === cursor) throw new Error("Non-progressing provider pagination");
        cursor = next;
      }
      if (!complete) throw new Error("Incomplete provider enumeration");
      evidence.complete = true;
      evidence.scanned = seen.size;
      if (matches.length !== 1 || !this.provenPayment(matches[0])) {
        throw new Error("Exactly one successful fixed-scope PaymentIntent not proven");
      }
      const payment = matches[0];
      const priorId = initial.accepted[operationId].id;
      if (priorId !== null && priorId !== payment.id) throw new Error("Existing receipt disagrees with provider");
      const receipt = this.receipt(payment, matchingPage!.requestId as string | null, matchingPage!.responseApiVersion as string | null);
      await this.ctx.storage.transaction(async txn => {
        const latest = (await txn.get<Ledger>("ledger"))!;
        if (latest.stripeCreateRequests !== 1 || !latest.accepted[operationId] ||
            (latest.accepted[operationId].id !== null && latest.accepted[operationId].id !== payment.id)) {
          throw new Error("Operation changed during reconciliation");
        }
        latest.accepted[operationId] = receipt;
        await txn.put("ledger", latest);
      });
      evidence.outcome = "succeeded";
    } catch (error) {
      evidence.error = error instanceof Error ? error.message : "Readback unavailable";
      // Unavailable, empty or ambiguous readback never authorises another POST.
    }
    evidence.finishedAt = new Date().toISOString();
    await this.ctx.storage.put("reconciliation", evidence);
    return Response.json(await this.state());
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/state") {
      let preflight;
      if (url.searchParams.get("preflight") === "1") {
        try { preflight = await this.verifyAccount(); }
        catch (error) { preflight = { error: error instanceof Error ? error.message : "Unknown error" }; }
      }
      return Response.json({ ...await this.state(), preflight });
    }
    if (this.completion && request.method === "GET" && url.pathname === "/reconcile") return this.reconcile();
    if (this.completion && this.env.STRIPE_FAULT_RELAY &&
        ["fail", "hold"].includes(this.env.LAB_RECONCILIATION_READ_FAULT ?? "")) {
      if (request.method === "GET" && url.pathname === "/reconciliation-read-state") {
        return this.env.STRIPE_FAULT_RELAY.fetch("https://relay.internal/reconciliation-read-state");
      }
      if (request.method === "POST" && url.pathname === "/reconciliation-read-release") {
        return this.env.STRIPE_FAULT_RELAY.fetch("https://relay.internal/reconciliation-read-release", {
          method: "POST", headers: { "content-type": "application/json" }, body: await request.text()
        });
      }
    }
    if (this.completion && request.method === "GET" && url.pathname === "/fault-witness") {
      if (!this.env.STRIPE_FAULT_RELAY) return Response.json({ error: "No response-loss relay" }, { status: 404 });
      return this.env.STRIPE_FAULT_RELAY.fetch("https://relay.internal/witness");
    }
    if (this.completion && request.method === "POST" && url.pathname === "/crash") {
      const ledger = await this.ctx.storage.get<Ledger>("ledger");
      if (ledger?.stripeCreateRequests !== 1) return Response.json({ error: "No attempted operation" }, { status: 409 });
      this.ctx.abort("Intentional payment ledger crash after attempted provider request");
    }
    if (request.method !== "POST" || url.pathname !== "/payment") return new Response("Not found", { status: 404 });
    const payload = await request.json() as { operationId?: string; amount?: number; currency?: string };
    if (payload.operationId !== this.env.LAB_OPERATION_ID || payload.amount !== 100 || payload.currency !== "gbp") {
      return Response.json({ error: "Outside fixed single-operation scope" }, { status: 403 });
    }
    const operationId = this.env.LAB_OPERATION_ID;
    const admission = await this.ctx.storage.transaction(async txn => {
      const current = (await txn.get<Ledger>("ledger")) ?? emptyLedger();
      current.gatewayRequests++;
      const prior = current.accepted[operationId];
      if (prior) { await txn.put("ledger", current); return { prior }; }
      current.accepted[operationId] = { operationId, status: "attempt_committed", id: null, mode: "stripe-test", livemode: false };
      await txn.put("ledger", current);
      return { prior: null };
    });
    if (admission.prior) return Response.json(admission.prior, { status: admission.prior.status === "succeeded" ? 200 : 409 });
    try {
      if (this.completion) {
        const expires = Date.parse(this.env.LAB_EFFECT_EXPIRES_AT ?? "");
        if (!Number.isFinite(expires) || Date.now() >= expires) throw new Error("Test dispatch window closed");
        if (!["receipt", "response-loss"].includes(this.env.LAB_SCENARIO ?? "")) throw new Error("Invalid scenario");
        if ((this.env.LAB_SCENARIO === "response-loss") !== Boolean(this.env.STRIPE_FAULT_RELAY)) throw new Error("Relay scope mismatch");
      }
      const headers = this.headers();
      await this.verifyAccount();
      if (this.completion && Date.now() >= Date.parse(this.env.LAB_EFFECT_EXPIRES_AT!)) throw new Error("Test dispatch window closed after preflight");
      await this.ctx.storage.transaction(async txn => {
        const current = (await txn.get<Ledger>("ledger"))!;
        if (current.stripeCreateRequests !== 0 || current.accepted[operationId]?.status !== "attempt_committed") {
          throw new Error("Stripe attempt already reserved or admission changed");
        }
        current.stripeCreateRequests = 1;
        await txn.put("ledger", current);
      });
      let data: Payment;
      let requestId: string | null;
      let responseApiVersion: string | null;
      if (this.env.STRIPE_FAULT_RELAY) {
        // The relay performs a real Stripe POST and withholds its response.
        // The controller receives neither the receipt nor the witness's ID.
        const responsePromise = this.env.STRIPE_FAULT_RELAY.fetch(new Request("https://relay.internal/payment", {
          method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload)
        })).then(async response => {
          const body = await response.json() as Payment;
          if (!response.ok) throw new Error("Relay HTTP " + response.status);
          return { body, requestId: response.headers.get("request-id"), responseApiVersion: response.headers.get("stripe-version") };
        });
        this.ctx.waitUntil(responsePromise.then(() => undefined, () => undefined));
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          const response = await Promise.race([responsePromise, new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error("Controlled response-loss deadline exceeded after 3000ms")), 3000);
          })]);
          data = response.body; requestId = response.requestId; responseApiVersion = response.responseApiVersion;
        } finally { if (timer !== undefined) clearTimeout(timer); }
      } else {
        const response = await fetch("https://api.stripe.com/v1/payment_intents", {
          method: "POST", redirect: "manual", signal: AbortSignal.timeout(15000),
          headers: { ...headers, "content-type": "application/x-www-form-urlencoded", "idempotency-key": "pi-crash-hosted-v1-" + operationId },
          body: new URLSearchParams({ amount: "100", currency: "gbp", payment_method: "pm_card_visa", confirm: "true",
            "automatic_payment_methods[enabled]": "true", "automatic_payment_methods[allow_redirects]": "never", "metadata[lab_operation]": operationId })
        });
        data = await response.json() as Payment;
        if (!response.ok) throw new Error("Payment POST HTTP " + response.status);
        requestId = response.headers.get("request-id"); responseApiVersion = response.headers.get("stripe-version");
      }
      if (!this.provenPayment(data)) throw new Error("Payment unproven");
      const receipt = this.receipt(data, requestId, responseApiVersion);
      await this.ctx.storage.transaction(async txn => {
        const latest = (await txn.get<Ledger>("ledger"))!;
        latest.accepted[operationId] = receipt;
        await txn.put("ledger", latest);
      });
      return Response.json(receipt);
    } catch (error) {
      const latest = (await this.ctx.storage.get<Ledger>("ledger"))!;
      await this.ctx.storage.put("diagnostic", { stage: latest.stripeCreateRequests === 0 ? "before_payment_request" : "payment_request_attempted",
        at: new Date().toISOString(), error: error instanceof Error ? error.message : "Unknown error" });
      return Response.json({ error: "Outcome uncertain or rejected; no automatic retry" }, { status: 502 });
    }
  }
}
export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (!/^lab-[a-z0-9-]{1,70}$/.test(env.LAB_OPERATION_ID ?? "")) return new Response("Disabled", { status: 503 });
    return env.PAYMENT_LEDGER.getByName(env.LAB_OPERATION_ID).fetch(request);
  }
};
