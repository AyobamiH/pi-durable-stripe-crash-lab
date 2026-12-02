# October archive recovery — 2 December 2026

The October archive contained recoverable material beyond the files originally published. A read-only search recovered the original hosted Worker code and deployment history from Cloudflare, October Wrangler logs from a retained WSL backup on D:, and additional local runtime records. Older ChatGPT cloud workspaces also retained the original manuscript source package.

This supplement improves the evidence for the **22 October experiments**. It is separate from the [new hosted experiments completed on 2 December](HOSTED_RECOVERY_COMPLETION_20261202.md). Recovery created no payment, invoked no lab runtime endpoint, and made no deployment.

## What changed

| Historical question | Recovered evidence | Current conclusion |
| --- | --- | --- |
| Which application source was present in the three hosted Workers? | Exact original version modules, retained source maps, embedded TypeScript and deployment histories | All three application source files match the October snapshot byte for byte. |
| Are there contemporary deployment logs outside the public archive? | 37 original 22 October Wrangler logs recovered from the D: backup | Yes. Their deployment version IDs corroborate the Cloudflare history. Public copies are explicitly redacted. |
| Are there additional local recovery observations? | Durable Object database/WAL records, 592 trace spans and 38 log rows | Yes. They retain the interrupted tool, the original receipt, and the three local status requests after duplicate submission. |
| Have the individual hosted intermediate response snapshots been recovered? | Current project files, the retained backup, available cloud workspaces and original runner source inspected | No such snapshots were located in the searched material. The runners assert against these responses in memory and save the final combined result. |
| Has the earlier Node runner with the failed marker assertion been recovered? | The backup's runner files compared with the October commit | The recovered files match the corrected snapshot. The earlier executed Node runner revision remains unlocated. |

The hosted **application-source mapping** can therefore be stated more precisely. This does not turn the original failed runner result into a passing execution, reconstruct unrecorded responses, or establish an attestation for every historical build input.

## Original hosted versions recovered from Cloudflare

Cloudflare retained 16 versions across the three original lab Workers. All 16 versions and their 32 modules/maps were captured privately. This public supplement includes the three execution versions named in the [original execution record](execution-20261022.md), their exact recovered JavaScript modules, retained source maps and extracted application sources. The other versions are represented by metadata and source-hash summaries.

| Component | Execution version | Application source compared with `ef235c267da51867b042a43e0cc8323781c19991` |
| --- | --- | --- |
| Agent | `c8b0f468-56a3-40eb-874e-b59441403875` | `src/worker.ts` — 10,211 bytes, identical |
| Gateway | `67bbaa67-08f9-4c68-bfce-bad9c3bec6c8` | `src/hosted-gateway.ts` — 6,302 bytes, identical |
| Webhook | `44c31a6e-3828-4418-8ad8-4175b2706f3c` | `src/hosted-webhook.ts` — 3,262 bytes, identical |

The comparison uses the source-map `sourcesContent` bytes, the separately exported TypeScript and the frozen [October application sources](../archive/2026-10-22/src/). Hashes, retrieval receipts, version metadata and complete single-page deployment histories are in [Cloudflare provenance](evidence/october-recovery-20261202/cloudflare/provenance.json).

Cloudflare records these versions at 100% deployment during the following intervals on 22 October, in UTC:

| Component | Deployment began | Next deployment |
| --- | --- | --- |
| Agent | 19:40:38.010829 | 19:46:54.519028 |
| Gateway | 19:39:47.518321 | 19:46:08.593748 |
| Webhook | 19:40:02.410535 | 19:46:13.134968 |

These intervals contain the recorded hosted payment run, recovery readback and webhook checks. The history is Cloudflare control-plane evidence; it is not independent version attestation attached to each individual request. Earlier recovered gateway source also retains the preflight implementation using `redirect: "error"`; the tested version contains the corrected `redirect: "manual"` implementation.

Retrieval used Cloudflare's documented [Get Worker Version API](https://developers.cloudflare.com/api/resources/workers/subresources/beta/subresources/workers/subresources/versions/methods/get/) with `include=modules,sourcemaps`. Cloudflare retains the source-map fields needed for stack-trace mapping, so the returned map can differ in bytes from the original upload. The claim here concerns the recovered module bytes and the exact embedded application source, not byte identity with the originally uploaded map file. The separate Node test controller is not part of a Worker bundle.

## D: backup recovery

A retained November WSL disk backup still contained the original project's evidence directories and October Wrangler logs, although the current machine's Wrangler log directory begins in November. Relevant files were read through a bounded, seek-based reader opened with read-only file access. The image was not mounted or modified.

