"""Prospective v2 financial test. Mesh supplies genuine, independently observed Yaci purchases."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import signal
import subprocess
import tempfile
import time
from urllib.error import HTTPError, URLError

from capture import header_at, point, schedule
from covered import block_wire, load_indices, read_block
from formats import HERE, Invalid, Unavailable, create_file, encoded, require
from history_v2 import EntropyIndex, KoiosEntropy, now_ms
from live_pipeline import check_export_keys, invoke, submit_metadata
from network import genesis_hashes, node, pool_id, read_json, setup, wait_epoch
from policy_binding import template, BLUEPRINT
from preprod_access import DEMETER, demeter_access
from preprod_sample import get as koios
from profile_v2 import deployment_id, windows
from settlement import check_api_version, posix_sec
from timing import bounds, millis

EPOCH = 5
POOLS = (("small", 2), ("large", 1))


def preprod_has_transaction(txid):
    """Corroborate a legacy v1 preprod purchase. None means the index is inconclusive."""
    try:
        rows = koios("tx_info?_tx_hashes={" + txid + "}&select=tx_hash")
        require(isinstance(rows, list) and len(rows) <= 1 and
                all(isinstance(r, dict) and r.get("tx_hash") == txid for r in rows),
                "inconsistent preprod transaction response")
        return bool(rows)
    except (URLError, TimeoutError, Invalid, Unavailable):
        return None


def publish(path, obj):
    create_file(path, encoded(obj))


def environment(scope, key=None):
    env = {**os.environ, "K0NGO_AUTHORITY": str(scope)}
    env.pop("K0NGO_ATTESTOR_KEY", None)
    if key is not None:
        env["K0NGO_ATTESTOR_KEY"] = str(key)
    return env


def preflight_entropy(config, env_file):
    """Select one preprod history before starting this reset or observing any schedule."""
    access = demeter_access(env_file) if env_file is not None else None
    if access is None:
        source = {"preprodApi": "koios", "preprodUrl": "https://preprod.koios.rest/api/v1"}
        reader = KoiosEntropy(source["preprodUrl"], config)
    else:
        source = {"preprodApi": "blockfrost", "preprodUrl": DEMETER}
        reader = EntropyIndex(DEMETER, config, access)
    version = reader.api_version()
    check_api_version(version)
    tip = reader.block("latest")
    reader.identity(tip["slot"], tip["slot"] + 1)
    previous = reader.block(tip["height"] - 1)
    require(previous["height"] + 1 == tip["height"], "preprod preflight predecessor height differs")
    reader.link(previous, tip)
    require(reader.block(tip["height"]) == reader.block(tip["hash"]) == tip,
            "preprod preflight tip left canonical history")
    at = now_ms()
    require(0 <= at - posix_sec(tip["slot"]) * 1000 <= 300000, "preprod preflight tip is stale or in the future")
    return source, access, {"apiVersion": version, "tip": tip, "checkedAtMs": at}


def pipeline_until(env, deadline, *args, access=None):
    """Retry unavailable sources or pending depth within the original event's budget."""
    command = ["python3", "-B", HERE / "pipeline.py"]
    if access is not None:
        require(args[0] in ("anchor", "freeze", "attest"), "unexpected authenticated operation")
        command.append("--demeter")
        env = {**env, "K0NGO_PREPROD_PROJECT_ID": access.for_url(DEMETER)}
    while now_ms() < deadline:
        run = subprocess.run([*command, *args], env=env,
                             capture_output=True, timeout=35)
        result = json.loads(run.stdout)
        if run.returncode == 0:
            return result
        require(run.returncode == 3, f"{args[0]} failed: {result.get('reason')}")
        print(args[0], result.get("reason"), flush=True)
        time.sleep(2)
    raise Unavailable(f"{args[0]} unavailable before the precommitted deadline")


