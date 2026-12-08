# Pi Durable Stripe recovery: failed reconciliation and overlapping recovery

Verified on 7 December 2026. Times below are UTC, also UK local time on this date.

## Outcome

Both additional hosted tests passed. The existing local self-hosted CI passed against signed evidence revision fbb323a25ea02390fa37cf3e73094fc4c5bb97b2.

The failed read produced an explicit unknown payment outcome without another creation request. The overlapping submissions produced one admitted recovery and one committed final assistant transcript entry. Independent complete Stripe enumeration found exactly one matching PaymentIntent for each operation.

End-user message delivery remains unverified: this harness has no outbound delivery channel. Repeated result polling is not counted as delivery evidence.

The completed [2 December results](HOSTED_RECOVERY_COMPLETION_20261202.md) remain completed and unchanged. This work extends the same repository, Pi harness, deterministic model, gateway, relay, deployment manager and local CI.

## Exact revisions

| Purpose | Revision |
| --- | --- |
| Completed baseline | cb6a9ece7973955f2d79cd84fc3553aa98d4521a |
| Executed hosted runtime and driver | 71f3ecc18e3c0b70335d6be31024c655b4e0f815 |
| Hosted runtime source tree | c121d8cfaa82016b49d01a445e9d535f667186ac |
| Offline verifier correction | addde01897a654702b762d9c4a04a1c5c6283b4f |
| Evidence revision tested by full local CI | fbb323a25ea02390fa37cf3e73094fc4c5bb97b2 |
| Exact CI source tree | f049042c731b963f578d88ad29c6288c30901f06 |

The hosted runtime was not redeployed after execution. The verifier correction only reconciles two representations of redacted nullable Stripe fields. Every original manifest source hash remains checked against the executed runtime commit. Every other current manifest-listed source file must match that revision exactly. The sealing manifest and CI output identify the later verifier separately.

The final closeout commit adds this report and the CI receipts only; it does not change the code or sealed hosted evidence tested by CI.

## Isolated execution scope

- Stripe account: acct_1QNKKrGbPfXt7ec5, freshly verified using account and balance GET requests.
- Stripe API version: 2026-11-18.endive.
- Two fresh operations, each limited to one GBP 1.00 test-mode PaymentIntent using pm_card_visa; all provider records have livemode:false.
- No real-money payment and no paid language-model call. The existing deterministic faux model remains in use.
- Agents 0.28.1, Pi Durable 1.3.0, Pi AI 1.3.0 and Wrangler 4.151.1.
- Six temporary Workers, in two private gateway/relay plus authenticated-agent groups. Both gateway and relay Workers had public routes disabled.
- The unused morning draft expired before execution. A complete direct provider scan first established zero matching objects, the draft was retained, and a new bounded dispatch expiry was frozen before deployment. The original enumeration start was retained so an earlier object could not be hidden by narrowing the window.

## 1. Reconciliation itself fails

Operation: lab-20261207-f-882f3e43.

Provider PaymentIntent: pi_3Uk9tLGbPfXt7ec50w0MGBPN.

Execution: 21:56:12.384 to 21:56:23.698.

A real successful Stripe test payment passed through the existing response-loss relay. The relay durably witnessed success but withheld its response beyond the gateway deadline. The gateway retained attempt_committed with no payment ID. The original unsafe Pi tool was interrupted; gateway and agent replacement instances were observed.

The normal replay-safe reconciliation then issued its enumeration read through the private fault transport. Read dae2220d-b93c-4098-8363-71f43607c585 was recorded and deliberately returned HTTP 503. That faulted read was not forwarded to Stripe. This is a controlled read-transport failure, not an observed Stripe outage.

The actual safe-tool result, raw entry 25, contains complete:false, outcome:unknown and Controlled reconciliation read HTTP 503. Its isError:false describes successful delivery of that JSON observation to Pi; it does not claim successful payment reconciliation.

Final assistant entry 27 says:

> Payment outcome unknown for lab-20261207-f-882f3e43. The payment tool was interrupted. No second payment was sent. Reconciliation is required.

The final independent provider enumeration, request req_S5LTYmQbMZXcrQ, completed with has_more:false and exactly one matching successful test PaymentIntent. The observer knew the provider outcome; the agent correctly retained uncertainty because its own reconciliation failed.

## 2. Two recoveries overlap through normal admission

Operation: lab-20261207-r-f715ab24.

Provider PaymentIntent: pi_3Uk9tYGbPfXt7ec51nv3rN2Q.

Execution: 21:56:23.748 to 21:56:37.906.

This case starts from the same real-success/lost-acknowledgement condition. The first normal POST /reconcile was admitted. Its actual service-bound reconciliation GET was held in flight before the relay forwarded its Stripe GET.

The second normal POST /reconcile targeted the same lab-20261207-r-f715ab24-reconcile operation. It returned accepted:false while the first read remained held.

| Raw HTTP journal sequence | Evidence |
| --- | --- |
| 50 to 51 | First normal recovery POST; accepted:true |
| 55 to 56 | Read 443550d1-b89d-4296-a565-b3ea7546162f held, in flight and unreleased |
| 57 to 58 | Second normal recovery POST; same operation; accepted:false |
| 60 to 61 | Same read still held and unreleased after the second admission response |
| 62 to 63 | Exact read released |
| 65 | Terminal recovery result read back |

The relay's own durable sequence is read entered (1), released (2), provider GET started (3), completed (4). On that same clock, the hold lasted 502 ms and completion followed release by 227 ms. The provider GET request was req_QQuexCspZhZDp2.

