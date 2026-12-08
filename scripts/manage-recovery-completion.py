#!/usr/bin/env python3
"""Bounded deployment/provenance/cleanup for the frozen recovery experiments.

No action here invokes an agent operation or makes a Stripe payment request.
Cloudflare content readback: GET workers/scripts/{name}/content/v2.
Wrangler 4.151.1 supports deploy --dry-run --outdir, --no-bundle, --secrets-file.
"""
import argparse
import datetime as dt
import email.policy
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import stat
import subprocess
import sys
import tempfile
import tomllib
import urllib.error
import urllib.request
from email.parser import BytesParser

ROOT = Path(__file__).resolve().parents[1]
RUN = ROOT / "experiments/hosted-recovery-completion-20261202"
PLAN_FILE = RUN / "run-plan.json"
BUILD = ROOT / ".evidence/completion-builds"
PUBLIC = ROOT / "docs/evidence/hosted-recovery-completion-20261202/deployment"
PRIVATE = Path.home() / ".config/pi-durable-stripe-lab"
CONTROL = PRIVATE / "completion-20261202-control.json"
WRANGLER = ROOT / "node_modules/.bin/wrangler"
CF_ACCOUNT = "6ddcbcb8474f1a7e460b2f0aabec0e2f"
STRIPE_ACCOUNT = "acct_1QNKKrGbPfXt7ec5"
EXPECTED = {
    "receipt": ("lab-20261202-receipt-d1f5830a", "pi-recovery-261202-r-d1f5830a"),
    "response-loss": ("lab-20261202-response-loss-81e9ce86", "pi-recovery-261202-l-81e9ce86"),
}
ORDER = [("receipt", "gateway"), ("receipt", "agent"),
         ("response-loss", "relay"), ("response-loss", "gateway"), ("response-loss", "agent")]
SECRET_VALUES = []
EXPERIMENT = "hosted-recovery-completion-20261202"

def select_experiment(name):
    global EXPERIMENT, RUN, PLAN_FILE, BUILD, PUBLIC, CONTROL, EXPECTED, ORDER
    if name == EXPERIMENT:
        return
    if name != "reconciliation-fault-race-20261207":
        raise RuntimeError("Unknown bounded experiment")
    EXPERIMENT = name
    RUN = ROOT / "experiments" / name
    PLAN_FILE = RUN / "run-plan.json"
    BUILD = ROOT / ".evidence" / name
    PUBLIC = ROOT / "docs/evidence" / name / "deployment"
    CONTROL = PRIVATE / "reconciliation-fault-race-20261207-control.json"
    EXPECTED = {'reconciliation-failure': ('lab-20261207-f-882f3e43', 'pi-recovery-261207-f-882f3e43'), 'recovery-race': ('lab-20261207-r-f715ab24', 'pi-recovery-261207-r-f715ab24')}
    ORDER = [(scenario, kind) for scenario in EXPECTED for kind in ("relay", "gateway", "agent")]


def now():
    return dt.datetime.now(dt.timezone.utc).isoformat()

