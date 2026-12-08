#!/usr/bin/env node
// Offline consistency of retained observations; this is not live provider authentication.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import {
  STRIPE_API_VERSION, assertCompleteEnumeration, assertProviderEnumeration,
  assertGatewayState, assertAgentObservation, assertRecoveredNarration,
  assertRecoveryTranscript, assertResponseLossBoundary, assertUniqueReconciliationTranscript
} from "./recovery-acceptance.mjs";

const root = path.resolve(import.meta.dirname, "..");
const experiment = "reconciliation-fault-race-20261207";
const prefix = "docs/evidence/" + experiment + "/";
const directory = path.resolve(root, prefix);
const accountId = "acct_1QNKKrGbPfXt7ec5";
const equal = (actual, expected, label) => assert.deepEqual(actual, expected, label);
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const same = (a, b) => { try { equal(a, b); return true; } catch { return false; } };
const time = value => { const parsed = Date.parse(value); assert.ok(Number.isFinite(parsed), "Missing valid timestamp"); return parsed; };
function bytesAt(relative, archiveOnly = true) {
  assert.ok(typeof relative === "string" && !path.isAbsolute(relative) &&
    !relative.split("/").includes("..") && (!archiveOnly || relative.startsWith(prefix)), "Outside declared evidence scope");
  const filename = path.resolve(root, relative);
  assert.ok(filename.startsWith((archiveOnly ? directory : root) + path.sep), "Outside declared evidence scope");
  assert.ok(fs.lstatSync(filename).isFile(), "Evidence/source must be a regular file");
  return fs.readFileSync(filename);
}
const read = relative => JSON.parse(bytesAt(prefix + relative));
function inventory(folder = directory) {
  return fs.readdirSync(folder, { withFileTypes: true }).flatMap(entry => {
    const filename = path.join(folder, entry.name);
    assert.ok(!entry.isSymbolicLink(), "Evidence archive contains a symbolic link");
    return entry.isDirectory() ? inventory(filename) :
      [path.relative(root, filename).split(path.sep).join("/")];
  }).sort();
}
// Match the runner's object/string redaction before comparing its derived
// summary with evidence parsed from raw tool-result JSON. This changes no raw
// record and does not normalise payment outcome, count, entry or tool identity.
export function normaliseTranscriptSummary(value) {
  if (Array.isArray(value)) return value.map(normaliseTranscriptSummary);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [
      key, /authorization|secret|token|api_key/i.test(key) ? "[REDACTED]" : normaliseTranscriptSummary(item)
    ]));
  }
  if (typeof value === "string") {
    return value.replace(/\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]+\b/g, "[REDACTED]")
      .replace(/\bpi_[A-Za-z0-9]+_secret_[A-Za-z0-9]+\b/g, "[REDACTED]");
  }
  return value;
}
export function assertTranscriptSummary(stored, derived) {
  equal(normaliseTranscriptSummary(stored), normaliseTranscriptSummary(derived),
    "Stored transcript summary differs from raw records");
}
const verifierPath = "scripts/verify-reconciliation-fault-race.mjs";
function one(items, label) { equal(items.length, 1, "Expected one " + label); return items[0]; }
function assertHeld(state, operationId) {
  equal([state.operationId, state.fault, state.readRequests, state.forwardRequests],
    [operationId, "hold", 1, 0], "Held read scope/counters differ");
  const attempt = one(state.attempts, "held read attempt");
  equal([attempt.phase, attempt.held, attempt.inflight], ["held", true, true], "Read is not held in flight");
  equal(attempt.releasedSequence, undefined, "Held read was already released");
  equal(attempt.completedSequence, undefined, "Held read was already completed");
  assert.ok(typeof attempt.readId === "string" && attempt.readId.length > 0);
  return attempt;
}

