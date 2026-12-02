#!/usr/bin/env node
// Offline consistency checks for this retained archive, not authentication of provider history.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { assertCompleteEnumeration, assertProviderEnumeration, assertGatewayState,
  assertAgentObservation, assertRecoveredNarration, assertRecoveryTranscript,
  assertResponseLossBoundary } from "./recovery-acceptance.mjs";

globalThis.fetch = () => { throw new Error("Network access is forbidden in this verifier"); };
const root = path.resolve(import.meta.dirname, "..");
const prefix = "docs/evidence/hosted-recovery-completion-20261202/";
const directory = path.resolve(root, prefix);
const runtimeSource = "9a188894aa5d862a049ad8577b4fa7f342d37083";
const helperSource = "46f36ac795f867cc2bd1ed0f43eacaf5b46b1ee5";
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const read = relative => JSON.parse(fs.readFileSync(path.join(directory, relative), "utf8"));
const equal = (actual, expected, label) => assert.deepEqual(actual, expected, label);
function bytesAt(relative) {
  assert.ok(relative.startsWith(prefix) && !relative.split("/").includes(".."), "Outside archive");
  const filename = path.resolve(root, relative);
  assert.ok(filename.startsWith(directory + path.sep), "Outside archive");
  assert.ok(fs.lstatSync(filename).isFile(), "Archive entry must be a regular file");
  return fs.readFileSync(filename);
}
function inventory(folder) {
  return fs.readdirSync(folder, { withFileTypes: true }).flatMap(entry => {
    const filename = path.join(folder, entry.name);
    return entry.isDirectory() ? inventory(filename) : [path.relative(root, filename).split(path.sep).join("/")];
  });
}
function verifyResult(result) {
  const { operationId: op, providerId: id, scenario } = result;
  const receipt = scenario === "receipt";
  const initialOutcome = receipt ? "succeeded" : "unknown";
  equal(result.passed, true); equal(result.accountId, "acct_1QNKKrGbPfXt7ec5");
  equal(assertCompleteEnumeration(result.providerBefore, op).length, 0);
  for (const key of ["providerAtBoundary", "providerAfterFirstDuplicate", "providerFinal"])
    assertProviderEnumeration(result[key], op, result.accountId, id);
  assertAgentObservation(result.beforeCrash.agent, result.beforeCrash.gateway, op, id, initialOutcome, receipt);
  assert.notEqual(result.gatewayAfterCrash.instanceId, result.beforeCrash.gateway.instanceId);
  assertGatewayState(result.gatewayAfterCrash, op, id, initialOutcome);
  for (const [key, outcome, safeTool, operation] of [
    ["initialRecovery", initialOutcome, "stripe_payment_status", op],
    ["reconciliation", "succeeded", "stripe_payment_reconcile", op + "-reconcile"]
  ]) {
    const section = result[key];
    assertRecoveredNarration(section.terminal, operation, id, outcome);
    assertRecoveryTranscript(section.transcript, op, safeTool, section.terminal);
  }
  for (const [key, outcome, requests] of [["samplesBeforeReconciliation", initialOutcome, 2], ["finalSamples", "succeeded", 3]]) {
    equal(result[key].length, 3);
    for (const sample of result[key]) {
      assertAgentObservation(sample.agent, sample.gateway, op, id, outcome, receipt);
      assert.notEqual(sample.agent.instanceId, result.beforeCrash.agent.instanceId);
      equal(sample.gateway.gatewayRequests, requests);
    }
  }
  for (const key of ["duplicateBeforeReconciliation", "duplicateAfterReconciliation"])
    equal([result[key].operationId, result[key].accepted], [op, false]);
  for (const [key, status] of [["probeBeforeReconciliation", receipt ? 200 : 409], ["probeAfterReconciliation", 200]]) {
    const probe = result[key]; equal(probe.response.status, status);
    equal(probe.after.gatewayRequests, probe.before.gatewayRequests + 1);
    equal([probe.before.stripeCreateRequests, probe.after.stripeCreateRequests], [1, 1]);
  }
  if (!receipt) {
    assertResponseLossBoundary(result.faultWitness, result.beforeCrash.gateway, op, id);
    assert.ok(!JSON.stringify(result.initialRecovery.transcript).includes(id), "Witness ID leaked into initial Pi context");
  }
}

