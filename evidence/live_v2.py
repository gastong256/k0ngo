"""Test-only v2 roundtrip with a real native node and simulated settlement outputs."""

import argparse
from contextlib import ExitStack
import hashlib
import os
from pathlib import Path
import platform
import secrets
import shutil
import subprocess
import tempfile
import time

from capture import point, schedule
from covered import block_wire, load_indices, read_block
from formats import HERE, PREPROD_GENESIS, digest, native, parse, require
from history_v2 import BYRON, now_ms
from live_pipeline import active_datum, check_export_keys, invoke, submit_metadata
from network import genesis_hashes, node, pool_id, read_json, setup, wait_epoch, write_json
from policy_binding import BLUEPRINT, applied_policy, template
from profile_v2 import deployment_id, windows
from test_index import add_purchase, header_chain, index_server, yaci_history
from timing import millis, utc


def test_key(path):
    subprocess.run(["openssl", "genpkey", "-algorithm", "ED25519", "-out", path], check=True)
    return subprocess.check_output(["openssl", "pkey", "-in", path, "-pubout", "-outform", "DER"])[
        -32:
    ].hex()


def setup_scopes(stack, store, root, checkpoint, boot, epoch, profile, anchor, public_config):
    fixtures = read_json(HERE.parent / "protocol/v2/vectors.json")
    base = fixtures["profiles"][profile - 1]["manifest"]
    genesis = read_json(root / "shelley-genesis.json")
    start = millis(genesis["systemStart"])
    local = profile == 1
    key = store / "attestor.pem"
    pub = test_key(key)
    d = {
        **base["deployment"],
        "attestorKey": pub,
        "systemStartMs": str(start),
        "templateHash": template(BLUEPRINT.read_bytes(), version=2),
        "checkpointSlot": str(checkpoint["slot"]),
        "checkpointHash": checkpoint["hash"],
        "coveredReset": digest(bytes.fromhex(genesis_hashes(root)["shelley"] + boot["hash"])),
    }
    if local:
        local_genesis = store / "yaci-genesis.json"
        write_json(
            local_genesis,
            {
                **genesis,
                "systemStart": utc(start - 60_000),
                "slotLength": 1,
                "securityParam": 100,
                "networkMagic": 42,
            },
        )
        d.update(
            settlementGenesis=hashlib.blake2b(local_genesis.read_bytes(), digest_size=32).hexdigest(),
            settlementCheckpointHash=secrets.token_hex(32),
            settlementOriginMs=str(start - 60_000),
        )
    w = windows(d, epoch)
    pins = {
        "profile": profile,
        "templateHash": d["templateHash"],
        "attestorKey": pub,
        "deploymentId": deployment_id(d),
    }
    config = public_config
    if not config:
        config = store / "preprod-config.json"
        write_json(config, {"ByronGenesisHash": BYRON, "ShelleyGenesisHash": PREPROD_GENESIS})
    headers = header_chain(w["entropyTargetSlot"] - 1, anchor, 6 if local else 2160)
    if public_config:
        entropy_url = "https://preprod.koios.rest/api/v1"
    else:
        entropy_url = stack.enter_context(index_server(headers))
    if local:
        slot = (w["opens"] - int(d["settlementOriginMs"])) // 1000
        settlement = yaci_history(d, slot)
        index = stack.enter_context(index_server(settlement))
    else:
        settlement = headers
    scopes = []
    vectors = read_json(HERE.parent / "protocol/v1/vectors.json")
    for i, name in enumerate(("large", "small"), 1):
        scope = store / name
        scope.mkdir()
        p = {
            "version": 2,
            "deployment": d,
            "deploymentId": pins["deploymentId"],
            "epoch": str(epoch),
            "pool": pool_id(root, i),
            "attestorKey": pub,
            "templateHash": d["templateHash"],
        }
        write_json(scope / "policy.json", p)
        write_json(scope / "release-pins.json", pins)
        history = {
            "preprodUrl": entropy_url,
            "preprodConfig": str(config),
            "preprodApi": "koios" if public_config else "blockfrost",
        }
        if local:
            history["yaciGenesis"] = str(local_genesis)
        write_json(scope / "history.json", history)
        seed = {"txId": secrets.token_hex(32), "outputIndex": i}
        pid = applied_policy(p, seed)
        datum = active_datum(vectors, p, w["cutoff"], pid)
        address = native("active-view", data=datum)["address"]
        txid = secrets.token_hex(32)
        write_json(scope / "acceptance.json", {"seed": seed, "acceptanceTx": txid})
        add_purchase(settlement, local, txid, pid, datum, address, w["settlementCutoffSlot"])
        env = {**os.environ, "K0NGO_AUTHORITY": str(scope), "K0NGO_ATTESTOR_KEY": str(key)}
        env.pop("K0NGO_PREPROD_PROJECT_ID", None)
        if local:
            env["INDEXER_URL"] = env["OGMIOS_URL"] = index
            # No native history locator, frozen evidence or signing key is needed at purchase time.
            result, _ = invoke({k: v for k, v in env.items() if k != "K0NGO_ATTESTOR_KEY"}, "observe")
            print(
                name,
                "simulated Active observed on real UTC clock",
                result["observedAtMs"],
                "exclusive cutoff",
                w["cutoff"],
                flush=True,
            )
        scopes.append((name, i, scope, env))
    return scopes, w, headers