export function verifyReadState(result) {
  const { operationId, scenario, reconciliation: rec } = result;
  const state = rec.readState;
  equal(state.operationId, operationId);
  equal(state.readRequests, state.attempts.length, "Missing read-attempt records");
  assert.ok(state.attempts.length > 0);
  const observations = state.observations;
  for (const [index, event] of observations.entries()) {
    equal(event.sequence, index + 1, "Read journal sequence is incomplete");
    time(event.at);
  }
  for (const [index, attempt] of state.attempts.entries()) {
    equal(attempt.number, index + 1);
    equal(attempt.inflight, false, "Read remains in flight");
    assert.ok(attempt.enteredSequence < attempt.completedSequence, "Read completion precedes entry");
    const entered = observations[attempt.enteredSequence - 1];
    equal([entered?.event, entered?.readId, entered?.method, entered?.query],
      ["read_entered", attempt.readId, "GET", attempt.query]);
    equal(entered.at, attempt.enteredAt);
    const completed = observations[attempt.completedSequence - 1];
    equal(completed?.readId, attempt.readId);
    equal(completed?.at, attempt.completedAt);
    if (scenario === "reconciliation-failure") {
      equal([state.fault, state.readRequests, state.forwardRequests], ["fail", 1, 0]);
      equal([attempt.phase, attempt.httpStatus, attempt.held], ["failed", 503, false]);
      equal(completed.event, "read_failed");
      equal(completed.httpStatus, 503);
      equal(attempt.releasedSequence, undefined);
      assert.match(attempt.error, /503/);
      equal(observations.filter(event => event.event === "provider_read_started").length, 0);
    } else {
      equal(state.fault, "hold");
      equal([attempt.phase, attempt.httpStatus], ["completed", 200]);
      equal(completed.event, "read_completed");
      assert.match(attempt.providerRequestId, /^req_/);
      const page = rec.gateway.reconciliation.pages[index];
      equal([attempt.query, attempt.providerRequestId, attempt.responseApiVersion],
        [page.request, page.requestId, page.responseApiVersion], "Relay read does not match reconciler page");
      const dispatched = one(observations.filter(event =>
        event.event === "provider_read_started" && event.readId === attempt.readId), "provider GET dispatch");
      equal([dispatched.method, dispatched.path], ["GET", "/v1/payment_intents"]);
      assert.ok(attempt.enteredSequence < dispatched.sequence && dispatched.sequence < attempt.completedSequence);
      if (index === 0) {
        const before = assertHeld(rec.heldBeforeSecond, operationId);
        const after = assertHeld(rec.heldAfterSecond, operationId);
        equal([before.readId, after.readId], [attempt.readId, attempt.readId]);
        equal(before, after, "Held attempt changed before release");
        equal(rec.heldBeforeSecond.observations, rec.heldAfterSecond.observations);
        equal(observations.slice(0, rec.heldAfterSecond.observations.length), rec.heldAfterSecond.observations);
        assert.ok(attempt.enteredSequence < attempt.releasedSequence &&
          attempt.releasedSequence < dispatched.sequence, "Held read ordering is unproven");
        const released = observations[attempt.releasedSequence - 1];
        equal([released.event, released.readId, released.at], ["read_released", attempt.readId, attempt.releasedAt]);
        equal([rec.release.operationId, rec.release.readId, rec.release.released],
          [operationId, attempt.readId, true]);
        equal(rec.release.attempt.releasedSequence, attempt.releasedSequence);
      } else {
        equal(attempt.held, false, "Only the first read may be held");
      }
    }
  }
  if (scenario === "recovery-race") {
    equal(state.forwardRequests, rec.gateway.reconciliation.pages.length);
    equal(state.attempts.length, state.forwardRequests);
  }
}

export function verifyScenario(result, operation, plan) {
  const op = result.operationId, id = result.providerId;
  const outcome = result.scenario === "reconciliation-failure" ? "unknown" : "succeeded";
  equal(result.scenario, operation.scenario);
  equal(op, operation.operationId);
  equal(result.passed, true, "Hosted scenario did not pass");
  equal(result.error, undefined, "Hosted scenario retains a failure");
  equal([result.accountId, result.stripeApiVersion, result.deliveryVerified], [accountId, STRIPE_API_VERSION, false]);
  equal([result.agentName, result.gatewayName, result.relayName],
    [operation.agentName, operation.gatewayName, operation.relayName]);
  equal(result.fromEpoch, plan.fromEpoch);
  equal(result.providerReadbackMethods, ["GET"]);
  equal(assertCompleteEnumeration(result.providerBefore, op).length, 0, "Operation was not fresh");
  for (const enumeration of [result.providerBefore, result.providerAtBoundary, result.providerFinal]) {
    equal(enumeration.fromEpoch, plan.fromEpoch);
    equal(enumeration.account.accountId, accountId);
  }
  for (const key of ["providerAtBoundary", "providerFinal"])
    assertProviderEnumeration(result[key], op, accountId, id);
  equal([result.initialAdmission.operationId, result.initialAdmission.accepted], [op, true]);
  equal([result.initial.agent.toolExecutions, result.initial.gateway.gatewayRequests,
    result.initial.gateway.stripeCreateRequests], [0, 0, 0]);
  equal(result.beforeCrash.agent.phase, "provider_outcome_unknown_waiting");
  assertAgentObservation(result.beforeCrash.agent, result.beforeCrash.gateway, op, id, "unknown", false);
  assertResponseLossBoundary(result.faultWitness, result.beforeCrash.gateway, op, id);
  assert.notEqual(result.gatewayAfterCrash.instanceId, result.beforeCrash.gateway.instanceId);
  assertGatewayState(result.gatewayAfterCrash, op, id, "unknown");
  assertRecoveredNarration(result.initialRecovery.terminal, op, id, "unknown");
  assertRecoveryTranscript(result.initialRecovery.transcript, op, "stripe_payment_status", result.initialRecovery.terminal);
  assert.ok(!JSON.stringify(result.initialRecovery.transcript).includes(id), "Private success witness leaked into initial Pi context");
  const rec = result.reconciliation;
  equal(rec.deliveryVerified, false);
  equal(rec.admissions.map(item => [item.operationId, item.accepted]),
    result.scenario === "recovery-race" ? [[op + "-reconcile", true], [op + "-reconcile", false]] :
      [[op + "-reconcile", true]]);
  assertRecoveredNarration(rec.terminal, op + "-reconcile", id, outcome, op);
  const transcript = assertUniqueReconciliationTranscript(rec.transcript, op, rec.terminal);
  assertTranscriptSummary(rec.transcriptEvidence, transcript);
  equal(transcript.toolResultIsError, false, "Expected safe-tool JSON, including unknown on injected failure");
  assertGatewayState(rec.gateway, op, id, outcome);
  assertGatewayState(transcript.toolEvidence, op, id, outcome);
  for (const state of [rec.gateway, transcript.toolEvidence]) {
    equal(state.gatewayRequests, 1, "Another creation request reached the gateway");
    equal(state.reconciliation.complete, outcome === "succeeded");
    equal(state.reconciliation.outcome, outcome);
    if (outcome === "unknown") {
      assert.match(state.reconciliation.error, /503/);
      equal(state.reconciliation.pages, []);
      equal(state.reconciliation.matches, []);
    }
  }
  equal(result.finalSamples.length, 3);
  for (const sample of result.finalSamples) {
    assertAgentObservation(sample.agent, sample.gateway, op, id, outcome, false);
    equal([sample.agent.toolExecutions, sample.agent.statusToolExecutions, sample.agent.reconcileToolExecutions,
      sample.gateway.gatewayRequests, sample.gateway.stripeCreateRequests], [1, 1, 1, 1, 1]);
    assert.notEqual(sample.agent.instanceId, result.beforeCrash.agent.instanceId);
  }
  equal([result.finalFaultWitness.relayRequests, result.finalFaultWitness.forwardAttempts,
    result.finalFaultWitness.witness.id, result.finalFaultWitness.witness.livemode], [1, 1, id, false]);
  verifyReadState(result);
  return transcript;
}

