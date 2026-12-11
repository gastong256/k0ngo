"""Estimate operational deadlines for new profiles. All times in calculations are UTC milliseconds."""

import argparse
import json
from pathlib import Path

from formats import HERE, require
from network import read_json
from settlement import CHECKPOINT, K, SHELLEY_SLOT, posix_sec
from timing import bounds, millis, preprod_upper_slot, utc

SECOND = 1000
MINUTE = 60 * SECOND
HOUR = 60 * MINUTE
DEADLINE = millis("2026-12-13T18:00:00Z")


def ceil_to(value, unit):
    return -(-value // unit) * unit


def depth_spans(sample):
    # Both profiles observe the same public chain, with its real security parameter.
    require(sample["genesis"] == {"networkmagic": "1", "systemstart": 1654041600, "slotlength": "1",
                                  "activeslotcoeff": "0.05", "securityparam": str(K)}
            and sample["checkpoint"]["hash"] == CHECKPOINT and sample["checkpoint"]["slot"] == SHELLEY_SLOT,
            "unsupported preprod observation")
    points = sample["depthSample"]
    require(len(points) == 9, "need four complete observed depth intervals")
    local, public = [], []
    for a, b, c in zip(points[::2], points[1::2], points[2::2]):
        require(b["height"] - a["height"] == 6 and c["height"] - a["height"] == K
                and a["slot"] < b["slot"] < c["slot"], "incomplete depth observation")
        local.append((b["slot"] - a["slot"]) * SECOND)
        public.append((c["slot"] - a["slot"]) * SECOND)
    return local, public


def time_budget(last_anchor, epoch_end, depth, scan, certify, confirm, window):
    # Offsets from the purchase cutoff. Confirmation depth accrues during collection.
    # Freeze the immutable point inside E even when depth will take many more hours.
    ready = max(epoch_end + scan, last_anchor + depth)
    claim = ready + certify + confirm
    close = epoch_end + window
    return {"depthAllowanceMs": depth, "claimOpenMs": epoch_end, "certificateByMs": ready + certify,
            "claimConfirmedByMs": claim, "claimCloseMs": close, "claimHeadroomMs": close - claim,
            "expiryConfirmedByMs": close + confirm}


def critical_path(sample, as_of):
    require(as_of >= sample["asOfMs"], "timing observations postdate the planning instant")
    genesis = read_json(HERE / "fixture/shelley-genesis.json")
    # E=32 allows time for an actual preprod deployment and two funded sales on its native incarnation.
    rule = bounds(genesis, 32)
    slot_ms = 100  # Verified controlled genesis, not the preprod or Yaci slot duration.
    require(genesis["slotLength"] == 0.1 and genesis["epochLength"] == 600, "unsupported covered clock")
    end = (rule["firstSlot"] + genesis["epochLength"] - rule["cutoffSlot"]) * slot_ms
    end_e2 = (rule["firstSlot"] - genesis["epochLength"] - rule["cutoffSlot"]) * slot_ms
    to_cutoff = rule["cutoffSlot"] * slot_ms
    short, long = depth_spans(sample)
    # Operational allowances, separate from the required observed height differences.
    local = time_budget(end_e2, end, ceil_to(max(short), MINUTE) + 2 * MINUTE,
                        90 * SECOND, MINUTE, 6 * MINUTE, 15 * MINUTE)
    public = time_budget(end_e2, end, ceil_to(max(long), HOUR) + 4 * HOUR,
                         15 * MINUTE, 15 * MINUTE, HOUR, 24 * HOUR)
    prep = 10 * HOUR
    handoff = 3 * HOUR
    last_start = DEADLINE - handoff - public["expiryConfirmedByMs"] - to_cutoff
    earliest_start = ceil_to(as_of + prep, MINUTE)

    def schedule(start):
        cutoff = start + to_cutoff
        return {k: utc(v) for k, v in {
            "nativeGenesis": start, "purchaseTargetFrom": start + 15 * MINUTE,
            "purchaseTargetBy": cutoff - 5 * MINUTE, "exclusiveCutoff": cutoff,
            "firstAdmissibleEntropySlotTime": posix_sec(preprod_upper_slot(cutoff) + 1) * SECOND,
            "endOfE2": cutoff + end_e2, "candidateFreeze": start + rule["freezeSlot"] * slot_ms,
            "epochStart": start + rule["firstSlot"] * slot_ms, "epochEnd": cutoff + end,
            "depthBudgetEnds": cutoff + end_e2 + public["depthAllowanceMs"],
            "certificateBy": cutoff + public["certificateByMs"],
            "claimConfirmedBy": cutoff + public["claimConfirmedByMs"],
            "firstExpiry": cutoff + public["claimCloseMs"],
            "expiryConfirmedBy": cutoff + public["expiryConfirmedByMs"],
        }.items()}

    return {"asOf": utc(as_of), "submissionDeadline": utc(DEADLINE),
            "observedSixSuccessorSeconds": [s // SECOND for s in short],
            "observed2160SuccessorSeconds": [s // SECOND for s in long],
            "localOffsetsFromCutoff": local, "preprodOffsetsFromCutoff": public,
            "earliestBudgeted": schedule(earliest_start), "latestBudgeted": schedule(last_start),
            "latestPreparationStart": utc(last_start - prep), "readinessMarginMs": last_start - earliest_start,
            "fitsPlanningAllowances": earliest_start <= last_start
                                     and public["claimHeadroomMs"] > 0 and local["claimHeadroomMs"] > 0}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--sample", type=Path, default=HERE / "fixture/preprod-timing.json")
    parser.add_argument("--as-of", help="UTC timestamp for planning (default: sample time)")
    args = parser.parse_args()
    sample = read_json(args.sample)
    print(json.dumps(critical_path(sample, millis(args.as_of) if args.as_of else sample["asOfMs"]), indent=2))