def first_anchor(env, end_ms):
    prior = None
    while now_ms() < end_ms:
        proc = subprocess.run(
            ["python3", "-B", HERE / "pipeline.py", "anchor"], env=env, capture_output=True, timeout=35
        )
        if proc.returncode == 0:
            require(now_ms() < end_ms, "entropy discovered after the submission budget")
            return read_json(Path(env["K0NGO_AUTHORITY"]) / "entropy-seen.json")
        require(proc.returncode == 3, "unexpected anchor lookup result")
        reason = parse(proc.stdout).get("reason")
        if reason != prior:
            print("Anchor lookup", now_ms(), reason, flush=True)
            prior = reason
        time.sleep(2)
    raise TimeoutError("no verified preprod anchor within E-2 inclusion budget")


def roundtrip(root, out, scopes, boot, slot, txid, measures):
    (out / "inclusion.cbor").write_bytes(block_wire(load_indices(root, set(), slot, slot + 1), slot))
    for name, i, scope, env in scopes:
        vrf = root / f"pools-keys/pool{i}/vrf.skey"
        write_json(
            scope / "sources.json",
            {
                "coveredNode": str(root),
                "vrfVkey": str(vrf.with_suffix(".vkey")),
                "bootSlot": boot["slot"],
                "inclusionSlot": slot,
                "inclusionTx": txid,
            },
        )
        _, freeze = invoke(env, "freeze")
        bundle = scope / "proofs.slots"
        _, gen = invoke(env, "prove", vrf, bundle)
        scan, verify = invoke(env, "verify", bundle)
        reference = [r["slotNumber"] for r in schedule(root, i, "--current")]
        require(
            scan["slotsChecked"] == 600 and scan["eligibleSlots"] == reference, "Haskell schedule differs"
        )
        cert = scope / "certificate.json"
        p = read_json(scope / "policy.json")
        w = windows(p["deployment"], int(p["epoch"]))
        if now_ms() < w["claimFrom"]:
            invoke(env, "attest", bundle, cert, expected=3)
            require(not cert.exists(), "premature certificate")
            time.sleep(max(0, (w["claimFrom"] - now_ms()) / 1000))
        # Public confirmation can lag the epoch. Never lower its required depth.
        deadline = w["cutoff"] + 72_000 + 420_000
        while True:
            attempt = time.perf_counter()
            proc = subprocess.run(
                ["python3", "-B", HERE / "pipeline.py", "attest", bundle, cert],
                env=env,
                capture_output=True,
                timeout=35,
            )
            result = parse(proc.stdout)
            if proc.returncode == 0:
                first_attest = round(time.perf_counter() - attempt, 6)
                break
            require(
                proc.returncode == 3
                and result.get("condition") == "awaiting_anchor_depth"
                and now_ms() < deadline,
                f"attestation inconclusive: {result.get('reason')}",
            )
            time.sleep(5)
        _, attest = invoke(env, "attest", bundle, scope / "repeat.json")
        require(cert.read_bytes() == (scope / "repeat.json").read_bytes(), "repeated fact changed")
        event = read_json(cert)["event"]
        require(event["result"] == int(bool(reference)), "incorrect signed result")
        invoke(env, "inspect", bundle, cert)
        invoke(env, "export", bundle, out / name, cert)
        invoke(env, "import", out / name)
        check_export_keys(out / name, vrf, Path(env["K0NGO_ATTESTOR_KEY"]))
        denied = scope / "denied"
        wrong = root / f"pools-keys/pool{3 - i}/vrf.skey"
        invoke(env, "prove", wrong, denied, expected=2)
        invoke(env, "attest", bundle, denied, "--isZero", expected=2)
        invoke({**env, "K0NGO_ATTESTOR_KEY": str(wrong)}, "attest", bundle, denied, expected=3)
        locator = read_json(scope / "acceptance.json")
        write_json(
            scope / "acceptance.json", {**locator, "seed": {**locator["seed"], "outputIndex": i + 1}}
        )
        invoke(env, "attest", bundle, denied, expected=3)
        write_json(scope / "acceptance.json", locator)
        require(not denied.exists(), "failed request published a result")
        (audit,) = (scope / "audits").glob("*.json")
        record = read_json(audit)
        measures[name] = {
            "eligible": len(reference),
            "checked": 600,
            "bundleBytes": bundle.stat().st_size,
            "certificateBytes": cert.stat().st_size,
            "freezeSeconds": freeze,
            "generateSeconds": gen,
            "verifySeconds": verify,
            "attestSeconds": first_attest,
            "repeatAttestSeconds": attest,
            "acceptance": record,
        }
        print(
            name,
            scan["outcome"],
            len(reference),
            "/ 600; Haskell agreed; full roundtrip and negative cases passed.",
            flush=True,
        )