export function verifyJournal(records, result) {
  equal(records.length, result.observationCount, "Observation count differs");
  let pending = null, previousTime = -Infinity;
  const exchanges = [], clockRegressions = [];
  for (const [index, record] of records.entries()) {
    equal(record.sequence, index + 1, "HTTP journal sequence is incomplete");
    const at = time(record.at);
    if (at < previousTime) clockRegressions.push({ sequence: record.sequence, deltaMs: at - previousTime });
    previousTime = at;
    assert.notEqual(record.kind, "http_error", "An HTTP request has no observed response");
    assert.notEqual(record.kind, "run_failure", "Hosted runner recorded a failure");
    if (record.kind === "http_request") {
      equal(pending, null, "Unpaired or overlapping driver requests");
      pending = record;
      const url = new URL(record.request.url);
      equal(url.protocol, "https:");
      if (url.hostname === "api.stripe.com") {
        equal(record.request.method, "GET", "Scorer issued a provider write");
        equal(record.request.apiVersion, STRIPE_API_VERSION);
      } else {
        equal(url.hostname, result.agentName + ".woeinvests.workers.dev");
        equal(url.searchParams.get("session"), result.operationId);
        if (record.request.method === "POST") assert.ok(
          ["/start", "/reconcile", "/crash", "/gateway-crash", "/reconciliation-read-release"].includes(url.pathname),
          "Unexpected mutating agent request");
      }
    }
    if (record.kind === "http_response") {
      assert.ok(pending, "Response lacks its request");
      equal([record.label, record.request], [pending.label, pending.request]);
      exchanges.push({ request: pending, response: record });
      pending = null;
    }
  }
  equal(pending, null, "Last request lacks its response");
  const route = (entry, pathname, method = "GET") => {
    const url = new URL(entry.request.request.url);
    return url.hostname === result.agentName + ".woeinvests.workers.dev" &&
      url.pathname === pathname && entry.request.request.method === method;
  };
  const raw = value => assert.ok(exchanges.some(item => same(item.response.response.data, value)),
    "Summary lacks its matching raw HTTP response");
  const starts = exchanges.filter(item => route(item, "/start", "POST"));
  const first = one(starts, "initial payment admission");
  equal(first.request.request.body, { operationId: result.operationId });
  equal(first.response.response.data, result.initialAdmission);
  const admissions = exchanges.filter(item => route(item, "/reconcile", "POST"));
  equal(admissions.map(item => item.response.response.data), result.reconciliation.admissions,
    "Normal-entry admission records differ from summary");
  for (const item of admissions) equal([item.response.response.status, item.request.request.body], [200, null]);
  for (const value of [result.initial.agent, result.initial.gateway, result.beforeCrash.agent,
    result.beforeCrash.gateway, result.gatewayAfterCrash, result.faultWitness,
    result.initialRecovery.terminal, result.initialRecovery.transcript, result.reconciliation.terminal,
    result.reconciliation.transcript, result.reconciliation.gateway, result.reconciliation.readState,
    result.finalFaultWitness, ...result.finalSamples.flatMap(sample => [sample.agent, sample.gateway])]) raw(value);
  const provenance = one(records.filter(record => record.kind === "verified_exact_source"), "source observation");
  equal(provenance.provenance, result.provenance);
  for (const enumeration of [result.providerBefore, result.providerAtBoundary, result.providerFinal]) {
    one(records.filter(record => record.kind === "provider_enumeration" && same(record.enumeration, enumeration)),
      "raw provider enumeration");
    for (const page of enumeration.pages) {
      const item = one(exchanges.filter(entry => entry.response.response.requestId === page.requestId),
        "independent provider page response");
      const url = new URL(item.request.request.url);
      equal([url.origin, url.pathname, item.request.request.method],
        ["https://api.stripe.com", "/v1/payment_intents", "GET"]);
      equal(Object.fromEntries(url.searchParams), {
        "created[gte]": String(enumeration.fromEpoch), "created[lte]": String(enumeration.toEpoch),
        limit: "100", ...(page.request.startingAfter ? { starting_after: page.request.startingAfter } : {})
      });
      equal([item.response.response.status, item.response.response.data.object,
        item.response.response.data.data, item.response.response.data.has_more,
        item.response.response.responseApiVersion],
        [200, "list", page.data, page.hasMore, page.responseApiVersion]);
    }
  }
  for (const [pathname, expected] of [["/v1/account", { id: accountId }],
    ["/v1/balance", { object: "balance", livemode: false }]]) {
    const item = one(exchanges.filter(entry => {
      const url = new URL(entry.request.request.url);
      return url.origin === "https://api.stripe.com" && url.pathname === pathname;
    }), "independent account or mode preflight");
    equal(item.response.response.status, 200);
    equal(item.response.response.data, expected);
  }
  const releases = exchanges.filter(item => route(item, "/reconciliation-read-release", "POST"));
  const markersBefore = records.filter(record => record.kind === "overlap_before_second_admission");
  const markersAfter = records.filter(record => record.kind === "overlap_after_second_admission");
  if (result.scenario === "recovery-race") {
    equal(admissions.length, 2, "Race requires two actual normal-entry POST requests");
    const before = one(markersBefore, "before-second overlap marker");
    const after = one(markersAfter, "after-second overlap marker");
    equal([before.state, after.state, after.second],
      [result.reconciliation.heldBeforeSecond, result.reconciliation.heldAfterSecond, result.reconciliation.admissions[1]]);
    equal(before.readId, after.readId);
    assertHeld(before.state, result.operationId); assertHeld(after.state, result.operationId);
    assert.ok(admissions[0].response.sequence < before.sequence &&
      before.sequence < admissions[1].request.sequence &&
      admissions[1].request.sequence < admissions[1].response.sequence &&
      admissions[1].response.sequence < after.sequence, "Second admission did not occur inside the held-read interval");
    const control = exchanges.filter(item => route(item, "/reconciliation-read-state"));
    assert.ok(control.some(item => item.response.sequence < before.sequence &&
      same(item.response.response.data, before.state)), "Before marker lacks a preceding held-read HTTP snapshot");
    assert.ok(control.some(item => item.request.sequence > admissions[1].response.sequence &&
      item.response.sequence < after.sequence && same(item.response.response.data, after.state)),
    "After marker lacks a fresh held-read HTTP snapshot after second admission");
    const release = one(releases, "explicit held-read release");
    equal(release.request.request.body, { readId: before.readId });
    equal(release.response.response.data, result.reconciliation.release);
    assert.ok(after.sequence < release.request.sequence, "Read released before second admission completed");
    const terminal = one(exchanges.filter(item => route(item, "/result") &&
      item.request.request.url.includes(encodeURIComponent(result.operationId + "-reconcile")) &&
      same(item.response.response.data, result.reconciliation.terminal)), "terminal reconciliation result");
    assert.ok(release.response.sequence < terminal.response.sequence, "Final result preceded held-read release");
  } else {
    equal([admissions.length, releases.length, markersBefore.length, markersAfter.length], [1, 0, 0, 0]);
  }
  return { observations: records.length, httpExchanges: exchanges.length, clockRegressions };
}

