# Hosted recovery completion: 2 December 2026

**Later archival recovery on 2 December:** the [October recovery supplement](OCTOBER_ARCHIVE_RECOVERY_20261202.md) records recovered original Worker source/deployment history, backup logs and local traces. It narrows the historical source-mapping gap; the earlier Node controller and individual hosted response snapshots remain unlocated. This does not alter the new December experiment records below.

**Result:** both fresh Cloudflare-hosted scenarios passed against the actual Stripe test API. One recovered after the application had stored the successful payment receipt. The other withheld the successful provider response, preserved an unknown outcome across two Durable Object resets, and resolved it through a read-only Pi reconciliation tool. Each operation produced exactly one matching GBP 1.00 test PaymentIntent in the complete recorded provider windows. [Receipt result][receipt] · [Response-loss result][loss]

This execution completes the corrected hosted run, provider response-loss reconciliation and truthful recovered-output checks requested in the 2 December review. It adds two new test payments to the two October cases. The October assertion failure, subsequent same-operation readback and historical provenance qualifications remain unchanged. [October execution](execution-20261022.md) · [Case study](case-study.md)

## Scope and identities

The pinned runtime is Agents 0.28.1 / Pi Durable 1.3.0, with Wrangler 4.151.1. The real PiHarness runs a deterministic faux model, so these experiments used no paid LLM inference. The frozen plan limits the work to two fixed operations, 100p (GBP 1.00) each, the configured test account and a three-hour effect window. Stripe requests explicitly use API version `2026-11-18.endive`. [Run plan][plan] · [Runtime source][source] · [Lockfile][lock]

| Scenario | Operation ID | Stripe PaymentIntent | Runner period, UTC | Result |
| --- | --- | --- | --- | --- |
| Stored receipt | `lab-20261202-receipt-d1f5830a` | `pi_3UiBUeGbPfXt7ec50bVcfIx1` | 11:14:35.518–11:14:47.521 | Passed; 100 observation records |
| Response withheld | `lab-20261202-response-loss-81e9ce86` | `pi_3UiBUsGbPfXt7ec50Tzsm0KV` | 11:14:47.564–11:15:05.151 | Passed; 110 observation records |

Both objects have `status=succeeded`, `amount=100`, `amount_received=100`, `currency=gbp`, `livemode=false` and the expected `metadata.lab_operation`. No real money moved. The runner's provider scans and a later separate Stripe connector GET agree on these fields. [Receipt result][receipt] · [Response-loss result][loss] · [Connector readback][connector]

## Stored receipt: a complete corrected hosted run

The runner first checked a fresh Pi session, empty gateway counters, rejection of an unauthorised request, the deployed gateway's configured credential, and the expected Stripe account and test mode. A direct provider listing found no PaymentIntent for the fresh operation. It then admitted the operation once.

The unsafe payment tool received the successful gateway receipt and paused before completing its tool result. The runner reset the gateway, verified a different gateway instance and the same durable receipt, then reset the agent. The replacement Pi instance reported the unsafe tool as interrupted. Its safe status tool read the ledger, and the final assistant message matched the original PaymentIntent:

> Payment succeeded: pi_3UiBUeGbPfXt7ec50bVcfIx1 (GBP 1.00, test mode). The payment tool was interrupted. No second payment was sent.

Submitting the original operation again returned `accepted: false`. A controlled request to the gateway for the already attempted operation returned the existing receipt. An explicit reconciliation operation used the safe read-only reconciliation tool and reported the same payment. Both subsequent duplicate checks also returned the existing outcome without a new Stripe creation attempt. The full sequence, including the intentional reset errors and changed instance IDs, is retained. [Receipt observations][receipt-raw] · [Receipt result][receipt]

## Response loss: keep uncertainty until provider readback resolves it

This scenario inserted a private relay between the gateway and Stripe. The relay was configured to persist Stripe's successful response and hold its acknowledgement for 10 seconds; the gateway had a 3-second response deadline. The retained witness establishes that Stripe's successful response existed before the gateway deadline:

