"""Generate a new private native chain, capture the oracle and export public bytes."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import platform
from math import ceil
import struct
import subprocess
import tempfile
import time
import uuid
from fractions import Fraction

from network import (MAGIC, NODE_REV, cli, genesis_hashes, node, pool_id, query, read_json,
                     setup, wait_epoch, write_json)
from timing import bounds, millis, utc

HERE = Path(__file__).resolve().parent
BINARY = HERE / "build" / "praos"
NAMES = ("large", "small")


def require(condition, message):
    if not condition:
        raise ValueError(message)


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def point(tip):
    return {k: tip[k] for k in ("hash", "block", "slot", "era", "epoch",
                                "slotInEpoch", "slotsToEpochEnd")}


def header_at(root, point):
    # Pinned ImmutableDB Secondary.Entry layout. Check the bytes against the LSQ hash.
    entry = struct.Struct(">QHHI32sQ")
    for index in sorted((root / "db/immutable").glob("*.secondary")):
        for offset, delta, size, _, digest, slot in entry.iter_unpack(index.read_bytes()):
            if slot == point["slot"] and digest.hex() == point["hash"]:
                with index.with_suffix(".chunk").open("rb") as f:
                    f.seek(offset + delta)
                    wire = f.read(size)
                require(hashlib.blake2b(wire, digest_size=32).digest() == digest,
                        "immutable header hash mismatch")
                return wire
    raise ValueError("immutable checkpoint absent from local node database")


def schedule(root, i, which):
    return query(root, "leadership-schedule", "--genesis", "shelley-genesis.json",
                 "--stake-pool-id", pool_id(root, i), "--vrf-signing-key-file",
                 f"pools-keys/pool{i}/vrf.skey", which, "--output-json")


def schedules(root, which, genesis, epoch):
    result = {}
    first = genesis["epochLength"] * epoch
    start = millis(genesis["systemStart"])
    slot_ms = Fraction(str(genesis["slotLength"])) * 1000
    for i, name in enumerate(NAMES, 1):
        rows = schedule(root, i, which)
        slots = [r["slotNumber"] for r in rows]
        require(slots == sorted(set(slots)) and all(first <= s < first + genesis["epochLength"]
                for s in slots), "reference returned an invalid slot set")
        require(all(millis(r["slotTime"]) == start + r["slotNumber"] * slot_ms for r in rows),
                "reference UTC mapping differs")
        result[name] = slots
    return result


def forecast(root, epoch, genesis, rule):
    """Read the next-epoch schedule on a stationary node after the consensus freeze."""
    tip = point(query(root, "tip"))
    require(tip["epoch"] + 1 == epoch and query(root, "tip", immutable=False)["epoch"] + 1 == epoch
            and tip["slot"] >= rule["freezeSlot"], "forecast outside prior epoch window")
    state = query(root, "protocol-state")
    require(state["lastSlot"] == tip["slot"] and state["candidateNonce"] != state["evolvingNonce"],
            "candidate has not stabilized at the captured point")
    # On Conway the extra entropy is neutral. Both stored nonces are nonneutral here.
    eta = hashlib.blake2b(bytes.fromhex(state["candidateNonce"]) +
                          bytes.fromhex(state["lastEpochBlockNonce"]), digest_size=32).hexdigest()
    ledger = query(root, "ledger-state")
    mark = ledger["stateBefore"]["esSnapshots"]["pstakeMark"]["stakePoolsSnapShot"]
    winners = schedules(root, "--next", genesis, epoch)
    require(point(query(root, "tip")) == tip, "forecast acquisition point changed")
    return {"immutableTip": tip, "protocolState": state, "derivedNonce": eta, "mark": mark,
            "referenceSlots": winners}


def observe(root, out, epoch, genesis, boot, prediction):
    tip = point(query(root, "tip"))
    require(tip["era"] == "Conway" and tip["epoch"] == epoch, "unexpected point")
    state = query(root, "protocol-state")
    ledger = query(root, "ledger-state")
    stake = query(root, "stake-snapshot", "--all-stake-pools")
    history = query(root, "era-history")
    set_pools = ledger["stateBefore"]["esSnapshots"]["pstakeSet"]["stakePoolsSnapShot"]
    active = ledger["stakeDistrib"]
    pp = ledger["stateBefore"]["esLState"]["utxoState"]["ppups"]["currentPParams"]
    refs = schedules(root, "--current", genesis, epoch)
    require(state["lastSlot"] == tip["slot"] and ledger["lastEpoch"] == epoch and
            pp["protocolVersion"] == {"major": 10, "minor": 0}, "mixed point or protocol")
    require(refs == prediction["referenceSlots"] and prediction["derivedNonce"] == state["epochNonce"]
            and set_pools == prediction["mark"], "forecast differs from definitive context")
    hashes = genesis_hashes(root)
    config = read_json(root / "config.json")
    require(all(config[era.title() + "GenesisHash"] == h for era, h in hashes.items()),
            "genesis differs from the pinned node configuration")
    header_at(root, boot)
    reset = hashlib.sha256(bytes.fromhex(hashes["shelley"]) + bytes.fromhex(boot["hash"])).hexdigest()
    rule = bounds(genesis, epoch)
    slot_ms = int(Fraction(str(genesis["slotLength"])) * 1000)
    start = millis(genesis["systemStart"])
    first = tip["slot"] - tip["slotInEpoch"]
    end = tip["slot"] + tip["slotsToEpochEnd"]
    require((first, end) == (rule["firstSlot"], rule["firstSlot"] + genesis["epochLength"]),
            "node epoch bounds differ from genesis mapping")
    # Check the source node's era-history interpreter, including the earlier purchase time.
    for slot in (rule["cutoffSlot"], rule["freezeSlot"], first):
        require(query(root, "slot-number", utc(start + slot * slot_ms)) == slot,
                "source node UTC-to-slot mismatch")
    require(point(query(root, "tip")) == tip, "current acquisition point changed")
    (out / "native-header.cbor").write_bytes(header_at(root, tip))
    (out / "shelley-genesis.json").write_bytes((root / "shelley-genesis.json").read_bytes())
    observation = {"coveredChain": "k0ngo-native-conway", "settlement": "preprod",
                   "nodeRelease": NODE_REV, "networkMagic": MAGIC, "genesis": hashes,
                   "resetId": reset, "bootImmutableTip": boot, "immutableTip": tip,
                   "eraHistory": history, "protocolState": state, "protocolParameters": pp,
                   "set": set_pools, "activeDistribution": active, "stakeSnapshot": stake,
                   "forecast": prediction, "referenceSlots": refs, "timing": rule}
    write_json(out / "observation.json", observation)
    pins = {}
    coeff = Fraction(str(genesis["activeSlotsCoeff"]))
    for i, name in enumerate(NAMES, 1):
        pid = pool_id(root, i)
        total = stake["total"]["stakeSet"]
        amount = stake["pools"][pid]["stakeSet"]
        registered = set_pools[pid]
        distribution = active["unPoolDistr"][pid]
        require(total == active["pdTotalActiveStake"] and amount > 0 and
                amount == registered["stake"] == distribution["individualTotalPoolStake"] and
                Fraction(**registered["stakeRatio"]) == Fraction(amount, total) ==
                Fraction(**distribution["individualPoolStake"]), "effective pool stake mismatch")
        vk = read_json(root / f"pools-keys/pool{i}/vrf.vkey")
        wire = bytes.fromhex(vk["cborHex"])
        require(vk["type"] == "VrfVerificationKey_PraosVRF" and len(wire) == 34 and
                wire[:2] == b"\x58\x20", "malformed local verification key")
        vrf_hash = hashlib.blake2b(wire[2:], digest_size=32).hexdigest()
        require(vrf_hash == registered["vrf"] == distribution["individualPoolStakeVrf"],
                "pool key differs from historical effective registration")
        ctx = {"profile": "k0ngo-native-conway-v1", "genesis": hashes, "resetId": reset,
               "networkMagic": genesis["networkMagic"], "systemStartMs": start,
               "slotLengthMs": slot_ms, "securityParam": genesis["securityParam"],
               "activeSlotsCoeff": [coeff.numerator, coeff.denominator],
               "era": tip["era"], "protocolMajor": pp["protocolVersion"]["major"],
               "protocolMinor": pp["protocolVersion"]["minor"], "pointHash": tip["hash"],
               "pointSlot": tip["slot"], "pointBlock": tip["block"], "epoch": epoch,
               "epochLength": end-first, "firstSlot": first, "endExclusive": end,
               "snapshot": "Set", "epochNonce": state["epochNonce"], "poolId": pid,
               "totalActiveStake": total, "poolStake": amount, "vrfPublicKey": wire[2:].hex(),
               "registeredVrfHash": vrf_hash, "observationSha256": sha(out / "observation.json")}
        path = out / f"{name}.json"
        write_json(path, ctx)
        pins[name] = sha(path)
    return pins, refs


def measured(args):
    # wait4 reports this invocation's resources. Linux ru_maxrss is in KiB.
    started = time.perf_counter()
    with tempfile.TemporaryFile() as output, subprocess.Popen([BINARY, *args], stdout=output) as proc:
        _, status, usage = os.wait4(proc.pid, 0)
        proc.returncode = os.waitstatus_to_exitcode(status)
        elapsed = time.perf_counter() - started
        output.seek(0)
        data = output.read()
        require(proc.returncode == 0, f"{args[0]} exited {proc.returncode}: {data.decode()}")
    return (json.loads(data) if data else None,
            {"wallSeconds": round(elapsed, 6), "cpuSeconds": round(usage.ru_utime + usage.ru_stime, 6),
             "maxRssKiB": usage.ru_maxrss})


def prove_cases(root, out, pins, refs):
    metrics = {}
    for i, name in enumerate(NAMES, 1):
        ctx = out / f"{name}.json"
        bundle = out / f"{name}.slots"
        params = [ctx, pins[name]]
        gen = ["generate", *params, root / f"pools-keys/pool{i}/vrf.skey", bundle]
        check = ["verify", *params, bundle]
        _, gen_time = measured(gen)
        result, verify_time = measured(check)
        require(result["slotsChecked"] == read_json(ctx)["epochLength"] and
                result["eligibleSlots"] == refs[name], "Go and native schedules differ")
        metrics[name] = {"slots": result["slotsChecked"], "winners": len(refs[name]),
                         "bytes": bundle.stat().st_size, "generate": gen_time, "verify": verify_time}
        print(name, result["outcome"], metrics[name], flush=True)
        if name == "large":
            subprocess.run([BINARY, "match-header", *params, bundle, out / "native-header.cbor"],
                           check=True)
        else:
            scale, resources = measured(["scale", *params, gen[-2]])
            metrics["scaling"] = {**scale, **resources}
            print("scaling", metrics["scaling"], flush=True)
    return metrics


def capture(root, out):
    setup(root)
    genesis = read_json(root / "shelley-genesis.json")
    with node(root, True) as proc:
        boot = point(wait_epoch(root, proc, 0))
    attempts = []
    for epoch in range(3, 7):
        rule = bounds(genesis, epoch)
        with node(root, True) as proc:
            early = point(wait_epoch(root, proc, epoch - 1, (epoch - 1)*genesis["epochLength"] + 50))
            try:
                schedule(root, 1, "--next")
            except subprocess.CalledProcessError as err:
                if b"PastHorizon" in err.stderr:
                    early_reason = "PastHorizon"
                elif b"stake distribution is currently unstable" in err.stderr:
                    early_reason = "stake distribution is currently unstable"
                else:
                    raise
                early_code = err.returncode
            else:
                raise ValueError("early --next unexpectedly succeeded")
            # The API must also be able to translate the entire next epoch.
            # The era-history safe zone can open later than the nonce freeze.
            safe = ceil(3 * genesis["securityParam"] / Fraction(str(genesis["activeSlotsCoeff"])))
            wait_epoch(root, proc, epoch - 1, rule["firstSlot"] - safe + 5)
        with node(root, False) as proc:
            print("forecast point", point(wait_epoch(root, proc, epoch - 1)), flush=True)
            prediction = forecast(root, epoch, genesis, rule)
            prediction["earlyQuery"] = {"immutableTip": early, "exitCode": early_code,
                                        "reason": early_reason}
        with node(root, True) as proc:
            wait_epoch(root, proc, epoch, rule["firstSlot"] + 50)
        with node(root, False) as proc:
            wait_epoch(root, proc, epoch)
            pins, refs = observe(root, out, epoch, genesis, boot, prediction)
        attempts.append({"epoch": epoch, "large": len(refs["large"]), "small": len(refs["small"])})
        if refs["large"] and not refs["small"]:
            break
    else:
        raise RuntimeError(f"bounded historical search found no pair: {attempts}")
    metrics = prove_cases(root, out, pins, refs)
    write_json(out / "pins.json", pins)
    cpu = next((line.split(":", 1)[1].strip() for line in Path("/proc/cpuinfo").read_text().splitlines()
                if line.startswith("model name")), platform.machine())
    write_json(out / "measurements.json", {"cpu": cpu, "arch": platform.machine(),
               "go": subprocess.check_output(["go", "version"], text=True).strip(),
               "search": attempts, "cases": metrics})
    print("Native header, both CLI schedules, stake snapshots and timing agree.", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("out", nargs="?", help="new public output directory (default build/runs/RUN)")
    args = parser.parse_args()
    target = Path(args.out).resolve() if args.out else HERE / "build/runs" / uuid.uuid4().hex
    if target.exists():
        parser.error("output already exists")
    target.parent.mkdir(parents=True, exist_ok=True)
    os.umask(0o077)
    with tempfile.TemporaryDirectory(prefix="k0ngo-native-") as scratch:
        with tempfile.TemporaryDirectory(dir=target.parent) as staging:
            data = Path(staging) / "public"
            data.mkdir()
            try:
                capture(Path(scratch), data)
            except subprocess.CalledProcessError as err:
                # A key parser may include supplied bytes in an error. Export only the command name.
                print(json.dumps({"outcome": "INDETERMINATE", "exitCode": err.returncode,
                                  "command": str(err.cmd[0]), "reason": "native command failed"}))
                raise SystemExit(3)
            except (OSError, TimeoutError, RuntimeError, KeyError, ValueError) as err:
                print(json.dumps({"outcome": "INDETERMINATE", "reason": str(err)}))
                raise SystemExit(3)
            data.rename(target)
            print(f"Public capture saved to {target}")