def collect(root, out, observer, private, boot, slot, txid, deadline, access):
    idx = load_indices(root, set(), slot, slot + 1)
    create_file(out / "native-inclusion.cbor", block_wire(idx, slot))
    results = {}
    # Freeze, scan and retain both full schedules before waiting for entropy depth.
    for name, i in POOLS:
        scope = observer / name
        vrf = root / f"pools-keys/pool{i}/vrf.skey"
        publish(scope / "sources.json", {"coveredNode": str(root), "vrfVkey": str(vrf.with_suffix(".vkey")),
            "bootSlot": boot["slot"], "inclusionSlot": slot, "inclusionTx": txid})
        env = environment(scope)
        bundle = scope / "proofs.slots"
        pipeline_until(env, deadline, "freeze", access=access)
        _, generate_seconds = invoke(env, "prove", vrf, bundle)
        scan, verify_seconds = invoke(env, "verify", bundle)
        schedule_start = time.perf_counter()
        reference = [r["slotNumber"] for r in schedule(root, i, "--current")]
        reference_seconds = round(time.perf_counter() - schedule_start, 6)
        require(scan["slotsChecked"] == 600 and scan["eligibleSlots"] == reference,
                "native scan differs from the Haskell schedule")
        publish(out / (name + "-scan.json"), {**scan, "haskellEligibleSlots": reference})
        results[name] = {"outcome": scan["outcome"], "checked": 600, "eligible": len(reference),
                         "generateSeconds": generate_seconds, "verifySeconds": verify_seconds,
                         "referenceSeconds": reference_seconds, "bundleBytes": bundle.stat().st_size}
    for name, i in POOLS:
        scope = observer / name
        p = read_json(scope / "policy.json")
        w = windows(p["deployment"], EPOCH)
        time.sleep(max(0, (w["claimFrom"] - now_ms()) / 1000))
        bundle, cert = scope / "proofs.slots", scope / "certificate.json"
        pipeline_until(environment(scope, private), deadline, "attest", bundle, cert, access=access)
        env = environment(scope)
        invoke(env, "export", bundle, out / name, cert)
        invoke(env, "import", out / name)
        check_export_keys(out / name, root / f"pools-keys/pool{i}/vrf.skey", private)
        audit_path, = (scope / "audits").glob("*.json")
        audit = read_json(audit_path)
        result = results[name]
        require(audit["confirmation"]["depth"] == 6 and read_json(cert)["event"]["result"] == int(result["eligible"] > 0),
                "signed result or confirmation depth disagrees")
        publish(out / (name + "-audit.json"), audit)
        result.update({"observedAtMs": audit["observedAtMs"], "issuedAtMs": audit["issuedAtMs"],
                       "certificateSha256": audit["certificateSha256"], "acceptanceTx": audit["acceptanceTx"]})
        print(name, json.dumps(result), flush=True)
    publish(out / "verifications.json", results)


def prepare_history(observer, config, genesis, env_file):
    # The native genesis and pool schedule do not yet exist. Repeat a failed
    # read against exactly this provider before pinning the observed tip.
    for attempt in range(3):
        try:
            source, access, check = preflight_entropy(config, env_file)
            break
        except Unavailable as err:
            cause = err.__cause__
            if isinstance(cause, HTTPError):
                retry_after = cause.headers.get("Retry-After") if cause.headers else None
                retryable = cause.code in (404, 408, 429, 502, 503, 504) and not retry_after
            else:
                retryable = isinstance(cause, (TimeoutError, URLError, ConnectionError))
            if not retryable or attempt == 2:
                if isinstance(cause, HTTPError):
                    raise Unavailable(f"preprod preflight HTTP {cause.code}") from None
                raise
            time.sleep(1 + attempt)
    history = {**source, "preprodConfig": str(config), "yaciGenesis": str(genesis)}
    for name, _ in POOLS:
        scope = observer / name
        scope.mkdir(mode=0o700)
        publish(scope / "history.json", history)
    return source, access, check


