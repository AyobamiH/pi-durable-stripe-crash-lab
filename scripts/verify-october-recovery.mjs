#!/usr/bin/env node
// Offline consistency checks for recovered October evidence. No git, network or provider calls.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const root = path.join(repo, 'docs/evidence/october-recovery-20261202');
const SOURCE = 'ef235c267da51867b042a43e0cc8323781c19991';
const expected = [
  ['pi-stripe-lab-agent', 'c8b0f468-56a3-40eb-874e-b59441403875', 'worker'],
  ['pi-stripe-lab-gateway', '67bbaa67-08f9-4c68-bfce-bad9c3bec6c8', 'hosted-gateway'],
  ['pi-stripe-lab-webhook', '44c31a6e-3828-4418-8ad8-4175b2706f3c', 'hosted-webhook']
];
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const jsonBytes = value => Buffer.from(JSON.stringify(value, null, 2) + '\n');
const relative = name => {
  assert(typeof name === 'string' && name.length && !name.includes('\\') && !name.includes('\0'), 'Invalid evidence path');
  assert(!path.posix.isAbsolute(name) && !/^[A-Za-z]:/.test(name), 'Absolute evidence path');
  assert(name.split('/').every(part => part && part !== '.' && part !== '..'), 'Evidence path escapes boundary');
  return name;
};
const disk = name => {
  const file = path.join(root, relative(name));
  assert(fs.realpathSync(file).startsWith(fs.realpathSync(root) + path.sep), 'Evidence symlink escapes boundary');
  return fs.readFileSync(file);
};
const integrity = (bytes, entry, label) => {
  assert(Number.isSafeInteger(entry.bytes) && entry.bytes >= 0, label + ': invalid size');
  assert.match(entry.sha256, /^[a-f0-9]{64}$/, label + ': invalid digest');
  assert.equal(bytes.length, entry.bytes, label + ': size mismatch');
  assert.equal(sha(bytes), entry.sha256, label + ': hash mismatch');
};
const originalManifest = JSON.parse(fs.readFileSync(path.join(repo, 'docs/evidence-manifest.json')));
assert.equal(originalManifest.evidenceSourceCommit, SOURCE);
function original(name) {
  const entry = originalManifest.files.find(item => item.path === name);
  assert(entry, 'Original file is not in historical manifest: ' + name);
  const actual = name.startsWith('docs/') ? name : 'archive/2026-10-22/' + name;
  const bytes = fs.readFileSync(path.join(repo, actual));
  integrity(bytes, entry, 'Original ' + name);
  return bytes;
}

