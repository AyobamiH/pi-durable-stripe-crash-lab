# Failed reconciliation and overlapping recovery: 7 December 2026

This extension builds on the completed 2 December hosted experiment at cb6a9ece7973955f2d79cd84fc3553aa98d4521a. It does not reopen those completed tests. It keeps Agents 0.28.1, Pi Durable 1.3.0, the existing deterministic faux model, the existing gateway/relay/agent and the existing owner-local isolated CI.

## Frozen scope

The accompanying run-plan.json permits exactly two fresh GBP 1.00 Stripe test-mode PaymentIntents on the existing isolated lab account, one per fixed operation. It pins the API version, account, resource names, request metadata, time window and expiry. No paid language model is used. Each case begins with a real successful test payment whose response is deliberately withheld by the existing private relay until the gateway deadline has passed. Gateway and agent are then explicitly aborted and reconstructed. Independent provider enumeration establishes that the payment succeeded while the agent initially reports its outcome as unknown.

## Additional cases

1. Reconciliation failure: the normal replay-safe reconciliation tool sends its PaymentIntent enumeration GET through the private read-fault relay. The relay durably records the request and returns a controlled HTTP 503 before forwarding that read to Stripe. The gateway must retain an incomplete, unknown reconciliation; Pi must explicitly report the original payment outcome as unknown, with no guessed success or failure. This is a deliberately injected read-transport failure, not evidence that Stripe itself returned an outage. The scorer separately enumerates Stripe directly to verify the successful original object and absence of another matching object.
2. Overlapping recoveries: the first normal POST /reconcile admission starts a read which the relay records and holds in flight. While that exact read remains held and unreleased, the driver submits a second POST /reconcile through the same normal entry point and records its native PiHarness admission response. A second control snapshot must still show the same read held. Only then does the driver release it and collect the actual provider read, tool result and final transcript. The relay has a 45-second maximum hold; a deadline expiry fails the intended successful race case.

The relay control endpoints are accessible only through the lab's existing bearer-authenticated, fixed-operation agent. The gateway and relay have no public worker routes. The read fault cannot create or confirm a payment. The original unsafe tool, gateway and provider relay must each retain one payment attempt; no duplicate gateway payment probe is used in these additional cases.

## What can be proved

The normal duplicate recovery must return accepted:false while the first safe read is outstanding. The raw Pi records must contain one reconciliation user input, one corresponding safe tool call/result, and exactly one terminal assistant message for that recovery. Unique entry, conversation and task identities are retained and checked. The earlier initial-operation unknown message is a separate response.

There is no outbound delivery channel in this harness. Therefore one committed final assistant transcript entry is testable, but end-user delivery remains unverified. Polling the same saved result multiple times is never counted as evidence of one delivery.

The independent provider enumeration is read-only, bounded by the frozen creation window, and follows every page across all statuses. A known-ID lookup alone cannot establish absence of duplicates. Unknown, incomplete or multiple matches cannot authorise another payment.

## Evidence and source

Before effects, the clean signed source revision, source tree, lockfile, frozen plan/configs and immutable build bytes are recorded. All six deployed Workers are read back and checked against those build bytes before and after the cases. The driver retains paired HTTP observations, admission results, read-control barriers, raw Pi entries, direct provider readback and counters. The source/evidence verifier rejects duplicated transcript outputs and false overlap claims.

Temporary Workers and their credentials are deleted after evidence export and their absence is verified independently. Stripe test objects remain as the provider record. Existing October and 2 December archives remain unchanged.

## Existing entry points with the new experiment selector

Use scripts/manage-recovery-completion.py with action build, deploy, snapshot or cleanup and --experiment reconciliation-fault-race-20261207. Use scripts/hosted-recovery-completion.mjs --experiment reconciliation-fault-race-20261207 --scenario reconciliation-failure or --scenario recovery-race. Each scenario directory is created exclusively; never restart payment creation to repair a scorer assertion.

After completed runs, post-run snapshot and cleanup, scripts/verify-reconciliation-fault-race.mjs --seal validates and freezes the archive manifest. Its --self-test mode rechecks the evidence and negative controls. The existing ops/run-local-exact-source-ci.sh accepts an exact signed local Git bundle for this unpublished candidate and runs its existing isolated suite plus the sealed new archive.

Results are not claimed until retained observations pass. The source branch, reports, website and discussion remain unpublished during this task.