async function main() {
  equal(process.argv.slice(2).filter(arg => arg !== "--self-test"), [], "Only --self-test is supported");
  const manifest = read("manifest.json");
  equal([manifest.schema, manifest.runtimeSourceCommit, manifest.verificationHelperCommit], [1, runtimeSource, helperSource]);
  equal(inventory(directory).filter(name => name !== prefix + "manifest.json").sort(),
    manifest.files.map(file => file.path).sort(), "Manifest must cover the entire archive");
  for (const file of manifest.files) {
    const bytes = bytesAt(file.path);
    equal([bytes.length, hash(bytes)], [file.bytes, file.sha256], file.path);
  }
  const results = ["receipt", "response-loss"].map(scenario => read(scenario + "/result.json"));
  let observations = 0, exchanges = 0;
  const clockRegressions = [];
  for (const [resultIndex, result] of results.entries()) {
    equal(result.scenario, ["receipt", "response-loss"][resultIndex]);
    verifyResult(result);
    const records = fs.readFileSync(path.join(directory, result.scenario, "observations.jsonl"), "utf8").trim().split("\n").map(JSON.parse);
    equal(records.length, result.observationCount);
    let pending = null, previousTime = -Infinity;
    const replies = [];
    for (const [index, record] of records.entries()) {
      equal(record.sequence, index + 1);
      const time = Date.parse(record.at); assert.ok(Number.isFinite(time), "Invalid observation timestamp");
      if (time < previousTime) clockRegressions.push({ scenario: result.scenario, sequence: record.sequence, deltaMs: time - previousTime });
      previousTime = time; // Sequence numbers establish journal order; wall clocks can move backwards.
      if (record.kind === "http_request") { equal(pending, null); pending = record; }
      if (record.kind === "http_response") {
        assert.ok(pending); equal([record.label, record.request], [pending.label, pending.request]);
        if (new URL(record.request.url).hostname === "api.stripe.com") equal(record.request.method, "GET");
        replies.push(record.response.data); pending = null; exchanges++;
      }
      assert.notEqual(record.kind, "http_error", "Unexpected missing HTTP response");
    }
    equal(pending, null); observations += records.length;
    for (const value of [result.initialRecovery.terminal, result.initialRecovery.transcript,
      result.reconciliation.terminal, result.reconciliation.transcript, result.beforeCrash.gateway]) {
      assert.ok(replies.some(reply => { try { equal(reply, value); return true; } catch { return false; } }),
        "Summary lacks its corresponding raw HTTP observation");
    }
  }
  const build = read("deployment/build-manifest.json");
  const snapshotPath = "deployment/snapshots/20261202T111307758013Z/";
  const snapshot = read(snapshotPath + "snapshot.json");
  equal([build.sourceCommit, snapshot.sourceCommit, snapshot.verificationSourceCommit], [runtimeSource, runtimeSource, helperSource]);
  equal(snapshot.verified, true); equal(build.workers.length, 5);
  for (const result of results) equal(result.planSha256, build.planSha256);
  const names = build.workers.map(worker => worker.name).sort();
  const post = read("deployment/post-run-versions.json");
  equal(post.unchanged, true); equal(post.readbacks.length, 5);
  const finished = Math.max(...results.map(result => Date.parse(result.finishedAt)));
  assert.ok(Date.parse(snapshot.finishedAt) < Math.min(...results.map(result => Date.parse(result.startedAt))));
  let runtimeBytes = null, runtimeSha = null;
  for (const artifact of build.workers) {
    assert.match(artifact.name, /^pi-recovery-261202-[rl]-[a-f0-9]{8}-(agent|gateway|relay)$/);
    const base = snapshotPath + artifact.name + "/";
    const content = read(base + "content-response.json");
    const bytes = bytesAt(prefix + base + "content.multipart"); equal(hash(bytes), content.bodySha256);
    const form = await new Response(bytes, { headers: { "content-type": content.headers["content-type"] } }).formData();
    const runtime = new Map();
    for (const [name, value] of form) {
      assert.equal(typeof value.arrayBuffer, "function"); assert.ok(!runtime.has(name), "Repeated multipart module");
      runtime.set(name, Buffer.from(await value.arrayBuffer()));
    }
    for (const name of [...runtime.keys()]) if (name.endsWith(".map")) runtime.delete(name);
    equal([...runtime.keys()], [artifact.entryModule], "Unexpected runtime modules");
    runtimeBytes = runtime.get(artifact.entryModule); runtimeSha = artifact.entrySha256;
    equal(hash(runtimeBytes), runtimeSha);
    const archived = artifact.files.find(file => file.module === artifact.entryModule);
    equal(hash(bytesAt(archived.archivePath)), runtimeSha);
    const active = read(base + "deployments.json").body.result.deployments[0];
    equal(read(base + "deployments-after.json").body.result.deployments[0], active);
    const version = read(base + "version.json").body.result;
    equal(active.versions, [{ percentage: 100, version_id: version.id }]);
    const later = post.readbacks.find(record => record.resource === artifact.name + "/deployments");
    assert.ok(later && later.httpStatus === 200 && later.method === "GET" && Date.parse(later.at) > finished);
    const last = later.body.result.deployments[0]; equal([last.id, last.versions], [active.id, active.versions]);
    if (artifact.kind === "relay") equal(results[1].faultWitness.versionMetadata.id, version.id);
  }
  const connector = read("stripe-connector-readback.json"); equal(connector.records.length, 2);
  for (const result of results) {
    const record = connector.records.find(item => item.id === result.providerId); assert.ok(record);
    equal([record.status, record.amount, record.amountReceived, record.currency, record.livemode, record.operationId, record.stripeContext],
      ["succeeded", 100, 100, "gbp", false, result.operationId, result.accountId]);
  }
  const cleanupFiles = manifest.files.filter(file => /^deployment\/cleanup-[^/]+\.json$/.test(file.path.slice(prefix.length)));
  equal(cleanupFiles.length, 1); const cleanup = JSON.parse(bytesAt(cleanupFiles[0].path));
  equal(cleanup.verified, true); equal(cleanup.workers.map(worker => worker.name).sort(), names);
  for (const worker of cleanup.workers) {
    equal([worker.verifiedAbsent, worker.readback.method, worker.readback.httpStatus, worker.readback.resource],
      [true, "GET", 404, worker.name]); assert.ok(Date.parse(worker.readback.at) > finished);
  }
  let negativeControls = 0;
  if (process.argv.includes("--self-test")) {
    const duplicate = structuredClone(results[0]); duplicate.providerFinal.pages[0].data.push({ ...duplicate.providerFinal.pages[0].data[0], id: "pi_duplicate" });
    assert.throws(() => verifyResult(duplicate)); negativeControls++;
    const falseAnswer = structuredClone(results[1]); falseAnswer.reconciliation.terminal.text = "Payment failed. Retrying.";
    assert.throws(() => verifyResult(falseAnswer)); negativeControls++;
    const replay = structuredClone(results[0]); replay.finalSamples[0].agent.toolExecutions = 2;
    assert.throws(() => verifyResult(replay)); negativeControls++;
    assert.throws(() => equal(hash(Buffer.concat([runtimeBytes, Buffer.from("tampered")])), runtimeSha)); negativeControls++;
  }
  console.log(JSON.stringify({ passed: true, scope: "Offline retained-record consistency; no live provider authentication",
    manifestFiles: manifest.files.length, operations: results.length, observations, httpExchanges: exchanges,
    runtimeWorkers: build.workers.length, cleanupGet404: cleanup.workers.length, negativeControls, clockRegressions,
    runtimeSourceCommit: runtimeSource, verificationHelperCommit: helperSource,
    sourceMapsExcludedFromRuntimeByteIdentity: true }, null, 2));
}
await main().catch(error => { console.error("Retained-record verification failed: " + error.message); process.exitCode = 1; });