def stamp():
    return dt.datetime.now(dt.timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")

def digest(data):
    return hashlib.sha256(data).hexdigest()

def safe_text(value):
    text = str(value)
    for secret in SECRET_VALUES:
        if secret:
            text = text.replace(secret, "[redacted]")
    return re.sub(r"\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}\b", "[redacted-stripe-key]", text)

def redact(value):
    if isinstance(value, list):
        return [redact(item) for item in value]
    if isinstance(value, dict):
        if str(value.get("type", "")).startswith("secret"):
            return {key: redact(value[key]) for key in ("name", "type") if key in value}
        return {key: ("[redacted]" if key.lower() in {
            "authorization", "oauth_token", "access_token", "refresh_token", "client_secret"
        } else redact(item)) for key, item in value.items()}
    return safe_text(value) if isinstance(value, str) else value

def write_json(path, value, *, replace=False):
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w" if replace else "x", encoding="utf8") as handle:
        json.dump(redact(value), handle, indent=2, sort_keys=True)
        handle.write("\n")
        handle.flush()
        os.fsync(handle.fileno())

def process(args, *, timeout=120, secret=False):
    env = os.environ.copy()
    for key in list(env):
        if key.startswith("STRIPE_") or key in {
            "LAB_CONTROL_TOKEN", "CLOUDFLARE_API_TOKEN", "CLOUDFLARE_API_KEY",
            "CLOUDFLARE_EMAIL", "CF_API_KEY", "CF_API_TOKEN", "CF_EMAIL"
        }:
            env.pop(key)
    env.update(CI="1", WRANGLER_SEND_METRICS="false",
               CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV="false",
               CLOUDFLARE_ACCOUNT_ID=CF_ACCOUNT)
    result = subprocess.run([str(arg) for arg in args], cwd=ROOT, env=env,
                            capture_output=True, text=True, timeout=timeout)
    if secret:
        if result.returncode:
            raise RuntimeError("Private test-key/account verification failed: " + safe_text(result.stderr[-1000:]))
        return result.stdout
    return result.returncode, safe_text(result.stdout), safe_text(result.stderr)

def git(*args):
    code, out, err = process(["git", *args])
    if code:
        raise RuntimeError("Git command failed: " + err)
    return out.strip()

def tracked_source():
    if git("status", "--porcelain", "--untracked-files=no"):
        raise RuntimeError("Tracked changes must be committed before building or deploying")
    required = ["src/worker.ts", "src/hosted-gateway.ts", "src/stripe-response-loss-relay.ts",
                "package-lock.json", "scripts/manage-recovery-completion.py",
                str(PLAN_FILE.relative_to(ROOT))]
    required += [str((RUN / (scenario + "-" + kind + ".jsonc")).relative_to(ROOT)) for scenario, kind in ORDER]
    for path in required:
        git("ls-files", "--error-unmatch", "--", path)
    return git("rev-parse", "HEAD")

def load_plan():
    plan = json.loads(PLAN_FILE.read_text())
    if (plan.get("schema") != 1 or plan.get("accountId") != STRIPE_ACCOUNT or
        plan.get("cloudflareAccountId") != CF_ACCOUNT or plan.get("livemode") is not False or
        plan.get("maxPaymentIntents") != 2 or plan.get("amountMinorPerOperation") != 100 or
        plan.get("currency") != "gbp" or plan.get("noPaidLlm") is not True or
        plan.get("stripeApiVersion") != "2026-11-18.endive"):
        raise RuntimeError("Frozen experiment plan does not match the authorised scope")
    operations = {item["scenario"]: item for item in plan["operations"]}
    if len(plan["operations"]) != 2 or set(operations) != set(EXPECTED):
        raise RuntimeError("Exactly the two frozen scenarios are required")
    workers = []
    for scenario, kind in ORDER:
        operation = operations[scenario]
        operation_id, prefix = EXPECTED[scenario]
        name = prefix + "-" + kind
        if operation["operationId"] != operation_id or operation[kind + "Name"] != name:
            raise RuntimeError("Frozen resource or operation identity changed")
        config_path = RUN / (scenario + "-" + kind + ".jsonc")
        config = json.loads(config_path.read_text())
        variables = config.get("vars", {})
        if (config["name"] != name or config["account_id"] != CF_ACCOUNT or
            variables.get("LAB_OPERATION_ID") != operation_id or
            variables.get("LAB_RECOVERY_COMPLETION") != "true" or
            variables.get("LAB_SCENARIO") != ("response-loss" if EXPERIMENT == "reconciliation-fault-race-20261207" else scenario) or
            variables.get("LAB_EFFECT_EXPIRES_AT") != plan["effectExpiresAt"] or
            variables.get("LAB_RECONCILE_FROM") != str(plan["fromEpoch"]) or
            variables.get("STRIPE_API_VERSION") != plan["stripeApiVersion"] or
            config.get("workers_dev") != (kind == "agent") or config.get("preview_urls") is not False):
            raise RuntimeError("Worker configuration is outside the frozen plan: " + name)
        expected_services = ({"STRIPE_GATEWAY": prefix + "-gateway"} if kind == "agent" else
                             {"STRIPE_FAULT_RELAY": prefix + "-relay"} if operation.get("relayName") and kind == "gateway" else {})
        if {entry["binding"]: entry["service"] for entry in config.get("services", [])} != expected_services:
            raise RuntimeError("Unexpected service binding: " + name)
        if EXPERIMENT == "reconciliation-fault-race-20261207":
            expected_fault = {"reconciliation-failure": "fail", "recovery-race": "hold"}[scenario]
            if operation.get("readFaultMode") != expected_fault or variables.get("LAB_RECONCILIATION_READ_FAULT") != expected_fault:
                raise RuntimeError("Reconciliation read fault differs from the frozen scope")
        if config.get("routes") or config.get("route") or config.get("triggers"):
            raise RuntimeError("Public routes or schedules are outside this experiment")
        workers.append({"scenario": scenario, "kind": kind, "name": name,
                        "configPath": str(config_path.relative_to(ROOT)), "config": config})
    return plan, workers

def clean_build(manifest, require_head=True):
    if require_head and tracked_source() != manifest["sourceCommit"]:
        raise RuntimeError("Build source commit differs from the clean current source")
    if digest(PLAN_FILE.read_bytes()) != manifest["planSha256"]:
        raise RuntimeError("Frozen plan changed after build")
    if digest((ROOT / "package-lock.json").read_bytes()) != manifest["lockSha256"]:
        raise RuntimeError("Lockfile changed after build")
    for worker in manifest["workers"]:
        if digest((ROOT / worker["configPath"]).read_bytes()) != worker["configSha256"]:
            raise RuntimeError("Build configuration changed: " + worker["name"])
        for item in worker["files"]:
            if digest((ROOT / item["path"]).read_bytes()) != item["sha256"]:
                raise RuntimeError("Immutable build artifact changed: " + item["path"])

def build():
    plan, workers = load_plan()
    source = tracked_source()
    BUILD.mkdir(parents=True, exist_ok=True)
    manifest_path = BUILD / "build-manifest.json"
    if manifest_path.exists():
        manifest = json.loads(manifest_path.read_text())
        clean_build(manifest)
        return {"action": "build", "reusedVerifiedImmutableBuild": True, "sourceCommit": source}
    code, version, err = process([WRANGLER, "--version"])
    if code or not re.search(r"\b4\.151\.1\b", version):
        raise RuntimeError("Pinned Wrangler 4.151.1 is required: " + version + err)
    manifest = {"schema": 1, "builtAt": now(), "sourceCommit": source, "wranglerVersion": "4.151.1",
                "planSha256": digest(PLAN_FILE.read_bytes()), "lockSha256": digest((ROOT / "package-lock.json").read_bytes()),
                "workers": []}
    if EXPERIMENT == "reconciliation-fault-race-20261207":
        source_paths = ["src/worker.ts", "src/hosted-gateway.ts", "src/stripe-response-loss-relay.ts",
                        "scripts/hosted-recovery-completion.mjs", "scripts/manage-recovery-completion.py",
                        "scripts/recovery-acceptance.mjs", "scripts/verify-reconciliation-fault-race.mjs",
                        "package.json", "package-lock.json", "scripts/test-scope.mjs",
                        "ops/run-local-exact-source-ci.sh", str(PLAN_FILE.relative_to(ROOT))]
        source_paths.extend(worker["configPath"] for worker in workers)
        for name in source_paths:
            git("ls-files", "--error-unmatch", "--", name)
        manifest["sourceFiles"] = [{"path": name, "sha256": digest((ROOT / name).read_bytes())} for name in source_paths]
        manifest["sourceTree"] = git("rev-parse", "HEAD^{tree}")
    for worker in workers:
        label = worker["scenario"] + "-" + worker["kind"]
        output = BUILD / label
        if output.exists():
            raise RuntimeError("Build output already exists without a completed manifest; inspect it: " + label)
        code, out, err = process([WRANGLER, "deploy", "--dry-run", "--outdir", output,
                                  "--config", ROOT / worker["configPath"]], timeout=120)
        (BUILD / (label + "-build.log")).write_text(out + err)
        if code:
            raise RuntimeError("Dry-run build failed for " + label + ": " + (out + err)[-2000:])
        files = sorted(path for path in output.rglob("*") if path.is_file())
        entry = output / (Path(worker["config"]["main"]).stem + ".js")
        if not entry.exists():
            candidates = [path for path in files if path.suffix in (".js", ".mjs")]
            if len(candidates) != 1:
                raise RuntimeError("Cannot identify an unambiguous built entry for " + label)
            entry = candidates[0]
        archived = PUBLIC / "artifacts" / label
        archived.mkdir(parents=True, exist_ok=False)
        recorded = []
        for path in files:
            relative = path.relative_to(output)
            data = path.read_bytes()
            target = archived / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(data)
            recorded.append({"path": str(path.relative_to(ROOT)), "module": str(relative),
                             "sha256": digest(data), "bytes": len(data),
                             "archivePath": str(target.relative_to(ROOT))})
        manifest["workers"].append({
            **{key: worker[key] for key in ("scenario", "kind", "name", "configPath")},
            "configSha256": digest((ROOT / worker["configPath"]).read_bytes()),
            "entryPath": str(entry.relative_to(ROOT)), "entryModule": str(entry.relative_to(output)),
            "entrySha256": digest(entry.read_bytes()), "files": recorded})
    write_json(manifest_path, manifest)
    write_json(PUBLIC / "build-manifest.json", manifest)
    return {"action": "build", "sourceCommit": source, "workers": len(workers), "manifest": str(manifest_path.relative_to(ROOT))}

def owner_file(path, limit=65536):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or stat.S_IMODE(info.st_mode) != 0o600 or info.st_size > limit:
            raise RuntimeError("Owner-only regular 0600 file required: " + str(path))
        return os.read(fd, limit + 1)
    finally:
        os.close(fd)

def cloudflare_token():
    data = tomllib.loads(owner_file(Path.home() / ".config/.wrangler/config/default.toml").decode())
    token = data.get("oauth_token")
    if not isinstance(token, str) or not token:
        raise RuntimeError("Existing Wrangler OAuth session is unavailable")
    SECRET_VALUES.append(token)
    return token

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None

class Cloudflare:
    def __init__(self, workers):
        self.names = {worker["name"] for worker in workers}
        self.token = cloudflare_token()
        self.opener = urllib.request.build_opener(NoRedirect())

    def request(self, name, suffix="", method="GET"):
        if name not in self.names or method not in ("GET", "DELETE") or (
            suffix not in ("", "/settings", "/deployments", "/content/v2") and
            not re.fullmatch(r"/versions/[a-f0-9-]{36}", suffix)):
            raise RuntimeError("Cloudflare request is outside the frozen experiment resources")
        if method == "DELETE" and suffix:
            raise RuntimeError("Only scoped Worker deletion is supported")
        url = "https://api.cloudflare.com/client/v4/accounts/" + CF_ACCOUNT + "/workers/scripts/" + name + suffix
        request = urllib.request.Request(url, method=method, headers={"Authorization": "Bearer " + self.token})
        started = now()
        try:
            response = self.opener.open(request, timeout=45)
        except urllib.error.HTTPError as error:
            response = error
        with response:
            body = response.read()
            record = {"at": started, "finishedAt": now(), "method": method, "resource": name + suffix,
                      "httpStatus": response.status, "bodySha256": digest(body),
                      "headers": {key: response.headers[key] for key in ("date", "content-type", "cf-ray", "cf-entrypoint", "etag") if key in response.headers}}
        try:
            record["body"] = redact(json.loads(body))
        except (ValueError, UnicodeError):
            pass
        return record, body

def check_api(record, expected=(200,)):
    if record["httpStatus"] not in expected or record.get("body", {}).get("success") is False:
        raise RuntimeError("Cloudflare " + record["resource"] + " HTTP " + str(record["httpStatus"]) + ": " +
                           safe_text(json.dumps(record.get("body", {}).get("errors", [])))[:1500])
    return record.get("body", {}).get("result")

def credentials():
    PRIVATE.mkdir(mode=0o700, parents=True, exist_ok=True)
    script = """import {loadPrivateTestKey,verifyTestAccount} from './scripts/test-scope.mjs';
const key=loadPrivateTestKey(process.argv[1]); const account=await verifyTestAccount(key);
process.stdout.write(JSON.stringify({key,account}));"""
    raw = process(["node", "--input-type=module", "-e", script, PRIVATE / "stripe-test.env"], secret=True)
    data = json.loads(raw)
    key = data["key"]
    SECRET_VALUES.append(key)
    if data["account"] != {"accountId": STRIPE_ACCOUNT, "livemode": False}:
        raise RuntimeError("Fresh Stripe test-account verification did not match")
    if not CONTROL.exists():
        fd = os.open(CONTROL, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
        with os.fdopen(fd, "w") as handle:
            json.dump({"LAB_CONTROL_TOKEN": secrets.token_hex(32)}, handle)
            handle.flush()
            os.fsync(handle.fileno())
    control = json.loads(owner_file(CONTROL, 4096))
    if set(control) != {"LAB_CONTROL_TOKEN"} or not re.fullmatch(r"[a-f0-9]{64}", control["LAB_CONTROL_TOKEN"]):
        raise RuntimeError("Unexpected private completion control-file format")
    SECRET_VALUES.append(control["LAB_CONTROL_TOKEN"])
    return key, control, data["account"]

def deploy():
    plan, workers = load_plan()
    manifest = json.loads((BUILD / "build-manifest.json").read_text())
    clean_build(manifest)
    expiry = dt.datetime.fromisoformat(plan["effectExpiresAt"])
    if dt.datetime.now(dt.timezone.utc) >= expiry:
        raise RuntimeError("Frozen test dispatch window has expired")
    journal_path = BUILD / "deployment-journal.json"
    if journal_path.exists():
        raise RuntimeError("A deployment journal already exists; inspect/snapshot it before any further deployment")
    cf = Cloudflare(workers)
    checks = []
    for worker in workers:
        record, _ = cf.request(worker["name"], "/settings")
        checks.append(record)
        if record["httpStatus"] != 404:
            check_api(record)
            raise RuntimeError("Resource name already exists; no deployment performed: " + worker["name"])
    key, control, account = credentials()
    journal = {"schema": 1, "startedAt": now(), "sourceCommit": manifest["sourceCommit"],
               "planSha256": manifest["planSha256"], "preflight": checks,
               "stripeAccountVerification": account, "dispatches": [], "complete": False}
    write_json(journal_path, journal)
    try:
        for worker in manifest["workers"]:
            current = {"name": worker["name"], "startedAt": now(), "status": "dispatch_started"}
            journal["dispatches"].append(current)
            write_json(journal_path, journal, replace=True)
            payload = control if worker["kind"] == "agent" else {"STRIPE_TEST_SECRET_KEY": key}
            temporary = None
            try:
                with tempfile.NamedTemporaryFile(mode="w", prefix="completion-secrets-", suffix=".json",
                                                 dir=PRIVATE, delete=False) as handle:
                    temporary = Path(handle.name)
                    os.fchmod(handle.fileno(), 0o600)
                    json.dump(payload, handle)
                    handle.flush()
                    os.fsync(handle.fileno())
                args = [WRANGLER, "deploy", ROOT / worker["entryPath"], "--no-bundle",
                        "--config", ROOT / worker["configPath"], "--secrets-file", temporary,
                        "--tag", manifest["sourceCommit"][:12],
                        "--message", "Pi recovery completion " + manifest["sourceCommit"]]
                code, out, err = process(args, timeout=180)
                label = worker["scenario"] + "-" + worker["kind"]
                log_path = PUBLIC / (label + "-deploy.log")
                log_path.parent.mkdir(parents=True, exist_ok=True)
                log_path.write_text(out + err)
                current.update(finishedAt=now(), exitCode=code, log=str(log_path.relative_to(ROOT)),
                               status="deployed" if code == 0 else "failed")
                write_json(journal_path, journal, replace=True)
                if code:
                    raise RuntimeError("Wrangler deployment failed: " + worker["name"] + " " + (out + err)[-1800:])
            finally:
                if temporary is not None:
                    temporary.unlink(missing_ok=True)
        journal["complete"] = True
    except Exception as error:
        journal["error"] = safe_text(error)
        raise
    finally:
        journal["finishedAt"] = now()
        write_json(journal_path, journal, replace=True)
        write_json(PUBLIC / ("deployment-" + stamp() + ".json"), journal)
    return {"action": "deploy", "sourceCommit": manifest["sourceCommit"], "workers": len(workers), "complete": True}

def content_modules(record, body):
    content_type = record["headers"].get("content-type", "")
    if content_type.startswith("multipart/"):
        message = BytesParser(policy=email.policy.default).parsebytes(
            ("Content-Type: " + content_type + "\r\nMIME-Version: 1.0\r\n\r\n").encode() + body)
        result = {}
        for part in message.iter_parts():
            name = part.get_param("name", header="content-disposition") or part.get_filename()
            data = part.get_payload(decode=True)
            if not name or data is None or Path(name).is_absolute() or ".." in Path(name).parts or name in result:
                raise RuntimeError("Invalid or duplicate multipart module")
            result[name] = data
        return result
    return {record["headers"].get("cf-entrypoint", "index.js"): body}

def verify_bindings(config, body, kind):
    bindings = body.get("bindings")
    if not isinstance(bindings, list):
        raise RuntimeError("Settings did not include binding metadata")
    by_name = {item.get("name"): item for item in bindings}
    for name, value in config["vars"].items():
        if by_name.get(name, {}).get("type") != "plain_text" or by_name[name].get("text") != value:
            raise RuntimeError("Deployed variable differs from frozen config: " + name)
    for service in config.get("services", []):
        item = by_name.get(service["binding"], {})
        if item.get("type") != "service" or item.get("service") != service["service"]:
            raise RuntimeError("Deployed service binding differs: " + service["binding"])
    for binding in config["durable_objects"]["bindings"]:
        item = by_name.get(binding["name"], {})
        if item.get("type") != "durable_object_namespace" or item.get("class_name") != binding["class_name"]:
            raise RuntimeError("Deployed Durable Object class differs: " + binding["name"])
    wanted = {"LAB_CONTROL_TOKEN"} if kind == "agent" else {"STRIPE_TEST_SECRET_KEY"}
    actual = {item.get("name") for item in bindings if item.get("type") == "secret_text"}
    if actual != wanted:
        raise RuntimeError("Deployed secret binding names differ from the intended worker role")

def verify_content(artifact, content, body):
    """Runtime bytes are exact; debug sourcemaps have separate, explicit evidence."""
    parts = content_modules(content, body)
    modules = {name: data for name, data in parts.items() if not name.endswith(".map")}
    maps = {name: data for name, data in parts.items() if name.endswith(".map")}
    entry = content["headers"].get("cf-entrypoint")
    if not entry and len(modules) == 1:
        entry = next(iter(modules))
    if entry not in modules:
        raise RuntimeError("Cannot locate declared deployed runtime entry: " + artifact["name"])
    hashes = {module: digest(data) for module, data in modules.items()}
    local = {file["module"]: file["sha256"] for file in artifact["files"]
             if not file["module"].endswith(".map")
             and not Path(file["module"]).name.lower().startswith("readme")
             and Path(file["module"]).name != "bundle-meta.json"}
    if hashes[entry] != artifact["entrySha256"]:
        raise RuntimeError("Deployed entry bytes differ from immutable build: " + artifact["name"])
    single_js = (len(local) == 1 and artifact["entryModule"] in local and
                 Path(artifact["entryModule"]).suffix in (".js", ".mjs"))
    if single_js:
        if len(hashes) != 1:
            raise RuntimeError("Expected exactly one deployed runtime module: " + artifact["name"])
    elif hashes != local:
        raise RuntimeError("Deployed runtime module names or hashes differ from immutable build: " + artifact["name"])
    local_files = {file["module"]: file for file in artifact["files"]}
    map_records = []
    for name, data in maps.items():
        expected = local_files.get(name)
        if expected is None and single_js and name == entry + ".map":
            expected = local_files.get(artifact["entryModule"] + ".map")
        record = {"module": name, "uploadedSha256": digest(data), "uploadedBytes": len(data),
                  "localSha256": expected["sha256"] if expected else None,
                  "byteIdentical": expected is not None and digest(data) == expected["sha256"],
                  "runtimeByteEquivalence": False, "sourcesContentIdentityMatch": None}
        map_records.append(record)
        if expected is None:
            record["comparisonUnavailable"] = "No corresponding local debug sourcemap"
            continue
        local_data = (ROOT / expected["path"]).read_bytes()
        record["localBytes"] = len(local_data)
        try:
            original, uploaded = json.loads(local_data), json.loads(data)
            record["changedFields"] = []
            for field in sorted(set(original) | set(uploaded)):
                if original.get(field) == uploaded.get(field):
                    continue
                before = original.get(field)
                after = uploaded.get(field)
                change = {"field": field,
                          "localValueSha256": digest(json.dumps(before, sort_keys=True).encode()),
                          "uploadedValueSha256": digest(json.dumps(after, sort_keys=True).encode())}
                if field in ("version", "file", "sourceRoot", "sources"):
                    change.update(local=before, uploaded=after)
                record["changedFields"].append(change)
            original_sources, uploaded_sources = original.get("sourcesContent"), uploaded.get("sourcesContent")
            if isinstance(original_sources, list) and isinstance(uploaded_sources, list):
                def source_hashes(values):
                    if not all(isinstance(value, str) or value is None for value in values):
                        raise ValueError("Invalid embedded source content")
                    return [digest(value.encode()) if isinstance(value, str) else None for value in values]
                before_hashes, after_hashes = source_hashes(original_sources), source_hashes(uploaded_sources)
                record.update(localSourcesContentSha256=before_hashes,
                              uploadedSourcesContentSha256=after_hashes,
                              sourcesContentIdentityMatch=before_hashes == after_hashes)
            else:
                record["comparisonUnavailable"] = "Embedded source content is not present in both maps"
        except (ValueError, TypeError, UnicodeError) as error:
            record["comparisonUnavailable"] = str(error)
    return {"entryModule": entry, "entrySha256": hashes[entry], "runtimeModuleSha256": hashes,
            "runtimeModulesByteIdentical": True, "sourcemaps": map_records,
            "sourcemapNote": "Wrangler may remap debug sourcemaps during upload; their byte hashes are retained separately from exact runtime-code verification."}

def snapshot():
    _, workers = load_plan()
    manifest = json.loads((BUILD / "build-manifest.json").read_text())
    clean_build(manifest, require_head=False)
    cf = Cloudflare(workers)
    directory = PUBLIC / "snapshots" / stamp()
    directory.mkdir(parents=True)
    report = {"schema": 1, "startedAt": now(), "sourceCommit": manifest["sourceCommit"],
              "verificationSourceCommit": git("rev-parse", "HEAD"),
              "verificationScriptSha256": digest(Path(__file__).read_bytes()),
              "planSha256": manifest["planSha256"], "workers": [], "verified": False}
    by_name = {worker["name"]: worker for worker in workers}
    try:
        for artifact in manifest["workers"]:
            name = artifact["name"]
            worker_dir = directory / name
            worker_dir.mkdir()
            item = {"name": name, "verified": False}
            report["workers"].append(item)
            settings, _ = cf.request(name, "/settings")
            deployment, _ = cf.request(name, "/deployments")
            write_json(worker_dir / "settings.json", settings)
            write_json(worker_dir / "deployments.json", deployment)
            settings_body = check_api(settings)
            deployments = check_api(deployment)["deployments"]
            if not deployments:
                raise RuntimeError("No active deployment: " + name)
            active = deployments[0]
            versions = active.get("versions", [])
            if len(versions) != 1 or versions[0].get("percentage") != 100:
                raise RuntimeError("Expected one active version serving 100%: " + name)
            version_id = versions[0]["version_id"]
            version, _ = cf.request(name, "/versions/" + version_id)
            version_body = check_api(version)
            write_json(worker_dir / "version.json", version)
            if version_body.get("id") != version_id:
                raise RuntimeError("Version response identity differs from active deployment: " + name)
            content, body = cf.request(name, "/content/v2")
            check_api(content)
            # The content endpoint returns code only, nevertheless reject leaked
            # credentials rather than archiving a response containing them.
            if any(value.encode() in body for value in SECRET_VALUES if value) or re.search(rb"\bsk_(?:test|live)_[A-Za-z0-9]{16,}\b", body):
                raise RuntimeError("Credential-like content in script readback; raw response was not archived")
            (worker_dir / "content.multipart").write_bytes(body)
            write_json(worker_dir / "content-response.json", content)
            comparison = verify_content(artifact, content, body)
            write_json(worker_dir / "module-comparison.json", comparison)
            config = by_name[name]["config"]
            verify_bindings(config, settings_body, artifact["kind"])
            resources = version_body.get("resources", {})
            verify_bindings(config, resources, artifact["kind"])
            runtime = resources.get("script_runtime", {})
            if (runtime.get("compatibility_date") != config.get("compatibility_date") or
                sorted(runtime.get("compatibility_flags", [])) != sorted(config.get("compatibility_flags", []))):
                raise RuntimeError("Active version runtime configuration differs from frozen config: " + name)
            # Bracket the content/configuration reads with active deployment reads.
            # A concurrent deployment invalidates this snapshot rather than mixing versions.
            after, _ = cf.request(name, "/deployments")
            write_json(worker_dir / "deployments-after.json", after)
            after_deployments = check_api(after)["deployments"]
            if (not after_deployments or after_deployments[0].get("id") != active["id"] or
                after_deployments[0].get("versions") != versions):
                raise RuntimeError("Active deployment changed during source/configuration readback: " + name)
            item.update(verified=True, deploymentId=active["id"], versionId=version_id,
                        activeDeploymentStable=True, versionBindingsVerified=True, versionRuntimeVerified=True,
                        **comparison, evidenceDirectory=str(worker_dir.relative_to(ROOT)))
        report["verified"] = True
    except Exception as error:
        report["error"] = safe_text(error)
        raise
    finally:
        report["finishedAt"] = now()
        write_json(directory / "snapshot.json", report)
        write_json(BUILD / "latest-snapshot.json", {"path": str((directory / "snapshot.json").relative_to(ROOT)),
                                                  "verified": report["verified"]}, replace=True)
    return {"action": "snapshot", "verified": True, "path": str((directory / "snapshot.json").relative_to(ROOT))}

def cleanup():
    _, workers = load_plan()
    journal = json.loads((BUILD / "deployment-journal.json").read_text())
    if journal["planSha256"] != digest(PLAN_FILE.read_bytes()):
        raise RuntimeError("Cleanup plan differs from deployment ownership journal")
    dispatched = {item["name"] for item in journal["dispatches"]}
    cf = Cloudflare(workers)
    order = sorted(workers, key=lambda worker: {"agent": 0, "gateway": 1, "relay": 2}[worker["kind"]])
    report = {"schema": 1, "startedAt": now(), "planSha256": journal["planSha256"], "workers": [], "verified": False}
    try:
        for worker in order:
            name = worker["name"]
            item = {"name": name}
            report["workers"].append(item)
            before, _ = cf.request(name, "/settings")
            item["before"] = before
            if before["httpStatus"] != 404:
                check_api(before)
                if name not in dispatched:
                    raise RuntimeError("Resource exists without a matching deployment dispatch: " + name)
                deleted, _ = cf.request(name, method="DELETE")
                item["delete"] = deleted
                check_api(deleted, (200, 202, 204))
            after, _ = cf.request(name)
            item["readback"] = after
            if after["httpStatus"] != 404:
                raise RuntimeError("Deletion not independently confirmed by GET 404: " + name)
            item["verifiedAbsent"] = True
        report["verified"] = True
    except Exception as error:
        report["error"] = safe_text(error)
        raise
    finally:
        report["finishedAt"] = now()
        write_json(PUBLIC / ("cleanup-" + stamp() + ".json"), report)
    return {"action": "cleanup", "verified": True, "workersAbsent": len(workers)}

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("build", "deploy", "snapshot", "cleanup"))
    parser.add_argument("--experiment", default="hosted-recovery-completion-20261202", choices=("hosted-recovery-completion-20261202", "reconciliation-fault-race-20261207"))
    args = parser.parse_args()
    select_experiment(args.experiment)
    try:
        result = globals()[args.action]()
        print(json.dumps(redact(result), indent=2))
    except Exception as error:
        print(json.dumps({"action": args.action, "error": safe_text(error)}), file=sys.stderr)
        raise SystemExit(1)

if __name__ == "__main__":
    main()