| Observation, UTC | Retained evidence |
| --- | --- |
| 11:14:50.674 | Relay reserved its one provider POST after account/test-mode checks |
| 11:14:51.386 | Relay persisted the successful Stripe response for `pi_3UiBUsGbPfXt7ec50Tzsm0KV` |
| 11:14:52.850 | Gateway recorded `Controlled response-loss deadline exceeded after 3000ms` |
| 11:14:56.045 | Gateway reset returned the intentional ledger-crash error |
| 11:14:56.448 | Agent reset returned the intentional unknown-outcome crash error |

The success witness preceded the deadline diagnostic by **1.464 seconds**. This is evidence of a provider effect before the application lost its acknowledgement. The configured 10-second hold is a fault-injection setting; the retained acceptance does not claim to measure the complete delayed-response latency. The relay recorded one forward attempt. [Response-loss result, `faultWitness` and `beforeCrash`][loss] · [Raw observations][loss-raw] · [Relay source][relay-source]

At the boundary, the gateway had persisted `status: "attempt_committed"` and `id: null`. That record survived reconstruction of the gateway. The replacement agent's safe status read still saw an unknown outcome, and Pi's original unsafe tool execution count remained one. The first recovered assistant message was:

> Payment outcome unknown for lab-20261202-response-loss-81e9ce86. The payment tool was interrupted. No second payment was sent. Reconciliation is required.

At this point, a duplicate Pi admission was rejected and the gateway duplicate probe returned HTTP 409. The gateway kept the attempted operation unresolved and made no second Stripe creation request. The runner retained three complete state samples before reconciliation. The separately captured relay witness and driver provider listing were used to score the experiment; their known PaymentIntent ID was not supplied to Pi's recovery tool. [Response-loss result, `initialRecovery`, `probeBeforeReconciliation` and `samplesBeforeReconciliation`][loss]

The runner then submitted the explicit operation `lab-20261202-response-loss-81e9ce86-reconcile`. Pi called the replay-safe `stripe_payment_reconcile` tool, which performed a GET-based gateway reconciliation. The gateway enumerated Stripe PaymentIntents within the recorded window, matched the operation metadata and stored the original successful receipt. The final assistant message became:

> Payment succeeded: pi_3UiBUsGbPfXt7ec50Tzsm0KV (GBP 1.00, test mode). The payment tool was interrupted. No second payment was sent.

A further gateway duplicate probe returned HTTP 200 with that receipt. The original unsafe tool's `providerReceipt` remained null; the recovered payment evidence came from `lastPaymentObservation`, recorded by the safe read. Three final state samples retained the successful receipt, its agreement with provider readback and unchanged creation count. [Response-loss result, `reconciliation` and `finalSamples`][loss]

## Acceptance checks and what they establish

Both runs finished with one unsafe payment-tool execution, one status-tool execution and one reconciliation-tool execution. The gateway request count reached **three** because the runner deliberately probed the existing operation twice. Its Stripe creation-attempt counter remained **one**. The initial request and both duplicate probes therefore have distinct, visible counts; a gateway request is not equated with a new provider effect. [Receipt result][receipt] · [Response-loss result][loss]

The runner performed four direct, GET-only provider enumerations per scenario: before admission, at the crash boundary, after the first duplicate checks and after reconciliation and the final duplicate checks. It retained query bounds, page IDs, completion flags, relevant metadata and all matching objects regardless of status. Each actual enumeration completed on one page with no further page; pagination rejection paths are covered by negative tests. The pre-admission scan contained zero objects for that scenario's operation; each later scan contained exactly one successful matching object. These are bounded observations at the recorded times. [Receipt observations][receipt-raw] · [Response-loss observations][loss-raw] · [Acceptance tests][acceptance-tests]

The transcript checks inspect actual Pi `EntryRecord` messages. They require the interrupted unsafe tool result to precede the relevant safe tool call and matching result, and require the final assistant text to equal the accepted `/result` text. Reconciliation checks start after the new reconciliation user request. Negative cases cover duplicate provider objects, incomplete pagination, absent or wrong receipts, false success or failure wording, a false final assistant message and swapped event ordering. A no-network test using the pinned Pi Harness and MemoryStorage validates the actual transcript schema and narration contract; it makes no additional crash or payment claim. [Acceptance implementation][acceptance] · [Acceptance tests][acceptance-tests] · [Pi schema regression][transcript-test]