def exercise(root, out, options):
    historical = options.history is not None
    with ExitStack() as stack:
        store = Path(stack.enter_context(tempfile.TemporaryDirectory(dir=HERE / "build")))
        measures = {}
        if historical:
            source, observation = options.history
            obs = read_json(observation)
            hist = obs["coveredHistory"]
            boot, epoch = hist["boot"], obs["immutableTip"]["epoch"]
            for filename in (
                "config.json",
                "topology.json",
                *[f"{era}-genesis.json" for era in obs["genesis"]],
            ):
                shutil.copyfile(source / filename, root / filename)
            shutil.copytree(source / "db", root / "db")
            (root / "pools-keys").symlink_to(source / "pools-keys", target_is_directory=True)
            scopes, _, _ = setup_scopes(
                stack, store, root, hist["checkpoint"], boot, epoch, 2, hist["anchorHash"], None
            )
            txid, slot = hist["inclusionTx"], hist["inclusion"]["slot"]
        else:
            epoch = 3
            setup(root)
            with node(root, True) as producer:
                boot = point(wait_epoch(root, producer, 0))
                anchor = secrets.token_hex(32)
                scopes, w, headers = setup_scopes(
                    stack, store, root, boot, boot, epoch, 1, anchor, options.public_entropy
                )
                start = millis(read_json(root / "shelley-genesis.json")["systemStart"])
                wait_epoch(root, producer, epoch - 2, (epoch - 2) * 600 + 8)
                if not options.public_entropy:
                    headers["/blocks/latest"] = headers["/blocks/1002"]
                seen = first_anchor(scopes[0][3], start + (epoch - 1) * 60_000 - 4000)
                anchor = seen["anchor"]["hash"]
                txid = submit_metadata(root, anchor)
                print(
                    "First observed entropy", seen["observedAtMs"], "submitted native tx", txid, flush=True
                )
                wait_epoch(root, producer, epoch, epoch * 600 + 55)
                if not options.public_entropy:
                    headers["/blocks/latest"] = headers["/blocks/1008"]
            idx = load_indices(root, set(), (epoch - 2) * 600, (epoch - 1) * 600)
            slot = next(s for s in sorted(idx) if read_block(idx, s)["anchors"].get(txid) == anchor)
        with node(root, False) as reader:
            wait_epoch(root, reader, epoch)
            roundtrip(root, out, scopes, boot, slot, txid, measures)
        public = "public Koios preprod" if options.public_entropy else "simulated preprod"
        report = {
            "scope": "Real native proofs, Haskell comparison and Ed25519. Simulated settlement and purchase.",
            "settlement": "simulated preprod" if historical else "simulated Yaci",
            "entropySource": public,
            "historicalNativeReplay": historical,
            "epoch": epoch,
            "inclusionSlot": slot,
            "inclusionTx": txid,
            "cases": measures,
            "go": subprocess.check_output(["go", "version"], text=True).strip(),
            "openssl": subprocess.check_output(["openssl", "version"], text=True).strip(),
            "arch": platform.machine(),
            "python": platform.python_version(),
        }
        pins = read_json(scopes[0][2] / "release-pins.json")
        write_json(out / "release-pins.json", pins)
        if not historical:
            shutil.copyfile(store / "yaci-genesis.json", out / "simulated-shelley-genesis.json")
            report["anchorObservedAtMs"] = seen["observedAtMs"]
            report["cutoffMs"] = w["cutoff"]
        write_json(out / "measurements.json", report)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path, help="new public export directory")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument(
        "--public-entropy",
        type=Path,
        metavar="PREPROD_CONFIG",
        help="read the real future block from public preprod Koios using the installed genesis pins",
    )
    mode.add_argument(
        "--history",
        type=Path,
        nargs=2,
        metavar=("TEST_NODE", "OBSERVATION"),
        help="replay an authorized, completed native test epoch with simulated preprod settlement",
    )
    args = parser.parse_args()
    os.umask(0o077)
    if args.history:
        args.history = [p.resolve() for p in args.history]
    if args.public_entropy:
        args.public_entropy = args.public_entropy.resolve()
    dest = args.output.resolve()
    dest.parent.mkdir(parents=True, exist_ok=True)
    require(
        BLUEPRINT.is_file() and not dest.exists(), "build the blueprint and choose a fresh output directory"
    )
    with (
        tempfile.TemporaryDirectory(dir=HERE / "build") as private,
        tempfile.TemporaryDirectory(dir=dest.parent) as tmp,
    ):
        result = Path(tmp) / "export"
        result.mkdir()
        exercise(Path(private), result, args)
        result.rename(dest)
