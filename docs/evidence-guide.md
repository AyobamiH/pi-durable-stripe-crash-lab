# Evidence guide: what can be verified

Date: 22 October 2026 · Author: [ayobamih](https://github.com/AyobamiH) · Reader guidance updated 2 December 2026

Read the [case study](case-study.md) for the argument. This guide separates exported observations, source checks and fresh reproduction. The October archive and the [2 December hosted completion](HOSTED_RECOVERY_COMPLETION_20261202.md) are separate evidence sets; the new executions do not alter the historical results.

## Evidence identity

The original execution/source snapshot is commit [ef235c267da51867b042a43e0cc8323781c19991](https://github.com/AyobamiH/pi-durable-stripe-crash-lab/commit/ef235c267da51867b042a43e0cc8323781c19991). GitHub recorded its signature as verified. Commit signatures attribute a snapshot; they do not attest to Stripe or Cloudflare outcomes.

[evidence-manifest.json](evidence-manifest.json) records SHA-256 hashes for the selected original execution records, source, configuration and dependency files. The manifest is versioned with this publication. Historical evidence files have not been edited to improve their results. Its 32 source/configuration/dependency entries are now read from [archive/2026-10-22](../archive/2026-10-22/README.md), frozen from the original commit and checked against the original hashes; its 13 documentation/evidence entries remain at their original paths. Current source changes are outside this historical manifest.

Run from the repository root with Node 24:

```sh
node scripts/verify-evidence.mjs
```

No dependencies, secrets or network access are required. A pass means that the selected files match the manifest and the checked relationships agree. It does not contact either provider, recreate the historical run, or establish independent third-party verification.

## October claim-to-evidence map

| Claim | Fields to inspect | Primary evidence | Limit |
| --- | --- | --- | --- |
| Local payment used the Stripe test API | mode, providerVerification, providerId, toolExecutions, gatewayRequests, stripeCreateRequests | [local-stripe.json](https://github.com/AyobamiH/pi-durable-stripe-crash-lab/blob/ef235c267da51867b042a43e0cc8323781c19991/docs/evidence-20261022/local-stripe.json) | The JSON is the runner's exported summary |
| Hosted payment preceded the deliberate reset | before.phase, before.providerReceipt, crashResponse | [hosted-initial-assertion-failed.json](https://github.com/AyobamiH/pi-durable-stripe-crash-lab/blob/ef235c267da51867b042a43e0cc8323781c19991/docs/evidence-20261022/hosted-initial-assertion-failed.json) | passed remains false because the original assertion failed |
| A new instance recovered the same operation | before.instanceId != after.instanceId; terminal.text; matching providerId | [hosted-recovery-readback.json](https://github.com/AyobamiH/pi-durable-stripe-crash-lab/blob/ef235c267da51867b042a43e0cc8323781c19991/docs/evidence-20261022/hosted-recovery-readback.json) | Instrumented reset; not a naturally occurring outage |
| Duplicate application admission was rejected | duplicate.accepted=false; gatewayAfter counters remain one | [hosted recovery](https://github.com/AyobamiH/pi-durable-stripe-crash-lab/blob/ef235c267da51867b042a43e0cc8323781c19991/docs/evidence-20261022/hosted-recovery-readback.json) | Same operation ID; arbitrary new operations are outside the test |
| Both payments succeeded at Stripe | local/hosted id, status, amount, amount_received, currency, livemode, metadata | [Stripe readback](https://github.com/AyobamiH/pi-durable-stripe-crash-lab/blob/ef235c267da51867b042a43e0cc8323781c19991/docs/stripe-independent-readback-20261022.json) | Owner-account readback through a separate access path; not a public provider attestation |
| The queried window returned only the two expected objects | completeListForRunWindow.payments and has_more=false | [Stripe readback](https://github.com/AyobamiH/pi-durable-stripe-crash-lab/blob/ef235c267da51867b042a43e0cc8323781c19991/docs/stripe-independent-readback-20261022.json) | Observation at checkedAt; no assertion about future objects |
| Before-request failure sent no payment request | gatewayRequests=0; stripeCreateRequests=0 | [before-request.json](https://github.com/AyobamiH/pi-durable-stripe-crash-lab/blob/ef235c267da51867b042a43e0cc8323781c19991/docs/evidence-20261022/before-request.json) | Fixture scenario |
| Replay policy behaved differently | unsafe calls=1/outcome=interrupted; safe calls=2/outcome=completed | [replay-comparison.json](https://github.com/AyobamiH/pi-durable-stripe-crash-lab/blob/ef235c267da51867b042a43e0cc8323781c19991/docs/evidence-20261022/replay-comparison.json) | Read-only fixture; no safely replayed payment was attempted |
| Webhook record converged after repeated deliveries | deliveries 1→3; same PaymentIntent; one event ID | [webhook.json](https://github.com/AyobamiH/pi-durable-stripe-crash-lab/blob/ef235c267da51867b042a43e0cc8323781c19991/docs/evidence-20261022/webhook.json) | Two duplicates were signed by the runner; downstream fulfilment was not implemented |
| Lab cleanup completed | endpointDeleted; removedSecrets; disabledPublicEndpoints | [cleanup.json](https://github.com/AyobamiH/pi-durable-stripe-crash-lab/blob/ef235c267da51867b042a43e0cc8323781c19991/docs/evidence-20261022/cleanup.json) | Recorded cleanup observation; not continuous monitoring |

## October hosted records for reproduction

The hosted run used operation `lab-work-20261022-hosted-v2` and PaymentIntent `pi_3UTRr4GbPfXt7ec50z2eLbbo`. The exported observations can be read in the following order.

| Stage | Retained observation | Record |
| --- | --- | --- |
| Payment and deliberate reset, 22 October 19:40–19:42 UTC | Successful receipt before tool completion, intentional abort response, replacement instance and the failed marker assertion | [Original failed result](https://github.com/AyobamiH/pi-durable-stripe-crash-lab/blob/ef235c267da51867b042a43e0cc8323781c19991/docs/evidence-20261022/hosted-initial-assertion-failed.json) |
| Follow-up, 19:43 UTC | Interrupted tool result, rejected duplicate submission to Pi, matching final receipts and gateway counters at one | [Recovery observations](https://github.com/AyobamiH/pi-durable-stripe-crash-lab/blob/ef235c267da51867b042a43e0cc8323781c19991/docs/evidence-20261022/hosted-recovery-readback.json) |
| Separate provider query, completed by 19:45:57 UTC | One hosted PaymentIntent with matching operation metadata in the complete exported window | [Stripe readback](https://github.com/AyobamiH/pi-durable-stripe-crash-lab/blob/ef235c267da51867b042a43e0cc8323781c19991/docs/stripe-independent-readback-20261022.json) |
| Cleanup, 19:46 UTC | Temporary webhook deleted, hosted payment/signing secrets removed and public endpoints disabled | [Cleanup receipt](https://github.com/AyobamiH/pi-durable-stripe-crash-lab/blob/ef235c267da51867b042a43e0cc8323781c19991/docs/evidence-20261022/cleanup.json) |

These are selected exported observations. The original failure and follow-up refer to the same payment. The source snapshot includes the corrected runner, and the intermediate receipt samples were not individually exported in the original archive. The [2 December storage recovery](OCTOBER_ARCHIVE_RECOVERY_20261202.md) recovered all three hosted application sources and additional local records; the earlier Node runner revision and individual hosted response samples remain unlocated.

## Three levels of verification

### 1. Public inspection

Anyone can compare the immutable JSON, source, lockfile and manifest. Review the crash injection in [worker.ts](https://github.com/AyobamiH/pi-durable-stripe-crash-lab/blob/ef235c267da51867b042a43e0cc8323781c19991/src/worker.ts), payment admission in [hosted-gateway.ts](https://github.com/AyobamiH/pi-durable-stripe-crash-lab/blob/ef235c267da51867b042a43e0cc8323781c19991/src/hosted-gateway.ts), and assertions in [hosted-recovery-readback.mjs](https://github.com/AyobamiH/pi-durable-stripe-crash-lab/blob/ef235c267da51867b042a43e0cc8323781c19991/scripts/hosted-recovery-readback.mjs).

The original hosted failure and later readback must refer to the same run and PaymentIntent. A reader should reject a success claim that replaces the failed run with an unrelated payment.

### 2. Account-authorised readback

An authorised reader can look up the following PaymentIntents in the originating Stripe sandbox.

- Local PaymentIntent: `pi_3UTReLGbPfXt7ec50W8SyVvv`.
- Hosted PaymentIntent: `pi_3UTRr4GbPfXt7ec50z2eLbbo`.

The two new December objects are receipt-recovery PaymentIntent `pi_3UiBUeGbPfXt7ec50bVcfIx1` and response-loss PaymentIntent `pi_3UiBUsGbPfXt7ec50Tzsm0KV`. Their [separate Stripe connector readback](evidence/hosted-recovery-completion-20261202/stripe-connector-readback.json) records a known-ID GET for each; the complete count evidence is in each December runner's provider enumerations.

The [archived Stripe export](stripe-independent-readback-20261022.json) also records success events `evt_3UTReLGbPfXt7ec50WNlAhtK` (local) and `evt_3UTRr4GbPfXt7ec502cWTQe3` (hosted). By 26 November, both were outside the Event API’s documented 30-day retrieval window. For those events, use the archive. [Stripe Event API](https://docs.stripe.com/api/events/retrieve)

Compare status=succeeded, amount=100, amount_received=100, currency=gbp, livemode=false and the matching lab_operation metadata. The original complete-list query used created.gte=1792697247 and limit=100; the saved result was complete at its recorded checkedAt. A query made later can legitimately include newer payments.

Do not publish API keys, webhook signing secrets or PaymentIntent client secrets. Public IDs alone do not give account access. The redacted export is an operator-authored representation of provider readback, not a cryptographically signed Stripe statement.

### 3. Fresh reproduction

Offline controls can run on a clean checkout using the README commands. A new Stripe/cloud reproduction needs the reviewer's own isolated configuration, expected account, fresh operation IDs, test credentials and deployment resources. The archived configuration intentionally rejects other accounts and scopes.

The October hosted endpoints are disabled and their hosted credentials were removed. The five temporary December Workers were deleted and verified absent in the [December cleanup receipt](evidence/hosted-recovery-completion-20261202/deployment/cleanup-20261202T111905720201Z.json). There is no claim of a continuously available demo or a fresh third-party reproduction. A useful reproduction report should include the commit, lockfile, runtime, compatibility dates, scenario, operation IDs, outcome, failures and redacted provider readback.

## Qualifications of the October evidence

These describe the original October executions. The separate December section below records which follow-up checks were subsequently completed.

- The real-provider sample size is two payment scenarios, one local and one hosted. It is not a statistical reliability estimate.
- Hosted success is a same-operation recovery readback after an assertion failure. At the October closeout, the corrected full runner had not been rerun end to end on a new payment.
- The follow-up posted the same operation ID to the agent. PiHarness rejected admission. Three further samples checked agent/gateway agreement and the counters. The exported initial and final IDs match. The follow-up saved a separate final observation after those three checks.
- The webhook field businessConsequences is set to one as a stored marker. It cannot establish that an external business action ran only once.
- October lost-response and concurrent-admission checks are mocked unit tests. They are not real Stripe outage trials.
- The hosted success event's pending_webhooks=1 is account-wide metadata. It does not identify the pending endpoint; the lab receiver recorded its original delivery.
- The gateway's stripeCreateRequests is an application attempt counter, incremented before fetch. Provider object readback supplies separate corroboration; the counter alone is not a Stripe request log.
- The final source snapshot includes the corrected hosted runner. The preserved failed execution used its earlier marker assertion; that earlier Node runner revision was not located in the recovery search.
- The original three hosted Worker versions, modules, retained maps and deployment histories were recovered on 2 December. Their embedded application sources match the October snapshot byte for byte. This is recovered provider version/source evidence, not a historical attestation for every build input or individual request. [Recovery provenance](evidence/october-recovery-20261202/cloudflare/provenance.json)
- The October final-answer assertion accepts the faux model's tool-interruption prefix. A provider-reconciled payment explanation was an additional acceptance criterion.
- Separate Stripe enumeration corroborates the original payment count. The automatic hosted runner checks application and gateway state. Full provider enumeration within the runner and a real Stripe response-loss/reconciliation scenario were follow-up work at that closeout.
- Results cover the pinned Agents 0.28.1/Pi 1.3.0 baseline. Current documentation may describe later versions.
- “Independent” means separate readback from the execution harness. The owner and AI assistant conducted both; no external auditor or maintainer endorsement is claimed.

## Hosted completion on 2 December 2026

The two new hosted scenarios both passed against the actual Stripe test API on Agents 0.28.1/Pi 1.3.0. The [dated execution record](HOSTED_RECOVERY_COMPLETION_20261202.md) explains the exact boundaries, operation IDs and recovered text. Each scenario created one new GBP 1.00 test PaymentIntent. The original two October objects are separate.

| December claim | Evidence to inspect | Scope |
| --- | --- | --- |
| Complete corrected hosted receipt run passed | [Receipt result](evidence/hosted-recovery-completion-20261202/receipt/result.json), including changed gateway/agent instances and `passed: true` | Fresh operation; both intentional resets and all duplicate checks completed |
| Stripe success preceded loss of acknowledgement | [Response-loss result](evidence/hosted-recovery-completion-20261202/response-loss/result.json), `faultWitness.witness.observedAt` and gateway deadline diagnostic | Success recorded 1.464 seconds before the 3-second deadline; relay configured for a 10-second hold |
| Unknown outcome survived reconstruction and was reconciled safely | Same result: `gatewayAfterCrash`, `initialRecovery`, `probeBeforeReconciliation`, `reconciliation` | ID null and duplicate HTTP 409 before reconciliation; original successful receipt and HTTP 200 afterwards |
| Final assistant output matches payment evidence | Raw transcripts inside [receipt observations](evidence/hosted-recovery-completion-20261202/receipt/observations.jsonl) and [response-loss observations](evidence/hosted-recovery-completion-20261202/response-loss/observations.jsonl) | Interrupted unsafe tool precedes safe read; final assistant text equals accepted result; unknown output preserved before reconciliation |
| Exactly one matching object per operation in each completed post-effect scan | `providerAtBoundary`, `providerAfterFirstDuplicate`, `providerFinal` and all page/query records in each result/journal | All statuses included, metadata matched, complete windows; actual scans each used one page |
| Separate access path corroborated both objects | [Stripe connector readback](evidence/hosted-recovery-completion-20261202/stripe-connector-readback.json) | Known-ID GET at 11:16:13.851 UTC; owner account, not a separate full enumeration |
| Deployed executable modules match frozen source builds | [Build manifest](evidence/hosted-recovery-completion-20261202/deployment/build-manifest.json), [verified snapshot](evidence/hosted-recovery-completion-20261202/deployment/snapshots/20261202T111307758013Z/snapshot.json), [post-run versions](evidence/hosted-recovery-completion-20261202/deployment/post-run-versions.json) | Exact JavaScript bytes; remapped source maps retain separate hashes and matching embedded source contents |
| Tests and cleanup completed | [Validation](evidence/hosted-recovery-completion-20261202/validation/results.json), [cleanup](evidence/hosted-recovery-completion-20261202/deployment/cleanup-20261202T111905720201Z.json) | 90 Node tests, typecheck, 250 historical archive checks; all five temporary Workers verified absent |

The receipt journal contains 100 records and the response-loss journal contains 110. Every HTTP request and response was retained before the associated assertions, with credential/client-secret fields redacted. Three full state samples are preserved before reconciliation and three afterwards. The summary results and raw journals provide both the asserted conclusions and their underlying observations.

The final counters are one unsafe tool execution and one Stripe creation attempt per operation. Gateway requests are three because each scenario includes two direct probes of the existing operation. The duplicate provider POST is blocked at the gateway; the experiment does not send a second creation request to Stripe to test Stripe's own idempotency response.

Runtime source is [9a188894aa5d862a049ad8577b4fa7f342d37083](https://github.com/AyobamiH/pi-durable-stripe-crash-lab/commit/9a188894aa5d862a049ad8577b4fa7f342d37083). The provenance helper correction is [46f36ac795f867cc2bd1ed0f43eacaf5b46b1ee5](https://github.com/AyobamiH/pi-durable-stripe-crash-lab/commit/46f36ac795f867cc2bd1ed0f43eacaf5b46b1ee5). The failed initial source-map snapshot is retained; the corrected full deployment snapshot passed before either payment run. An optional post-run GET returned HTTP 403 and is retained separately. Neither observation is omitted or substituted for passing evidence. [Execution details](HOSTED_RECOVERY_COMPLETION_20261202.md#source-and-deployed-runtime-provenance)

These results complete the scoped Pi 1.3 follow-up experiments. They retain the sample-size, deliberate-fault and deterministic-model limitations, and do not establish the separate Pi 1.4 terminal-abort result. Public exports are owner-collected observations with source and hash checks; they are not Stripe-signed outcome attestations or a third-party audit. The historical verifier command above covers October only.

### Offline December verification

Run the separate December checker with Node 24:

```sh
node scripts/verify-recovery-completion.mjs --self-test
```

It verifies [all 76 exported files](evidence/hosted-recovery-completion-20261202/manifest.json), the two payment traces and transcripts, the five runtime-module hashes, unchanged recorded versions and cleanup. Four in-memory tamper checks must fail. This is an offline consistency check, with no credentials, dependencies or provider requests. The checker reports a preserved 2,536 ms host wall-clock regression at receipt observation 4; journal sequence numbers establish order. [Verification implementation](../scripts/verify-recovery-completion.mjs)

## Useful review feedback

A reproduction, a counterexample with an exact failure boundary, or a correction to the claimed evidence strength is more valuable than an unqualified success badge. File a focused issue in this repository with a commit and redacted evidence. Do not disclose credentials or other account data.

## October publication validation

[Publication validation](publication-validation-20261022.json) records the new offline checks, TypeScript check and unit-test rerun. Negative controls confirm that the archive checker rejects both changed bytes and a mismatched payment ID even when its file hash is updated. This validation created no new payment or hosted recovery run.

## October recovery supplement: 2 December 2026

[The recovery report](OCTOBER_ARCHIVE_RECOVERY_20261202.md) documents the retained Cloudflare versions, D: backup logs, local Pi database and trace exports, cloud manuscript package, transformations and search limits. The original 45-file archive remains unchanged. Run `node scripts/verify-october-recovery.mjs --self-test` to verify the separately hashed supplement without credentials or network access.