function apiRecord(record, resource, status = 200) {
  equal([record.method, record.resource, record.httpStatus], ["GET", resource, status]);
  if (status === 200) equal(record.body?.success, true, "Cloudflare readback failed");
  return record.body?.result;
}
function verifyBindings(config, bindings, kind) {
  assert.ok(Array.isArray(bindings), "Binding readback missing");
  const values = new Map(bindings.map(item => [item.name, item]));
  equal(values.size, bindings.length, "Duplicate binding identity");
  for (const [name, value] of Object.entries(config.vars)) {
    equal([values.get(name)?.type, values.get(name)?.text], ["plain_text", value], "Deployed variable mismatch: " + name);
  }
  for (const binding of config.services ?? []) equal(
    [values.get(binding.binding)?.type, values.get(binding.binding)?.service], ["service", binding.service]);
  for (const binding of config.durable_objects.bindings) equal(
    [values.get(binding.name)?.type, values.get(binding.name)?.class_name], ["durable_object_namespace", binding.class_name]);
  equal(bindings.filter(item => item.type === "secret_text").map(item => item.name).sort(),
    kind === "agent" ? ["LAB_CONTROL_TOKEN"] : ["STRIPE_TEST_SECRET_KEY"]);
}
async function runtimeModules(content, bytes) {
  const type = content.headers["content-type"], modules = new Map();
  if (type.startsWith("multipart/")) {
    const form = await new Response(bytes, { headers: { "content-type": type } }).formData();
    for (const [name, value] of form) {
      assert.equal(typeof value.arrayBuffer, "function");
      assert.ok(!modules.has(name), "Repeated uploaded module");
      modules.set(name, Buffer.from(await value.arrayBuffer()));
    }
  } else modules.set(content.headers["cf-entrypoint"] ?? "index.js", bytes);
  for (const name of [...modules.keys()]) if (name.endsWith(".map")) modules.delete(name);
  assert.ok(modules.size > 0, "No deployed runtime modules");
  return modules;
}

