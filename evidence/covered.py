"""Read one authority-controlled native Conway node and its validated immutable DB."""

import hashlib
import os
import struct
from fractions import Fraction

from formats import command, digest, hex_bytes, native, parse, read_file, require, uint
from network import MAGIC, NODE_REV, GENESES
from timing import millis, utc

ENTRY = struct.Struct(">QHHI32sQ")  # node 11.0.1 ImmutableDB Secondary.Entry


def native_cli(root, *args, limit=4 * 1024 * 1024):
    code, data = command(["cardano-cli", *args], cwd=root, limit=limit)
    require(code == 0, "covered node query unavailable")
    return data


def load_indices(root, slots, first, end):
    # Historical membership comes from a private, node-validated immutable DB.
    # Retain the boot point and the checkpoint-to-acquisition range.
    directory = root / "db/immutable"
    with os.scandir(directory) as items:
        names = []
        for i, entry in enumerate(items):
            require(i < 32768, "immutable directory exceeds supported size")
            if entry.name.endswith(".secondary"):
                names.append(directory / entry.name)
    index = {}
    read = 0
    for name in sorted(names):
        data = read_file(name, 256 * 1024)
        read += len(data)
        require(read <= 32 * 1024 * 1024 and len(data) % ENTRY.size == 0, "unsupported native index")
        rows = list(ENTRY.iter_unpack(data))
        for i, (offset, delta, size, _, h, slot) in enumerate(rows):
            if first <= slot < end or slot in slots:
                require(len(index) < 8193 and slot not in index, "excessive or duplicate immutable points")
                stop = rows[i + 1][0] if i + 1 < len(rows) else None
                index[slot] = (name.with_suffix(".chunk"), offset, stop, delta, size, h.hex())
    return index


def block_wire(index, slot):
    require(slot in index, "immutable point missing from covered chain")
    path, offset, stop, delta, size, expected = index[slot]
    with path.open("rb") as f:
        stop = os.fstat(f.fileno()).st_size if stop is None else stop
        require(
            0 < stop - offset <= 128 * 1024 and delta + size <= stop - offset,
            "unsupported native block size",
        )
        f.seek(offset)
        data = f.read(stop - offset)
    require(
        hashlib.blake2b(data[delta : delta + size], digest_size=32).hexdigest() == expected,
        "immutable header hash mismatch",
    )
    return data


def read_block(index, slot):
    data = block_wire(index, slot)
    expected = index[slot][-1]
    header = native("native-block", data=data)
    require(header["hash"] == expected and header["slot"] == slot, "inconsistent immutable index")
    return header


def check_lineage(index, checkpoint, point):
    sequence = bytearray()
    for slot in sorted(s for s in index if checkpoint["slot"] <= s <= point["slot"]):
        path, offset, _, delta, size, expected = index[slot]
        require(
            0 < size <= 4096 and len(sequence) + 2 + size <= 16 * 1024 * 1024,
            "native lineage exceeds limit",
        )
        with path.open("rb") as f:
            f.seek(offset + delta)
            header = f.read(size)
        require(
            len(header) == size and hashlib.blake2b(header, digest_size=32).hexdigest() == expected,
            "lineage header differs from immutable index",
        )
        sequence.extend(struct.pack(">H", size))
        sequence.extend(header)
    verified = native("native-lineage", data=sequence)
    require(
        verified["first"] == checkpoint["hash"]
        and verified["last"] == point["hash"]
        and verified["count"] == point["height"] - checkpoint["height"] + 1,
        "covered lineage endpoints differ",
    )


