#!/usr/bin/env python3
"""Recoverable operator for one K0NGO v2 preprod scenario."""

import argparse
from contextlib import contextmanager, ExitStack
import fcntl
import hashlib
import os
from pathlib import Path
import re
import signal
import stat
import subprocess
import sys
import tempfile
import time

ROOT = Path(__file__).resolve().parents[1]
EVIDENCE = ROOT / "evidence"
sys.dont_write_bytecode = True  # The runner invokes this from a pinned, clean checkout.
sys.path.insert(0, str(EVIDENCE))

from capture import header_at, point, schedule
from covered import load_indices, read_block
from formats import Invalid, Unavailable, encoded, parse, read_file, require, tool_environment
from history_v2 import EntropyIndex, now_ms
from live_pipeline import prepare_metadata, send_metadata
from network import genesis_hashes, node, pool_id, query, setup, wait_epoch
from preprod_access import DEMETER, ProjectAccess, demeter_access
from profile_v2 import deployment_id, windows
from settlement import check_api_version, K, posix_sec, preprod_slot
from timing import bounds, millis, utc

BUDGET = 250_000_000
MAX_SENDS = 3
ROLES = {"provider": "K0NGO_PROVIDER_WALLET", "buyer": "K0NGO_BUYER_WALLET"}
ROLE = {"publish-references": "buyer", "settings": "provider", "offer": "provider", "accept": "buyer",
        "cancel": "provider", "claim": "buyer", "expire": "provider"}
HEX64 = re.compile(r"[0-9a-f]{64}\Z")


class OperationError(Unavailable):
    """The bridge failed without establishing an external effect."""


def absolute(name):
    p = Path(name)
    require(p.is_absolute(), "operator paths must be absolute")
    return p


def read(path, limit=1_048_576):
    return parse(read_file(path, limit))


def sha(path, limit=1_048_576):
    return hashlib.sha256(read_file(path, limit)).hexdigest()