A separate Stripe connector GET at 11:16:13.851 UTC retrieved both known payment IDs from the expected account in test mode and confirmed their amounts, status and operation metadata. That check corroborates the objects' identity and outcome. It was a known-ID read, so the driver's complete-window lists remain the payment-count evidence. Both access paths were operated under the owner's account with AI assistance. [Connector readback][connector]

## Source and deployed-runtime provenance

Runtime source was frozen at [`9a188894aa5d862a049ad8577b4fa7f342d37083`][source] before deployment. The retained build manifest records the source commit, dependency-lock hash, plan hash, exact deployment configuration and bundled modules. The provenance helper correction is separately identified as [`46f36ac795f867cc2bd1ed0f43eacaf5b46b1ee5`][verifier-source]. [Build manifest][build]

The successful snapshot, taken from 11:13:07.758 to 11:13:39.322 UTC before either payment run, checked all five active Workers. Deployed executable JavaScript matched the retained build bytes exactly. The helper also checked version bindings and runtime configuration. Uploaded source maps have different bytes after path remapping; their original and uploaded hashes are retained, and embedded source contents matched. This does not assert byte identity for the source maps. [Verified deployment snapshot][snapshot]

| Worker role | Active version at execution |
| --- | --- |
| Receipt gateway | `dc396159-41da-4501-a61d-93dcdaed6287` |
| Receipt agent | `ae649b72-3559-4518-a9bb-3aca3104f09b` |
| Response-loss relay | `c4f7f27f-16ce-4fd5-812b-06f8548e8bc5` |
| Response-loss gateway | `0145bbaa-108f-498a-8b55-e9fc1f8d3e67` |
| Response-loss agent | `b4a39609-73cc-467c-ad4b-15fc042a02e6` |

A post-run Cloudflare API read confirmed the same five versions remained active before cleanup. The records establish the deployed runtime before and after the observed tests; they are owner-collected provider API exports. [Post-run versions][post-run]

The initial provenance snapshot failed because its parser expected one uploaded module and encountered the source-map part. That failure is retained. The verification helper was corrected, a complete snapshot passed, and only then were the payment runs started. A later optional relay-witness GET returned Cloudflare HTTP 403/error 1010; that observation is also retained separately and did not supply any passing acceptance evidence. [Initial snapshot failure][snapshot-failed] · [Optional GET failure][optional-get]

## Validation, preservation and cleanup

Before execution, all **90 Node tests** passed, TypeScript checking passed, and the historical evidence verifier passed **250 checks across 45 manifest entries**. The retained validation receipt names the runtime and verification commits and hashes each log. [Validation results][validation] · [Node log][node-log] · [Historical verifier log][archive-log]

The 32 historical source/configuration/dependency entries now have frozen copies under `archive/2026-10-22/`, extracted from `ef235c267da51867b042a43e0cc8323781c19991` and checked against the original manifest. The 13 original documentation/evidence entries and the historical manifest remain unchanged. `node scripts/verify-evidence.mjs` verifies that October archive; it does not silently treat the evolving December runtime as the code used in October. December observations and deployment records are separately linked here. [Archive explanation](../archive/2026-10-22/README.md) · [Evidence guide](evidence-guide.md)

Cleanup completed at 11:19:05.720 UTC. The five temporary Workers were deleted, and provider API readback verified all five absent. The retained cleanup receipt identifies the same frozen plan and each removed Worker. These deployments are no longer available as a running demo. [Cleanup receipt][cleanup]

## Offline recheck of the December exports

From the repository root with Node 24, run:

```sh
node scripts/verify-recovery-completion.mjs --self-test
```

The checker verifies the [76-file evidence manifest](evidence/hosted-recovery-completion-20261202/manifest.json), both results and raw Pi transcripts, 210 journal observations and 95 paired HTTP exchanges, all five runtime module hashes, the version records before and after execution, connector readback and all five cleanup GET 404s. Four in-memory negative controls reject a duplicate provider object, false narration, an unsafe replay count and altered runtime bytes. It makes no network requests and verifies retained-record consistency, not live provider authentication. [Verifier](../scripts/verify-recovery-completion.mjs)