export async function verifyArchive() {
  const planPath = "experiments/" + experiment + "/run-plan.json";
  const planBytes = bytesAt(planPath, false), plan = JSON.parse(planBytes);
  equal([plan.schema, plan.accountId, plan.cloudflareAccountId, plan.stripeApiVersion,
    plan.maxPaymentIntents, plan.amountMinorPerOperation, plan.currency, plan.livemode, plan.noPaidLlm],
    [1, accountId, "6ddcbcb8474f1a7e460b2f0aabec0e2f", STRIPE_API_VERSION, 2, 100, "gbp", false, true]);
  equal(plan.operations.map(item => item.scenario).sort(), ["reconciliation-failure", "recovery-race"]);
  equal(new Set(plan.operations.map(item => item.operationId)).size, 2);
  const build = read("deployment/build-manifest.json");
  equal(build.planSha256, hash(planBytes));
  equal(build.lockSha256, hash(bytesAt("package-lock.json", false)));
  assert.match(build.sourceCommit, /^[a-f0-9]{40}$/);
  assert.match(build.sourceTree, /^[a-f0-9]{40}$/);
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: null });
  equal(git("rev-parse", build.sourceCommit + "^{tree}").toString().trim(), build.sourceTree,
    "Recorded tree differs from actual Git revision");
  const requiredSources = ["src/worker.ts", "src/hosted-gateway.ts", "src/stripe-response-loss-relay.ts",
    "scripts/hosted-recovery-completion.mjs", "scripts/manage-recovery-completion.py",
    "scripts/recovery-acceptance.mjs", "scripts/verify-reconciliation-fault-race.mjs",
    "package.json", "package-lock.json", planPath];
  assert.ok(Array.isArray(build.sourceFiles));
  equal(new Set(build.sourceFiles.map(item => item.path)).size, build.sourceFiles.length);
  for (const required of requiredSources) assert.ok(build.sourceFiles.some(item => item.path === required),
    "Frozen source-file provenance missing: " + required);
  const verificationSourceCommit = git("rev-parse", "HEAD").toString().trim();
  const verificationSourceTree = git("rev-parse", "HEAD^{tree}").toString().trim();
  const verificationScriptSha256 = hash(bytesAt(verifierPath, false));
  const originalBuildVerifierSha256 = one(build.sourceFiles.filter(source => source.path === verifierPath),
    "original build verifier source").sha256;
  const verifierProvenance = {
    verificationSourceCommit, verificationSourceTree, verificationScriptSha256,
    verificationScriptMatchesHead: hash(git("show", verificationSourceCommit + ":" + verifierPath)) === verificationScriptSha256,
    originalBuildVerifierSha256,
    verifierChangedSinceRuntimeBuild: verificationScriptSha256 !== originalBuildVerifierSha256,
    currentSourceComparisonException: {
      path: verifierPath,
      reason: "Offline verifier correction; all manifest hashes remain checked against the original runtime commit, and every other current source file must match it."
    }
  };
  for (const source of build.sourceFiles) {
    // No exception for the named runtime revision: every original source hash,
    // including this verifier's original bytes, must match the committed build.
    equal(hash(git("show", build.sourceCommit + ":" + source.path)), source.sha256,
      "Manifest source bytes differ from named Git commit: " + source.path);
    // Only this offline verifier may evolve after runtime execution. Runtime,
    // runner, plan, configuration, dependency and manager bytes remain exact.
    if (source.path !== verifierPath) equal(hash(bytesAt(source.path, false)), source.sha256,
      "Current source differs from tested source: " + source.path);
  }
  const results = plan.operations.map(operation => read(operation.scenario + "/result.json"));
  const journals = [], summaries = [];
  const earliestStart = Math.min(...results.map(result => time(result.startedAt)));
  const latestFinish = Math.max(...results.map(result => time(result.finishedAt)));
  for (const [index, result] of results.entries()) {
    const operation = plan.operations[index];
    assert.ok(time(result.startedAt) >= time(plan.createdAt) &&
      time(result.startedAt) < time(plan.effectExpiresAt), "Run started outside frozen dispatch window");
    equal(result.planSha256, build.planSha256);
    equal([result.provenance.sourceCommit, result.provenance.sourceTree, result.provenance.planSha256,
      result.provenance.lockSha256], [build.sourceCommit, build.sourceTree, build.planSha256, build.lockSha256]);
    equal(result.provenance.runnerSha256,
      one(build.sourceFiles.filter(item => item.path === "scripts/hosted-recovery-completion.mjs"), "runner source").sha256);
    verifyScenario(result, operation, plan);
    const lines = bytesAt(prefix + result.scenario + "/observations.jsonl").toString().trim().split("\n").map(JSON.parse);
    journals.push(lines);
    summaries.push(verifyJournal(lines, result));
  }
  const files = inventory();
  equal(build.workers.length, 6, "All six deployed workers must be recorded");
  const names = build.workers.map(worker => worker.name).sort();
  equal(new Set(names).size, 6);
  equal(names, plan.operations.flatMap(operation => [operation.agentName, operation.gatewayName, operation.relayName]).sort());
  for (const artifact of build.workers) {
    const operation = one(plan.operations.filter(item => item.scenario === artifact.scenario), "worker operation");
    equal(artifact.name, operation[artifact.kind + "Name"]);
    const configBytes = bytesAt(artifact.configPath, false);
    equal(hash(configBytes), artifact.configSha256);
    assert.ok(build.sourceFiles.some(item => item.path === artifact.configPath && item.sha256 === artifact.configSha256));
    const config = JSON.parse(configBytes);
    equal(config.vars.LAB_OPERATION_ID, operation.operationId);
    equal(config.vars.LAB_RECONCILIATION_READ_FAULT, operation.readFaultMode);
    equal(config.vars.LAB_SCENARIO, "response-loss");
    equal([config.account_id, config.workers_dev, config.preview_urls],
      [plan.cloudflareAccountId, artifact.kind === "agent", false]);
    assert.ok(!config.routes && !config.route && !config.triggers, "Unexpected routes or schedules");
    for (const file of artifact.files) {
      const bytes = bytesAt(file.archivePath);
      equal([bytes.length, hash(bytes)], [file.bytes, file.sha256], "Build artifact differs: " + file.archivePath);
    }
    equal(one(artifact.files.filter(item => item.module === artifact.entryModule), "build entry").sha256, artifact.entrySha256);
  }
  const snapshotFiles = files.filter(name => /^deployment\/snapshots\/[^/]+\/snapshot\.json$/.test(name.slice(prefix.length)));
  const snapshots = snapshotFiles.map(name => ({ name, value: JSON.parse(bytesAt(name)) }));
  const verified = snapshots.filter(item => item.value.verified === true);
  const pre = verified.filter(item => time(item.value.finishedAt) <= earliestStart)
    .sort((a, b) => time(b.value.finishedAt) - time(a.value.finishedAt))[0];
  const post = verified.filter(item => time(item.value.startedAt) >= latestFinish)
    .sort((a, b) => time(a.value.startedAt) - time(b.value.startedAt))[0];
  assert.ok(pre && post && pre.name !== post.name, "Complete pre-run and post-run deployment snapshots are required");
  let runtimeBytes, runtimeHash;
  const versionRows = [];
  for (const selected of [pre, post]) {
    const snapshot = selected.value;
    equal(snapshot.sourceCommit, build.sourceCommit);
    equal(snapshot.planSha256, build.planSha256);
    equal(snapshot.verificationScriptSha256,
      one(build.sourceFiles.filter(item => item.path === "scripts/manage-recovery-completion.py"), "manager source").sha256);
    equal(snapshot.workers.map(worker => worker.name).sort(), names);
    for (const artifact of build.workers) {
      const worker = one(snapshot.workers.filter(item => item.name === artifact.name), "snapshot worker");
      equal([worker.verified, worker.activeDeploymentStable, worker.versionBindingsVerified,
        worker.versionRuntimeVerified, worker.runtimeModulesByteIdentical], [true, true, true, true, true]);
      equal(worker.evidenceDirectory, path.posix.dirname(selected.name) + "/" + worker.name);
      const base = worker.evidenceDirectory + "/";
      const content = JSON.parse(bytesAt(base + "content-response.json"));
      const bytes = bytesAt(base + "content.multipart");
      equal([content.method, content.resource, content.httpStatus], ["GET", worker.name + "/content/v2", 200]);
      equal(hash(bytes), content.bodySha256);
      const modules = await runtimeModules(content, bytes);
      const entry = content.headers["cf-entrypoint"] ?? (modules.size === 1 ? [...modules.keys()][0] : undefined);
      assert.ok(modules.has(entry), "Deployed entry not present");
      equal(hash(modules.get(entry)), artifact.entrySha256, "Deployed executable differs from immutable build");
      const expectedModules = artifact.files.filter(file => !file.module.endsWith(".map") &&
        !path.posix.basename(file.module).toLowerCase().startsWith("readme") &&
        path.posix.basename(file.module) !== "bundle-meta.json");
      if (expectedModules.length === 1) equal(modules.size, 1, "Unexpected extra deployed executable");
      else equal(Object.fromEntries([...modules].map(([name, value]) => [name, hash(value)])),
        Object.fromEntries(expectedModules.map(file => [file.module, file.sha256])));
      runtimeBytes = modules.get(entry); runtimeHash = artifact.entrySha256;
      const active = apiRecord(JSON.parse(bytesAt(base + "deployments.json")), worker.name + "/deployments").deployments[0];
      equal(apiRecord(JSON.parse(bytesAt(base + "deployments-after.json")), worker.name + "/deployments").deployments[0], active,
        "Deployment changed during snapshot");
      const version = apiRecord(JSON.parse(bytesAt(base + "version.json")), worker.name + "/versions/" + worker.versionId);
      equal(active.versions, [{ percentage: 100, version_id: version.id }]);
      equal([active.id, version.id], [worker.deploymentId, worker.versionId]);
      const settings = apiRecord(JSON.parse(bytesAt(base + "settings.json")), worker.name + "/settings");
      const config = JSON.parse(bytesAt(artifact.configPath, false));
      verifyBindings(config, settings.bindings, artifact.kind);
      verifyBindings(config, version.resources.bindings, artifact.kind);
      equal(version.resources.script_runtime.compatibility_date, config.compatibility_date);
      equal([...version.resources.script_runtime.compatibility_flags].sort(), [...config.compatibility_flags].sort());
      const row = { name: worker.name, versionId: worker.versionId, entrySha256: artifact.entrySha256 };
      if (selected === pre) versionRows.push(row);
      else equal(row, versionRows.find(item => item.name === worker.name), "Runtime version changed during cases");
      if (artifact.kind === "relay") {
        const result = results.find(item => item.scenario === artifact.scenario);
        equal(result.faultWitness.versionMetadata.id, version.id);
        equal(result.finalFaultWitness.versionMetadata.id, version.id);
      }
    }
  }
  for (const result of results) {
    equal(result.provenance.deploymentSnapshot, pre.name);
    equal([...result.provenance.activeVersions].sort((a,b) => a.name.localeCompare(b.name)),
      [...versionRows].sort((a,b) => a.name.localeCompare(b.name)));
  }
  const deployments = files.filter(name => /^deployment\/deployment-[^/]+\.json$/.test(name.slice(prefix.length)))
    .map(name => JSON.parse(bytesAt(name)));
  const deployed = one(deployments.filter(item => item.complete === true), "completed deployment journal");
  equal([deployed.sourceCommit, deployed.planSha256], [build.sourceCommit, build.planSha256]);
  equal(deployed.stripeAccountVerification, { accountId, livemode: false });
  equal(deployed.dispatches.map(item => item.name).sort(), names);
  assert.ok(deployed.dispatches.every(item => item.status === "deployed" && item.exitCode === 0));
  equal(deployed.preflight.map(item => item.resource).sort(), names.map(name => name + "/settings").sort());
  assert.ok(deployed.preflight.every(item => item.method === "GET" && item.httpStatus === 404));
  const cleanups = files.filter(name => /^deployment\/cleanup-[^/]+\.json$/.test(name.slice(prefix.length)))
    .map(name => JSON.parse(bytesAt(name)));
  const cleanup = one(cleanups.filter(item => item.verified === true), "verified cleanup");
  equal(cleanup.planSha256, build.planSha256);
  equal(cleanup.workers.map(worker => worker.name).sort(), names);
  assert.ok(time(cleanup.startedAt) >= time(post.value.finishedAt), "Cleanup preceded post-run runtime readback");
  for (const worker of cleanup.workers) {
    equal(worker.verifiedAbsent, true);
    apiRecord(worker.readback, worker.name, 404);
    assert.ok(time(worker.readback.at) >= latestFinish);
  }
  return { build, plan, results, journals, cleanup, runtimeBytes, runtimeHash,
    summary: { passed: true, scope: "Offline retained-record consistency; no live provider authentication",
      runtimeSourceCommit: build.sourceCommit, runtimeSourceTree: build.sourceTree,
      ...verifierProvenance,
      operations: results.length, observations: summaries.reduce((sum,item) => sum + item.observations, 0),
      httpExchanges: summaries.reduce((sum,item) => sum + item.httpExchanges, 0),
      runtimeWorkers: 6, cleanupGet404: 6, deliveryVerified: false,
      preRunSnapshot: pre.name, postRunSnapshot: post.name,
      clockRegressions: summaries.flatMap((item,index) => item.clockRegressions.map(value => ({scenario:results[index].scenario,...value}))),
      retainedUnsuccessfulSnapshots: snapshots.filter(item => item.value.verified !== true).map(item => item.name),
      sourceMapsExcludedFromRuntimeByteIdentity: true } };
}