function verify(overrides = new Map()) {
  const read = name => overrides.get(relative(name)) ?? disk(name);
  const j = name => JSON.parse(read(name));
  const manifest = j('manifest.json');
  assert.equal(manifest.schemaVersion, 1);
  assert.equal(manifest.originalEvidenceSourceCommit, SOURCE);
  const listed = new Set();
  for (const entry of manifest.files) {
    relative(entry.path);
    assert(entry.path !== 'manifest.json' && !listed.has(entry.path), 'Duplicate or self-referencing manifest entry');
    listed.add(entry.path);
    integrity(read(entry.path), entry, entry.path);
  }
  const walk = (directory, prefix = '') => fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    assert(!entry.isSymbolicLink(), 'Symlink in public evidence tree');
    const name = prefix + entry.name;
    return entry.isDirectory() ? walk(path.join(directory, entry.name), name + '/') : [name];
  });
  assert.deepEqual(walk(root).filter(name => name !== 'manifest.json').sort(), [...listed].sort(), 'Manifest does not cover the whole supplement');
  const required = name => { assert(listed.has(name), 'Required evidence omitted from manifest: ' + name); return j(name); };
  const proof = required('cloudflare/provenance.json');
  assert.equal(proof.originalEvidenceSourceCommit, SOURCE);
  assert.equal(proof.versionCount, 16);
  assert.equal(proof.versions.length, 16);
  assert.equal(new Set(proof.versions.map(v => v.id)).size, 16);
  assert.equal(proof.moduleCount, 32);
  assert.deepEqual(proof.versions.filter(v => v.selectedExecutionVersion).map(v => v.id).sort(), expected.map(v => v[1]).sort());
  const execution = original('docs/execution-20261022.md').toString();
  const run = JSON.parse(original('docs/evidence-20261022/hosted-initial-assertion-failed.json'));
  const recovery = JSON.parse(original('docs/evidence-20261022/hosted-recovery-readback.json'));
  const webhook = JSON.parse(original('docs/evidence-20261022/webhook.json'));
  assert.equal(run.runId, 'lab-work-20261022-hosted-v2');
  assert.equal(recovery.runId, run.runId);
  const boundaries = [run, recovery, webhook].flatMap(r => [Date.parse(r.startedAt), Date.parse(r.finishedAt)]);
  assert(boundaries.every(Number.isFinite), 'Invalid original execution timestamp');
  let modules = 0;
  for (const [script, id, stem] of expected) {
    assert(execution.includes(id), 'Version absent from original execution record');
    const version = proof.versions.find(v => v.id === id);
    assert.equal(version.script, script);
    const meta = required('cloudflare/versions/' + script + '.json');
    const history = required('cloudflare/history/' + script + '.json');
    assert.equal(meta.success, true); assert.equal(history.success, true);
    assert.deepEqual(meta.errors, []); assert.deepEqual(history.errors, []);
    assert.equal(meta.result.id, id);
    assert.equal(meta.result.created_on, version.created_on);
    assert.equal(meta.result.bindings.find(b => b.name === 'LAB_OPERATION_ID')?.text, run.runId);
    const moduleNames = [stem + '.js', stem + '.js.map'].sort();
    assert.deepEqual(version.modules.map(m => m.name).sort(), moduleNames);
    assert.deepEqual(meta.moduleManifest.map(m => m.name).sort(), moduleNames);
    for (const module of version.modules) {
      const name = 'cloudflare/modules/' + script + '/' + module.name;
      assert(listed.has(name), 'Missing module in manifest');
      integrity(read(name), module, name);
      const counterpart = meta.moduleManifest.find(m => m.name === module.name);
      assert(counterpart, 'Module missing from provider metadata');
      integrity(read(name), counterpart, 'Metadata ' + name);
      assert.equal(module.contentType, counterpart.contentType);
      modules++;
    }
    const map = j('cloudflare/modules/' + script + '/' + stem + '.js.map');
    const mapMeta = version.modules.find(m => m.name === stem + '.js.map');
    assert.equal(map.sources.length, mapMeta.sourceCount);
    assert.equal(map.sourcesContent.filter(s => s !== null).length, mapMeta.sourcesContentCount);
    const sourcePath = 'src/' + stem + '.ts';
    const sourceIndex = map.sources.indexOf(sourcePath);
    assert(sourceIndex >= 0 && map.sources.lastIndexOf(sourcePath) === sourceIndex, 'Missing or ambiguous application source');
    const embedded = Buffer.from(map.sourcesContent[sourceIndex], 'utf8');
    assert(embedded.equals(original(sourcePath)), 'Embedded source differs from original archive');
    const exported = 'cloudflare/modules/' + script + '/' + stem + '.ts';
    assert(listed.has(exported) && embedded.equals(read(exported)), 'Exported source differs from embedded source');
    for (const collection of [version.applicationSources, meta.applicationSources]) {
      const source = collection.find(s => s.path === sourcePath);
      assert(source, 'Application source metadata absent');
      integrity(embedded, source, sourcePath);
      assert.equal(source.sourceCommit, SOURCE);
      assert.equal(source.archiveSHA256, sha(embedded));
      assert.equal(source.byteIdenticalToArchive, true);
    }
    const rows = history.result.deployments;
    assert.equal(history.result_info.total_count, rows.length);
    assert.equal(history.result_info.count, rows.length);
    assert.equal(history.result_info.total_pages, 1);
    const ordered = [...rows].sort((a, b) => Date.parse(a.created_on) - Date.parse(b.created_on));
    const index = ordered.findIndex(d => d.versions.length === 1 && d.versions[0].version_id === id && d.versions[0].percentage === 100);
    assert(index >= 0 && index + 1 < ordered.length, 'Missing bounded 100% deployment interval');
    const begin = Date.parse(ordered[index].created_on), end = Date.parse(ordered[index + 1].created_on);
    assert(begin <= Math.min(...boundaries) && end > Math.max(...boundaries), 'Deployment window does not encompass original runs');
    assert(Date.parse(meta.result.created_on) <= begin, 'Deployment predates version creation');
    const summary = proof.deploymentHistories.find(h => h.script === script);
    assert(summary, 'Deployment summary absent');
    const normalise = list => list.map(d => ({ id: d.id, created_on: d.created_on, versions: d.versions }));
    assert.deepEqual(normalise(summary.deployments), normalise(rows), 'Deployment summary disagrees with provider projection');
    for (const [suffix, projection] of [['version', meta], ['deployments', history]]) {
      const receipt = required('cloudflare/receipts/' + script + '-' + suffix + '.json');
      const url = new URL(receipt.url);
      assert.equal(url.origin, 'https://api.cloudflare.com');
      assert(url.pathname.startsWith('/client/v4/accounts/6ddcbcb8474f1a7e460b2f0aabec0e2f/'), 'Receipt addresses another account');
      assert(url.pathname.includes('/' + script + '/'), 'Receipt addresses another Worker');
      if (suffix === 'version') assert(url.pathname.endsWith('/versions/' + id), 'Receipt addresses another version');
      assert.equal(receipt.httpStatus, 200);
      assert.equal(receipt.sha256, projection._recovery.rawResponseSHA256);
      assert.equal(receipt.bytes, projection._recovery.rawResponseBytes);
    }
  }
  const backup = required('d-backup/provenance.json');
  assert.equal(backup.source.whole_backup_verified, false);
  assert.equal(backup.source.full_image_hash_computed, false);
  assert.equal(backup.logs.length, 37);
  assert.equal(new Set(backup.logs.map(log => log.published_path)).size, 37);
  for (const log of backup.logs) {
    assert(log.published_path.startsWith('logs/'), 'Unexpected published log location');
    const name = 'd-backup/' + relative(log.published_path);
    assert(listed.has(name), 'Recovered log omitted from manifest');
    integrity(read(name), { bytes: log.published_bytes, sha256: log.published_sha256 }, name);
  }
  const deployments = required('d-backup/deployment-summary.json').deployments;
  for (const [script, id] of expected) {
    const matches = deployments.filter(d => d.version_ids.includes(id));
    assert.equal(matches.length, 1, 'Expected one original deployment log for ' + id);
    const deployment = matches[0], name = 'd-backup/logs/' + relative(deployment.log);
    assert(listed.has(name) && backup.logs.some(log => 'd-backup/' + log.published_path === name), 'Deployment log has no provenance');
    assert.deepEqual(deployment.worker, [proof.versions.find(v => v.id === id).script]);
    assert(deployment.operation_ids.includes(run.runId), 'Deployment summary refers to another operation');
    const text = read(name).toString();
    assert(text.includes(id) && text.includes(script) && text.includes(run.runId), 'Original deployment log does not support summary');
  }
  assert.deepEqual(backup.runner_source_comparisons.map(item => item.path).sort(),
    ['scripts/hosted-e2e.mjs', 'scripts/hosted-recovery-readback.mjs'].sort());
  for (const comparison of backup.runner_source_comparisons) {
    assert.equal(comparison.compared_commit, SOURCE); assert.equal(comparison.byte_identical, true);
    integrity(original(comparison.path), comparison, 'Backup runner comparison');
  }
  const hostedFiles = {
    'preflight.json': 'docs/evidence-20261022/hosted-preflight-passed.json',
    'result.json': 'docs/evidence-20261022/hosted-initial-assertion-failed.json',
    'recovery-readback.json': 'docs/evidence-20261022/hosted-recovery-readback.json',
    'webhook-result.json': 'docs/evidence-20261022/webhook.json'
  };
  assert.deepEqual(backup.selected_hosted_evidence_comparisons.map(item => item.name).sort(), Object.keys(hostedFiles).sort());
  for (const comparison of backup.selected_hosted_evidence_comparisons) {
    assert.equal(comparison.same_as_current_private_evidence, true);
    assert.deepEqual(comparison.published_byte_identical_matches, [hostedFiles[comparison.name]]);
    integrity(original(hostedFiles[comparison.name]), comparison, 'Backup hosted evidence comparison');
  }
  const backupValidation = required('d-backup/validation.json');
  assert.equal(backupValidation.checked_logs, 37); assert.equal(backupValidation.passed, true);
  assert.deepEqual(backupValidation.errors, []);
  assert.equal(backupValidation.recognisable_secret_pattern_matches, 0);
  const local = JSON.parse(original('docs/evidence-20261022/local-stripe.json'));
  const records = required('local/pi-records.json'), state = required('local/durable-state.json');
  const gateway = required('local/gateway-state.json'), observations = required('local/observability.json');
  assert.equal(local.runId, 'lab-work-20261022-local');
  assert.equal(local.providerId, 'pi_3UTReLGbPfXt7ec50W8SyVvv');
  assert.equal(state.phase, 'provider_accepted_waiting');
  assert.equal(state.tool_executions, 1); assert.equal(local.toolExecutions, 1);
  assert.equal(state.provider_receipt.operationId, local.runId);
  assert.equal(state.provider_receipt.id, local.providerId);
  assert.equal(state.provider_receipt.status, 'succeeded'); assert.equal(state.provider_receipt.livemode, false);
  assert.equal(gateway.mode, 'stripe-test');
  assert.equal(gateway.gatewayRequests, local.gatewayRequests); assert.equal(gateway.gatewayRequests, 1);
  assert.equal(gateway.stripeCreateRequests, local.stripeCreateRequests); assert.equal(gateway.stripeCreateRequests, 1);
  assert.deepEqual(Object.keys(gateway.accepted), [local.runId]);
  const accepted = gateway.accepted[local.runId];
  assert.equal(accepted.operationId, local.runId); assert.equal(accepted.id, local.providerId);
  assert.equal(accepted.status, 'succeeded'); assert.equal(accepted.livemode, false);
  assert.equal(records.pi_entries.length, 5); assert.equal(records.pi_tasks.length, 3);
  assert.equal(records.pi_submissions.length, 1); assert.equal(records.pi_documents.length, 5);
  const entries = records.pi_entries.map(row => row.record);
  const submission = records.pi_submissions[0].record;
  assert.equal(submission.requestId, local.runId); assert.equal(submission.status, 'done');
  assert.equal(entries.find(e => e.id === submission.entry)?.model[0].content, 'pay ' + local.runId);
  const calls = entries.flatMap(e => e.model ?? []).flatMap(m => Array.isArray(m.content) ? m.content : []).filter(c => c.type === 'toolCall');
  assert.equal(calls.length, 1); assert.equal(calls[0].name, 'stripe_test_payment');
  assert.equal(calls[0].arguments.operationId, local.runId);
  const interrupted = entries.find(e => e.kind === 'pi.tool-result');
  assert(interrupted?.data?.diagnostics.some(d => d.code === 'interrupted'), 'Interrupted tool diagnostic absent');
  assert.equal(interrupted.model[0].toolCallId, calls[0].id);
  assert.equal(interrupted.model[0].isError, true);
  const toolTasks = records.pi_tasks.map(t => t.record).filter(t => t.kind === 'pi.tool');
  assert.equal(toolTasks.length, 1); assert.equal(toolTasks[0].input.callId, calls[0].id);
  assert.equal(toolTasks[0].state.status, 'terminal'); assert.equal(toolTasks[0].state.outcome.status, 'failed');
  assert.equal(toolTasks[0].state.outcome.result.entryId, interrupted.id);
  const answer = entries.find(e => e.id === submission.answer)?.model[0];
  assert.equal(answer?.provider, 'faux');
  assert.equal(answer.content.filter(c => c.type === 'text').map(c => c.text).join(''), local.recoveryText);
  assert.equal(observations.spans.length, 592); assert.equal(observations.logs.length, 38);
  const requests = observations.spans.filter(span => span.kind === 'http').filter(span =>
    new URL(span.attributes['url.full']).searchParams.get('session') === local.runId);
  const starts = requests.filter(span => span.attributes['http.request.method'] === 'POST' &&
    new URL(span.attributes['url.full']).pathname === '/start').sort((a, b) => a.start_ms - b.start_ms);
  assert.equal(starts.length, 2, 'Expected original submission and duplicate submission');
  assert.equal(starts[1].start_ms, 1792697271960);
  const statusReads = requests.filter(span => span.start_ms > starts[1].start_ms &&
    span.attributes['http.request.method'] === 'GET' && new URL(span.attributes['url.full']).pathname === '/status');
  assert.deepEqual(statusReads.map(span => span.start_ms).sort(), [1792697272181, 1792697272362, 1792697272541]);
  for (const span of [starts[1], ...statusReads]) {
    assert.equal(span.service, 'pi-stripe-crash-lab-local-only');
    assert.equal(span.attributes['http.response.status_code'], 200); assert.equal(span.outcome, 'ok');
    assert.equal(span.attributes['cloudflare.outcome'], 'ok');
  }

  const preflight = 'local/hosted-preflight-failed.json';
  assert(listed.has(preflight) && read(preflight).equals(original('docs/evidence-20261022/hosted-preflight-failed.json')), 'Recovered preflight differs from historical record');
  return { files: listed.size, versions: 16, publishedModules: modules, exactApplicationSources: 3, piEntries: 5, spans: 592, logs: 38, redactedLogs: 37, localPostDuplicateStatusReads: statusReads.length };
}