The final independent provider enumeration, req_CQFa7VsLZzTjZV, completed with has_more:false. It contained both separate test objects overall, and exactly one matched this operation.

Final assistant entry 27 says:

> Payment succeeded: pi_3Uk9tYGbPfXt7ec51nv3rN2Q (GBP 1.00, test mode). The payment tool was interrupted. No second payment was sent.

## Creation and transcript evidence

For each operation, all retained final samples show:

| Measurement | Observed count |
| --- | ---: |
| Original unsafe payment-tool executions | 1 |
| Gateway payment requests | 1 |
| Reserved Stripe creation dispatches | 1 |
| Relay payment requests / forward attempts | 1 / 1 |
| Read-only status-tool executions | 1 |
| Explicit reconciliation-tool executions | 1 |
| Matching provider PaymentIntents across all statuses | 1 |
| Final assistant entries for the explicit reconciliation | 1 |

Neither new case sent a duplicate gateway payment probe.

The reconciliation section in each isolated conversation has user entry 20, tool-call entry 23, matching result entry 25 and terminal assistant entry 27, with task IDs 22, 24 and 26. The earlier original-operation unknown answer is entry 19 and is a separate turn. The verifier counts raw entry identities and rejects duplicated users, calls, results or terminal messages.

These are committed transcript records. There is no recipient delivery acknowledgement, outbound message transport or consumer receipt. Exactly-once end-user delivery is therefore not established.

## Deployment, archive and cleanup

All six Workers were read back before and after the tests. Their active versions remained unchanged, and executable module bytes matched the immutable builds. Debug sourcemaps are tracked separately and are not asserted to be byte-identical.

The sealed archive contains 119 files plus its manifest: 176 observations and 80 matched HTTP request/response exchanges. The failed case contributes 83 observations and 38 exchanges; the race contributes 93 observations and 42 exchanges.

All six temporary Workers were deleted after evidence export. Independent GET requests returned 404 for each. Stripe test objects remain as provider records.

Archive manifest SHA-256:

b44f922bb30a91f4db8ccc76b908c94bcf062af57a92e9356272d35f080c18f3

A first archive-verifier attempt found a representation mismatch: recursive object redaction changed nullable token fields to [REDACTED], while parsing the retained tool-result JSON left them null. The failure is retained. The corrected comparison uses the existing runner's redaction semantics on both summaries. Tests prove that outcome, counters and transcript identity differences still fail. No original result, transcript, admission or provider record was edited, and no payment was repeated.

One host timestamp moved backwards by 683 ms during initial polling in the failure case. The raw timestamps are preserved. Cross-system clocks also differ. Causal journal sequence and held/released state establish the overlap; combined wall-clock ordering is not used as proof.

## Full existing local self-hosted CI

Exact revision: fbb323a25ea02390fa37cf3e73094fc4c5bb97b2.

Successful run: 22:02:59 to 22:04:07; exit 0; EXACT_SOURCE_LOCAL_CI_PASSED.

The existing recipe was extended with a signed local Git-bundle source mode so an unpublished candidate could be tested. The owner signature, bundle hash, exact commit and tree were checked. The same pinned non-root Docker image, exclusive lock, resource limits and existing validation stages were retained. There were no host mounts, Docker socket, provider credentials or paid model calls inside CI.

Passed:

- Dependency installation, TypeScript check and 123 tests.
- Before-provider and after-provider interruption fixtures.
- Safe/unsafe replay validation.
- 120 recovery-policy cases.
- Nine concurrency cases.
- Five subprocess-lifecycle tests.
- Fifteen webhook crash cases.
- Three adversarial groups.
- Retained Pi 1.4 evidence, original October archive, recovered October archive and the completed 2 December archive.
- The new 119-file hosted archive and nine semantic negative controls.

The first attempt stopped at dependency installation with npm ETIMEDOUT, before tests. Its failure receipt and log are retained. An unchanged signed candidate passed on the second attempt.

Successful CI log SHA-256:

ddb32e9bba67cbb6becd34f0521a1a57b5953fcb081fd7731852d2fe802c95e7

Exact CI bundle SHA-256:

e90e320b2c7844c9bad8491b7e9c14b89220a1a5f172a839af2d1113cd8dc01d

## Evidence locations and remaining limits

- [Frozen plan](../experiments/reconciliation-fault-race-20261207/run-plan.json)
- [Failure result](evidence/reconciliation-fault-race-20261207/reconciliation-failure/result.json)
- [Failure raw journal](evidence/reconciliation-fault-race-20261207/reconciliation-failure/observations.jsonl)
- [Race result](evidence/reconciliation-fault-race-20261207/recovery-race/result.json)
- [Race raw journal](evidence/reconciliation-fault-race-20261207/recovery-race/observations.jsonl)
- [Archive manifest](evidence/reconciliation-fault-race-20261207/manifest.json)
- [Sealing verification](evidence/reconciliation-fault-race-verification-20261207/seal-verification.json)
- [Successful CI receipt](evidence/reconciliation-fault-race-verification-20261207/ci-attempt-2.receipt.json)
- [Successful CI log](evidence/reconciliation-fault-race-verification-20261207/ci-attempt-2.log)
- [Initial CI installation failure](evidence/reconciliation-fault-race-verification-20261207/ci-attempt-1.receipt.json)

The requested live test cases and local CI are complete. End-user delivery remains unverified as expressly allowed by the task. The results concern these isolated operations and this deterministic harness; they do not establish arbitrary language-model behaviour, a natural Stripe outage, production payment behaviour or a universal exactly-once guarantee.

At the end of the 7 December 2026 test session, no branch had been pushed, no article or website update had been published, and no message had been sent to Srinivas.
