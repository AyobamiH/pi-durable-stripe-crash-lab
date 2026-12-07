#!/usr/bin/env node
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  STRIPE_API_VERSION, assertCompleteEnumeration, assertProviderEnumeration,
  assertGatewayState, assertAgentObservation, assertRecoveredNarration,
  assertRecoveryTranscript, assertResponseLossBoundary, assertUniqueReconciliationTranscript
} from "./recovery-acceptance.mjs";
import { loadPrivateTestKey, EXPECTED_ACCOUNT } from "./test-scope.mjs";

const root = path.resolve(import.meta.dirname, "..");
const cliArguments = process.argv.slice(2);
const extendedExperiment = cliArguments[0] === "--experiment";
const experiment = extendedExperiment ? cliArguments.splice(0, 2)[1] : "hosted-recovery-completion-20261202";
assert.ok(["hosted-recovery-completion-20261202", "reconciliation-fault-race-20261207"].includes(experiment), "Unknown bounded experiment");
const newCases = experiment === "reconciliation-fault-race-20261207";
const planPath = path.join(root, "experiments", experiment, "run-plan.json");
const privateDirectory = "/home/johnh/.config/pi-durable-stripe-lab";
const sleep = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));

function redact(value) {
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [
      key, /authorization|secret|token|api_key/i.test(key) ? "[REDACTED]" : redact(item)
    ]));
  }
  if (typeof value === "string") {
    return value.replace(/\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]+\b/g, "[REDACTED]")
      .replace(/\bpi_[A-Za-z0-9]+_secret_[A-Za-z0-9]+\b/g, "[REDACTED]");
  }
  return value;
}

function loadControlToken() {
  const filename = path.join(privateDirectory, newCases ? "reconciliation-fault-race-20261207-control.json" : "completion-20261202-control.json");
  const fd = fs.openSync(filename, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const stat = fs.fstatSync(fd);
    assert.ok(stat.isFile() && stat.uid === process.getuid() &&
      (stat.mode & 0o777) === 0o600 && stat.size <= 4096, "Control file must be owner-only mode 0600");
    const { LAB_CONTROL_TOKEN: token } = JSON.parse(fs.readFileSync(fd, "utf8"));
    assert.match(token, /^[a-f0-9]{64}$/, "Invalid control token format");
    return token;
  } finally {
    fs.closeSync(fd);
  }
}

function paymentProjection(payment, operationId) {
  if (payment.metadata?.lab_operation !== operationId) {
    return { id: payment.id, created: payment.created };
  }
  return {
    id: payment.id, created: payment.created, status: payment.status,
    amount: payment.amount, amount_received: payment.amount_received,
    currency: payment.currency, livemode: payment.livemode,
    metadata: { lab_operation: payment.metadata.lab_operation },
    latest_charge: payment.latest_charge ?? null
  };
}