def run(root, out, connection_file):
    env_file = os.environ.pop("K0NGO_TEST_PREPROD_ENV_FILE", None)
    os.environ.pop("K0NGO_PREPROD_PROJECT_ID", None)
    os.environ.pop("DEMETER_API_KEY", None)
    observer = connection_file.parent
    try:
        config = Path(os.environ["K0NGO_PREPROD_CONFIG"]).resolve()
        yaci_genesis = Path(os.environ["K0NGO_YACI_GENESIS"]).resolve()
        source, access, preflight = prepare_history(observer, config, yaci_genesis, env_file)
    except Unavailable as err:
        raise Unavailable(f"selected preprod entropy source failed preflight ({err})") from None
    except (OSError, ValueError, KeyError, TypeError):
        raise Unavailable("selected preprod entropy source failed preflight before native setup") from None
    publish(out / "plan.json", {"version": 2, "profile": 1, "coveredChain": "k0ngo-native-conway",
        "settlement": "yaci", "entropyChain": "preprod", "entropySource": source, "preflight": preflight,
        "epochs": [EPOCH], "poolIndices": [2, 1],
        "slotsPerPool": 600, "smallGenesisStakeFraction": "1/1000", "smallModeledZeroProbability": "0.8747",
        "maxResets": 1, "nativeBudgetSeconds": 780, "financialBudgetSeconds": 1680})
    setup(root)
    private = root / "attestor.pem"
    subprocess.run(["openssl", "genpkey", "-algorithm", "ED25519", "-out", private], check=True)
    pub = subprocess.check_output(["openssl", "pkey", "-in", private, "-pubout", "-outform", "DER"])[-32:].hex()
    genesis = read_json(root / "shelley-genesis.json")
    start = millis(genesis["systemStart"])
    cutoff = bounds(genesis, EPOCH)["cutoffPosixMs"]
    with node(root, True) as producer:
        boot = point(wait_epoch(root, producer, 0))
        header_at(root, boot)
        reset = hashlib.sha256(bytes.fromhex(genesis_hashes(root)["shelley"] + boot["hash"])).hexdigest()
        covered = {"systemStartMs": str(start), "checkpointSlot": str(boot["slot"]), "checkpointHash": boot["hash"],
                   "coveredReset": reset, "epoch": str(EPOCH), "pools": {n: pool_id(root, i) for n, i in POOLS},
                   "attestorKey": pub, "cutoffMs": str(cutoff)}
        # Prove possession to the local release operator in a distinct one-use challenge domain.
        challenge = (observer / "challenge").read_bytes()
        message = b"K0NGO/TEST-RELEASE/2" + challenge + bytes.fromhex(reset)
        challenge_file = root / "challenge.bin"
        create_file(challenge_file, message)
        possession = subprocess.check_output(["openssl", "pkeyutl", "-sign", "-rawin", "-inkey", private,
                                              "-in", challenge_file])
        publish(connection_file, {"node": str(root), "boot": str(boot["slot"]),
                                  "possession": possession.hex()})
        publish(out / "covered.json", covered)
        while not (out / "purchases.json").is_file():
            if now_ms() >= cutoff:
                raise Unavailable("Both observed prospective purchases are required before cutoff")
            time.sleep(0.2)
        purchases = read_json(out / "purchases.json")
        for name, _ in POOLS:
            scope = observer / name
            p = read_json(scope / "policy.json")
            d = p["deployment"]
            loc = read_json(scope / "acceptance.json")
            receipt, = (scope / "observed").glob("*.json")
            require(d["attestorKey"] == pub and d["profile"] == 1 and d["coveredReset"] == reset
                    and p["pool"] == covered["pools"][name] and p["epoch"] == str(EPOCH)
                    and p["deploymentId"] == deployment_id(d) and p["templateHash"] == template(BLUEPRINT.read_bytes(), version=2)
                    and read_json(receipt)["observedAtMs"] < cutoff and loc["acceptanceTx"] == purchases[name]["acceptanceTx"],
                    "purchase or authority differs from the precommitted event")
        deadline = start + (EPOCH - 1) * 60000 - 5000
        time.sleep(max(0, (cutoff + 1000 - now_ms()) / 1000))
        scope = observer / "small"
        pipeline_until(environment(scope), deadline, "anchor", access=access)
        seen = read_json(scope / "entropy-seen.json")
        time.sleep(max(0, (start + (EPOCH - 2) * 60000 - now_ms()) / 1000))
        require(now_ms() < deadline, "preprod entropy arrived after the native submission budget")
        anchor = seen["anchor"]["hash"]
        txid = submit_metadata(root, anchor)
        publish(out / "anchor.json", {**seen, "nativeTx": txid})
        print("Native E-2 submission", txid, "public preprod anchor", anchor, flush=True)
        wait_epoch(root, producer, EPOCH, EPOCH * 600 + 70)
    with node(root, False) as reader:
        wait_epoch(root, reader, EPOCH)
        idx = load_indices(root, set(), (EPOCH - 2) * 600, (EPOCH - 1) * 600)
        slot, = [s for s in idx if read_block(idx, s)["anchors"].get(txid) == anchor]
        collect(root, out, observer, private, boot, slot, txid, cutoff + 552000, access)


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("public_directory", type=Path)
    ap.add_argument("connection_file", type=Path)
    args = ap.parse_args()
    os.umask(0o077)
    def stop(*_):
        raise Unavailable("prospective native scenario cancelled or timed out")
    for sig in (signal.SIGINT, signal.SIGTERM, signal.SIGALRM):
        signal.signal(sig, stop)
    signal.alarm(780)
    if os.environ.get("K0NGO_RETAIN_NATIVE_TEST_STATE") == "1":
        run(Path(tempfile.mkdtemp(prefix="financial-native-", dir=HERE / "build")),
            args.public_directory.resolve(), args.connection_file.resolve())
    else:
        with tempfile.TemporaryDirectory(prefix="native-", dir=HERE / "build") as tmp:
            run(Path(tmp), args.public_directory.resolve(), args.connection_file.resolve())
