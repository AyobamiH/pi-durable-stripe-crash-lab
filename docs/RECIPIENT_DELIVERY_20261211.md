# One committed recovery message is not one recipient delivery

## Question and observed result (11 December 2026)

Can a single committed Pi recovery answer cause multiple recipient acceptances when delivery acknowledgement is unreliable? Yes, under the controlled raw-recipient protocol tested here. A stable message identity alone did not prevent repeated effects.

This experiment extends the existing [7 December hosted Pi and Stripe result](RECONCILIATION_FAILURE_AND_RACE_20261207.md). It consumes the retained terminal answer and validates its original Pi transcript, reconciliation tool result, admissions and independent Stripe enumeration. It does not repeat payment creation or rerun hosted Pi recovery. The historical operation had one provider creation dispatch, one matching test-mode PaymentIntent, one admitted reconciliation and one final assistant entry. All 28 new cells reuse this one archived message in fresh isolated recipients, not 28 payments or 28 Pi executions.

## Method

Two policies are compared through the same loopback HTTP recipient implementation. The Pi-result retry adapter sends the actual archived terminal answer and retransmits it on a second invocation. The deterministic comparator reconstructs the same answer from the archived read-only tool evidence and queries the recipient before resending. Neither is a claim about a pre-existing Pi outbound transport: the original harness had none. This compares the added delivery policies, not model intelligence or the complete agent against a deterministic agent.

Each policy runs once under seven fault conditions with each of two recipient protocols. Both send identical text with a stable SHA-256 identity derived from the archived operation, conversation, final entry and lab recipient. The raw protocol accepts every valid attempt. The deduplicating protocol keeps an in-process map of accepted identities, returns the prior receipt for a repeated identical message and rejects a conflicting payload.

The recipient is a separate Node process on an ephemeral loopback port. It appends and fsyncs its own acceptance journal before acknowledgement. Sender processes maintain separate journals. Held-read/release barriers establish causal ordering. For the crash case the runner sends SIGKILL only to its own first sender process after the recipient records acceptance, before local confirmation, then starts a second sender. This is a real sender process termination, not a hosted agent or recipient termination. The runner checks recipient records, not just sender status.

No credentials or external provider writes are used. Network effects are confined to the local HTTP endpoint. Independent observation here means separate recipient-side evidence, not external replication or third-party attestation.

## Results

The numbers below count recipient acceptance events per cell. Each cell starts with an independent recipient and one archived committed message.

| Scenario | Raw, retry | Raw, reconcile | Dedup, retry | Dedup, reconcile |
| --- | ---: | ---: | ---: | ---: |
| Normal | 1 | 1 | 1 | 1 |
| Accepted, acknowledgement lost | 2 | 1 | 1 | 1 |
| Concurrent delivery, first already accepted | 2 | 1 | 1 | 1 |
| Failure before acceptance | 1 | 1 | 1 | 1 |
| Sender SIGKILL after acceptance | 2 | 1 | 1 | 1 |
| Acknowledgement lost, lookup returns 503 | 2 | 1* | 1 | 1* |
| Concurrent delivery, first not yet accepted | 2 | 2 | 1 | 1 |

* Recipient acceptance is observed, but the sender retains uncertainty: no local confirmation.

Across 28 cells: 44 outbound attempts, 44 recipient requests, 34 acceptances, six excess acceptances, six deduplicated requests, 34 local confirmation events and two cells without confirmation. Confirmation events are not distinct deliveries. The before-acceptance race is a counterexample even for lookup-before-retry: the recipient reports absence while the first request is still held, accepts the second, then accepts the first when released. Raw journal sequence establishes this order without comparing process clocks.

## Interpretation and limits

- A stable ID is useful only if the recipient enforces an identity contract or another mechanism establishes exclusion.
- A positive authoritative receipt can resolve uncertainty in this protocol; a negative lookup alone does not rule out an outstanding request. To resend safely, a sender needs recipient deduplication or authoritative evidence that the earlier attempt cannot still take effect.
- When acknowledgement and reconciliation are both unavailable, holding the outcome unknown avoids guessing. It does not establish progress.
- Deduplication avoided excess acceptance in 14 bounded cells. The acceptance map is in memory, while the independently recorded journal is fsynced. Recovery of that map on recipient restart, retention expiry, partition behaviour and atomic downstream effects are not tested.
- Acceptance is the observable recipient effect here. Human display, actual messaging-platform delivery and a fresh hosted Pi agent crashing during delivery are not established. The experiment does not close the original hosted delivery gap, does not establish universal exactly-once semantics, and does not establish novelty relative to existing distributed-system literature.

## Evidence and reproduction

Baseline main: c6292ae862d08b1f1bea0d4dbe1f8a519328701f. Original hosted runtime: 71f3ecc18e3c0b70335d6be31024c655b4e0f815. The initial delivery matrix ran on Linux/Node 24.13.1 with a new uncommitted extension on that baseline; its summary records the baseline HEAD and SHA-256 of every executed experiment module, not an assertion that the baseline itself contained the new code. The original raw records are preserved. The signed publication revision will be checked against those source hashes and independently exercised by the existing local CI.

- [Initial run summary](evidence/recipient-delivery-20261211/summary.json)
- [137-file manifest](evidence/recipient-delivery-20261211/manifest.json)
- [Counterexample: negative lookup during outstanding request](evidence/recipient-delivery-20261211/raw--deterministic-reconcile--race-before-accept/recipient.jsonl)
- [Sender termination case](evidence/recipient-delivery-20261211/raw--pi-result-retry--crash/result.json)
- [Deduplicating recipient race](evidence/recipient-delivery-20261211/dedup--pi-result-retry--race/recipient.jsonl)

From a full checkout, use Node 24:

```sh
node experiments/recipient-delivery-20261211/verify.mjs docs/evidence/recipient-delivery-20261211
node experiments/recipient-delivery-20261211/run.mjs .evidence/recipient-delivery-reproduction
node experiments/recipient-delivery-20261211/verify.mjs .evidence/recipient-delivery-reproduction
node --test scripts/recipient-delivery.test.mjs
```

The runner refuses an existing output directory. The test includes five tamper controls, including a forged receipt. The ordinary repository test suite runs this matrix alongside the preserved 123 tests. Initial native validation passed 124 tests and typechecking; the October, recovered October, 2 December and 7 December evidence verifiers also passed. Full signed local CI is a separate release gate.