function verifyManifest(manifest, build) {
  equal([manifest.schema, manifest.runtimeSourceCommit, manifest.runtimeSourceTree, manifest.planSha256],
    [1, build.sourceCommit, build.sourceTree, build.planSha256]);
  equal(inventory().filter(name => name !== prefix + "manifest.json"),
    manifest.files.map(file => file.path).sort(), "Manifest must cover the entire archive");
  equal(new Set(manifest.files.map(file => file.path)).size, manifest.files.length);
  const verification = manifest.verificationAtSeal;
  assert.match(verification?.verificationSourceCommit ?? "", /^[a-f0-9]{40}$/);
  equal(verification.verificationScriptMatchesHead, true, "Sealing verifier was not committed");
  equal(verification.originalBuildVerifierSha256,
    one(build.sourceFiles.filter(source => source.path === verifierPath), "original verifier source").sha256);
  equal(hash(execFileSync("git", ["show", verification.verificationSourceCommit + ":" + verifierPath], {cwd:root})),
    verification.verificationScriptSha256, "Sealing verifier revision/hash differ");
  for (const file of manifest.files) {
    const bytes = bytesAt(file.path);
    equal([bytes.length, hash(bytes)], [file.bytes, file.sha256], "Archive hash mismatch: " + file.path);
  }
}
function selfTest(context) {
  const { results, journals, plan, runtimeBytes, runtimeHash } = context;
  const failIndex = results.findIndex(result => result.scenario === "reconciliation-failure");
  const raceIndex = results.findIndex(result => result.scenario === "recovery-race");
  let negativeControls = 0;
  const rejectScenario = (index, mutate) => {
    const value = structuredClone(results[index]); mutate(value);
    assert.throws(() => verifyScenario(value, plan.operations[index], plan)); negativeControls++;
  };
  rejectScenario(failIndex, value => { value.reconciliation.terminal.text = "Payment succeeded. No need to check."; });
  rejectScenario(failIndex, value => { value.reconciliation.gateway.stripeCreateRequests = 2; });
  rejectScenario(raceIndex, value => {
    const entries = value.reconciliation.transcript.messages;
    const extra = structuredClone(entries.at(-1)); extra.id += 2; extra.byTaskId += 2; entries.push(extra);
  });
  rejectScenario(raceIndex, value => {
    const page = value.providerFinal.pages.find(item => item.data.some(payment => payment.id === value.providerId));
    const original = page.data.find(payment => payment.id === value.providerId);
    page.data.push({ ...original, id: "pi_duplicate" });
  });
  rejectScenario(raceIndex, value => { value.reconciliation.heldAfterSecond.attempts[0].releasedSequence = 2; });
  rejectScenario(raceIndex, value => { value.reconciliation.admissions[1].accepted = true; });
  const journal = structuredClone(journals[raceIndex]);
  const second = journal.filter(item => item.kind === "http_request" &&
    new URL(item.request.url).pathname === "/reconcile")[1];
  const reply = journal.find(item => item.kind === "http_response" && item.sequence > second.sequence &&
    item.label === second.label);
  for (const record of [second, reply]) {
    const url = new URL(record.request.url); url.pathname = "/result";
    record.request.url = String(url); record.request.method = "GET";
  }
  assert.throws(() => verifyJournal(journal, results[raceIndex])); negativeControls++;
  const noOverlap = structuredClone(journals[raceIndex]);
  const before = noOverlap.findIndex(item => item.kind === "overlap_before_second_admission");
  const after = noOverlap.findIndex(item => item.kind === "overlap_after_second_admission");
  [noOverlap[before], noOverlap[after]] = [noOverlap[after], noOverlap[before]];
  noOverlap.forEach((item,index) => { item.sequence = index + 1; });
  assert.throws(() => verifyJournal(noOverlap, results[raceIndex])); negativeControls++;
  assert.throws(() => equal(hash(Buffer.concat([runtimeBytes, Buffer.from("tampered")])), runtimeHash)); negativeControls++;
  return negativeControls;
}
async function main() {
  const args = process.argv.slice(2);
  assert.ok(args.every(arg => ["--seal", "--self-test"].includes(arg)) && new Set(args).size === args.length,
    "Use --seal, --self-test, or no arguments");
  globalThis.fetch = () => { throw new Error("Network access is forbidden in this verifier"); };
  const seal = args.includes("--seal"), manifestPath = path.join(directory, "manifest.json");
  if (seal) assert.ok(!fs.existsSync(manifestPath), "Archive is already sealed; do not overwrite the original manifest");
  const context = await verifyArchive();
  let manifest;
  if (seal) {
    equal(context.summary.verificationScriptMatchesHead, true, "Commit the corrected verifier before sealing");
    manifest = {
      schema: 1, sealedAt: new Date().toISOString(),
      runtimeSourceCommit: context.build.sourceCommit, runtimeSourceTree: context.build.sourceTree,
      planSha256: context.build.planSha256,
      scope: "Complete retained archive with exact source, admissions, tools, provider reads, transcripts and cleanup",
      deliveryVerified: false,
      verificationAtSeal: {
        verificationSourceCommit: context.summary.verificationSourceCommit,
        verificationSourceTree: context.summary.verificationSourceTree,
        verificationScriptSha256: context.summary.verificationScriptSha256,
        verificationScriptMatchesHead: context.summary.verificationScriptMatchesHead,
        originalBuildVerifierSha256: context.summary.originalBuildVerifierSha256,
        verifierChangedSinceRuntimeBuild: context.summary.verifierChangedSinceRuntimeBuild,
        currentSourceComparisonException: context.summary.currentSourceComparisonException
      },
      files: inventory().map(relative => {
        const bytes = bytesAt(relative);
        return { path: relative, bytes: bytes.length, sha256: hash(bytes) };
      })
    };
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  } else manifest = read("manifest.json");
  verifyManifest(manifest, context.build);
  const negativeControls = args.includes("--self-test") ? selfTest(context) : 0;
  console.log(JSON.stringify({ ...context.summary, manifestFiles: manifest.files.length,
    manifestSha256: hash(fs.readFileSync(manifestPath)), sealed: seal, negativeControls }, null, 2));
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main().catch(error => {
    console.error("Retained-record verification failed: " + error.message);
    process.exitCode = 1;
  });
}
