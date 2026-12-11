# Pi Durable × Stripe crash-recovery safety lab

Version-pinned evidence for Cloudflare PiHarness recovering around an external payment effect, using a deterministic faux model and Stripe test mode.

## Read the case study

**[The payment succeeded. The agent crashed. What should recovery do?](docs/case-study.md)**

A technical account of the experiment, including the failed hosted assertion and the limits of the webhook evidence. Start with the [evidence guide](docs/evidence-guide.md); run `node scripts/verify-evidence.mjs` to check archive hashes and cross-file consistency without credentials or network access.

## Recipient delivery boundary studied on 11 December 2026

A separate loopback HTTP recipient experiment consumes the archived hosted Pi recovery answer without creating another payment. Across 28 fault-injection cells, stable IDs without recipient enforcement allowed duplicate acceptances; lookup-before-retry still duplicated an effect when the first request had not yet completed. The deduplicating protocol prevented excess acceptance in the tested cells. This is a comparison of added delivery policies, not a fresh hosted agent run or proof of human delivery. [Report, raw journals and reproduction](docs/RECIPIENT_DELIVERY_20261211.md).

## Reconciliation failure and overlapping recovery verified on 7 December 2026

Two additional isolated Stripe test operations cover the follow-up failure cases. After a successful payment lost its acknowledgement, an injected reconciliation HTTP 503 left the agent explicitly reporting an unknown outcome, with no second payment creation request. In the race case, a second recovery entered normal admission while the first reconciliation read was held in flight; the second admission was rejected. Independent provider enumeration found exactly one matching PaymentIntent for each operation.

The recovery transcript contains one final assistant entry per case. Actual recipient delivery remains unverified because this harness has no outbound delivery channel. [Dated report, exact revisions, raw admission/tool records, provider readback and local CI](docs/RECONCILIATION_FAILURE_AND_RACE_20261207.md).

Run `node scripts/verify-reconciliation-fault-race.mjs --self-test` from a full Git checkout to verify the sealed archive and nine semantic negative controls without credentials or network access. A shallow checkout must include the hosted source revision identified in the report.

## Hosted recovery completed on 2 December 2026

Two fresh GBP 1.00 Stripe test payments passed complete hosted recovery tests: one after a retained receipt, and one after deliberately losing the successful provider response. The second preserved an unknown outcome, then reconciled the original payment through a safe Pi tool. Both retained one unsafe tool execution and one Stripe creation attempt. [Dated results, raw traces and deployment provenance](docs/HOSTED_RECOVERY_COMPLETION_20261202.md).

Run `node scripts/verify-recovery-completion.mjs --self-test` to check the December exports, raw transcripts, runtime hashes and cleanup records without credentials or network access. The October checker above continues to verify the original archive separately.

## October evidence recovered on 2 December 2026

Read-only recovery found the original hosted Worker modules and maps, October deployment logs in a retained D: backup, and additional local Pi database/trace records. All three hosted application sources match the October commit byte for byte. The earlier Node runner revision and individual hosted response samples remain unlocated. [Recovery report and evidence](docs/OCTOBER_ARCHIVE_RECOVERY_20261202.md). Verify the supplement with `node scripts/verify-october-recovery.mjs --self-test`.

## Verified on 22 October 2026

| Check | Outcome |
| --- | --- |
| Genuine GBP 1.00 Stripe test payment, local Wrangler SIGKILL and Pi recovery | PASS: one tool call, one gateway call, one successful PaymentIntent |
| Genuine GBP 1.00 Stripe test payment on hosted Cloudflare Durable Objects | Recovery independently verified: new instance, interrupted unsafe tool, one payment, duplicate submission rejected |
| Crash before the external request | PASS: one interrupted tool, zero gateway requests |
| Read-only replay control | PASS: unsafe executes once; safe executes twice and completes |
| Signed Stripe webhook plus two deliberate signed HTTP replays | PASS: three deliveries, one stored payment marker; downstream fulfilment not exercised |
| Safety, receipt, credential and webhook unit tests | 35/35 pass |
| Independent Stripe connector readback | Two successful test PaymentIntents total, one per payment scenario; complete paginated-window result |
| Paid LLM inference and real-money payments | None |

The hosted runner initially failed an overly strict crash-marker assertion. Its original failure is retained. A separate readback of the **same operation and payment**, without creating a replacement payment, verified the changed instance, terminal Pi transcript, matching receipts and unchanged counters. The runner now uses that verified acceptance method. This is disclosed in the [execution record](docs/execution-20261022.md).