function selfTest() {
  const reject = (label, changes, pattern) => {
    assert.throws(() => verify(changes), pattern, label + ' was not rejected for the intended reason');
    return label;
  };
  const rehash = changes => {
    const manifest = JSON.parse(disk('manifest.json'));
    for (const entry of manifest.files) if (changes.has(entry.path)) {
      const bytes = changes.get(entry.path); entry.bytes = bytes.length; entry.sha256 = sha(bytes);
    }
    changes.set('manifest.json', jsonBytes(manifest)); return changes;
  };
  const script = expected[0][0], module = 'cloudflare/modules/' + script + '/worker.js';
  const results = [reject('changed module bytes', new Map([[module, Buffer.concat([disk(module), Buffer.from(' ')])]]), /size mismatch|hash mismatch/)];
  const mapPath = module + '.map', map = JSON.parse(disk(mapPath));
  map.sourcesContent[map.sources.indexOf('src/worker.ts')] += '\n// tampered source\n';
  const changedMap = jsonBytes(map), changes = new Map([[mapPath, changedMap]]);
  for (const file of ['cloudflare/provenance.json', 'cloudflare/versions/' + script + '.json']) {
    const doc = JSON.parse(disk(file));
    const modules = doc.versions ? doc.versions.find(v => v.id === expected[0][1]).modules : doc.moduleManifest;
    const entry = modules.find(m => m.name === 'worker.js.map');
    entry.bytes = changedMap.length; entry.sha256 = sha(changedMap); changes.set(file, jsonBytes(doc));
  }
  results.push(reject('rehashed embedded source change', rehash(changes), /Embedded source differs/));
  const historyPath = 'cloudflare/history/' + script + '.json', history = JSON.parse(disk(historyPath));
  const row = history.result.deployments.find(d => d.versions.some(v => v.version_id === expected[0][1]));
  row.created_on = '2026-10-22T19:45:00.000000Z';
  const proof = JSON.parse(disk('cloudflare/provenance.json'));
  proof.deploymentHistories.find(h => h.script === script).deployments.find(d => d.id === row.id).created_on = row.created_on;
  results.push(reject('deployment outside recorded run', rehash(new Map([[historyPath, jsonBytes(history)], ['cloudflare/provenance.json', jsonBytes(proof)]])), /Deployment window/));
  return results;
}

try {
  assert(process.argv.slice(2).every(a => a === '--self-test'), 'Usage: node scripts/verify-october-recovery.mjs [--self-test]');
  const result = verify();
  if (process.argv.includes('--self-test')) result.negativeControls = selfTest();
  console.log(JSON.stringify({ passed: true, ...result, limits: [
    'Consistency and archive integrity only; raw provider response hashes are recorded but full private responses are not published.',
    'Control-plane deployment history is not per-request attestation; recovered maps are not claimed identical to originally uploaded map files.',
    'This does not recover unsaved hosted intermediate observations or the pre-correction external Node runner revision; the entire backup image has not been verified.'
  ] }, null, 2));
} catch (error) {
  console.error('October recovery verification failed: ' + error.message);
  process.exitCode = 1;
}
