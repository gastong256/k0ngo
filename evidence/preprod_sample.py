"""Read public preprod timings for the feasibility study. Run without credentials."""

import json
import sys
import time
from urllib.request import Request, build_opener

from formats import Unavailable, parse, require
from settlement import CHECKPOINT, K, NoRedirect, Preprod, SHELLEY_SLOT, posix_sec
from timing import preprod_upper_slot, utc


API = "https://preprod.koios.rest/api/v1/"
FIELDS = "block_height,abs_slot,block_time,hash,parent_hash"


def now_ms():
    return time.time_ns() // 1_000_000


def get(route):
    req = Request(API + route, headers={"Accept": "application/json"})
    with build_opener(NoRedirect()).open(req, timeout=8) as response:
        raw = response.read(64 * 1024 + 1)
    require(len(raw) <= 64 * 1024, "oversized timing sample")
    return parse(raw)


def blocks(query):
    rows = get(f"blocks?{query}&select={FIELDS}")
    return [Preprod.point({"slot": r["abs_slot"], "time": r["block_time"], "height": r["block_height"],
                           "hash": r["hash"], "previous_block": r["parent_hash"]}) for r in rows]


def identity():
    genesis, = get("genesis?select=networkmagic,systemstart,slotlength,activeslotcoeff,securityparam")
    require(genesis == {"networkmagic": "1", "systemstart": 1654041600, "slotlength": "1",
                        "activeslotcoeff": "0.05", "securityparam": str(K)}, "preprod genesis differs")
    checkpoint, = blocks(f"abs_slot=eq.{SHELLEY_SLOT}")
    require(checkpoint["slot"] == SHELLEY_SLOT and checkpoint["hash"] == CHECKPOINT, "wrong preprod chain")
    return genesis, checkpoint


def depth_sample():
    tip, = get("tip?select=hash,block_height,abs_slot")
    require(0 <= now_ms() - posix_sec(tip["abs_slot"]) * 1000 <= 300_000, "stale preprod timing sample")

    # Four adjoining, completed K-successor spans and the first six successors in each.
    heights = [tip["block_height"] - i * K for i in range(4, -1, -1)]
    selected = sorted(heights + [h + 6 for h in heights[:-1]])
    historical = sorted(blocks("block_height=in.(" + ",".join(map(str, selected)) + ")&limit=9"),
                        key=lambda p: p["height"])
    require([p["height"] for p in historical] == selected and historical[-1]["hash"] == tip["hash"]
            and historical[-1]["slot"] == tip["abs_slot"],
            "incomplete or changing canonical height sample")

    return historical


def canonical_pair(first, cutoff):
    pair = sorted(blocks(f"block_height=in.({first['height'] - 1},{first['height']})&limit=2"),
                  key=lambda p: p["height"])
    require(len(pair) == 2, "missing canonical preprod block or parent")
    parent, canonical = pair
    require(canonical == first and parent["height"] + 1 == first["height"]
            and parent["hash"] == first["parent"] and parent["slot"] <= cutoff < first["slot"],
            "preprod anchor or its parent changed")
    return parent


def observe_anchor(selected_ms, cutoff, deadline_ms):
    probe = {"selectedMs": selected_ms, "cutoffSlot": cutoff, "pollStartedMs": now_ms(), "reads": []}
    while now_ms() < deadline_ms:
        before = now_ms()
        rows = blocks(f"abs_slot=gte.{cutoff + 1}&order=abs_slot.asc&limit=1")
        reply = now_ms()
        probe["reads"].append({"startMs": before, "endMs": reply, "found": bool(rows)})
        if rows:
            first, = rows
            require(posix_sec(first["slot"]) * 1000 <= reply, "preprod block is ahead of observation clock")
            probe.update(block=first, parent=canonical_pair(first, cutoff), checkedMs=now_ms())
            break
        time.sleep(3)
    return probe


def in_window(probe, deadline_ms):
    return "block" in probe and probe["checkedMs"] < deadline_ms


def sample():
    genesis, checkpoint = identity()
    historical = depth_sample()
    # Make one prospective, read-only selection, retaining even a missed window.
    selected_ms = now_ms()
    cutoff = preprod_upper_slot(selected_ms) + 3
    cutoff_ms = posix_sec(cutoff) * 1000
    print(f"selected at {utc(selected_ms)}: first preprod block at or after slot {cutoff + 1}",
          file=sys.stderr, flush=True)
    time.sleep(max(0, cutoff_ms + 12_000 - now_ms()) / 1000)
    probe = observe_anchor(selected_ms, cutoff, cutoff_ms + 72_000)
    return {"source": API, "genesis": genesis, "checkpoint": checkpoint, "depthSample": historical,
            "probe": probe, "asOfMs": now_ms()}


if __name__ == "__main__":
    try:
        data = sample()
    except (OSError, ValueError, TypeError, KeyError, Unavailable) as err:
        print(f"INDETERMINATE: public timing sample unavailable ({type(err).__name__})", file=sys.stderr)
        sys.exit(3)
    print(json.dumps(data, indent=2))
    probe = data["probe"]
    if not in_window(probe, posix_sec(probe["cutoffSlot"]) * 1000 + 72_000):
        print("INDETERMINATE: preprod anchor unavailable within E-2", file=sys.stderr)
        sys.exit(3)
