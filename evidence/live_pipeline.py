"""Native covered-chain integration with a simulated preprod history and fresh test keys."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import platform
import secrets
import signal
import threading
import subprocess
import tempfile
import time

from capture import point, schedule
from covered import block_wire, load_indices, read_block
from formats import HERE, encoded, native, require
from policy_binding import BLUEPRINT, applied_policy, template
from network import (
    MAGIC,
    cli,
    genesis_hashes,
    node,
    pool_id,
    query,
    read_json,
    setup,
    wait_epoch,
    write_json,
)
from timing import bounds, millis

EPOCH = 3


def prepare_metadata(root, anchor, *, begins=None, expires=None):
    # This spending key is created by create-testnet-data for this throwaway chain.
    (vkey,) = (root / "utxo-keys").rglob("*.vkey")
    skey = vkey.with_suffix(".skey")
    addr = (
        cli(
            root,
            "conway",
            "address",
            "build",
            "--payment-verification-key-file",
            vkey,
            "--testnet-magic",
            str(MAGIC),
        )
        .decode()
        .strip()
    )
    utxos = query(root, "utxo", "--address", addr, "--output-json", immutable=False)
    txin = min(utxos)
    validity = []
    if begins is not None:
        validity += ["--invalid-before", str(begins)]
    if expires is not None:
        validity += ["--invalid-hereafter", str(expires)]
    write_json(root / "metadata.json", {"1261456967": {"bytes": anchor}})
    conn = ["--socket-path", "node.sock", "--testnet-magic", str(MAGIC)]
    cli(
        root,
        "conway",
        "transaction",
        "build",
        *conn,
        "--tx-in",
        txin,
        "--change-address",
        addr,
        "--json-metadata-detailed-schema",
        "--metadata-json-file",
        "metadata.json",
        *validity,
        "--out-file",
        "anchor.body",
    )
    cli(
        root,
        "conway",
        "transaction",
        "sign",
        "--tx-body-file",
        "anchor.body",
        "--signing-key-file",
        skey,
        "--testnet-magic",
        str(MAGIC),
        "--out-file",
        "anchor.tx",
    )
    return (
        cli(root, "conway", "transaction", "txid", "--tx-file", "anchor.tx", "--output-text")
        .decode()
        .strip(), txin
    )


def send_metadata(root):
    cli(root, "conway", "transaction", "submit", "--socket-path", "node.sock",
        "--testnet-magic", str(MAGIC), "--tx-file", "anchor.tx")


def submit_metadata(root, anchor):
    txid, _ = prepare_metadata(root, anchor)
    send_metadata(root)
    return txid


def prepare(root):
    setup(root)
    anchor = secrets.token_hex(32)
    with node(root, True) as producer:
        boot = point(wait_epoch(root, producer, 0))
        wait_epoch(root, producer, EPOCH - 2, (EPOCH - 2) * 600 + 12)
        txid = submit_metadata(root, anchor)
        print("Submitted native metadata transaction", txid, flush=True)
        wait_epoch(root, producer, EPOCH, EPOCH * 600 + 55)
    with node(root, False) as reader:
        p = point(wait_epoch(root, reader, EPOCH))
        idx = load_indices(root, set(), (EPOCH - 2) * 600, (EPOCH - 1) * 600)
        slot = next(s for s in sorted(idx) if read_block(idx, s)["anchors"].get(txid) == anchor)
    write_json(
        root / "case.json",
        {"boot": boot, "point": p, "inclusionSlot": slot, "inclusionTx": txid, "anchor": anchor},
    )
    print("Native immutable coverage point", p["slot"], "inclusion slot", slot, flush=True)


def active_datum(vectors, p, cutoff_ms, pid):
    # Change fixture fields with the same CBOR widths. The simulated settlement
    # output remains confined to the test index. Check all selectors via the decoder.
    terms = vectors["terms"]
    raw = bytes.fromhex(vectors["abiCbor"]["active"])
    for old, new in [
        (bytes.fromhex(terms["policyId"]), bytes.fromhex(pid)),
        (bytes.fromhex(terms["pool"]) + bytes([5]), bytes.fromhex(p["pool"]) + bytes([int(p["epoch"])])),
        (bytes.fromhex(terms["deploymentId"]), bytes.fromhex(p["deploymentId"])),
        (bytes.fromhex(terms["attestorKey"]), bytes.fromhex(p["attestorKey"])),
        (int(terms["quoteUntilMs"]).to_bytes(8, "big"), cutoff_ms.to_bytes(8, "big")),
    ]:
        require(raw.count(old) == 1, "unexpected v1 vector encoding")
        raw = raw.replace(old, new)
    return raw


def invoke(env, *args, expected=0):
    started = time.perf_counter()
    proc = subprocess.run(
        ["python3", HERE / "pipeline.py", *args], env=env, capture_output=True, timeout=35
    )
    result = json.loads(proc.stdout)
    require(proc.returncode == expected, f"{args[0]} exited {proc.returncode}: {result.get('reason')}")
    return result, round(time.perf_counter() - started, 6)


def check_cancellation(env, table, bundle, denied):
    old = table["/genesis"]
    entered, release = threading.Event(), threading.Event()

    def stall():
        entered.set()
        release.wait(7)
        return old

    table["/genesis"] = stall
    try:
        with subprocess.Popen(
            ["python3", HERE / "pipeline.py", "attest", bundle, denied],
            env=env,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
        ) as proc:
            try:
                require(entered.wait(6), "signer did not reach configured provider")
                proc.send_signal(signal.SIGTERM)
                stdout, stderr = proc.communicate(timeout=4)
                require(
                    proc.returncode == 3
                    and not stderr
                    and json.loads(stdout)["outcome"] == "INDETERMINATE"
                    and not denied.exists(),
                    "cancelled signer issued output",
                )
            finally:
                if proc.poll() is None:
                    proc.kill()
                    proc.wait()
        _, elapsed = invoke(env, "attest", bundle, denied, expected=3)
        require(elapsed < 7 and not denied.exists(), "provider timeout failed")
        print(
            f"Cancelled active attestation; stalled provider failed closed after {elapsed:.3f} s.",
            flush=True,
        )
    finally:
        release.set()
        table["/genesis"] = old


def check_export_keys(directory, key, private):
    # Only this disposable test program examines canaries. Failure
    # diagnostics contain no key bytes or secret-derived hashes.
    vrf_seed = bytes.fromhex(read_json(key)["cborHex"])[2:34]
    signing_der = subprocess.check_output(
        ["openssl", "pkey", "-in", private, "-outform", "DER"]
    )
    materials = [vrf_seed, signing_der[-32:], private.read_bytes()]
    for artifact in directory.iterdir():
        wire = artifact.read_bytes()
        require(
            all(m not in wire and m.hex().encode() not in wire for m in materials),
            "secret material in public export",
        )


def exercise(root, out, reader):
    from test_index import responses, index_server

    case = read_json(root / "case.json")
    slot = case["inclusionSlot"]
    (out / "inclusion.cbor").write_bytes(block_wire(load_indices(root, set(), slot, slot + 1), slot))
    wait_epoch(root, reader, EPOCH)
    vectors = read_json(HERE.parent / "protocol/v1/vectors.json")
    genesis = read_json(root / "shelley-genesis.json")
    reset = hashlib.sha256(
        bytes.fromhex(genesis_hashes(root)["shelley"] + case["boot"]["hash"])
    ).hexdigest()
    cutoff = bounds(genesis, EPOCH)["latestPreprodInvalidHereafter"]
    # Each invocation gets a new isolated test deployment and Ed25519 identity.
    with tempfile.TemporaryDirectory() as signer:
        private = Path(signer) / "attestor.pem"
        subprocess.run(["openssl", "genpkey", "-algorithm", "ED25519", "-out", private], check=True)
        pub = subprocess.check_output(["openssl", "pkey", "-in", private, "-pubout", "-outform", "DER"])[
            -32:
        ].hex()
        d = {
            **vectors["deployment"],
            "settingsPolicy": secrets.token_hex(28),
            "coveredReset": reset,
            "systemStartMs": str(millis(genesis["systemStart"])),
            "checkpointHash": case["boot"]["hash"],
            "checkpointSlot": str(case["boot"]["slot"]),
        }
        deployment_id = native("deployment-id", data=encoded(d))
        metrics, audits = {}, {}
        for i, name in enumerate(("large", "small"), 1):
            scope = Path(signer) / name
            scope.mkdir()
            p = {
                "version": 1,
                "deployment": d,
                "deploymentId": deployment_id,
                "epoch": str(EPOCH),
                "pool": pool_id(root, i),
                "attestorKey": pub,
                "templateHash": template(BLUEPRINT.read_bytes()),
            }
            write_json(scope / "policy.json", p)
            seed = {"txId": secrets.token_hex(32), "outputIndex": i}
            pid = applied_policy(p, seed)
            active = active_datum(vectors, p, (cutoff - 86400) * 1000 + 1655769600000, pid)
            view = native("active-view", data=active)
            txid = secrets.token_hex(32)
            audit = {"acceptanceTx": txid, "seed": seed}
            table = responses(cutoff, case["anchor"], txid, active.hex(), pid, view["address"])
            write_json(scope / "acceptance.json", audit)
            key = root / f"pools-keys/pool{i}/vrf.skey"
            env = {**os.environ, "K0NGO_AUTHORITY": str(scope), "K0NGO_ATTESTOR_KEY": str(private)}
            # An operator's real provider credential has no place on a test server.
            env.pop("K0NGO_PREPROD_PROJECT_ID", None)
            with index_server(table) as endpoint:
                write_json(
                    scope / "sources.json",
                    {
                        "coveredNode": str(root),
                        "vrfVkey": str(key.with_suffix(".vkey")),
                        "bootSlot": case["boot"]["slot"],
                        "inclusionSlot": case["inclusionSlot"],
                        "inclusionTx": case["inclusionTx"],
                        "preprodUrl": endpoint,
                    },
                )
                bundle, cert = scope / "proofs.slots", scope / "certificate.json"
                _, freeze_s = invoke(env, "freeze")
                _, gen_s = invoke(env, "prove", key, bundle)
                wrong_key = root / f"pools-keys/pool{3 - i}/vrf.skey"
                invoke(env, "prove", wrong_key, scope / "wrong-key.slots", expected=2)
                require(not (scope / "wrong-key.slots").exists(), "mismatched VRF key produced output")
                scan, verify_s = invoke(env, "verify", bundle)
                reference = [r["slotNumber"] for r in schedule(root, i, "--current")]
                require(
                    scan["eligibleSlots"] == reference and scan["slotsChecked"] == 600,
                    "native proof scan differs from Haskell leadership-schedule",
                )
                _, sign_s = invoke(env, "attest", bundle, cert)
                audits[name] = read_json(scope / "audits" / (txid + ".json"))
                event = read_json(cert)["event"]
                require(event["result"] == int(bool(reference)), "wrong signed classification")
                _, inspect_s = invoke(env, "inspect", bundle, cert)
                invoke(env, "export", bundle, out / name, cert)
                invoke(env, "import", out / name)
                check_export_keys(out / name, key, private)
                metrics[name] = {
                    "bytes": bundle.stat().st_size,
                    "certificateBytes": cert.stat().st_size,
                    "slots": scan["slotsChecked"],
                    "eligible": len(reference),
                    "freezeSeconds": freeze_s,
                    "generateSeconds": gen_s,
                    "verifySeconds": verify_s,
                    "attestSeconds": sign_s,
                    "inspectSeconds": inspect_s,
                }
                # A genuine positive must retain result=1 even on a fresh issuance.
                bad = scope / "denied.json"
                invoke(env, "attest", bundle, bad, "--isZero", expected=2)
                corrupted = scope / "bad.slots"
                corrupted.write_bytes(bundle.read_bytes()[:-1])
                invoke(env, "attest", corrupted, bad, expected=2)
                invoke({**env, "K0NGO_ATTESTOR_KEY": str(key)}, "attest", bundle, bad, expected=3)
                write_json(scope / "acceptance.json", {**audit, "seed": {**seed, "outputIndex": i + 1}})
                invoke(env, "attest", bundle, bad, expected=3)
                write_json(scope / "acceptance.json", audit)
                if name == "small":
                    # A different genuine instance in the simulated ledger can
                    # use the same fact. Only its policy-specific audit changes.
                    other_seed = {**seed, "outputIndex": i + 1}
                    other_pid = applied_policy(p, other_seed)
                    other_active = active_datum(
                        vectors, p, (cutoff - 86400) * 1000 + 1655769600000, other_pid
                    )
                    other_id = secrets.token_hex(32)
                    addr = native("active-view", data=other_active)["address"]
                    table.update(
                        responses(cutoff, case["anchor"], other_id, other_active.hex(), other_pid, addr)
                    )
                    write_json(scope / "acceptance.json", {"seed": other_seed, "acceptanceTx": other_id})
                    invoke(env, "attest", bundle, scope / "reused.json")
                    require(
                        (scope / "reused.json").read_bytes() == cert.read_bytes()
                        and (scope / "audits" / (other_id + ".json")).exists(),
                        "event changed across policies",
                    )
                    print(
                        "Two independently derived policy IDs share the identical signed fact.", flush=True
                    )
                if name == "large":
                    check_cancellation(env, table, bundle, bad)
                del table["/genesis"]
                invoke(env, "attest", bundle, bad, expected=3)
                require(not bad.exists(), "failed request published a certificate")
                print(name, scan["outcome"], json.dumps(metrics[name]), flush=True)
                print(
                    "Passed full scan and Haskell oracle, issued/imported certificate, export secret checks,"
                    " forced-zero flag, truncated proof, wrong signing key, wrong policy seed and unavailable index.",
                    flush=True,
                )
        write_json(out / "simulated-acceptances.json", audits)
        write_json(
            out / "measurements.json",
            {
                "scope": "Native covered blocks and signatures; simulated preprod index and Active outputs.",
                "arch": platform.machine(),
                "python": platform.python_version(),
                "go": subprocess.check_output(["go", "version"], text=True).strip(),
                "openssl": subprocess.check_output(["openssl", "version"], text=True).strip(),
                "cpu": next(
                    (
                        line.split(":", 1)[1].strip()
                        for line in Path("/proc/cpuinfo").read_text().splitlines()
                        if line.startswith("model name")
                    ),
                    platform.machine(),
                ),
                "inclusionTx": case["inclusionTx"],
                "inclusionSlot": case["inclusionSlot"],
                "cases": metrics,
            },
        )


def replay(root, out):
    with node(root, False) as reader:
        exercise(root, out, reader)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path, help="new sanitized export directory")
    args = parser.parse_args()
    os.umask(0o077)
    target = args.output.resolve()
    target.parent.mkdir(parents=True, exist_ok=True)
    require(not target.exists(), "choose a new output directory")
    require(BLUEPRINT.is_file(), "build the central blueprint with just build-on-chain first")
    with tempfile.TemporaryDirectory(prefix="k0ngo-attestation-") as tmp:
        with tempfile.TemporaryDirectory(dir=target.parent) as stage:
            out = Path(stage) / "export"
            out.mkdir()
            try:
                prepare(Path(tmp))
                replay(Path(tmp), out)
            except subprocess.CalledProcessError as err:
                raise SystemExit(f"native command failed with exit {err.returncode}") from None
            out.rename(target)