All 37 recovered logs belong to the Pi lab and cover the experiment’s 19:xx UTC window on 22 October. They corroborate the gateway, agent and webhook version IDs above. They also preserve three failed local replay-probe starts caused by an unsupported compatibility date; these are separate from the hosted payment result. The source backup also contains `hosted-e2e.mjs` and `hosted-recovery-readback.mjs`; both match the corrected October source snapshot. This is useful preservation evidence, but it does not supply the earlier marker-assertion runner revision.

Original log bytes and hashes are retained privately. The [D: recovery provenance](evidence/october-recovery-20261202/d-backup/provenance.json) identifies each published redacted log, its original hash, redacted hash and transformations. Local proxy secrets, identity and telemetry fields are excluded from the public copies. Recovery did not attempt a full-image integrity verification or a scan of deleted/unallocated disk contents. Unchanged image size and modification time establish a narrower observation than a complete backup-integrity claim.

## Additional local runtime records

The original `lab-work-20261022-local` database and its WAL were preserved before analysis. Queries ran on separate copies. The exports retain five Pi entries, three terminal tasks, one completed submission, five documents and their revisions, plus all 592 stored trace spans and 38 log rows. See [Pi records](evidence/october-recovery-20261202/local/pi-records.json), [durable state](evidence/october-recovery-20261202/local/durable-state.json), [gateway state](evidence/october-recovery-20261202/local/gateway-state.json) and [observability](evidence/october-recovery-20261202/local/observability.json).

The Pi records contain the original interrupted-tool result and the original final text beginning `interrupted or failed:`. Durable state retains the succeeded test-mode receipt for `pi_3UTReLGbPfXt7ec50W8SyVvv` and one tool execution. The separate gateway state retains one gateway request and one Stripe creation request. The stored application phase still reads `provider_accepted_waiting`: it describes where the interrupted tool stopped, not a fresh conclusion that Stripe payment or Pi recovery was still pending.

The trace records show the second local `POST /start` at 19:27:51.960 UTC, followed by three `GET /status` requests at 19:27:52.181, 19:27:52.362 and 19:27:52.541. Each has HTTP 200 and outcome `ok`. This corroborates those **local request occurrences**. The HTTP trace attributes contain method, URL, status and timing information, not response bodies. SQL trace bindings are parameter counts, not the bound state values. These records do not recover the missing hosted response snapshots.

SQLite `json(attributes)` decoded the stored observability JSONB; Node's `v8.deserialize` decoded the Durable Object KV values. [Local recovery provenance](evidence/october-recovery-20261202/local/recovery-provenance.json) records the source hashes and derivation. Filesystem modification times are preserved metadata, not independent attestations of event time.

## Retained ChatGPT cloud material

The older cloud workspace contained `Stripe_Recovery_Manuscript_Source.zip`, created on 22 October and also retained among the saved files. Its SHA-256 is `a2793dfcd232695dee49137f4297638272559b8359d846ab7119e49edc63f284`; all seven entries listed in its internal checksum manifest matched on this recovery pass. It contains the original editable manuscript, contemporary review and original offline verification receipts.

Those receipts concern the previously published 45-file archive and its 250 checks. They are historical document/verification records, not new runtime samples. The contemporary review already noted the corrected runner and unexported intermediate responses. [Cloud search coverage](evidence/october-recovery-20261202/cloud-search.json) records the bounded search and checksum results. Separate Pi 1.4 fixture material found in publication packages is excluded from the October Pi 1.3 Stripe evidence.

## Verification and remaining limits

Run these checks from the repository root:

```sh
node scripts/verify-evidence.mjs
node scripts/verify-october-recovery.mjs --self-test
node scripts/verify-recovery-completion.mjs --self-test
```

The first preserves the original October archive checks. The second checks this supplement's file hashes, source-map/application-source equality, deployment windows and local record relationships, including tampered-evidence negative controls. The third checks the separate December experiments. These are offline consistency checks; they make no provider requests and are not an independent third-party audit.

All three offline checks passed: 45 original October files and 250 checks; 72 recovered supplement files with three tampered-evidence negative controls; and 76 separate December files with their four negative controls. [Validation receipt](october-recovery-validation-20261202.json).

The [supplement manifest](evidence/october-recovery-20261202/manifest.json) covers the recovered public files. Recovery does not erase the original assertion failure, prove a universal exactly-once guarantee, supply the earlier Node controller revision, or manufacture the hosted intermediate response values. It does establish that the original hosted application source and additional contemporary logs were recoverable, and records what remains unlocated after the actual storage search.