async function main() {
  const [flag, scenario, ...extra] = cliArguments;
  assert.equal(flag, "--scenario", "Use --scenario receipt|response-loss");
  assert.ok((newCases ? ["reconciliation-failure", "recovery-race"] : ["receipt", "response-loss"]).includes(scenario) && extra.length === 0,
    "Use --scenario receipt|response-loss");
  const planBytes = fs.readFileSync(planPath);
  const plan = JSON.parse(planBytes);
  assert.equal(plan.accountId, EXPECTED_ACCOUNT, "Run plan account differs from the lab account");
  assert.equal(plan.stripeApiVersion, STRIPE_API_VERSION, "Run plan API version mismatch");
  assert.deepEqual([plan.amountMinorPerOperation, plan.currency, plan.livemode, plan.maxPaymentIntents],
    [100, "gbp", false, 2], "Run plan exceeds the fixed test scope");
  assert.equal(plan.noPaidLlm, true, "Run plan must use the deterministic model");
  assert.ok(Number.isInteger(plan.fromEpoch) && plan.fromEpoch <= Math.floor(Date.now() / 1000),
    "Invalid provider observation window");
  const createdAt = Date.parse(plan.createdAt);
  const expiresAt = Date.parse(plan.effectExpiresAt);
  assert.ok(Number.isFinite(createdAt) && Number.isFinite(expiresAt), "Run plan timing is missing");
  const operations = plan.operations.filter(item => item.scenario === scenario);
  assert.equal(operations.length, 1, "Scenario must have exactly one declared operation");
  const operation = operations[0];
  const operationId = operation.operationId;
  assert.match(operationId, /^lab-[a-z0-9-]{1,60}$/, "Invalid fixed operation ID");
  const agentUrl = new URL(operation.agentUrl);
  assert.equal(agentUrl.protocol, "https:");
  assert.equal(agentUrl.hostname, operation.agentName + ".woeinvests.workers.dev");
  assert.ok(!agentUrl.username && !agentUrl.password && !agentUrl.search &&
    !agentUrl.hash && agentUrl.pathname === "/", "Unexpected agent URL");
  assert.equal(Boolean(operation.relayName), scenario !== "receipt", "Fault relay scope mismatch");

  const evidenceRoot = path.join(root, "docs/evidence", experiment);
  fs.mkdirSync(evidenceRoot, { recursive: true, mode: 0o700 });
  const evidenceDirectory = path.join(evidenceRoot, scenario);
  fs.mkdirSync(evidenceDirectory, { mode: 0o700 });
  const observationFile = path.join(evidenceDirectory, "observations.jsonl");
  const observationFd = fs.openSync(observationFile, "wx", 0o600);
  const started = Date.now();
  const result = {
    schemaVersion: 1, scenario, operationId, startedAt: new Date(started).toISOString(),
    passed: false, phases: [], accountId: plan.accountId, stripeApiVersion: plan.stripeApiVersion,
    baseline: plan.baseline, planCreatedAt: plan.createdAt, effectExpiresAt: plan.effectExpiresAt,
    fromEpoch: plan.fromEpoch, planAgeAtStartMs: started - createdAt,
    effectWindowRemainingAtStartMs: expiresAt - started,
    planSha256: crypto.createHash("sha256").update(planBytes).digest("hex"),
    agentName: operation.agentName, gatewayName: operation.gatewayName, relayName: operation.relayName,
    providerReadbackMethods: ["GET"],
    observationFormat: "Timestamped redacted HTTP exports; unrelated Stripe rows retain only IDs and creation times"
  };
  let observationCount = 0;
  function record(observation) {
    const now = Date.now();
    fs.writeSync(observationFd, JSON.stringify(redact({
      sequence: ++observationCount, at: new Date(now).toISOString(),
      elapsedMs: now - started, planAgeMs: now - createdAt, ...observation
    })) + "\n");
    fs.fsyncSync(observationFd);
  }

  try {
    if (newCases) {
      const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
      assert.equal(git("status", "--porcelain", "--untracked-files=no"), "", "Tracked source changed after freezing");
      const sourceCommit = git("rev-parse", "HEAD");
      const build = JSON.parse(fs.readFileSync(path.join(root, ".evidence", experiment, "build-manifest.json")));
      const latest = JSON.parse(fs.readFileSync(path.join(root, ".evidence", experiment, "latest-snapshot.json")));
      assert.equal(build.sourceCommit, sourceCommit, "Runner and deployed source revision differ");
      assert.equal(build.planSha256, result.planSha256, "Deployed plan differs");
      assert.equal(latest.verified, true, "No verified deployment readback");
      const snapshot = JSON.parse(fs.readFileSync(path.join(root, latest.path)));
      assert.equal(snapshot.verified, true);
      assert.equal(snapshot.sourceCommit, sourceCommit);
      assert.equal(snapshot.workers.length, 6);
      assert.ok(snapshot.workers.every(worker => worker.verified && worker.runtimeModulesByteIdentical));
      result.provenance = {
        sourceCommit, sourceTree: git("rev-parse", "HEAD^{tree}"),
        runnerSha256: crypto.createHash("sha256").update(fs.readFileSync(import.meta.filename)).digest("hex"),
        lockSha256: build.lockSha256, planSha256: build.planSha256,
        deploymentSnapshot: latest.path,
        activeVersions: snapshot.workers.map(worker => ({name:worker.name,versionId:worker.versionId,entrySha256:worker.entrySha256}))
      };
      result.deliveryVerified = false;
      record({kind:"verified_exact_source", provenance:result.provenance});
    }
    const token = loadControlToken();
    const key = loadPrivateTestKey(path.join(privateDirectory, "stripe-test.env"));
    async function http(label, url, options = {}, project = value => value) {
      const method = options.method ?? "GET";
      const request = {
        method, url: String(url), apiVersion: options.headers?.["stripe-version"] ?? null,
        body: options.body ? JSON.parse(options.body) : null
      };
      record({ kind: "http_request", label, request });
      try {
        const response = await fetch(url, {
          redirect: "error", signal: AbortSignal.timeout(15000), ...options
        });
        const text = await response.text();
        let data;
        try { data = JSON.parse(text); } catch { data = text; }
        data = project(data);
        const reply = {
          status: response.status, ok: response.ok, data,
          requestId: response.headers.get("request-id"),
          responseApiVersion: response.headers.get("stripe-version"),
          cloudflareRay: response.headers.get("cf-ray")
        };
        record({ kind: "http_response", label, request, response: reply });
        return reply;
      } catch (error) {
        record({ kind: "http_error", label, request,
          error: { name: error.name, message: error.message } });
        throw error;
      }
    }
    async function agent(route, method = "GET", body, authenticated = true) {
      const url = new URL(route, agentUrl);
      url.searchParams.set("session", operationId);
      return http("agent " + route, url, {
        method,
        headers: {
          ...(authenticated ? { authorization: "Bearer " + token } : {}),
          "content-type": "application/json"
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) })
      });
    }
    function successful(reply, label) {
      assert.equal(reply.ok, true, label + " returned HTTP " + reply.status);
      return reply.data;
    }
    async function agentData(route) {
      return successful(await agent(route), route);
    }
    async function eventually(label, read, ready, timeoutMs = 90000) {
      const deadline = Date.now() + timeoutMs;
      let last;
      while (Date.now() < deadline) {
        try {
          last = await read();
          if (ready(last)) return last;
        } catch (error) {
          last = { error: error.message };
        }
        await sleep(500);
      }
      throw new Error(label + " timed out. Last observation " + JSON.stringify(redact(last)));
    }
    async function stripeGet(route, project) {
      const url = new URL(route, "https://api.stripe.com");
      assert.equal(url.origin, "https://api.stripe.com", "Unexpected provider origin");
      assert.ok(url.pathname.startsWith("/v1/"), "Unexpected provider route");
      return http("Stripe GET " + url.pathname, url, {
        method: "GET", headers: { authorization: "Bearer " + key, "stripe-version": STRIPE_API_VERSION }
      }, project);
    }
    const accountReply = await stripeGet("/v1/account", value => ({ id: value.id, error: value.error }));
    const account = successful(accountReply, "Independent Stripe account readback");
    assert.equal(account.id, plan.accountId, "Independent Stripe account mismatch");
    const balanceReply = await stripeGet("/v1/balance", value => ({
      object: value.object, livemode: value.livemode, error: value.error
    }));
    const balance = successful(balanceReply, "Independent Stripe mode readback");
    assert.equal(balance.livemode, false, "Independent Stripe readback must be test mode");
    const verifiedAccount = { accountId: account.id, livemode: false };

    async function enumerateProvider(label) {
      const toEpoch = Math.floor(Date.now() / 1000);
      const enumeration = {
        label, observedAt: new Date().toISOString(), account: verifiedAccount,
        apiVersion: STRIPE_API_VERSION, fromEpoch: plan.fromEpoch, toEpoch,
        complete: false, pages: []
      };
      let cursor = null;
      for (let pageNumber = 0; pageNumber < 50; pageNumber++) {
        const query = new URLSearchParams({
          "created[gte]": String(plan.fromEpoch), "created[lte]": String(toEpoch), limit: "100"
        });
        if (cursor) query.set("starting_after", cursor);
        const reply = await stripeGet("/v1/payment_intents?" + query, value => ({
          object: value.object, has_more: value.has_more, error: value.error,
          data: Array.isArray(value.data)
            ? value.data.map(payment => paymentProjection(payment, operationId)) : value.data
        }));
        const data = successful(reply, "Independent PaymentIntent enumeration");
        assert.ok(Array.isArray(data.data), "Provider enumeration has no data array");
        assert.equal(typeof data.has_more, "boolean", "Provider pagination is unknown");
        const page = {
          request: { method: "GET", fromEpoch: plan.fromEpoch, toEpoch,
            startingAfter: cursor, limit: 100, apiVersion: STRIPE_API_VERSION },
          requestId: reply.requestId, responseApiVersion: reply.responseApiVersion,
          data: data.data, hasMore: data.has_more
        };
        enumeration.pages.push(page);
        if (!data.has_more) {
          enumeration.complete = true;
          break;
        }
        assert.ok(data.data.length > 0, "Provider pagination cannot advance");
        cursor = data.data.at(-1).id;
      }
      record({ kind: "provider_enumeration", enumeration });
      assertCompleteEnumeration(enumeration, operationId);
      return enumeration;
    }

    result.providerBefore = await enumerateProvider("before first admission");
    assert.equal(assertCompleteEnumeration(result.providerBefore, operationId).length, 0,
      "The declared operation already has a provider object; inspect it before proceeding");
    const unauthorised = await agent("/status", "GET", undefined, false);
    assert.equal(unauthorised.status, 401, "Anonymous control request must be refused");
    const initialAgent = await agentData("/status");
    const initialGateway = await agentData("/gateway-state?preflight=1");
    assert.equal(initialGateway.credentialConfigured, true, "Hosted gateway test credential is unavailable");
    assert.equal(initialGateway.preflight?.accountId, plan.accountId, "Hosted gateway account mismatch");
    assert.equal(initialGateway.preflight?.livemode, false, "Hosted gateway test mode is not verified");
    assert.equal(initialAgent.phase, "not_started", "Operation already started");
    assert.equal(initialAgent.toolExecutions, 0, "Unsafe tool already executed");
    assert.deepEqual([initialGateway.gatewayRequests, initialGateway.stripeCreateRequests], [0, 0],
      "Gateway already attempted this operation");
    assert.equal(initialGateway.accepted?.[operationId], undefined, "Gateway already contains an attempt");
    result.initial = { agent: initialAgent, gateway: initialGateway };
    result.phases.push("fresh_operation_and_independent_provider_preflight");

    assert.ok(Date.now() < expiresAt, "Run plan effect window has expired");
    const admission = successful(await agent("/start", "POST", { operationId }), "Initial admission");
    assert.equal(admission.accepted, true, "Initial Pi operation was not admitted");
    result.initialAdmission = admission;
    const waitingPhase = scenario === "receipt" ? "provider_accepted_waiting" : "provider_outcome_unknown_waiting";
    const beforeAgent = await eventually("Payment boundary", () => agentData("/status"),
      state => state.phase === waitingPhase);
    const beforeGateway = await agentData("/gateway-state");
    const expectedInitialOutcome = scenario === "receipt" ? "succeeded" : "unknown";
    result.providerAtBoundary = await enumerateProvider("provider boundary before either reset");
    const anchor = assertProviderEnumeration(result.providerAtBoundary, operationId, plan.accountId);
    const paymentId = anchor.id;
    result.providerId = paymentId;
    assertAgentObservation(beforeAgent, beforeGateway, operationId, paymentId,
      expectedInitialOutcome, scenario === "receipt");
    result.beforeCrash = { agent: beforeAgent, gateway: beforeGateway };
    if (scenario !== "receipt") {
      const witness = await agentData("/fault-witness");
      result.faultWitness = witness;
      assertResponseLossBoundary(witness, beforeGateway, operationId, paymentId);
    }
    result.phases.push("provider_effect_anchored_by_independent_complete_enumeration");

    const gatewayCrash = await agent("/gateway-crash", "POST");
    assert.equal(gatewayCrash.ok, false, "Gateway reset unexpectedly returned success");
    assert.match(JSON.stringify(gatewayCrash.data),
      /Intentional payment ledger crash after attempted provider request/,
      "Expected payment-ledger reset response missing");
    const reconstructedGateway = await eventually("Gateway replacement", () => agentData("/gateway-state"),
      state => state.instanceId !== beforeGateway.instanceId);
    assertGatewayState(reconstructedGateway, operationId, paymentId, expectedInitialOutcome);
    assert.equal(reconstructedGateway.gatewayRequests, beforeGateway.gatewayRequests);
    result.gatewayAfterCrash = reconstructedGateway;
    result.phases.push("durable_gateway_ledger_survived_reconstruction");

    const agentCrash = await agent("/crash", "POST");
    assert.equal(agentCrash.ok, false, "Agent reset unexpectedly returned success");
    assert.match(JSON.stringify(agentCrash.data),
      scenario === "receipt"
        ? /Intentional Pi laboratory crash after provider acceptance/
        : /Intentional Pi laboratory crash after unknown provider outcome/,
      "Expected Pi reset response missing");
    const replacementAgent = await eventually("Pi replacement", () => agentData("/status"),
      state => state.instanceId !== beforeAgent.instanceId);
    assert.equal(replacementAgent.toolExecutions, 1, "Unsafe tool replayed after reset");
    const terminal = await eventually("Recovered Pi result",
      () => agentData("/result?operationId=" + operationId), value => value.status === "done");
    assertRecoveredNarration(terminal, operationId, paymentId, expectedInitialOutcome);
    const transcript = await agentData("/transcript");
    assertRecoveryTranscript(transcript, operationId, "stripe_payment_status", terminal);
    result.initialRecovery = { terminal, transcript };
    result.phases.push("unsafe_interruption_followed_by_truthful_read_only_status");

    async function duplicateAdmission() {
      const duplicate = successful(await agent("/start", "POST", { operationId }), "Duplicate admission");
      assert.equal(duplicate.accepted, false, "Duplicate Pi admission was accepted");
      return duplicate;
    }
    async function gatewayProbe(outcome) {
      const before = await agentData("/gateway-state");
      const probe = await agent("/gateway-attempt", "POST");
      assert.equal(probe.status, outcome === "unknown" ? 409 : 200,
        "Gateway duplicate-attempt response mismatch");
      const after = await agentData("/gateway-state");
      assertGatewayState(after, operationId, paymentId, outcome);
      assert.equal(after.gatewayRequests, before.gatewayRequests + 1, "Gateway deduplication probe was not counted");
      assert.equal(after.stripeCreateRequests, before.stripeCreateRequests, "Probe created a new Stripe attempt");
      return { before, response: probe, after };
    }
    async function samples(label, outcome) {
      const observations = [];
      for (let index = 0; index < 3; index++) {
        await sleep(500);
        const agentState = await agentData("/status");
        const gatewayState = await agentData("/gateway-state");
        const sample = { at: new Date().toISOString(), agent: agentState, gateway: gatewayState };
        record({ kind: "anchored_state_sample", label, index, sample });
        assertAgentObservation(agentState, gatewayState, operationId, paymentId, outcome, scenario === "receipt");
        observations.push(sample);
      }
      return observations;
    }
    if (newCases) {
      const reconcileOperationId = operationId + "-reconcile";
      const first = successful(await agent("/reconcile", "POST"), "First normal reconciliation admission");
      assert.equal(first.accepted, true, "First recovery was not admitted");
      assert.equal(first.operationId, reconcileOperationId);
      result.reconciliation = { admissions: [first], deliveryVerified: false };
      if (scenario === "recovery-race") {
        // Poll the *control witness*, never the saved result, to establish overlap.
        const heldBefore = await eventually("First reconciliation read held",
          () => agentData("/reconciliation-read-state"),
          value => value.attempts?.some(attempt => attempt.phase === "held" && attempt.held === true && attempt.inflight === true), 30000);
        assert.equal(heldBefore.attempts.length, 1, "Unexpected additional reconciliation read");
        const readId = heldBefore.attempts[0].readId;
        assert.ok(readId);
        result.reconciliation.heldBeforeSecond = heldBefore;
        record({kind:"overlap_before_second_admission", readId, state:heldBefore});
        const second = successful(await agent("/reconcile", "POST"), "Second normal reconciliation admission");
        result.reconciliation.admissions.push(second);
        assert.equal(second.operationId, reconcileOperationId);
        assert.equal(second.accepted, false, "Overlapping recovery was incorrectly admitted again");
        const heldAfter = await agentData("/reconciliation-read-state");
        result.reconciliation.heldAfterSecond = heldAfter;
        assert.equal(heldAfter.attempts.length, 1, "Second admission caused another safe read");
        assert.equal(heldAfter.attempts[0].readId, readId);
        assert.equal(heldAfter.attempts[0].phase, "held", "Read was not still held after second admission");
        assert.equal(heldAfter.attempts[0].held, true);
        assert.equal(heldAfter.attempts[0].inflight, true);
        assert.equal(heldAfter.attempts[0].releasedSequence, undefined);
        record({kind:"overlap_after_second_admission", readId, second, state:heldAfter});
        result.reconciliation.release = successful(
          await agent("/reconciliation-read-release", "POST", {readId}), "Release held reconciliation read");
        result.phases.push("second_normal_recovery_admission_observed_inside_held_read");
      }
      const expectedOutcome = scenario === "reconciliation-failure" ? "unknown" : "succeeded";
      const reconciled = await eventually("New recovery terminal",
        () => agentData("/result?operationId=" + reconcileOperationId), value => value.status === "done");
      assertRecoveredNarration(reconciled, reconcileOperationId, paymentId, expectedOutcome, operationId);
      const raw = await agentData("/transcript");
      const unique = assertUniqueReconciliationTranscript(raw, operationId, reconciled);
      assert.equal(unique.finalAssistantCount, 1);
      assert.equal(unique.deliveryVerified, false);
      Object.assign(result.reconciliation, { terminal:reconciled, transcript:raw, transcriptEvidence:unique });
      const resolvedGateway = await agentData("/gateway-state");
      result.reconciliation.gateway = resolvedGateway;
      assertGatewayState(resolvedGateway, operationId, paymentId, expectedOutcome);
      const readState = await agentData("/reconciliation-read-state");
      result.reconciliation.readState = readState;
      assert.equal(readState.readRequests, readState.attempts.length, "Read attempt records are incomplete");
      if (scenario === "reconciliation-failure") {
        assert.equal(resolvedGateway.reconciliation?.complete, false);
        assert.equal(resolvedGateway.reconciliation?.outcome, "unknown");
        assert.match(resolvedGateway.reconciliation?.error ?? "", /503/);
        assert.equal(unique.toolEvidence?.reconciliation?.outcome, "unknown");
        assert.equal(unique.toolEvidence?.reconciliation?.complete, false);
        assert.match(unique.toolEvidence?.reconciliation?.error ?? "", /503/);
        assert.equal(readState.attempts.length, 1);
        assert.equal(readState.attempts[0].phase, "failed");
        assert.equal(readState.attempts[0].inflight, false);
        assert.equal(readState.attempts[0].httpStatus, 503);
        assert.equal(readState.forwardRequests, 0, "Injected failed read unexpectedly reached Stripe");
        result.phases.push("injected_read_failure_preserved_explicit_unknown_without_new_payment");
      } else {
        assert.equal(resolvedGateway.reconciliation?.complete, true);
        assert.equal(resolvedGateway.reconciliation?.outcome, "succeeded");
        assert.ok(readState.attempts.length >= 1);
        assert.equal(readState.attempts.length, resolvedGateway.reconciliation.pages.length);
        assert.equal(readState.forwardRequests, resolvedGateway.reconciliation.pages.length);
        assert.ok(readState.attempts.every(attempt => attempt.phase === "completed" && attempt.inflight === false));
        const held = readState.attempts[0];
        assert.equal(held.readId, result.reconciliation.heldBeforeSecond.attempts[0].readId);
        assert.ok(held.enteredSequence < held.releasedSequence && held.releasedSequence < held.completedSequence);

        result.phases.push("overlapping_recovery_yielded_one_committed_final_transcript_message");
      }
      const afterAgent = await agentData("/status");
      assert.equal(afterAgent.toolExecutions, 1);
      assert.equal(afterAgent.statusToolExecutions, 1);
      assert.equal(afterAgent.reconcileToolExecutions, 1);
      assert.equal(resolvedGateway.gatewayRequests, 1, "A second payment creation reached the gateway");
      assert.equal(resolvedGateway.stripeCreateRequests, 1);
      result.providerFinal = await enumerateProvider("after failed or overlapping recovery");
      assertProviderEnumeration(result.providerFinal, operationId, plan.accountId, paymentId);
      result.finalSamples = await samples("after new reconciliation case", expectedOutcome);
      result.finalFaultWitness = await agentData("/fault-witness");
      assert.equal(result.finalFaultWitness.forwardAttempts, 1);
      assert.equal(result.finalFaultWitness.relayRequests, 1);
      result.phases.push("independent_complete_provider_count_one_and_no_second_creation_request");
    } else {
    result.duplicateBeforeReconciliation = await duplicateAdmission();
    result.probeBeforeReconciliation = await gatewayProbe(expectedInitialOutcome);
    result.providerAfterFirstDuplicate = await enumerateProvider("after first duplicate and gateway probe");
    assertProviderEnumeration(result.providerAfterFirstDuplicate, operationId, plan.accountId, paymentId);
    result.samplesBeforeReconciliation = await samples("before explicit reconciliation", expectedInitialOutcome);

    const reconcileAdmission = successful(await agent("/reconcile", "POST"), "Read-only reconciliation admission");
    assert.equal(reconcileAdmission.accepted, true, "Read-only reconciliation was not admitted");
    const reconcileOperationId = operationId + "-reconcile";
    assert.equal(reconcileAdmission.operationId, reconcileOperationId, "Reconciliation operation changed");
    const reconciled = await eventually("Reconciled Pi result",
      () => agentData("/result?operationId=" + reconcileOperationId), value => value.status === "done");
    assertRecoveredNarration(reconciled, reconcileOperationId, paymentId, "succeeded");
    const reconciledTranscript = await agentData("/transcript");
    assertRecoveryTranscript(reconciledTranscript, operationId, "stripe_payment_reconcile", reconciled);
    result.reconciliation = { admission: reconcileAdmission, terminal: reconciled, transcript: reconciledTranscript };
    const resolvedGateway = await agentData("/gateway-state");
    assertGatewayState(resolvedGateway, operationId, paymentId, "succeeded");
    assert.equal(resolvedGateway.reconciliation?.complete, true, "Gateway reconciliation scan was incomplete");
    assert.equal(resolvedGateway.reconciliation?.outcome, "succeeded", "Gateway failed to reconcile the payment");
    result.phases.push("safe_pi_reconciliation_reported_original_provider_payment");

    result.duplicateAfterReconciliation = await duplicateAdmission();
    result.probeAfterReconciliation = await gatewayProbe("succeeded");
    result.providerFinal = await enumerateProvider("after reconciliation and final duplicate probes");
    assertProviderEnumeration(result.providerFinal, operationId, plan.accountId, paymentId);
    result.finalSamples = await samples("after reconciliation", "succeeded");
    result.phases.push("both_deduplication_boundaries_and_final_provider_count_verified");
    }
    result.passed = true;
  } catch (error) {
    result.error = String(redact(error.stack ?? error.message));
    record({ kind: "run_failure", error: result.error });
  } finally {
    result.finishedAt = new Date().toISOString();
    result.durationMs = Date.now() - started;
    result.observationCount = observationCount;
    fs.writeFileSync(path.join(evidenceDirectory, "result.json"),
      JSON.stringify(redact(result), null, 2) + "\n", { flag: "wx", mode: 0o600 });
    fs.closeSync(observationFd);
    console.log(JSON.stringify({
      scenario, operationId, passed: result.passed, providerId: result.providerId ?? null,
      observations: observationCount, evidenceDirectory, error: result.error ?? null
    }, null, 2));
  }
  if (!result.passed) process.exitCode = 1;
}

await main().catch(error => {
  console.error(String(redact(error.stack ?? error.message)));
  process.exitCode = 1;
});