These are tested integration boundaries, **not an exactly-once guarantee for all failures or evidence of a Pi defect**.

## Evidence

- [Execution record and limitations](docs/execution-20261022.md)
- [Independent Stripe readback](docs/stripe-independent-readback-20261022.json)
- [Local payment and crash](docs/evidence-20261022/local-stripe.json)
- [Hosted recovery readback](docs/evidence-20261022/hosted-recovery-readback.json)
- [Webhook delivery and duplicate handling](docs/evidence-20261022/webhook.json)
- [Before-request interruption](docs/evidence-20261022/before-request.json)
- [Safe/unsafe replay comparison](docs/evidence-20261022/replay-comparison.json)

Historical fixture-only reports remain dated and unchanged.

## Pinned implementation

Node 24, agents 0.28.1, pi-durable 1.3.0, and the committed npm lockfile. These results do not claim to cover later Pi or Agents releases. The local runtime compatibility date is kept within the pinned workerd binary's supported range.

## Offline reproduction

```sh
npm ci --ignore-scripts
npm run typecheck
npm test
npm run test:e2e
LAB_SCENARIO=before-provider npm run test:e2e
node scripts/replay-e2e.mjs
```

The runner checks for occupied ports, starts its own processes, SIGKILLs only its own Wrangler process group, and restarts against the same Durable Object persistence. Raw runtime evidence is ignored under .evidence/. The replay probe has no payment capability.

Owner-local, self-hosted CI is the preferred execution route. Run `bash ops/run-local-exact-source-ci.sh FULL_40_CHARACTER_SHA main` for an exact main revision, or supply the reviewed owner branch. The existing disposable container runs the complete fixture/recovery suites and the retained archive verifiers without waiting for GitHub Actions. See [the CI guide](docs/REPOSITORY_SCOPED_CI_20261112.md) for source checks, isolation, ownership and receipts. Local CI results use their own status context; the historical hosted Cloudflare evidence remains separate.

## Stripe test execution

The gateway is fixed to GBP 1.00, pm_card_visa, a single predeclared lab operation, and the lab owner's test account. It verifies both account identity and livemode=false before creating a PaymentIntent. Live keys, another account, another operation, non-private credential files and uncertain retries fail closed.

The existing owner can use hidden terminal input:

```sh
./scripts/run-stripe-test.sh
```

Or a dedicated owner-only mode-0600 file containing exactly one STRIPE_TEST_SECRET_KEY assignment:

```sh
STRIPE_TEST_KEY_FILE=/private/path/stripe-test.env ./scripts/run-stripe-test.sh
```

The file is parsed as data; it is never sourced as shell code. Only the gateway loads the credential. The Pi/Wrangler child environment receives neither the key nor its source path. Other users must explicitly configure their own expected test account before running this owner-scoped lab.

## Hosted architecture

- Agent Worker: protected control endpoint, faux model, PiHarness and a SQLite Durable Object; no Stripe key.
- Gateway Worker: no public URL; service binding only; separate durable attempt ledger and test-only credential.
- Webhook Worker: signature verification, timestamp tolerance, fixed operation scope and durable notification deduplication; no payment API credential.

All three use dedicated lab resources. Production checkouts, Post-Once, ClawSweeper and Agent Shop resources are not modified.

Hosted configs are left with public exposure disabled after acceptance. The temporary Stripe webhook and hosted payment/signing secrets are removed during cleanup. Reproduction requires explicitly configuring a fresh operation scope, enabling the protected lab endpoints, binding test-only secrets, and registering a fresh temporary webhook. The setup scripts fail closed on a previously deleted webhook record.

## Durability boundary

The gateway records an attempt before contacting Stripe and never blindly retries an uncertain result. A succeeded operation returns the existing receipt. Stripe idempotency is a second layer; it is not the durable business ledger.

An unsafe Pi tool is reported as interrupted after recovery. The faux model does not invent a new payment operation. Application authorisation and durable operation identity remain necessary with a real model.

The signed duplicate webhook requests are deliberate test replays of the original Stripe-delivered payload, not evidence about Stripe's automatic retry scheduler.

## References

- https://developers.cloudflare.com/agents/harnesses/pi/
- https://developers.cloudflare.com/durable-objects/api/state/
- https://docs.stripe.com/api/idempotent_requests
- https://docs.stripe.com/api/payment_intents/create
- https://docs.stripe.com/webhooks
