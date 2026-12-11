"""Time one future preprod anchor on a disposable native chain. No policy is issued."""

import json
from pathlib import Path
import signal
import subprocess
import sys
import tempfile

from capture import header_at, point
from covered import history, load_indices, read_block
from formats import HERE, Unavailable, digest, require
from live_pipeline import submit_metadata
from network import genesis_hashes, node, read_json, setup, wait_epoch
from preprod_sample import canonical_pair, identity, in_window, now_ms, observe_anchor
from settlement import posix_sec
from timing import bounds, millis, utc


def probe(root):
    identity()
    setup(root)
    epoch = 3
    genesis = read_json(root / "shelley-genesis.json")
    rule = bounds(genesis, epoch)
    start = millis(genesis["systemStart"])
    length = genesis["epochLength"]
    first = rule["firstSlot"]
    cutoff = rule["latestPreprodInvalidHereafter"]
    end_e2 = start + (first - length) * 100
    with node(root, True) as producer:
        boot = point(wait_epoch(root, producer, 0))
        header_at(root, boot)
        reset = digest(bytes.fromhex(genesis_hashes(root)["shelley"] + boot["hash"]))
        selected = now_ms()
        require(selected < rule["cutoffPosixMs"], "precommit missed the cutoff")
        print(f"{utc(selected)} selected one reset {reset}, epoch {epoch}, checkpoint {boot['hash']}, "
              f"first preprod slot >= {cutoff + 1}", file=sys.stderr, flush=True)
        wait_epoch(root, producer, epoch - 2)
        # Reserve twelve seconds for build/submission and two native headers.
        observed = observe_anchor(selected, cutoff, end_e2 - 12_000)
        print("Preprod observation", json.dumps(observed), file=sys.stderr, flush=True)
        require(in_window(observed, end_e2 - 12_000) and now_ms() < end_e2 - 12_000,
                "insufficient native submission margin")
        anchor = observed["block"]
        submitting = now_ms()
        txid = submit_metadata(root, anchor["hash"])
        submitted = now_ms()
        wait_epoch(root, producer, epoch, first + 30)
    with node(root, False) as reader:
        tip = point(wait_epoch(root, reader, epoch))
        index = load_indices(root, set(), first - 2 * length, first - length)
        matches = [s for s in sorted(index) if read_block(index, s)["anchors"].get(txid) == anchor["hash"]]
        require(len(matches) == 1, "missing unique E-2 metadata inclusion")
        slot, = matches
        chain = history(root, {"bootSlot": boot["slot"], "inclusionSlot": slot, "inclusionTx": txid},
                        {"deployment": {"checkpointSlot": boot["slot"], "checkpointHash": boot["hash"]},
                         "epoch": epoch}, tip)
    require(chain["anchorHash"] == anchor["hash"] and posix_sec(anchor["slot"]) * 1000 <= start + slot * 100,
            "native inclusion disagrees with the preprod block or clock")
    require(canonical_pair(anchor, cutoff) == observed["parent"], "preprod selection changed")
    return {"coveredChain": "k0ngo-native-conway", "entropyChain": "preprod", "epoch": epoch,
            "systemStartMs": start, "coveredReset": reset, "timing": rule, "probe": observed,
            "submissionStartedMs": submitting, "submissionReturnedMs": submitted, "coveredHistory": chain}


if __name__ == "__main__":
    def stop(*_):
        raise Unavailable("native probe stopped or timed out")

    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGALRM, stop)
    signal.alarm(300)
    try:
        with tempfile.TemporaryDirectory(prefix="anchor-", dir=HERE / "build") as tmp:
            print(json.dumps(probe(Path(tmp)), indent=2))
    except Unavailable as err:
        print("INDETERMINATE:", err, file=sys.stderr)
        sys.exit(3)
    except (OSError, ValueError, TypeError, KeyError, subprocess.SubprocessError) as err:
        print(f"INDETERMINATE: native timing probe unavailable ({type(err).__name__})", file=sys.stderr)
        sys.exit(3)