def history(root, src, policy, point):
    d = policy["deployment"]
    first = int(policy["epoch"]) * 600
    boot, checkpoint, at = uint(src["bootSlot"]), int(d["checkpointSlot"]), point["slot"]
    inclusion = uint(src["inclusionSlot"])
    txid = src["inclusionTx"]
    hex_bytes(txid, 32)
    require(
        first - 1200 <= inclusion < first - 600
        and first <= at < first + 600
        and boot <= checkpoint < inclusion,
        "covered points outside required intervals",
    )
    index = load_indices(root, {boot}, checkpoint, at + 1)

    def get(slot):
        return read_block(index, slot)

    boot_point, cp, observed, included = (get(s) for s in (boot, checkpoint, at, inclusion))
    require(
        cp["hash"] == d["checkpointHash"]
        and observed["hash"] == point["hash"]
        and observed["height"] == point["block"],
        "covered checkpoint or acquisition point changed",
    )
    check_lineage(index, cp, observed)
    require(txid in included["anchors"], "native inclusion lacks the required metadata bytes")
    epochs = [sorted(s for s in index if first + i * 600 <= s < first + (i + 1) * 600) for i in (-2, -1, 0)]
    require(all(epochs) and inclusion < epochs[0][-1], "missing E-2 descendant or epoch transition")
    descendant = get(next(s for s in epochs[0] if s > inclusion))
    last2, first1, last1, first0 = (
        get(s) for s in (epochs[0][-1], epochs[1][0], epochs[1][-1], epochs[2][0])
    )
    for parent, child in ((included, descendant), (last2, first1), (last1, first0)):
        require(
            child["height"] == parent["height"] + 1 and child["parent"] == parent["hash"],
            "covered history is discontinuous",
        )

    # All selected points are on this same trusted immutable chain. The last
    # E-2 header's predecessor is the inclusion or a later descendant of it.
    def point_only(p):
        return {k: p[k] for k in ("slot", "height", "hash", "parent")}

    return {
        "boot": point_only(boot_point),
        "checkpoint": point_only(cp),
        "inclusionTx": txid,
        "anchorHash": included["anchors"][txid],
        "inclusion": point_only(included),
        "descendant": point_only(descendant),
        "lastE2": point_only(last2),
        "firstE1": point_only(first1),
        "lastE1": point_only(last1),
        "firstE": point_only(first0),
        "point": point_only(observed),
    }


def effective_stake(registered, active, total, amount):
    require(
        0 < uint(amount) <= uint(total)
        and amount == registered["stake"] == active["individualTotalPoolStake"]
        and Fraction(**registered["stakeRatio"])
        == Fraction(amount, total)
        == Fraction(**active["individualPoolStake"])
        and registered["vrf"] == active["individualPoolStakeVrf"],
        "Set registration or stake differs",
    )


