#!/usr/bin/env bash
# One owner-local CI job on an exact public or signed local source commit.
# No host mounts, Docker socket, cloud/provider keys, paid models or production changes.
# Usage: ops/run-local-exact-source-ci.sh FULL_SHA OWNER_BRANCH [--local-bundle BUNDLE --allowed-signers FILE]
set -euo pipefail
umask 077
if [[ $# != 2 && $# != 6 ]]; then
  echo "Usage: $0 FULL_SHA OWNER_BRANCH [--local-bundle BUNDLE --allowed-signers FILE]" >&2; exit 60
fi
sha="$1"
branch="$2"
[[ "$sha" =~ ^[a-f0-9]{40}$ ]] || { echo "Invalid exact SHA" >&2; exit 61; }
[[ "$branch" =~ ^(main|agent/[a-z0-9][a-z0-9-]{2,80})$ ]] || { echo "Invalid owner branch" >&2; exit 62; }
source_mode=public-remote
bundle_input=
allowed_signers=
if [[ $# = 6 ]]; then
  [[ "$3" = --local-bundle && "$5" = --allowed-signers ]] || { echo "Invalid source options" >&2; exit 60; }
  source_mode=local-signed-bundle
  bundle_input="$4"
  allowed_signers="$6"
fi
repo=AyobamiH/pi-durable-stripe-crash-lab
image=sha256:758e03ab2a553cf20f71c3495515d6966f125ca7bc1d94197597c4b25067e9f9
base="$HOME/.local/state/pi-durable-exact-source-ci"
mkdir -p "$base"; chmod 700 "$base"
exec 9>"$base/ci-exclusive.lock"
flock -n 9 || { echo "Another research CI job owns the lock" >&2; exit 63; }
if [[ "$source_mode" = public-remote ]]; then
  remote_sha=$(git ls-remote "https://github.com/$repo.git" "refs/heads/$branch" | awk '{print $1}')
  test "$remote_sha" = "$sha" || { echo "Remote branch moved or SHA mismatch" >&2; exit 64; }
fi
short=$(printf '%.11s' "$sha")
name="pi-research-exact-$short"
stamp=$(date -u +%Y%m%dT%H%M%SZ)
log="$base/$stamp-$sha.log"
receipt="$base/$stamp-$sha.receipt.json"
test ! -e "$log" && test ! -e "$receipt"
printf 'SOURCE=%s BRANCH=%s SOURCE_MODE=%s START=%s\n' "$sha" "$branch" "$source_mode" "$(date -u +%FT%TZ)" | tee "$log"
expected_tree=
bundle_sha=
bundle_snapshot=
signer=
signer_fingerprint=
signers_sha=
docker_input=()
stdin_file=/dev/null
if [[ "$source_mode" = local-signed-bundle ]]; then
  # Trust is checked on the owner host; no signing key or trust file enters Docker.
  python3 - "$bundle_input" "$allowed_signers" <<'PY'
import os,stat,sys
for filename in sys.argv[1:]:
 st=os.stat(filename,follow_symlinks=False)
 if not stat.S_ISREG(st.st_mode) or st.st_uid!=os.geteuid() or st.st_mode & 0o022:
  raise SystemExit("Source bundle and allowed-signers file must be owner-owned regular files without group/world write access")
PY
  allowed_signers=$(realpath -- "$allowed_signers")
  script_path=$(realpath -- "$0")
  source_root=$(git -C "$(dirname "$script_path")/.." rev-parse --show-toplevel)
  test "$(git -C "$source_root" remote get-url origin)" = "https://github.com/$repo.git" ||
    { echo "Unexpected local source repository" >&2; exit 64; }
  test "$(git -C "$source_root" rev-parse "refs/heads/$branch")" = "$sha" ||
    { echo "Local branch moved or SHA mismatch" >&2; exit 64; }
  expected_tree=$(git -C "$source_root" rev-parse "$sha^{tree}")
  test "$(git -C "$source_root" show "$sha:ops/run-local-exact-source-ci.sh" | sha256sum | awk '{print $1}')" = \
    "$(sha256sum "$script_path" | awk '{print $1}')" ||
    { echo "Executing CI recipe differs from the signed source commit" >&2; exit 64; }
  signers_sha=$(sha256sum "$allowed_signers" | awk '{print $1}')
  git -C "$source_root" -c gpg.ssh.allowedSignersFile="$allowed_signers" verify-commit "$sha" >> "$log" 2>&1
  signature=$(git -C "$source_root" -c gpg.ssh.allowedSignersFile="$allowed_signers" show -s --format=%G? "$sha")
  test "$signature" = G || { echo "Commit signature is not trusted" >&2; exit 64; }
  signer_fingerprint=$(git -C "$source_root" -c gpg.ssh.allowedSignersFile="$allowed_signers" show -s --format=%GF "$sha")
  signer=$(git -C "$source_root" -c gpg.ssh.allowedSignersFile="$allowed_signers" show -s --format=%GS "$sha")
  test -n "$signer_fingerprint" && test -n "$signer"
  test "$signers_sha" = "$(sha256sum "$allowed_signers" | awk '{print $1}')" ||
    { echo "Signing trust changed during verification" >&2; exit 64; }
  bundle_snapshot="$base/$stamp-$sha.source.bundle"
  python3 - "$bundle_input" "$bundle_snapshot" <<'PY'
import os,shutil,sys
with open(sys.argv[1],"rb") as source,open(sys.argv[2],"xb") as snapshot:
 shutil.copyfileobj(source,snapshot)
 snapshot.flush()
 os.fsync(snapshot.fileno())
os.chmod(sys.argv[2],0o400)
PY
  bundle_sha=$(sha256sum "$bundle_snapshot" | awk '{print $1}')
  test "$(git bundle list-heads "$bundle_snapshot")" = "$sha refs/heads/$branch" ||
    { echo "Bundle must contain only the exact owner branch ref" >&2; exit 64; }
  git -C "$source_root" bundle verify "$bundle_snapshot" >> "$log" 2>&1
  printf 'CI_LOCAL_SOURCE_VERIFIED SHA=%s TREE=%s BUNDLE_SHA256=%s SIGNER=%s\n' \
    "$sha" "$expected_tree" "$bundle_sha" "$signer_fingerprint" >> "$log"
  docker_input=(--interactive)
  stdin_file="$bundle_snapshot"
fi
docker image inspect "$image" >/dev/null
test -z "$(docker ps -a --filter name="$name" --format '{{.Names}}')" || { echo "Owned container exists" >&2; exit 65; }
set +e
docker run --rm --init "${docker_input[@]}" --name "$name" --network bridge \
  --cap-drop ALL --security-opt no-new-privileges --pids-limit 512 --memory 3g --cpus 2 \
  --env EXPECTED_SHA="$sha" --env VERIFIED_BRANCH="$branch" \
  --env CI_SOURCE_MODE="$source_mode" --env EXPECTED_TREE="$expected_tree" --env SOURCE_BUNDLE_SHA256="$bundle_sha" \
  --env GATEWAY_MODE=fixture --env STRIPE_TEST_SECRET_KEY= --env STRIPE_TEST_KEY_FILE= --env NODE_ENV=test \
  "$image" bash -ec '
    set -euo pipefail
    if test "$CI_SOURCE_MODE" = local-signed-bundle; then
      cat > /home/runner/source.bundle
      printf "%s  %s\n" "$SOURCE_BUNDLE_SHA256" /home/runner/source.bundle | sha256sum --check -
      git init --quiet /home/runner/research
      cd /home/runner/research
      # Verify against an empty object database: incomplete bundles cannot borrow host objects.
      git bundle verify /home/runner/source.bundle
      test "$(git bundle list-heads /home/runner/source.bundle)" = "$EXPECTED_SHA refs/heads/$VERIFIED_BRANCH"
      git fetch --quiet --no-tags /home/runner/source.bundle "refs/heads/$VERIFIED_BRANCH"
      git checkout --quiet --detach "$EXPECTED_SHA"
      test "$(git rev-parse HEAD^{tree})" = "$EXPECTED_TREE"
      rm /home/runner/source.bundle
    else
      git clone --quiet --depth 1 --single-branch --branch "$VERIFIED_BRANCH" \
        https://github.com/AyobamiH/pi-durable-stripe-crash-lab.git /home/runner/research
      cd /home/runner/research
    fi
    test "$(git rev-parse HEAD)" = "$EXPECTED_SHA"
    echo "CI_VERIFIED_SHA=$EXPECTED_SHA"
    echo "CI_VERIFIED_TREE=$(git rev-parse HEAD^{tree})"
    echo "CI_PHASE install"; npm ci --ignore-scripts --no-audit --no-fund
    echo "CI_PHASE typecheck"; npm run typecheck
    echo "CI_PHASE unit"; npm test
    echo "CI_PHASE after_provider"; npm run test:e2e
    echo "CI_PHASE before_provider"; LAB_SCENARIO=before-provider npm run test:e2e
    echo "CI_PHASE replay"; node scripts/replay-e2e.mjs
    echo "CI_PHASE matrix"; node experiments/recovery-contract/run.mjs --output .evidence/recovery/ci-matrix
    echo "CI_PHASE concurrency"; node experiments/recovery-contract/concurrency-e2e.mjs --output .evidence/recovery/ci-concurrency
    echo "CI_PHASE subprocess_lifecycle"; node --test experiments/recovery-contract/subprocess-receipt.test.mjs
    echo "CI_PHASE webhook"; node experiments/recovery-contract/webhook-e2e.mjs --output .evidence/recovery/ci-webhook
    echo "CI_PHASE adversarial"; node experiments/recovery-contract/adversarial-e2e.mjs --output .evidence/recovery/ci-adversarial
    node --input-type=module -e '\''
      import assert from "node:assert/strict"; import fs from "node:fs";
      const pre=".evidence/recovery/";
      const get=n=>JSON.parse(fs.readFileSync(pre+n+"/summary.json","utf8"));
      const m=get("ci-matrix"),c=get("ci-concurrency"),w=get("ci-webhook"),a=get("ci-adversarial");
      assert.deepEqual([m.runCount,c.runs,w.cases,a.repetitions],[120,9,15,3]);
      assert.equal(m.counts["C-authority-ledger"].unsafe,0);
      console.log("CI_VERIFIED_MATRIX 120/9/15/3");
    '\''
    echo "CI_PHASE hosted_pi14_evidence"; node experiments/pi14-hosted-inert/verify-evidence.mjs
    echo "CI_PHASE october_archive"; node scripts/verify-evidence.mjs
    echo "CI_PHASE october_recovery"; node scripts/verify-october-recovery.mjs --self-test
    echo "CI_PHASE december_recovery"; node scripts/verify-recovery-completion.mjs --self-test
    echo "CI_PHASE reconciliation_fault_race_archive"
    if test -f docs/evidence/reconciliation-fault-race-20261207/manifest.json; then
      node scripts/verify-reconciliation-fault-race.mjs --self-test
      echo "CI_VERIFIED_RECONCILIATION_FAULT_RACE_ARCHIVE"
    elif test -e docs/evidence/reconciliation-fault-race-20261207; then
      echo "New hosted archive exists without its manifest" >&2; exit 66
    else
      echo "CI_NOT_RUN_RECONCILIATION_FAULT_RACE_ARCHIVE unavailable in this source revision"
    fi
    echo "EXACT_SOURCE_LOCAL_CI_PASSED"
  ' < "$stdin_file" >> "$log" 2>&1
code=$?
set -e
sum=$(sha256sum "$log" | awk '{print $1}')
python3 - "$receipt" "$sha" "$branch" "$code" "$sum" "$source_mode" "$expected_tree" \
  "$bundle_sha" "$bundle_snapshot" "$signer" "$signer_fingerprint" "$signers_sha" "$log" <<'PY'
import json,os,re,sys,datetime
(out,sha,branch,code,digest,source_mode,expected_tree,bundle_sha,bundle_path,
 signer,fingerprint,signers_sha,log_path)=sys.argv[1:]
with open(log_path) as f:
 lines=f.read().splitlines()
trees=[line.removeprefix("CI_VERIFIED_TREE=") for line in lines if line.startswith("CI_VERIFIED_TREE=")]
tree=trees[0] if len(trees)==1 and re.fullmatch(r"[a-f0-9]{40}",trees[0]) else None
archive="passed" if "CI_VERIFIED_RECONCILIATION_FAULT_RACE_ARCHIVE" in lines else (
 "not-run-unavailable" if any(line.startswith("CI_NOT_RUN_RECONCILIATION_FAULT_RACE_ARCHIVE ") for line in lines) else "not-completed")
with open(out,"x") as f:
 json.dump({"utc":datetime.datetime.now(datetime.timezone.utc).isoformat(),"repository":"AyobamiH/pi-durable-stripe-crash-lab",
  "sha":sha,"branch":branch,"mode":"owner-local-isolated-Docker-NOT-GitHub-Actions","sourceMode":source_mode,
  "sourceTree":tree,"expectedSourceTree":expected_tree or None,"sourceBundleSha256":bundle_sha or None,
  "sourceBundlePath":bundle_path or None,
  "commitSignature":{"signer":signer,"fingerprint":fingerprint,"allowedSignersSha256":signers_sha} if signer else None,
  "reconciliationFaultRaceArchive":archive,"noProviderWrites":True,"exitCode":int(code),"passed":int(code)==0,"logSha256":digest},f,indent=2)
 f.write("\n")
os.chmod(out,0o600)
PY
echo "CI_EXIT=$code LOG=$log RECEIPT=$receipt"
exit "$code"
