# The payment succeeded. The agent crashed. What should recovery do?

**A fault-injection case study with Cloudflare PiHarness and Stripe test mode**

By [ayobamih](https://github.com/AyobamiH) · 22 October 2026 · Methods clarified 26 November and 2 December 2026 · Hosted follow-up completed 2 December 2026

Baseline: `agents@0.28.1`, `@earendil-works/pi-durable@1.3.0` · [Evidence commit](https://github.com/AyobamiH/pi-durable-stripe-crash-lab/commit/ef235c267da51867b042a43e0cc8323781c19991)

## The October result

Two separate GBP 1.00 Stripe **test-mode** PaymentIntents succeeded: one during a local Wrangler crash/restart experiment and one in a hosted Cloudflare Durable Object experiment. In each observed recovery, the unsafe Pi tool was reported as interrupted, its recorded execution count remained one, and PiHarness rejected a duplicate submission of the original operation ID. Stripe readback found the two expected payment objects. No real money moved.

The hosted test required a correction to the test runner's acceptance assertion. Its initial failed result is preserved alongside successful readback of the **same payment**. This matters to how the result should be interpreted.

This is a small, version-pinned integration case study. It supports the documented replay behaviour in the tested scenarios; it does not establish a new Pi defect, universal exactly-once execution or a first-of-its-kind discovery.

Start with the [execution record][execution], [local result][local], [hosted result][hosted] and [Stripe readback][stripe]. The companion [evidence guide](evidence-guide.md) explains which claims a public reader can check and which require account access.

**2 December update:** two fresh hosted Stripe test payments completed the corrected recovery run and a controlled provider-response-loss scenario. The latter recovered with an explicit unknown outcome, then used a safe read-only Pi tool to reconcile the original successful payment. Both runs verified the final assistant text against the raw Pi transcript and provider evidence. The [dated completion record](HOSTED_RECOVERY_COMPLETION_20261202.md) contains the new results and deployment provenance; the October record below retains its original qualifications.

**October archive recovery, 2 December:** the original hosted modules, retained source maps and deployment histories were recovered from Cloudflare; October Wrangler logs were recovered from a D: backup. All three hosted application source files match the October commit byte for byte. Additional local traces retain the three status-request occurrences, but neither the individual hosted response bodies nor the earlier Node runner revision has been located. [Recovery scope, evidence and remaining limits](OCTOBER_ARCHIVE_RECOVERY_20261202.md).

## The question came from a publishing system

The original engineering question was whether Pi Durable could improve recovery in Post-Once and a wider website estate.

A publishing system can send a post successfully and then lose the response. A payment integration can create a payment successfully and then lose the agent's progress. In both cases, “the process failed” does not tell us whether the external action happened.

The experiment focused on a narrower question:

> After Stripe accepts a payment, but before the Pi tool returns its result, what happens if the agent crashes and resumes?

Stripe was useful because its API objects and events provide another place to inspect the outcome. A fixture can exercise control flow; a Stripe test object also exercises the actual provider boundary. Test mode still does not represent real-money settlement, customer authentication or bank failure behaviour.

## What was already known

Cloudflare already documents the distinction: a replay-safe tool may run again after interruption; an unsafe tool is reported as interrupted so the model can decide what to do next. The [Pi extension documentation](https://developers.cloudflare.com/agents/harnesses/pi/extensions/#mark-tools-replay-safe) describes that contract.

The value here is making one integration boundary inspectable: pinned source, explicit crash points, separate ledgers, provider object IDs, failed attempts and readback checks. A review of public documentation cannot establish what Cloudflare has tested internally, and this study makes no such claim.

On 22 October, Cloudflare [announced Agents 0.30.0 with Pi 1.4](https://developers.cloudflare.com/changelog/post/2026-10-22-pi-harness-pi-1-4/). Those versions are **not covered** by this baseline. Pi 1.4 migrates existing session storage to a schema that Pi 1.3 cannot reopen. Separate stores or an intact pre-upgrade copy preserve the Pi 1.3 baseline for comparison.

## The October experiment

The lab uses the real PiHarness with a deterministic faux model. That removes paid LLM inference and makes the requested tool sequence predictable. It also limits the conclusion: the experiment does not test how a production model might react to an interrupted result or propose a new operation.

The locked dependencies include Agents 0.28.1, Pi Durable 1.3.0, Pi AI 1.3.0 and Wrangler 4.151.1. See the [lockfile][lock].

The hosted arrangement separates three responsibilities:

| Component | Responsibility | Payment authority |
| --- | --- | --- |
| Agent Worker and Pi session | Admit the fixed operation; run the unsafe tool; recover its transcript | No Stripe API key |
| Private gateway and PaymentLedger | Record an attempt; enforce account, amount and operation scope; call Stripe; retain the receipt | Test key, service-binding access only |
| Webhook receiver and WebhookLedger | Verify the signed event; retain delivery and payment records | Webhook signing secret only |

The critical interval is between provider success and completion of the tool result:

```mermaid
sequenceDiagram
    participant R as Test runner
    participant P as Pi session
    participant G as Payment ledger
    participant S as Stripe test API
    R->>P: Admit fixed operation
    P->>G: Request payment
    G->>G: Commit attempt
    G->>S: Create and confirm PaymentIntent
    S-->>G: Succeeded and payment ID
    G->>G: Store receipt
    G-->>P: Return receipt
    Note over P: Tool waits before returning
    R->>P: Inject crash after acceptance
    Note over P: Restore same durable session
    R->>P: Inspect recovered result
    P-->>R: Unsafe tool interrupted
    R->>G: Inspect recorded outcome
    G-->>R: Existing payment receipt
```

The runner inspects the gateway through the protected agent control route. Pi does not automatically reconcile Stripe payments in the October experiment.

The local experiment kills its own Wrangler process group with SIGKILL and restarts against the same persistence. The hosted experiment invokes `DurableObjectState.abort()` after provider acceptance. Cloudflare [documents abort as immediately resetting the object](https://developers.cloudflare.com/durable-objects/api/state/#abort). This is a deliberate reset, not a measurement of a naturally occurring outage.

## What the October evidence says

| Experiment | Recorded result | Evidence |
| --- | --- | --- |
| Local, real Stripe test API | One tool execution, one request to the gateway and one Stripe creation attempt counted by the gateway. Pi reported the unsafe tool as interrupted after restart. | [Local JSON][local] |
| Hosted, real Stripe test API | Instance changed; terminal interrupted-tool result; matching receipts; duplicate operation rejected; counts stayed at one | [Recovery JSON][hosted] |
| Before-request crash, fixture | One interrupted tool; zero gateway and Stripe creation requests | [Before-request JSON][before] |
| Read-only replay control | Unsafe: one call and interruption. Safe: two calls and completion | [Replay JSON][replay] |
| Hosted webhook | Original delivery plus two test-generated signed replays; one payment marker and one event ID retained | [Webhook JSON][webhook] |
| Separate Stripe readback | Two succeeded GBP 1.00 test PaymentIntents; both matched the expected operation metadata | [Readback JSON][stripe] |

The payment identifiers are:

| Run | PaymentIntent | Operation |
| --- | --- | --- |
| Local | `pi_3UTReLGbPfXt7ec50W8SyVvv` | `lab-work-20261022-local` |
| Hosted | `pi_3UTRr4GbPfXt7ec50z2eLbbo` | `lab-work-20261022-hosted-v2` |

The exported provider-window list contains those two objects with `has_more: false`. This is a bounded observation made at 19:45:57 UTC on 22 October, not a claim that no future payment could ever be created.

After the duplicate submission, the [hosted runner][readback-runner] sampled the agent and gateway three times. At each sample it checked that their receipts agreed for the operation and that all three counters equalled one. The original archive retains the initial and final PaymentIntent IDs, which match. It contains no individual snapshots for the three intermediate checks; none were located in the later [storage recovery](OCTOBER_ARCHIVE_RECOVERY_20261202.md).

## The failed assertion is part of the result

On the first hosted attempt, the gateway received one payment request and recorded an attempt. The runtime rejected the gateway’s redirect setting during its account checks, before it sent a Stripe creation request. The gateway was updated to handle redirects manually and check the response status. [Preflight diagnostic](https://github.com/AyobamiH/pi-durable-stripe-crash-lab/blob/ef235c267da51867b042a43e0cc8323781c19991/docs/evidence-20261022/hosted-preflight-diagnostic.json)

In the subsequent payment run, Stripe succeeded and the deliberate abort returned its expected error. A replacement object had a different instance ID. However, the runner waited for a marker written just before abort; that marker was absent, and the runner reported failure.

The original [failed result][failed] records the intentional reset. The follow-up checked the replacement instance, terminal transcript and receipts, then sent `POST /start` with the original operation ID. PiHarness returned `accepted: false`. The gateway’s request and Stripe creation-attempt counters stayed at one. The duplicate never reached Stripe, so this run did not exercise Stripe’s response to a second creation request using the same idempotency key. The corrected full hosted runner was not rerun with a new payment during the October closeout. [Follow-up runner][readback-runner]

That is narrower, more useful evidence than silently presenting the original run as green. An observation written at the crash boundary should not be the only oracle used to establish recovery.

## What the webhook test actually proves

The receiver recorded Stripe's original `payment_intent.succeeded` event. The runner then signed and submitted two HTTP replays of that original payload. An invalid signature was rejected.

The result was three deliveries, one event ID and one stored payment marker. The field named `businessConsequences` remains one because the [handler assigns that marker][webhook-source]. It does **not** count calls to a real fulfilment system. This test therefore supports signature handling and convergence of the lab's stored record, not exactly-once order fulfilment, email delivery or entitlement creation.

The duplicate requests came from the test runner, not Stripe's automatic retry scheduler. Stripe's [webhook guidance](https://docs.stripe.com/webhooks#handle-duplicate-events) explains why duplicate handling is necessary. Separate-event duplicates, out-of-order delivery and a crash between downstream fulfilment and acknowledgement remain untested here.

## Why stopping replay is only one layer

The gateway commits an attempt before the outbound request. An existing successful operation returns its receipt; an attempt with an uncertain outcome is not blindly retried. The [gateway implementation][gateway] makes that trade-off visible.

This favours avoiding a second effect over automatic progress. If the provider outcome is unknown, an operator or reconciliation mechanism still needs to establish what happened. The October real-provider experiments crashed after a successful receipt was available; the October lost-response coverage was a mocked unit test. The December follow-up below adds an actual Stripe test payment with a deliberately withheld response.

A stable business operation ID ties the application request, ledger, Stripe idempotency key and metadata together. Stripe idempotency supplies an additional boundary. For API v1, Stripe documents that keys can be removed once at least 24 hours old; reusing a pruned key can create a new request. Its [idempotency documentation](https://docs.stripe.com/api/idempotent_requests) is a reason to retain business-level state rather than treating provider key retention as a permanent ledger.

An unsafe tool policy also does not stop a real model from asking for a *different* operation later. Authorisation and business identity need to remain application responsibilities.

## Recovery wording and uncertain outcomes

The October faux-model response begins `interrupted or failed:`. The model copies Pi's tool error into that response, and the runner checks the prefix. The assertion checks the expected tool-error prefix. At that closeout, acceptance still needed to check whether the final answer correctly explained the independently verified payment outcome and preserved uncertainty while reconciliation was pending. [Model and response logic](https://github.com/AyobamiH/pi-durable-stripe-crash-lab/blob/ef235c267da51867b042a43e0cc8323781c19991/src/worker.ts#L39-L44) · [Recovery assertion][readback-runner]

The local and hosted gateways already derive their idempotency keys from the operation ID. The hosted gateway also holds an uncertain committed attempt across reconstruction, as exercised in its mocked response-loss test. The 2 December review requested acceptance that enumerates PaymentIntents for the operation, preserves query and pagination evidence, and exercises a lost response with an explicit unknown outcome followed by reconciliation. The completed December runs below implement and exercise those criteria. [Local key](https://github.com/AyobamiH/pi-durable-stripe-crash-lab/blob/ef235c267da51867b042a43e0cc8323781c19991/scripts/gateway.mjs#L68-L83) · [Hosted gateway][gateway] · [Response-loss test](https://github.com/AyobamiH/pi-durable-stripe-crash-lab/blob/ef235c267da51867b042a43e0cc8323781c19991/scripts/hosted-gateway.test.mjs#L39-L50) · [Review comment](https://github.com/cloudflare/agents/discussions/2875#discussioncomment-20076293)

## How to inspect or reproduce it

Public readers can inspect the immutable evidence links and run the offline checker from the published checkout:

```sh
node scripts/verify-evidence.mjs
```

That checks SHA-256 hashes and cross-file relationships for the October archive. It makes no network calls and needs no credentials. It verifies the archive's integrity and internal consistency, not the historical truth of a Stripe response. The original source entries are frozen under [archive/2026-10-22](../archive/2026-10-22/README.md), so current runtime development cannot rewrite the code being checked.

The [README][baseline-readme] contains offline reproduction commands and the owner-scoped Stripe setup. After the October experiments, the operator deleted the temporary Stripe webhook, removed the hosted payment and signing secrets, and disabled the public lab endpoints. The durable ledgers were retained. A fresh hosted run needs a new operation ID, isolated deployment configuration and test-mode credentials for the configured sandbox. [Execution and cleanup record][execution]

The October experiment's “independent readback” means a separate Stripe access path, outside the test runner. It was performed under the same owner's account, with AI assistance. It is not an independent third-party audit or a Stripe-signed public attestation. Account holders can re-query the objects; unauthenticated readers cannot. [Verification boundaries](evidence-guide.md) make that distinction explicit.

## What this changes for an application

For Post-Once, the relevant lesson is to preserve the identity and evidence of an attempted publication before deciding whether to retry. A social provider's readback and deduplication capabilities must be tested separately; the Stripe result does not establish them.

PiHarness is relevant when the application needs a durable model-and-tool loop. A deterministic recovery workflow can continue using Durable Objects and an application ledger without introducing a new model loop.

On 22 October, the proposed follow-ups covered later Pi versions, loss of Stripe’s response, and a crash between a downstream webhook action and its acknowledgement.

## Follow-up evidence through 26 November 2026

On 12 November, a GET-only check in the original Stripe sandbox retrieved both October PaymentIntents as successful. A separate attempt to run the corrected hosted experiment under a new operation ID stopped during preflight. The corresponding provider lookup found zero matching PaymentIntents. [Recovery pilot](https://github.com/AyobamiH/pi-durable-stripe-crash-lab/blob/c0415a00ce789a3b840967046dd973b6070ccd0e/docs/RECOVERY_CONTRACT_PILOT_20261112.md)

The November webhook pilot exercised 15 local cases against a cooperating receiver that enforced a unique event ID. Each case ended with one effect in that receiver’s database. On 13 November, a hosted Pi 1.4 replay-safe tool parked after two deliberate interruptions and completed after explicit release and retry. That tool had no Stripe binding. A real Stripe response-loss test, a completed fresh hosted payment run with the corrected runner, and confirmation of terminal abort in the separate Pi 1.4 test remained open in those November records. [Webhook pilot](https://github.com/AyobamiH/pi-durable-stripe-crash-lab/blob/c0415a00ce789a3b840967046dd973b6070ccd0e/docs/RECOVERY_CONTRACT_PILOT_20261112.md#actual-process-kill-webhook-recovery) · [Hosted Pi 1.4 observation](https://github.com/AyobamiH/pi-durable-stripe-crash-lab/blob/c0415a00ce789a3b840967046dd973b6070ccd0e/docs/PI14_HOSTED_LIFECYCLE_OBSERVATION_20261113.md)

## Hosted recovery completed on 2 December 2026

Two new GBP 1.00 Stripe test payments passed complete hosted runs on the same Agents 0.28.1/Pi 1.3.0 baseline. Each run reset both the gateway and agent, verified replacement instance IDs, rejected duplicate Pi admission and retained exactly one matching PaymentIntent in complete provider-window scans. [Execution and evidence](HOSTED_RECOVERY_COMPLETION_20261202.md)

| Scenario | PaymentIntent | Recovered output |
| --- | --- | --- |
| Receipt stored before interruption | `pi_3UiBUeGbPfXt7ec50bVcfIx1` | Successful payment with the original ID; interrupted tool acknowledged |
| Successful provider response withheld | `pi_3UiBUsGbPfXt7ec50Tzsm0KV` | Unknown outcome first; original successful payment after explicit read-only reconciliation |

In the response-loss run, the relay recorded Stripe success 1.464 seconds before the gateway's three-second deadline. The gateway retained an attempted operation with no payment ID across reconstruction. The recovered Pi status check reported uncertainty and required reconciliation; a duplicate gateway attempt returned HTTP 409. An explicit safe Pi reconciliation tool enumerated Stripe PaymentIntents, matched the operation metadata and established the original successful payment. The next duplicate gateway probe returned that receipt. [Response-loss result](evidence/hosted-recovery-completion-20261202/response-loss/result.json)

Both runs ended with one unsafe payment-tool execution and one Stripe creation attempt. Gateway requests reached three because the runner made two controlled probes of the existing operation. Raw journals retain every HTTP observation and all three state samples before and after reconciliation. Acceptance checks also verify ordering in the raw Pi transcript and exact agreement between its final assistant message and the accepted result. A separate Stripe connector GET corroborated both payment objects. [Receipt journal](evidence/hosted-recovery-completion-20261202/receipt/observations.jsonl) · [Response-loss journal](evidence/hosted-recovery-completion-20261202/response-loss/observations.jsonl) · [Connector readback](evidence/hosted-recovery-completion-20261202/stripe-connector-readback.json)

The frozen runtime source and exact deployed executable JavaScript were verified before payment execution; active version IDs were checked again afterwards. The five temporary Workers were subsequently deleted, with provider readback confirming their absence. The dated record preserves the first failed source-map verification and the corrected successful snapshot. The separate Pi 1.4 terminal-abort question remains outside these Pi 1.3 results. [Provenance, validation and cleanup](HOSTED_RECOVERY_COMPLETION_20261202.md#source-and-deployed-runtime-provenance)

**Authorship and assistance:** published by ayobamih. Implementation, execution orchestration and drafting used ChatGPT/Codex assistance. The linked records describe actual test executions, with limitations and failed attempts retained. No Cloudflare or Stripe endorsement is implied.

[execution]: https://github.com/AyobamiH/pi-durable-stripe-crash-lab/blob/ef235c267da51867b042a43e0cc8323781c19991/docs/execution-20261022.md
[local]: https://github.com/AyobamiH/pi-durable-stripe-crash-lab/blob/ef235c267da51867b042a43e0cc8323781c19991/docs/evidence-20261022/local-stripe.json
[hosted]: https://github.com/AyobamiH/pi-durable-stripe-crash-lab/blob/ef235c267da51867b042a43e0cc8323781c19991/docs/evidence-20261022/hosted-recovery-readback.json
[stripe]: https://github.com/AyobamiH/pi-durable-stripe-crash-lab/blob/ef235c267da51867b042a43e0cc8323781c19991/docs/stripe-independent-readback-20261022.json
[before]: https://github.com/AyobamiH/pi-durable-stripe-crash-lab/blob/ef235c267da51867b042a43e0cc8323781c19991/docs/evidence-20261022/before-request.json
[replay]: https://github.com/AyobamiH/pi-durable-stripe-crash-lab/blob/ef235c267da51867b042a43e0cc8323781c19991/docs/evidence-20261022/replay-comparison.json
[webhook]: https://github.com/AyobamiH/pi-durable-stripe-crash-lab/blob/ef235c267da51867b042a43e0cc8323781c19991/docs/evidence-20261022/webhook.json
[failed]: https://github.com/AyobamiH/pi-durable-stripe-crash-lab/blob/ef235c267da51867b042a43e0cc8323781c19991/docs/evidence-20261022/hosted-initial-assertion-failed.json
[lock]: https://github.com/AyobamiH/pi-durable-stripe-crash-lab/blob/ef235c267da51867b042a43e0cc8323781c19991/package-lock.json
[readback-runner]: https://github.com/AyobamiH/pi-durable-stripe-crash-lab/blob/ef235c267da51867b042a43e0cc8323781c19991/scripts/hosted-recovery-readback.mjs
[webhook-source]: https://github.com/AyobamiH/pi-durable-stripe-crash-lab/blob/ef235c267da51867b042a43e0cc8323781c19991/src/hosted-webhook.ts
[gateway]: https://github.com/AyobamiH/pi-durable-stripe-crash-lab/blob/ef235c267da51867b042a43e0cc8323781c19991/src/hosted-gateway.ts
[baseline-readme]: https://github.com/AyobamiH/pi-durable-stripe-crash-lab/blob/ef235c267da51867b042a43e0cc8323781c19991/README.md