The receipt journal retains a host wall-clock regression of 2,536 ms during preflight, at sequence 4. Sequence numbers establish journal order; its UTC and elapsed timestamps are preserved as observed and are not claimed to be monotonic. The response-loss timing comparison above uses the retained Cloudflare relay and gateway timestamps. [Receipt journal][receipt-raw]

## Interpretation

The two runs demonstrate the intended application behaviour on the pinned Pi 1.3 baseline: persist an attempted external operation, prevent automatic resubmission while its outcome is unknown, and use a safe read to establish and explain the provider outcome. They also demonstrate a complete fresh hosted run with corrected crash acceptance and a controlled response-loss case using actual Stripe test payments.

The sample is two new operations. Resets and response withholding were deliberate; the model was deterministic. The duplicate provider POST was blocked at the application gateway, so these runs do not measure Stripe's response to a repeated creation request or idempotency-key expiry. They do not establish real-money settlement behaviour, arbitrary-model recovery, universal exactly-once fulfilment or the separate Pi 1.4 terminal-abort result. The October evidence keeps its original limits. [Case study](case-study.md) · [Pi 1.4 observation](PI14_HOSTED_LIFECYCLE_OBSERVATION_20261113.md)

[receipt]: evidence/hosted-recovery-completion-20261202/receipt/result.json
[receipt-raw]: evidence/hosted-recovery-completion-20261202/receipt/observations.jsonl
[loss]: evidence/hosted-recovery-completion-20261202/response-loss/result.json
[loss-raw]: evidence/hosted-recovery-completion-20261202/response-loss/observations.jsonl
[connector]: evidence/hosted-recovery-completion-20261202/stripe-connector-readback.json
[plan]: ../experiments/hosted-recovery-completion-20261202/run-plan.json
[source]: https://github.com/AyobamiH/pi-durable-stripe-crash-lab/commit/9a188894aa5d862a049ad8577b4fa7f342d37083
[lock]: https://github.com/AyobamiH/pi-durable-stripe-crash-lab/blob/9a188894aa5d862a049ad8577b4fa7f342d37083/package-lock.json
[relay-source]: https://github.com/AyobamiH/pi-durable-stripe-crash-lab/blob/9a188894aa5d862a049ad8577b4fa7f342d37083/src/stripe-response-loss-relay.ts
[acceptance]: https://github.com/AyobamiH/pi-durable-stripe-crash-lab/blob/9a188894aa5d862a049ad8577b4fa7f342d37083/scripts/recovery-acceptance.mjs
[acceptance-tests]: https://github.com/AyobamiH/pi-durable-stripe-crash-lab/blob/9a188894aa5d862a049ad8577b4fa7f342d37083/scripts/recovery-acceptance.test.mjs
[transcript-test]: https://github.com/AyobamiH/pi-durable-stripe-crash-lab/blob/9a188894aa5d862a049ad8577b4fa7f342d37083/scripts/recovery-transcript.test.mjs
[verifier-source]: https://github.com/AyobamiH/pi-durable-stripe-crash-lab/commit/46f36ac795f867cc2bd1ed0f43eacaf5b46b1ee5
[build]: evidence/hosted-recovery-completion-20261202/deployment/build-manifest.json
[snapshot]: evidence/hosted-recovery-completion-20261202/deployment/snapshots/20261202T111307758013Z/snapshot.json
[snapshot-failed]: evidence/hosted-recovery-completion-20261202/deployment/snapshots/20261202T110947735916Z/snapshot.json
[post-run]: evidence/hosted-recovery-completion-20261202/deployment/post-run-versions.json
[optional-get]: evidence/hosted-recovery-completion-20261202/response-loss/final-witness-attempt.json
[validation]: evidence/hosted-recovery-completion-20261202/validation/results.json
[node-log]: evidence/hosted-recovery-completion-20261202/validation/node-tests.txt
[archive-log]: evidence/hosted-recovery-completion-20261202/validation/historical-archive.txt
[cleanup]: evidence/hosted-recovery-completion-20261202/deployment/cleanup-20261202T111905720201Z.json
