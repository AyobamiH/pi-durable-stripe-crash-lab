var __defProp = Object.defineProperty;
var __name = (target, value) => __defProp(target, "name", { value, configurable: true });

// src/hosted-gateway.ts
import { DurableObject } from "cloudflare:workers";
var PaymentLedger = class extends DurableObject {
  static {
    __name(this, "PaymentLedger");
  }
  async fetch(request) {
    const url = new URL(request.url);
    const state = await this.ctx.storage.get("ledger") ?? { gatewayRequests: 0, stripeCreateRequests: 0, accepted: {} };
    if (request.method === "GET" && url.pathname === "/state") {
      let preflight;
      if (url.searchParams.get("preflight") === "1") {
        preflight = [];
        for (const route of ["account", "balance"]) {
          try {
            const res = await fetch("https://api.stripe.com/v1/" + route, { headers: { authorization: "Bearer " + this.env.STRIPE_TEST_SECRET_KEY }, redirect: "manual", signal: AbortSignal.timeout(1e4) });
            const body = await res.json();
            preflight.push({ route, httpStatus: res.status, accountId: body.id, livemode: body.livemode, errorCode: body.error?.code ?? body.error?.type });
          } catch (error) {
            preflight.push({ route, error: error instanceof Error ? error.message : "Unknown error" });
          }
        }
      }
      return Response.json({ mode: "stripe-test", ...state, preflight, credentialConfigured: /^sk_test_[A-Za-z0-9]{16,}$/.test(this.env.STRIPE_TEST_SECRET_KEY ?? ""), diagnostic: await this.ctx.storage.get("diagnostic") ?? null });
    }
    if (request.method !== "POST" || url.pathname !== "/payment") return new Response("Not found", { status: 404 });
    const payload = await request.json();
    if (payload.operationId !== this.env.LAB_OPERATION_ID || payload.amount !== 100 || payload.currency !== "gbp") {
      return Response.json({ error: "Outside fixed single-operation scope" }, { status: 403 });
    }
    const operationId = this.env.LAB_OPERATION_ID;
    const admission = await this.ctx.storage.transaction(async (txn) => {
      const current = await txn.get("ledger") ?? { gatewayRequests: 0, stripeCreateRequests: 0, accepted: {} };
      current.gatewayRequests++;
      const prior = current.accepted[operationId];
      if (prior) {
        await txn.put("ledger", current);
        return { prior };
      }
      current.accepted[operationId] = { operationId, status: "attempt_committed", id: null, mode: "stripe-test", livemode: false };
      await txn.put("ledger", current);
      return { prior: null };
    });
    if (admission.prior) return Response.json(admission.prior, { status: admission.prior.status === "succeeded" ? 200 : 409 });
    const key = this.env.STRIPE_TEST_SECRET_KEY;
    if (!/^sk_test_[A-Za-z0-9]{16,}$/.test(key ?? "")) return Response.json({ error: "Test credential unavailable" }, { status: 503 });
    const get = /* @__PURE__ */ __name(async (route) => {
      const res = await fetch("https://api.stripe.com/v1/" + route, { headers: { authorization: "Bearer " + key }, redirect: "manual", signal: AbortSignal.timeout(1e4) });
      if (!res.ok) {
        const error = await res.json();
        throw new Error("Stripe preflight " + route + " HTTP " + res.status + " " + (error.error?.code ?? error.error?.type ?? ""));
      }
      return res.json();
    }, "get");
    try {
      const account = await get("account");
      const balance = await get("balance");
      if (account.id !== "acct_1QNKKrGbPfXt7ec5" || balance.livemode !== false) throw new Error("Wrong account or mode");
      await this.ctx.storage.put("accountVerification", { accountId: account.id, livemode: false });
      const current = await this.ctx.storage.get("ledger");
      current.stripeCreateRequests++;
      await this.ctx.storage.put("ledger", current);
      const response = await fetch("https://api.stripe.com/v1/payment_intents", {
        method: "POST",
        redirect: "manual",
        signal: AbortSignal.timeout(15e3),
        headers: { authorization: "Bearer " + key, "content-type": "application/x-www-form-urlencoded", "idempotency-key": "pi-crash-hosted-v1-" + operationId },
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
      if (!response.ok || data.livemode !== false || data.amount !== 100 || data.currency !== "gbp" || data.status !== "succeeded" || !data.id?.startsWith("pi_")) {
        throw new Error("Payment unproven");
      }
      const receipt = { operationId, id: data.id, status: "succeeded", mode: "stripe-test", livemode: false, requestId: response.headers.get("request-id") };
      await this.ctx.storage.transaction(async (txn) => {
        const latest = await txn.get("ledger");
        latest.accepted[operationId] = receipt;
        await txn.put("ledger", latest);
      });
      return Response.json(receipt);
    } catch (error) {
      const latest = await this.ctx.storage.get("ledger");
      await this.ctx.storage.put("diagnostic", { stage: latest.stripeCreateRequests === 0 ? "before_payment_request" : "payment_request_attempted", error: error instanceof Error ? error.message : "Unknown error" });
      return Response.json({ error: "Outcome uncertain or rejected; no automatic retry" }, { status: 502 });
    }
  }
};
var hosted_gateway_default = {
  async fetch(request, env) {
    if (!/^lab-[a-z0-9-]{1,70}$/.test(env.LAB_OPERATION_ID ?? "")) return new Response("Disabled", { status: 503 });
    return env.PAYMENT_LEDGER.getByName(env.LAB_OPERATION_ID).fetch(request);
  }
};
export {
  PaymentLedger,
  hosted_gateway_default as default
};
//# sourceMappingURL=hosted-gateway.js.map