def fsync_dir(path):
    fd = os.open(path, os.O_DIRECTORY | os.O_RDONLY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def atomic(path, data, *, create=False):
    # Same directory for atomic publication, including after process/power loss.
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as temp:
        src = Path(temp.name)
        try:
            temp.write(data)
            temp.flush()
            os.fsync(temp.fileno())
            if create:
                os.link(src, path)
                src.unlink()
            else:
                os.replace(src, path)
            fsync_dir(path.parent)
        finally:
            src.unlink(missing_ok=True)


def write_once(path, value):
    data = encoded(value)
    try:
        atomic(path, data, create=True)
    except FileExistsError:
        require(read_file(path, 1_048_576) == data, "precommitted file changed")


def durable(path):
    with path.open("rb") as file:
        os.fsync(file.fileno())
    fsync_dir(path.parent)


def take_operator_settings():
    """Consume the wrapper inputs once, before opening a journal or running a tool."""
    names = ("DEMETER_API_KEY", "K0NGO_PREPROD_CONFIG", "K0NGO_PREPROD_ENV_FILE",
             "K0NGO_ATTESTOR_KEY", "K0NGO_TEST_WALLET", *ROLES.values())
    settings = {name: os.environ.pop(name) for name in names if name in os.environ}
    for name in ("K0NGO_PREPROD_PROJECT_ID", "INDEXER_URL", "K0NGO_TEST_PREPROD_ENV_FILE", "MNEMONIC"):
        os.environ.pop(name, None)
    return settings


def child(argv, data=None, *, env=None, timeout=35, pass_fds=()):
    p = subprocess.run(argv, cwd=ROOT, input=data or b"", capture_output=True,
                       timeout=timeout, env=tool_environment() if env is None else env, pass_fds=pass_fds)
    require(len(p.stdout) <= 1_048_576, "operator command exceeded output limit")
    return p.returncode, p.stdout


def git(*args):
    code, out = child(["git", *args], timeout=5)
    require(code == 0, "operator checkout cannot be identified")
    return out.decode().strip()


def private_parent(path):
    info = path.parent.stat()
    require(stat.S_ISDIR(info.st_mode) and info.st_uid == os.getuid() and not info.st_mode & 0o077,
            "the journal requires an owner-only parent directory")


def revision():
    rev = git("rev-parse", "HEAD")
    require(re.fullmatch(r"[a-f0-9]{40}", rev), "operator revision unavailable")
    require(not git("status", "--porcelain"), "operator checkout must be clean")
    if os.environ.get("K0NGO_OPERATOR_ROOT"):
        require(absolute(os.environ["K0NGO_OPERATOR_ROOT"]).resolve() == ROOT, "operator root differs from the runner pin")
    return rev


@contextmanager
def lock(path, *, create=False):
    flags = os.O_NOFOLLOW | os.O_NONBLOCK | (os.O_RDWR | os.O_CREAT if create else os.O_RDONLY)
    fd = os.open(path, flags, 0o600)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield
    finally:
        os.close(fd)


def public_attestor(path):
    # Let OpenSSL read the owner-only descriptor. The process receives no other credentials.
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        st = os.fstat(fd)
        require(stat.S_ISREG(st.st_mode) and st.st_uid == os.getuid() and not st.st_mode & 0o077
                and 0 < st.st_size < 4096, "expected a dedicated owner-only attestor key file")
        rc, key = child(["openssl", "pkey", "-in", f"/proc/self/fd/{fd}", "-pubout", "-outform", "DER"],
                        timeout=5, pass_fds=(fd,))
    finally:
        os.close(fd)
    require(rc == 0 and len(key) == 44 and key[:12].hex() == "302a300506032b6570032100", "attestor key must be Ed25519")
    return key[-32:].hex()


class Bridge:
    def __init__(self, config, wallets, credential=None, attestor=None, api_key=None):
        self.config = absolute(config)
        self.wallets = {k: absolute(wallets[k]) for k in ROLES}
        self.credential = absolute(credential) if credential else None
        self.attestor = absolute(attestor) if attestor else None
        self.api_key = api_key
        require(len(set(self.wallets.values())) == 2, "separate wallet files are required")

    @classmethod
    def environment(cls, settings, *, preflight=False):
        require(settings.get("K0NGO_PREPROD_CONFIG"), "K0NGO_PREPROD_CONFIG is required")
        config = absolute(settings["K0NGO_PREPROD_CONFIG"])
        wallets = {role: settings.get(key) for role, key in ROLES.items()}
        if preflight and not any(wallets.values()) and settings.get("K0NGO_TEST_WALLET"):
            # The setup wrapper exports only its selected dedicated wallet locator.
            selected = absolute(settings["K0NGO_TEST_WALLET"])
            names = {role: f"wallet-{role}.json" for role in ROLES}
            require(selected.parent == config.parent and selected.name in names.values(),
                    "preflight expects a named test wallet beside the preprod configuration")
            wallets = {role: selected.with_name(name) for role, name in names.items()}
        require(all(wallets.values()), "K0NGO_PROVIDER_WALLET and K0NGO_BUYER_WALLET are required")
        return cls(config, wallets,
                   settings.get("K0NGO_PREPROD_ENV_FILE"), settings.get("K0NGO_ATTESTOR_KEY"),
                   settings.get("DEMETER_API_KEY"))

    @classmethod
    def from_state(cls, state, settings):
        paths = state["paths"]
        for role, key in ROLES.items():
            if key in settings:
                require(str(absolute(settings[key])) == paths["wallets"][role], "runner wallet path differs from the journal")
        return cls(paths["config"], paths["wallets"], paths["credential"], paths["attestor"],
                   settings.get("DEMETER_API_KEY"))

    def access(self):
        if self.credential:
            return demeter_access(self.credential)
        require(re.fullmatch(r"[A-Za-z0-9_-]{8,63}", self.api_key or ""), "preprod provider credential unavailable")
        return ProjectAccess(DEMETER, self.api_key)

    def live_history(self):
        reader = EntropyIndex(DEMETER, self.config, self.access())
        version = reader.api_version()
        check_api_version(version)
        tip = reader.block("latest")
        reader.identity(tip["slot"], tip["slot"] + 1)
        reader.link(reader.block(tip["height"] - 1), tip)
        require(reader.block(tip["height"]) == reader.block(tip["hash"]) == tip and
                0 <= now_ms() - posix_sec(tip["slot"]) * 1000 <= 300_000,
                "preprod index tip is stale or noncanonical")
        return {"apiVersion": version, "tip": tip, "checkedAtMs": now_ms()}

    def mesh(self, action, **payload):
        env = tool_environment()
        env.update(DEMETER_API_KEY=self.access().key, K0NGO_PREPROD_CONFIG=str(self.config))
        if action == "preflight" or action == "release":
            env.update({key: str(self.wallets[role]) for role, key in ROLES.items()})
        elif action in ROLE or action == "quote":
            role = ROLE.get(action, "provider")
            env[ROLES[role]] = str(self.wallets[role])
        try:
            code, out = child(["node", ROOT / "off-chain/dist/preprod-operator.js"],
                              encoded({"action": action, **payload}), env=env)
            answer = parse(out)
        except (OSError, ValueError, Unavailable, subprocess.SubprocessError):
            raise OperationError(f"Mesh {action} unavailable") from None
        if code:
            error = answer.get("error", "")
            suffix = " (" + error + ")" if re.fullmatch("[A-Z_]{2,80}", error) else ""
            raise OperationError(f"Mesh {action} unavailable{suffix}")
        return answer

    def pipeline(self, scope, action, *args):
        env = tool_environment()
        env["K0NGO_AUTHORITY"] = str(scope)
        authenticated = action in ("anchor", "freeze", "attest")
        if authenticated:
            env["K0NGO_PREPROD_PROJECT_ID"] = self.access().for_url(DEMETER)
        if action == "attest":
            require(self.attestor, "attestor key path unavailable")
            env["K0NGO_ATTESTOR_KEY"] = str(self.attestor)
        try:
            code, out = child([sys.executable, "-B", EVIDENCE / "pipeline.py",
                               *(["--demeter"] if authenticated else []), action, *args], env=env)
        except subprocess.TimeoutExpired:
            return 3, {"outcome": "INDETERMINATE"}
        return code, parse(out)


def plan(start, cutoff, claim_from, claim_until, deadline):
    return {"coveredChain": "k0ngo-native-conway", "settlement": "preprod", "nativeGenesisUtc": utc(start),
            "purchaseTargetUtc": utc(cutoff - 300_000), "exclusiveCutoffUtc": utc(cutoff),
            "entropyTargetUtc": utc(cutoff + 1_000), "nativeE2FromUtc": utc(cutoff + 12_000),
            "lastNativeSubmissionTargetUtc": utc(cutoff + 60_000), "nativeE2UntilUtc": utc(cutoff + 72_000),
            "candidateNonceFreezeUtc": utc(cutoff + 120_000), "nativeEpochFromUtc": utc(cutoff + 132_000),
            "nativeImmutableTargetSlotTimeUtc": utc(cutoff + 139_000),
            "claimFromUtc": utc(claim_from), "claimUntilUtc": utc(claim_until), "successorsRequired": K,
            "depthBudgetUtc": utc(cutoff + 72_000 + 18 * 3_600_000),
            "certificateBudgetUtc": utc(cutoff + 72_000 + 18 * 3_600_000 + 900_000),
            "claimConfirmationBudgetUtc": utc(cutoff + 72_000 + 19 * 3_600_000 + 900_000),
            "claimHeadroomSeconds": (claim_until - cutoff - 72_000 - 19 * 3_600_000 - 900_000) // 1000,
            "expiryConfirmationBudgetUtc": utc(claim_until + 3_600_000),
            "expiryAfterDeadlineSeconds": max(0, (claim_until - deadline) // 1000),
            "firstExpiryFitsDeadline": claim_until <= deadline, "deadlineUtc": utc(deadline),
            "maxGrossLovelace": BUDGET, "prospectivePolicies": 2}


def native_run(root, epoch):
    require(32 <= epoch <= 64, "covered epoch must leave preparation time for preprod")
    root.mkdir(mode=0o700)
    setup(root)
    genesis = read(root / "shelley-genesis.json")
    rule = bounds(genesis, epoch)
    start = millis(genesis["systemStart"])
    stop_slot = epoch * 600 + 70
    end = start + (epoch + 1) * 60_000
    # Each subprocess is owned by this command and stopped through its context.
    with node(root, True) as proc:
        boot = point(wait_epoch(root, proc, 0))
        header_at(root, boot)
        reset = hashlib.sha256(bytes.fromhex(genesis_hashes(root)["shelley"] + boot["hash"])).hexdigest()
        write_once(root / "precommit.json", {"epoch": epoch, "bootSlot": boot["slot"], "coveredReset": reset,
                   "checkpointHash": boot["hash"], "checkpointSlot": str(boot["slot"]), "systemStartMs": str(start),
                   "cutoffMs": rule["cutoffPosixMs"], "pools": {"small": pool_id(root, 2), "large": pool_id(root, 1)}})
        while True:
            require(proc.poll() is None and now_ms() < end - 20_000, "native producer failed to reach the coverage point")
            try:
                current = query(root, "tip")
            except subprocess.CalledProcessError:
                time.sleep(0.5)
                continue
            if current.get("epoch") == epoch and current["slot"] >= stop_slot:
                break
            time.sleep(0.5)
    with node(root, False) as proc:
        immutable = point(wait_epoch(root, proc, epoch))
        require(immutable["epoch"] == epoch and immutable["slot"] >= stop_slot, "wrong immutable coverage point")
        header_at(root, immutable)
        write_once(root / "frozen-point.json", immutable)
        while now_ms() < end + 120_000 and proc.poll() is None:
            time.sleep(0.5)


def event_policy(state, entry):
    return {"version": 2, "deployment": state["release"]["deployment"], "deploymentId": state["deployment_id"],
            "templateHash": state["pins"]["templateHash"], "attestorKey": state["pins"]["attestorKey"],
            "pool": entry["pool"], "epoch": str(state["precommit"]["epoch"])}


def runtime_pins():
    dist = ROOT / "off-chain" / "dist"
    javascript = sorted(p for p in dist.rglob("*.js") if p.is_file())
    require(dist / "preprod-operator.js" in javascript, "build the pinned off-chain operator first")
    files = [*javascript, EVIDENCE / "build" / "praos", ROOT / "blueprint" / "plutus.json"]
    return {str(p.relative_to(ROOT)): sha(p, 64 * 1024 * 1024) for p in files}


def utxo_ref(text):
    match = re.fullmatch(r"([0-9a-f]{64})#(0|[1-9][0-9]{0,4})", text)
    if not match or int(match[2]) > 65535:
        raise argparse.ArgumentTypeError("expected a transaction ID followed by # and an output index")
    return {"txHash": match[1], "outputIndex": int(match[2])}


def initialize(path, root, bridge, cancel_control, preserve=()):
    require(not path.exists(), "an existing journal already owns this scenario")
    rev = revision()
    native = read(root / "precommit.json")
    require(native["epoch"] in range(32, 65) and set(native["pools"]) == {"small", "large"} and
            len(set(native["pools"].values())) == 2, "invalid native precommitment")
    header_at(root, {"hash": native["checkpointHash"], "slot": native["bootSlot"]})
    require(bridge.attestor, "a dedicated attestor key path is required")
    preflight = bridge.live_history()
    setup_data = bridge.mesh("release", covered=native, attestorKey=public_attestor(bridge.attestor), exclude=list(preserve))
    release, pins = setup_data["release"], setup_data["pins"]
    d = release["deployment"]
    w = windows(d, native["epoch"])
    require(w["cutoff"] == native["cutoffMs"] and w["cutoff"] - now_ms() >= 300_000,
            "preparation has missed the authenticated purchase target")
    events = {k: {"pool": v, "scope": str(path.parent / k), "receipts": {}} for k, v in native["pools"].items()}
    if cancel_control:
        events["control"] = {"pool": native["pools"]["large"], "receipts": {}}
    state = {"format": 1, "deployment_id": pins["deploymentId"], "operator_revision": rev, "preserve_utxos": list(preserve),
             "phase": "startup", "claim_until_utc": utc(w["claimUntil"]), "pending_tx": None,
             "native_pending": None, "worker_enabled": False, "worker_disabled_reason": "native capture and setup required",
             "release": release, "pins": pins, "roles": setup_data["readiness"]["roles"],
             "windows": w, "precommit": native, "events": events, "receipts": {}, "settings": setup_data["settingsRef"],
             "created_at_utc": utc(now_ms()), "preflight": preflight, "readiness": setup_data["readiness"],
             "runtime_sha256": runtime_pins(),
             "budget": {"maxGrossLovelace": BUDGET, "committedLovelace": 0, "maxProspectivePolicies": 2},
             "paths": {"native": str(root), "config": str(bridge.config), "config_sha256": sha(bridge.config),
                       "wallets": {k: str(v) for k, v in bridge.wallets.items()},
                       "credential": str(bridge.credential) if bridge.credential else None,
                       "attestor": str(bridge.attestor), "operator": str(ROOT)}}
    atomic(path, encoded(state), create=True)
    return state


def report(state, status, reason, next_ms=None):
    return {"format": 1, "deployment_id": state["deployment_id"], "status": status, "reason": reason,
            "next_check_utc": utc(next_ms) if next_ms is not None else None,
            "claim_until_utc": state["claim_until_utc"], "evidence": []}


def wait(state, reason, seconds=30, *, deadline=None):
    at = now_ms() + seconds * 1_000
    return report(state, "WAITING_EXTERNAL", reason, min(at, deadline) if deadline and deadline > now_ms() else at)


def uncertain(state, reason, seconds=45):
    return report(state, "UNCERTAIN_TX", reason, now_ms() + seconds * 1000)


def validate_envelope(p, state, action):
    require(HEX64.fullmatch(p["txid"]) and re.fullmatch(r"(?:[0-9a-f]{2}){1,16384}", p["signed"]),
            "signed transaction exceeds the preprod size limit or has an invalid identity")
    require(p["payer"] == state["roles"][ROLE[action]], "signed transaction payer differs from the journal role")
    require(type(p["invalidBefore"]) is int and type(p["invalidHereafter"]) is int and
            0 <= p["invalidBefore"] < p["invalidHereafter"], "invalid signed transaction window")
    keys = [(u["txHash"], u["outputIndex"]) for kind in ("inputs", "collateral", "references") for u in p[kind]]
    require(p["inputs"] and len(keys) == len(set(keys)) and all(HEX64.fullmatch(h) and
            type(i) is int and 0 <= i <= 65535 for h, i in keys), "duplicate or invalid transaction input")
    gross, fee = int(p["grossLovelace"]), int(p["feeLovelace"])
    require(0 < fee <= gross <= BUDGET, "invalid gross spend accounting")
    if action in ("offer", "accept"):
        require(p["invalidHereafter"] <= state["windows"]["settlementCutoffSlot"], "signed purchase misses cutoff")


class Operator:
    def __init__(self, path, state, bridge):
        self.path, self.s, self.b = path, state, bridge
        self.root = absolute(state["paths"]["native"])

    def save(self):
        atomic(self.path, encoded(self.s))

    def blocked(self, why):
        return report(self.s, "BLOCKED", why)

    def mesh(self, action, **kw):
        return self.b.mesh(action, release=self.s["release"], pins=self.s["pins"], roles=self.s["roles"],
                           native=str(self.root), bootSlot=self.s["precommit"]["bootSlot"], **kw)

    def planned(self, action, name=None, **kw):
        # The journal already holds the deployment, selected policies, roles and
        # settings seed. Signing has no external effect and never submits.
        require(self.s["pending_tx"] is None, "unresolved submission owns the wallets")
        try:
            p = self.mesh(action, **kw)
        except OperationError as err:
            if "(LIVE_WINDOW_NOT_OPEN)" in str(err):
                return wait(self.s, "Waiting for the first valid slot on the canonical preprod tip", 20)
            # Wallet state and index data can temporarily disagree just after
            # a confirmation. Keep the obligation and bound identical failures.
            failure = [action, name, str(err)]
            previous = self.s.get("build_failure", {})
            count = 1 + previous["count"] if previous.get("operation") == failure else 1
            self.s["build_failure"] = {"operation": failure, "count": count}
            self.save()
            if count >= 6:
                return self.blocked(str(err) + ". Six bounded retries returned the same pre-sign failure")
            return wait(self.s, str(err) + ". No transaction was submitted", min(60, 5 * count))
        self.s.pop("build_failure", None)
        validate_envelope(p, self.s, action)
        require(all({"txHash": u["txHash"], "outputIndex": u["outputIndex"]} not in self.s.get("preserve_utxos", [])
                    for u in p["inputs"] + p["collateral"]), "transaction would consume a reserved external input")
        groups = [self.s["receipts"], *(e["receipts"] for e in self.s["events"].values())]
        require(all(r["txid"] != p["txid"] for group in groups for r in group.values()),
                "transaction ID already confirmed for an obligation")
        gross = self.s["budget"]["committedLovelace"] + int(p["grossLovelace"])
        require(gross <= BUDGET, "gross scenario limit would be exceeded")
        self.s["budget"]["committedLovelace"] = gross
        self.s["pending_tx"] = {**p, "action": action, "event": name, "attempts": 0,
                                "prepared_at_utc": utc(now_ms()), "last_attempt_ms": None, "acknowledged": False}
        self.save()
        return self.reconcile()

    def confirm(self, p, observation):
        require(observation["hash"] == p["txid"] and int(observation["slot"]) >= p["invalidBefore"] and
                int(observation["slot"]) < p["invalidHereafter"], "canonical receipt differs from signed transaction")
        receipts = self.s["receipts"] if p["event"] is None else self.s["events"][p["event"]]["receipts"]
        require(p["action"] not in receipts, "obligation already has a confirmed transaction")
        receipts[p["action"]] = {**p, "confirmation": observation, "confirmed_at_utc": utc(now_ms())}
        self.s["pending_tx"] = None
        self.save()
        return wait(self.s, f"Confirmed {p['action']} transaction and outputs", 2)

    def reconcile(self):
        p = self.s["pending_tx"]
        validate_envelope(p, self.s, p["action"])
        try:
            observed = self.mesh("status", pending=p)
        except OperationError:
            if not p["attempts"]:
                return wait(self.s, "Preprod inclusion lookup unavailable before the first submission")
            return uncertain(self.s, "Could not reconcile the stored signed transaction")
        if observed["status"] == "confirmed":
            return self.confirm(p, observed)
        require(observed["status"] == "missing", "unexpected transaction status")
        tip = observed["tip"]
        margin = 90 if p["action"] == "settings" else 30
        if max(tip, preprod_slot(now_ms())) + margin >= p["invalidHereafter"]:
            if not p["attempts"]:
                self.s.setdefault("retired_unsent", []).append({**p, "reason": "Validity ended before any submission"})
                self.s["budget"]["committedLovelace"] -= int(p["grossLovelace"])
                self.s["pending_tx"] = None
                self.save()
                return wait(self.s, "Retired a body whose submission margin elapsed before any send", 2)
            return uncertain(self.s, "Stored transaction is near or past expiry and canonical inclusion is unresolved")
        if tip < p["invalidBefore"]:
            return wait(self.s, "Waiting for the stored transaction's first valid slot")
        if p["attempts"] >= MAX_SENDS:
            return uncertain(self.s, "Same-body retry limit reached. Canonical lookup continues")
        if p["attempts"] and now_ms() < p["last_attempt_ms"] + 45_000:
            return (wait(self.s, "Provider acknowledged the transaction. Waiting for canonical indexing")
                    if p["acknowledged"] else uncertain(self.s, "Earlier submission has no canonical result yet"))
        previous_ack = p["acknowledged"]
        p.update(attempts=p["attempts"] + 1, last_attempt_ms=now_ms(), acknowledged=False)
        self.save()  # Persist the attempt before invoking any code that can POST.
        try:
            observed = self.mesh("submit", pending=p)
        except OperationError:
            return uncertain(self.s, "Preprod submission outcome is unknown. The signed body is retained")
        if observed["status"] == "confirmed":
            return self.confirm(p, observed)
        if observed["status"] == "deferred":
            require(observed["reason"] in ("window", "inputs"), "unexpected deferred submission response")
            p.update(attempts=p["attempts"] - 1, acknowledged=previous_ack)
            self.save()
            if p["attempts"] and not previous_ack:
                return uncertain(self.s, "Earlier submission remains unresolved. No further send occurred")
            return wait(self.s, "No send occurred. Waiting for valid bounds and indexed unspent inputs", 15)
        require(observed["status"] == "submitted" and observed["txid"] == p["txid"], "unexpected submission response")
        p["acknowledged"] = True
        self.save()
        return wait(self.s, "Waiting for canonical inclusion and output verification")

    def startup(self):
        w = self.s["windows"]
        if now_ms() + 10_000 >= w["cutoff"]:
            count = sum("accept" in self.s["events"][n]["receipts"] for n in ("small", "large"))
            self.s["phase"] = "capture" if count else "recovery"
            if count < 2:
                self.s["incomplete"] = "The committed draw has fewer than two confirmed prospective purchases"
            self.save()
            return self.capture() if self.s["phase"] == "capture" else self.settle()
        if "settings" not in self.s["receipts"]:
            return self.planned("settings")
        names = [n for n in ("control", "small", "large") if n in self.s["events"]]
        for name in names:
            e = self.s["events"][name]
            if "offer" not in e["receipts"]:
                if "policy" not in e:
                    used = [*self.s.get("preserve_utxos", []), self.s["release"]["settings"]["seedUtxo"], *(
                        other["policy"]["seed"] for other in self.s["events"].values() if "policy" in other)]
                    try:
                        policy = self.mesh("quote", pool=e["pool"], epoch=self.s["precommit"]["epoch"], exclude=used)
                    except OperationError:
                        return wait(self.s, "Waiting for a fresh, unreserved provider funding input", 8)
                    require(policy["seed"] not in used, "offer seed has already identified another obligation")
                    e["policy"] = policy
                    self.save()
                return self.planned("offer", name, policy=e["policy"])
            action = "cancel" if name == "control" else "accept"
            if action not in e["receipts"]:
                return self.planned(action, name, policy=e["policy"])
        self.s["phase"] = "capture"
        self.save()
        return self.capture()

    def install_event(self, e):
        scope = absolute(e["scope"])
        scope.mkdir(mode=0o700, exist_ok=True)
        write_once(scope / "policy.json", event_policy(self.s, e))
        write_once(scope / "release-pins.json", self.s["pins"])
        write_once(scope / "history.json", {"preprodApi": "blockfrost", "preprodUrl": DEMETER,
                                          "preprodConfig": str(self.b.config)})
        accept = e["receipts"]["accept"]
        seed = e["policy"]["seed"]
        write_once(scope / "acceptance.json", {"acceptanceTx": accept["txid"],
                                              "seed": {"txId": seed["txHash"], "outputIndex": seed["outputIndex"]}})
        return scope

    def incomplete(self, reason):
        self.s["phase"], self.s["incomplete"] = "recovery", reason
        self.save()
        if self.s["pending_tx"]:
            return uncertain(self.s, reason + ". The preprod transaction is still unresolved")
        return self.settle()

    def capture(self):
        w, native = self.s["windows"], self.s["precommit"]
        at = now_ms()
        if at < w["cutoff"] + 1_000:
            return wait(self.s, "Waiting for the precommitted entropy target", 10, deadline=w["cutoff"] + 1_000)
        epoch = native["epoch"]
        deadline = w["claimFrom"] + 110_000
        if at >= deadline:
            return self.incomplete("Native freeze could not be completed on the committed event")
        purchased = [(n, i) for n, i in (("small", 2), ("large", 1))
                     if "accept" in self.s["events"][n]["receipts"]]
        require(purchased, "native capture requires a canonical purchase")
        reveal_scope = self.install_event(self.s["events"][purchased[0][0]])
        anchor = self.s.get("anchor")
        if anchor is None:
            if at >= w["cutoff"] + 60_000:
                return self.incomplete("The first qualifying anchor missed the native submission margin")
            code, seen = self.b.pipeline(reveal_scope, "anchor")
            if code:
                return wait(self.s, "First qualifying canonical preprod anchor is unavailable", 3,
                            deadline=w["cutoff"] + 60_000)
            self.s["anchor"] = anchor = seen
            self.save()
        if at < w["cutoff"] + 12_000:
            return wait(self.s, "Waiting for the start of covered E−2", 3, deadline=w["cutoff"] + 12_000)
        pending = self.s["native_pending"]
        if pending is None:
            if now_ms() >= w["cutoff"] + 60_000:
                return self.incomplete("No native anchor transaction was prepared in the committed window")
            txid, tx_input = prepare_metadata(self.root, anchor["anchor"]["hash"],
                                              begins=(epoch - 2) * 600, expires=(epoch - 1) * 600)
            path = self.root / "anchor.tx"
            durable(path)
            pending = {"txid": txid, "signed_path": str(path), "sha256": sha(path),
                       "invalidBefore": (epoch - 2) * 600, "invalidHereafter": (epoch - 1) * 600,
                       "input": tx_input, "attempts": 0}
            self.s["native_pending"] = pending
            self.save()
        require(sha(absolute(pending["signed_path"])) == pending["sha256"], "native signed bytes changed")
        candidates = load_indices(self.root, set(), (epoch - 2) * 600, (epoch - 1) * 600)
        slots = [s for s in sorted(candidates) if read_block(candidates, s)["anchors"].get(pending["txid"]) ==
                 anchor["anchor"]["hash"]]
        require(len(slots) <= 1, "native anchor appeared at multiple slots")
        if not slots:
            if now_ms() < w["cutoff"] + 60_000:
                if pending["attempts"] < MAX_SENDS and now_ms() - pending.get("last_attempt_ms", 0) >= 8_000:
                    pending.update(attempts=pending["attempts"] + 1, last_attempt_ms=now_ms())
                    self.save()
                    try:
                        send_metadata(self.root)
                    except subprocess.SubprocessError:
                        return wait(self.s, "Native submission outcome pending immutable inclusion", 3)
                return wait(self.s, "Waiting for the native anchor's immutable inclusion", 3)
            if now_ms() >= w["cutoff"] + 82_000:
                return self.incomplete("The anchor did not reach immutable native E−2 history")
            return wait(self.s, "Waiting for immutable history of the submitted native anchor", 3)
        if not (self.root / "frozen-point.json").exists():
            return wait(self.s, "Waiting for the native immutable coverage point in E", 3)
        needs_retry = False
        for name, index in purchased:
            entry = self.s["events"][name]
            if "scan" in entry:
                continue
            scope = self.install_event(entry)
            vrf = self.root / f"pools-keys/pool{index}/vrf.skey"
            write_once(scope / "sources.json", {"coveredNode": str(self.root), "bootSlot": native["bootSlot"],
                       "vrfVkey": str(vrf.with_suffix(".vkey")), "inclusionSlot": slots[0], "inclusionTx": pending["txid"]})
            if not (scope / "frozen").exists():
                code, _ = self.b.pipeline(scope, "freeze")
                if code:
                    needs_retry = True
                    continue
            proof = scope / "proofs.slots"
            if not proof.exists():
                code, _ = self.b.pipeline(scope, "prove", vrf, proof)
                if code:
                    needs_retry = True
                    continue
            code, scan = self.b.pipeline(scope, "verify", proof)
            if code:
                needs_retry = True
                continue
            reference = [r["slotNumber"] for r in schedule(self.root, index, "--current")]
            require(scan["slotsChecked"] == 600 and scan["eligibleSlots"] == reference and
                    scan["outcome"] in ("VALID_K_ZERO", "VALID_K_POSITIVE"), "native scan disagrees with Haskell")
            files = [scope / "frozen" / item for item in ("context.json", "observation.json", "pins.json", "source.sha256")]
            files += [scope / name for name in ("policy.json", "release-pins.json", "history.json",
                                                  "acceptance.json", "sources.json", "proofs.slots")]
            for file in files:
                durable(file)
            entry["scan"] = {**scan, "haskellEligibleSlots": reference}
            entry["frozen_sha256"] = {str(file): sha(file) for file in files}
            write_once(scope / "scan.json", entry["scan"])
            self.save()
        if needs_retry or self.s["pending_tx"]:
            return wait(self.s, "Waiting for unresolved purchases or native evidence from the committed draw", 3)
        self.s["phase"] = "settlement"
        self.save()
        return wait(self.s, "Native proofs frozen. Worker can now reconcile preprod depth", 2)

    def attest(self, e):
        require(all(sha(absolute(p)) == pin for p, pin in e["frozen_sha256"].items()), "frozen evidence changed")
        scope = absolute(e["scope"])
        cert, proof = scope / "certificate.json", scope / "proofs.slots"
        code, response = self.b.pipeline(scope, "attest", proof, cert)
        if code:
            return response.get("availableSuccessors") if response.get("condition") == "awaiting_anchor_depth" else None
        audit_paths = list((scope / "audits").glob("*.json"))
        require(len(audit_paths) == 1, "certificate has no unique acceptance audit")
        audit = read(audit_paths[0])
        require(audit["acceptanceTx"] == e["receipts"]["accept"]["txid"] and
                audit["confirmation"]["depth"] == K and audit["certificateSha256"] == sha(cert) and
                audit["confirmation"]["anchor"] == self.s["anchor"]["anchor"] and
                response["outcome"] == e["scan"]["outcome"],
                "certificate audit differs from the immutable purchase or draw")
        durable(cert)
        durable(audit_paths[0])
        e["certificate"] = {"path": str(cert), "sha256": sha(cert), "audit": str(audit_paths[0]),
                            "audit_sha256": sha(audit_paths[0])}
        self.save()
        return K

    def settle(self):
        w = self.s["windows"]
        at = now_ms()
        events = self.s["events"]
        abandoned = [name for name, e in events.items() if "offer" in e["receipts"] and
                     "accept" not in e["receipts"] and "cancel" not in e["receipts"]]
        active = {name: e for name, e in events.items() if "accept" in e["receipts"]}
        if not active and abandoned:
            return self.planned("cancel", abandoned[0], policy=events[abandoned[0]]["policy"])
        if not active:
            return self.blocked(self.s.get("incomplete", "No confirmed prospective purchases"))
        if at < w["claimFrom"]:
            return wait(self.s, "Waiting for the covered epoch to end", deadline=w["claimFrom"])
        zeros = [name for name, e in active.items() if e.get("scan", {}).get("outcome") == "VALID_K_ZERO"]
        positive = [name for name, e in active.items() if e.get("scan", {}).get("outcome") == "VALID_K_POSITIVE"]
        if at < w["claimUntil"]:
            counts = []
            for name in zeros + positive:
                e = active[name]
                upcoming_claim = name in zeros and "claim" not in e["receipts"]
                depth = self.attest(e) if upcoming_claim or "certificate" not in e else K
                counts.append(depth)
                if upcoming_claim and depth == K:
                    cert = e["certificate"]
                    require(sha(absolute(cert["path"])) == cert["sha256"], "claim certificate changed")
                    return self.planned("claim", name, policy=e["policy"], certificate=read(absolute(cert["path"])))
            if abandoned:
                return self.planned("cancel", abandoned[0], policy=events[abandoned[0]]["policy"])
            behind = [count for count in counts if type(count) is int and 0 <= count < K]
            if behind:
                return wait(self.s, f"Canonical depth pending ({min(behind)}/{K} successors)", 60,
                            deadline=w["claimUntil"])
            return wait(self.s, "Waiting for canonical evidence or the first lawful expiry slot", 60,
                        deadline=w["claimUntil"])
        if any("claim" not in e["receipts"] and "expire" not in e["receipts"] for e in active.values()):
            # Wall time alone cannot authorize expiry. Mesh checks its live preprod era and tip.
            for name, e in active.items():
                if "claim" not in e["receipts"] and "expire" not in e["receipts"]:
                    return self.planned("expire", name, policy=e["policy"])
        if abandoned:
            return self.planned("cancel", abandoned[0], policy=events[abandoned[0]]["policy"])
        if not (len(zeros) == len(positive) == 1 and all("claim" in active[n]["receipts"] for n in zeros) and
                all("expire" in active[n]["receipts"] and "certificate" in active[n] for n in positive)):
            return self.blocked(self.s.get("incomplete", "The original draw did not complete a zero claim and a positive expiry"))
        for name, action in ((zeros[0], "claim"), (positive[0], "expire")):
            p = active[name]["receipts"][action]
            cert = active[name]["certificate"]
            require(sha(absolute(cert["path"])) == cert["sha256"] and
                    sha(absolute(cert["audit"])) == cert["audit_sha256"], "terminal evidence changed")
            confirmed = self.mesh("status", pending=p)
            if confirmed["status"] != "confirmed" or confirmed["block"] != p["confirmation"]["block"]:
                return uncertain(self.s, "A terminal transaction lost its earlier canonical observation")
        self.s["phase"] = "complete"
        self.save()
        result = report(self.s, "COMPLETE", "Native zero claim and positive expiry both confirmed on preprod")
        result["evidence"] = [active[name]["certificate"][kind] for name in zeros + positive
                              for kind in ("audit", "path")]
        return result

    def step(self, worker):
        if worker and not self.s["worker_enabled"]:
            return self.blocked("Worker is disabled. Use the startup and native capture commands")
        if not worker and self.s["worker_enabled"]:
            return self.blocked("The enabled worker already owns both wallets")
        phase = self.s["phase"]
        if self.s["pending_tx"] is not None:
            outcome = self.reconcile()
            if not worker and phase in ("startup", "capture") and now_ms() >= self.s["windows"]["cutoff"] + 1_000:
                if any("accept" in self.s["events"][n]["receipts"] for n in ("small", "large")):
                    # This separate native chain can capture an already confirmed
                    # policy while the preprod index catches up on the other.
                    capture_outcome = self.capture()
                    if outcome["status"] != "UNCERTAIN_TX":
                        return capture_outcome
            return outcome
        if phase == "startup":
            return self.startup()
        if phase == "capture":
            return self.capture()
        require(phase in ("recovery", "settlement", "complete"), "unknown journal phase")
        return self.settle()


def inspect_state(s):
    require(s["format"] == 1 and HEX64.fullmatch(s["deployment_id"]) and
            type(s["worker_enabled"]) is bool and
            s["operator_revision"] == revision() and s["paths"]["operator"] == str(ROOT), "operator revision or root changed")
    d = s["release"]["deployment"]
    require(d["version"] == 2 and d["profile"] == 2 and s["release"]["settlement"] == {"name": "preprod"},
            "journal requires a preprod release")
    require(runtime_pins() == s["runtime_sha256"], "pinned operator build artifacts changed")
    w = windows(d, s["precommit"]["epoch"])
    require(deployment_id(d) == s["deployment_id"] == s["pins"]["deploymentId"] == s["release"]["deploymentId"] and
            d["attestorKey"] == s["pins"]["attestorKey"] and s["windows"] == w and s["claim_until_utc"] == utc(w["claimUntil"]),
            "journal profile, deployment, authority or windows changed")
    require(s["budget"]["maxGrossLovelace"] == BUDGET and s["budget"]["maxProspectivePolicies"] == 2 and
            0 <= s["budget"]["committedLovelace"] <= BUDGET and
            set(s["events"]) in ({"small", "large"}, {"small", "large", "control"}), "journal budget or event roster changed")
    for name, e in s["events"].items():
        fixed = s["precommit"]["pools"]["large" if name == "control" else name]
        require(e["pool"] == fixed, "event selection changed")
    require(sha(absolute(s["paths"]["config"])) == s["paths"]["config_sha256"], "preprod configuration changed")


def advance(path, output, worker, settings):
    # Serialize journal access and both dedicated wallet files across worker and startup.
    require(output.resolve() != path.resolve(), "report path must differ from the authoritative journal")
    private_parent(path)
    s = read(path)
    require(HEX64.fullmatch(s["deployment_id"]), "invalid journal deployment identity")
    try:
        with lock(path.with_suffix(".lock"), create=True), ExitStack() as locks:
            s = read(path)
            inspect_state(s)
            bridge = Bridge.from_state(s, settings)
            for p in sorted(bridge.wallets.values()):
                locks.enter_context(lock(p))
            op = Operator(path, s, bridge)
            try:
                result = op.step(worker)
            except (Unavailable, Invalid, OSError, KeyError, TypeError, ValueError, subprocess.SubprocessError) as err:
                current = read(path)
                if current["pending_tx"]:
                    result = uncertain(current, "A signed transaction is retained. Reconcile it before continuing")
                else:
                    result = report(current, "BLOCKED", str(err) if type(err) in (Unavailable, OperationError) else
                                    "Required operator input, source or tool could not be verified")
    except BlockingIOError:
        result = wait(s, "Another operator command owns the journal or a dedicated wallet", 10)
    except (Unavailable, Invalid, OSError, KeyError, TypeError, ValueError, subprocess.SubprocessError):
        result = report(s, "BLOCKED", "Operator checkout, journal pins or private configuration could not be verified")
    result["evidence"] = [str(path), *result["evidence"]]
    atomic(output, encoded(result))


def enable(path, settings):
    with lock(path.with_suffix(".lock"), create=True):
        s = read(path)
        inspect_state(s)
        bridge = Bridge.from_state(s, settings)
        require(public_attestor(bridge.attestor) == s["pins"]["attestorKey"], "worker attestor differs from the original pin")
        require(s["phase"] in ("settlement", "recovery") and s["pending_tx"] is None and
                any("accept" in s["events"][n]["receipts"] for n in ("small", "large")),
                "finish the native capture attempt and reconcile the purchases first")
        s["worker_enabled"], s["worker_disabled_reason"] = True, None
        atomic(path, encoded(s))


def cli():
    p = argparse.ArgumentParser(description=__doc__)
    sub = p.add_subparsers(dest="command", required=True)
    commands = {name: sub.add_parser(name) for name in ("preflight", "native", "init", "advance", "enable-worker", "tick")}
    commands["preflight"].add_argument("--as-of", help="UTC clock for the read-only timing projection")
    commands["preflight"].add_argument("--deadline", default="2026-12-13T18:00:00Z")
    commands["preflight"].add_argument("--epoch", type=int, default=32)
    commands["native"].add_argument("--native", type=absolute, required=True)
    commands["native"].add_argument("--epoch", type=int, default=32)
    commands["init"].add_argument("--native", type=absolute, required=True)
    commands["init"].add_argument("--cancel-control", action="store_true")
    commands["init"].add_argument("--preserve-utxo", type=utxo_ref, action="append", default=[],
                                  help="exclude this external input from funding or collateral")
    for name in ("init", "advance", "enable-worker", "tick"):
        commands[name].add_argument("--journal", type=absolute, required=True)
    for name in ("advance", "tick"):
        commands[name].add_argument("--result", type=absolute, required=True)
    return p.parse_args()


def interrupted(*_):
    raise Unavailable("operator time or cancellation limit reached")


def main():
    os.umask(0o077)
    args = cli()
    settings = take_operator_settings()
    signal.signal(signal.SIGINT, interrupted)
    signal.signal(signal.SIGTERM, interrupted)
    signal.signal(signal.SIGALRM, interrupted)
    if args.command != "native":
        signal.alarm(145)
    try:
        if args.command == "native":
            del settings
            native_run(args.native, args.epoch)
        elif args.command == "preflight":
            bridge = Bridge.environment(settings, preflight=True)
            history = bridge.live_history()
            readiness = bridge.mesh("preflight")
            start = millis(args.as_of) if args.as_of else (now_ms() // 1000 + 3) * 1000
            require(start % 1000 == 0 and 32 <= args.epoch <= 64, "plan requires a whole-second origin and supported epoch")
            cutoff = start + args.epoch * 60_000 - 132_000
            end = start + (args.epoch + 1) * 60_000
            print(encoded({"history": history, "mesh": readiness,
                           "attestorKey": public_attestor(bridge.attestor) if bridge.attestor else None,
                           "plan": plan(start, cutoff, end, end + 86_400_000, millis(args.deadline))}).decode(), end="")
        elif args.command == "init":
            args.journal.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
            private_parent(args.journal)
            bridge = Bridge.environment(settings)
            with lock(args.journal.with_suffix(".lock"), create=True), ExitStack() as locks:
                for p in sorted(bridge.wallets.values()):
                    locks.enter_context(lock(p))
                s = initialize(args.journal, args.native, bridge, args.cancel_control, args.preserve_utxo)
            print(encoded({"deployment_id": s["deployment_id"], "journal": str(args.journal),
                           "claim_until_utc": s["claim_until_utc"], "worker_enabled": False}).decode(), end="")
        elif args.command == "enable-worker":
            enable(args.journal, settings)
        else:
            advance(args.journal, args.result, args.command == "tick", settings)
    except (Unavailable, Invalid, OSError, KeyError, TypeError, ValueError, subprocess.SubprocessError) as err:
        print(str(err) if type(err) in (Unavailable, OperationError) else
              "Required operator input, source or tool could not be established", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
