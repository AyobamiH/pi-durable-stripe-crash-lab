# Hosted recovery completion: 2 December 2026

This bounded follow-up finishes the two experimental gaps identified in the corrected case study. It uses Agents 0.28.1, Pi Durable 1.3.0 and Wrangler 4.151.1, with the existing deterministic faux model. It makes no paid model calls.

The owner authorised these unfinished tests in the current engineering session. The frozen run plan permits two fresh operations, each one GBP 1 test-mode PaymentIntent on account `acct_1QNKKrGbPfXt7ec5`, using `pm_card_visa`. The gateway fixes the request, operation-derived idempotency key and dispatch expiry before execution. No live-mode payment is permitted. The separate November Pi 1.4 scientific novelty gate and its uncommitted worktree are preserved; these tests make no novelty, retention-expiry or universal exactly-once claim.

## Protocol frozen before provider execution

1. **Receipt retained, unsafe tool interrupted.** Create the real Stripe test payment, persist the gateway and agent receipts, abort the agent while the unsafe tool waits, and observe a replacement instance. The same driver must complete recovery, provider enumeration, duplicate probes and truthful Pi narration.
2. **Response withheld, outcome initially unknown.** A private service-bound relay forwards the real Stripe test request once. It persists an independent successful-response witness, then withholds the response for ten seconds. The gateway's three-second deadline expires before it can retain a receipt. Assert that the provider success predates the deadline, that the gateway retains `attempt_committed` with no payment ID, and that gateway and agent reconstruction preserve this state. Pi must report an unknown outcome. Explicit reconciliation then lists Stripe PaymentIntents using the frozen operation metadata and bounded creation window. It must find exactly one successful test payment and narrate that verified outcome without another payment POST.

This is a controlled response-loss deadline involving a real Stripe test payment. It is not evidence of a naturally occurring Stripe outage. The independent witness is available to the scorer only; the reconciliation tool obtains its payment identity from Stripe enumeration.

## Acceptance

Every HTTP observation is retained with a timestamp before assertions. The driver records the original interruption, replacement instances, unknown outcome, full Pi transcript, read-only provider enumeration, explicit reconciliation, duplicate submission and repeated post-duplicate samples. Provider records are redacted to exclude client secrets and unrelated account information; pagination IDs and all operation-matching evidence remain available.

The creation count must remain one per operation. A duplicate Pi submission must be rejected by PiHarness. A direct gateway probe while uncertain must return a hold; after reconciliation it may return the existing receipt. These probes are distinct events and must not be described as exclusively read-only. Provider enumeration uses GET requests only, across all statuses, until `has_more=false`. Zero matches, multiple matches, incomplete pagination, unavailable readback or mismatched fields cannot authorise a new payment.

The saved raw Pi transcript must contain the interrupted unsafe tool and the subsequent replay-safe status or reconciliation tool. The final answer must agree with independent Stripe evidence. These tests establish deterministic narration for this harness, not the reliability of arbitrary language-model wording. The reconciliation GET performs provider reads and stores the verified receipt locally; replay safety concerns absence of a repeated provider effect, not absence of internal state writes.

## Provenance and scope

The source commit, lockfile, frozen plan, configuration, prebuilt upload bytes and Cloudflare active version after secret binding are recorded separately from the October archive. Deployed content is read back and compared with the uploaded artifact. Original October evidence, including its failed assertion, remains unchanged and is checked against the frozen source under `archive/2026-10-22`.

The run covers explicit Durable Object aborts and observed recovery under driver polling. It does not establish unattended recovery, every crash boundary, provider key pruning or production payment behaviour. Results start as unexecuted; only retained observations can establish a pass. All five temporary Workers and their bound credentials are removed after export, with scoped deletion verification. Stripe test objects remain as provider-side evidence.

## Entry points

- `scripts/manage-recovery-completion.py`: build, deploy, snapshot and scoped cleanup.
- `scripts/hosted-recovery-completion.mjs`: one irreversible-to-the-experiment start per scenario; subsequent probes reuse the same operation.
- `scripts/recovery-acceptance.test.mjs`, `scripts/hosted-reconciliation.test.mjs`, `scripts/payment-narration.test.mjs`, `scripts/stripe-response-loss-relay.test.mjs`: focused negative controls.
- `run-plan.json`: fixed account, operation IDs, API version, expiry and resource names.

Do not reuse the frozen operation IDs for a new experiment. A failed run must be preserved and reconciled through read-only evidence before any separately authorised replacement is considered.
