"""Check a selected pool at the current immutable point of the operator's covered node."""
import argparse
import hashlib
from pathlib import Path

from covered import check_lineage, load_indices, read_block
from formats import digest, encoded, hex_bytes, require
from network import MAGIC, query, read_json
from timing import millis


def registration(root, boot, reset, checkpoint, checkpoint_hash, system_start, pool):
    shelley = (root / "shelley-genesis.json").read_bytes()
    genesis = read_json(root / "shelley-genesis.json")
    genesis_hash = hashlib.blake2b(shelley, digest_size=32).hexdigest()
    require(genesis["networkMagic"] == MAGIC and genesis["epochLength"] == 600 and genesis["slotLength"] == 0.1
            and genesis["securityParam"] == 6 and genesis["activeSlotsCoeff"] == 0.2
            and genesis["protocolParams"]["protocolVersion"] == {"major": 10, "minor": 0}
            and millis(genesis["systemStart"]) == system_start
            and read_json(root / "config.json")["ShelleyGenesisHash"] == genesis_hash, "wrong covered genesis")
    for _ in range(6):
        tip = query(root, "tip")
        pools = query(root, "stake-pools", "--output-json")
        if query(root, "tip")["hash"] == tip["hash"]:
            break
    else:
        raise ValueError("covered point moved during the registration query")
    require(tip["era"] == "Conway" and 0 <= boot <= checkpoint <= tip["slot"], "unsupported covered point")
    idx = load_indices(root, {boot}, checkpoint, tip["slot"] + 1)
    cp, observed = read_block(idx, checkpoint), read_block(idx, tip["slot"])
    require(digest(hex_bytes(genesis_hash, 32) + hex_bytes(idx[boot][-1], 32)) == reset
            and cp["hash"] == checkpoint_hash and observed["hash"] == tip["hash"], "wrong reset or checkpoint")
    check_lineage(idx, cp, observed)
    require(pool in pools, "pool absent at the covered point")
    return {"registered": pool, "coveredReset": reset, "pointSlot": str(tip["slot"]), "pointHash": tip["hash"]}


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("node", type=Path)
    p.add_argument("boot", type=int)
    p.add_argument("reset")
    p.add_argument("checkpoint", type=int)
    p.add_argument("checkpoint_hash")
    p.add_argument("system_start", type=int)
    p.add_argument("pool", help="bech32 pool identifier")
    args = p.parse_args()
    try:
        result = registration(args.node, args.boot, args.reset, args.checkpoint, args.checkpoint_hash, args.system_start, args.pool)
    except Exception:
        raise SystemExit("Covered pool registration unavailable on the selected lineage") from None
    print(encoded(result).decode(), end="")