def snapshot(root, src, policy):
    for program, version in (("cardano-node", "11.0.1"), ("cardano-cli", "11.0.0.0")):
        code, info = command([program, "--version"], limit=2048)
        require(
            code == 0 and info.startswith(f"{program} {version} -".encode()) and NODE_REV.encode() in info,
            "native tool release differs",
        )
    conf = parse(read_file(root / "config.json", 64 * 1024))
    genesis = {}
    for era in GENESES:
        filename = f"{era}-genesis.json"
        require(conf[era.title() + "GenesisFile"] == filename, "unexpected genesis file")
        wire = read_file(root / filename, 2 * 1024 * 1024)
        if era == "shelley":
            shelley = parse(wire, exact_fractions=True)
        h = (
            native_cli(root, "byron", "genesis", "print-genesis-hash", "--genesis-json", filename)
            .decode()
            .strip()
            if era == "byron"
            else hashlib.blake2b(wire, digest_size=32).hexdigest()
        )
        require(conf[era.title() + "GenesisHash"] == h, "genesis differs from validated node configuration")
        genesis[era] = h
    start = millis(shelley["systemStart"])
    require(
        conf["ConsensusMode"] == "PraosMode"
        and shelley["networkMagic"] == MAGIC
        and shelley["activeSlotsCoeff"] == Fraction(1, 5)
        and shelley["securityParam"] == 6
        and shelley["epochLength"] == 600
        and shelley["slotLength"] == Fraction(1, 10)
        and all(
            conf["Test" + era + "HardForkAtEpoch"] == 0
            for era in ("Shelley", "Allegra", "Mary", "Alonzo", "Babbage", "Conway")
        )
        and start == int(policy["deployment"]["systemStartMs"]),
        "unsupported covered clock or profile",
    )

    def query(name, *args):
        return parse(
            native_cli(
                root,
                "conway",
                "query",
                name,
                "--socket-path",
                "node.sock",
                "--testnet-magic",
                str(MAGIC),
                "--immutable-tip",
                *args,
            )
        )

    def tip():
        row = query("tip")
        return {
            k: row[k] for k in ("hash", "block", "slot", "era", "epoch", "slotInEpoch", "slotsToEpochEnd")
        }

    p = tip()
    epoch, pid = int(policy["epoch"]), policy["pool"]
    first, end = 600 * epoch, 600 * (epoch + 1)
    require(
        p["era"] == "Conway"
        and p["epoch"] == epoch
        and p["slot"] - p["slotInEpoch"] == first
        and p["slot"] + p["slotsToEpochEnd"] == end,
        "immutable tip outside selected epoch",
    )
    protocol, ledger = query("protocol-state"), query("ledger-state")
    stake, eras = query("stake-snapshot", "--all-stake-pools"), query("era-history")
    version = ledger["stateBefore"]["esLState"]["utxoState"]["ppups"]["currentPParams"]["protocolVersion"]
    require(
        version == {"major": 10, "minor": 0}
        and ledger["lastEpoch"] == epoch
        and protocol["lastSlot"] == p["slot"],
        "mixed acquisition point or unsupported protocol",
    )
    registered = ledger["stateBefore"]["esSnapshots"]["pstakeSet"]["stakePoolsSnapShot"][pid]
    active = ledger["stakeDistrib"]["unPoolDistr"][pid]
    total, amount = stake["total"]["stakeSet"], stake["pools"][pid]["stakeSet"]
    require(total == ledger["stakeDistrib"]["pdTotalActiveStake"], "active stake denominator differs")
    effective_stake(registered, active, total, amount)
    vk = parse(read_file(src["vrfVkey"], 2048))
    pub = hex_bytes(vk["cborHex"], 34)
    require(
        vk["type"] == "VrfVerificationKey_PraosVRF" and pub[:2] == b"\x58\x20",
        "invalid public VRF envelope",
    )
    key_hash = hashlib.blake2b(pub[2:], digest_size=32).hexdigest()
    require(
        key_hash == registered["vrf"] == active["individualPoolStakeVrf"],
        "effective VRF registration differs",
    )
    hex_bytes(protocol["epochNonce"], 32)
    # CLI 11 accepts whole UTC seconds. Check points spanning the purchase,
    # freeze and both ends of E; the tip supplies the exact subsecond bounds.
    for s in (first - 1320, first - 120, first, end - 1):
        aligned = (start + s * 100) // 1000 * 1000
        require(
            query("slot-number", utc(aligned)) == (aligned - start) // 100,
            "covered clock disagrees with node",
        )
    require(tip() == p, "immutable acquisition point moved")
    chain = history(root, src, policy, p)
    reset = digest(bytes.fromhex(genesis["shelley"] + chain["boot"]["hash"]))
    require(reset == policy["deployment"]["coveredReset"], "covered reset differs")
    ctx = {
        "profile": "k0ngo-native-conway-v1",
        "genesis": genesis,
        "resetId": reset,
        "networkMagic": MAGIC,
        "systemStartMs": start,
        "slotLengthMs": 100,
        "securityParam": 6,
        "activeSlotsCoeff": [1, 5],
        "era": "Conway",
        "protocolMajor": 10,
        "protocolMinor": 0,
        "pointHash": p["hash"],
        "pointSlot": p["slot"],
        "pointBlock": p["block"],
        "epoch": epoch,
        "epochLength": 600,
        "firstSlot": first,
        "endExclusive": end,
        "snapshot": "Set",
        "epochNonce": protocol["epochNonce"],
        "poolId": pid,
        "totalActiveStake": total,
        "poolStake": amount,
        "vrfPublicKey": pub[2:].hex(),
        "registeredVrfHash": key_hash,
    }
    obs = {
        "version": 1,
        "coveredChain": "k0ngo-native-conway",
        "settlement": "preprod",
        "node": "11.0.1",
        "cli": "11.0.0.0",
        "nodeRelease": NODE_REV,
        "gouroboros": "v0.225.4",
        "genesis": genesis,
        "eraHistory": eras,
        "immutableTip": p,
        "epochNonce": protocol["epochNonce"],
        "registered": registered,
        "activePool": active,
        "stakeSet": amount,
        "totalActiveStake": total,
        "coveredHistory": chain,
    }
    return ctx, obs
