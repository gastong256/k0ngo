"""Replay observed clocks and test feasibility boundaries without issuing a certificate."""

import copy
import unittest
from unittest.mock import patch

from formats import HERE, PREPROD_GENESIS, Unavailable
from network import read_json
from preprod_sample import canonical_pair, in_window, observe_anchor
from settlement import posix_sec
from timing import bounds, millis, preprod_upper_slot, utc
from timing_study import DEADLINE, HOUR, MINUTE, critical_path, depth_spans, time_budget

FIXTURE = HERE / "fixture"


class TimingStudy(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.sample = read_json(FIXTURE / "preprod-timing.json")

    def test_separate_settlement_and_entropy_clocks(self):
        # The archived release mismatch is preserved as evidence. It cannot be a new sale.
        folder = FIXTURE / "financial"
        release = read_json(folder / "release.json")
        self.assertEqual(release["deployment"]["settlementGenesis"], PREPROD_GENESIS)
        self.assertEqual(release["settlement"]["name"], "yaci")
        receipts = read_json(folder / "measurements.json")["purchases"]
        obs = read_json(folder / "small/observation.json")
        cutoff = int(receipts["small"]["cutoffMs"])
        start = millis("2026-12-11T19:29:38Z")  # reconstructed from the two confirmed ledger points
        self.assertEqual((cutoff - start) // 1000, 2307)
        for p in receipts.values():
            self.assertEqual(p["acceptedMs"], start + int(p["acceptance"]["slot"]) * 1000)
            self.assertLess(p["acceptedMs"], start + int(p["acceptance"]["invalidAfter"]) * 1000)
            self.assertLessEqual(start + int(p["acceptance"]["invalidAfter"]) * 1000, cutoff)
        anchor = obs["preprodAnchor"]
        self.assertEqual(preprod_upper_slot(cutoff), 141336485)
        self.assertLessEqual(anchor["parent"]["slot"], preprod_upper_slot(cutoff))
        self.assertGreater(anchor["block"]["slot"], preprod_upper_slot(cutoff))
        self.assertEqual(obs["coveredHistory"]["anchorHash"], anchor["block"]["hash"])
        self.assertEqual(posix_sec(anchor["block"]["slot"]) * 1000 - cutoff, 3000)

    def test_measured_forward_probe_and_epoch_transitions(self):
        snap = read_json(FIXTURE / "anchor-timing.json")
        start = snap["systemStartMs"]
        genesis = {**read_json(FIXTURE / "shelley-genesis.json"), "systemStart": utc(start)}
        rule = bounds(genesis, snap["epoch"])
        self.assertEqual(snap["timing"], rule)
        trace, h = snap["probe"], snap["coveredHistory"]
        self.assertLess(trace["selectedMs"], rule["cutoffPosixMs"])
        self.assertEqual(trace["cutoffSlot"], rule["latestPreprodInvalidHereafter"])
        self.assertEqual(h["anchorHash"], trace["block"]["hash"])
        self.assertLessEqual(trace["parent"]["slot"], trace["cutoffSlot"])
        self.assertLess(trace["cutoffSlot"], trace["block"]["slot"])
        self.assertLessEqual(posix_sec(trace["block"]["slot"]) * 1000, trace["reads"][-1]["endMs"])
        self.assertLessEqual(trace["reads"][-1]["endMs"], trace["checkedMs"])
        self.assertLessEqual(trace["checkedMs"], snap["submissionStartedMs"])
        self.assertLessEqual(snap["submissionStartedMs"], snap["submissionReturnedMs"])
        inc, desc = h["inclusion"]["slot"], h["descendant"]["slot"]
        self.assertLessEqual(rule["firstSlot"] - 1200, inc)
        self.assertLess(inc, desc)
        self.assertLess(desc, rule["firstSlot"] - 600)
        self.assertGreaterEqual(start + inc * 100, posix_sec(trace["block"]["slot"]) * 1000)
        for parent, child in (("inclusion", "descendant"), ("lastE2", "firstE1"), ("lastE1", "firstE")):
            self.assertEqual(h[parent]["hash"], h[child]["parent"])
            self.assertEqual(h[parent]["height"] + 1, h[child]["height"])

    def test_missed_reveal_reorg_and_wrong_first_block(self):
        trace = self.sample["probe"]
        # At the deadline there is no further provider read and no anchor.
        with patch("preprod_sample.now_ms", return_value=100), patch("preprod_sample.blocks") as api:
            self.assertFalse(in_window(observe_anchor(0, 9, 100), 100))
            api.assert_not_called()
        self.assertFalse(in_window(trace, trace["checkedMs"]))
        self.assertTrue(in_window(trace, trace["checkedMs"] + 1))
        first, parent, cutoff = trace["block"], trace["parent"], trace["cutoffSlot"]
        for pair in ([], [parent, {**first, "hash": "11" * 32}], [{**parent, "slot": cutoff + 1}, first],
                     [{**parent, "hash": "22" * 32}, first]):
            with self.subTest(pair=pair), patch("preprod_sample.blocks", return_value=pair):
                with self.assertRaises(Unavailable):
                    canonical_pair(first, cutoff)

    def test_depth_is_counted_on_the_public_chain_in_both_profiles(self):
        short, long = depth_spans(self.sample)
        self.assertEqual(short, [205000, 287000, 103000, 176000])
        self.assertEqual(long, [49384000, 50256000, 46215000, 48335000])
        for i in (1, 2):  # Five successors for the local observation, or 2,159 for the public one.
            bad = copy.deepcopy(self.sample)
            bad["depthSample"][i]["height"] -= 1
            with self.assertRaises(Unavailable):
                depth_spans(bad)
        bad = copy.deepcopy(self.sample)
        bad["genesis"]["securityparam"] = "6"
        with self.assertRaises(Unavailable):
            depth_spans(bad)

    def test_latest_start_and_infeasible_wait(self):
        with self.assertRaises(Unavailable):
            critical_path(self.sample, self.sample["asOfMs"] - 1)
        last = millis("2026-12-12T03:27:00Z")
        path = critical_path(self.sample, last)
        self.assertEqual(path["readinessMarginMs"], 0)
        self.assertTrue(path["fitsPlanningAllowances"])
        self.assertFalse(critical_path(self.sample, last + 1)["fitsPlanningAllowances"])
        dates = path["latestBudgeted"]
        self.assertEqual(millis(dates["expiryConfirmedBy"]) + 3 * HOUR, DEADLINE)
        self.assertEqual(millis(dates["firstExpiry"]) - millis(dates["epochEnd"]), 24 * HOUR)
        self.assertLess(millis(dates["purchaseTargetBy"]), millis(dates["exclusiveCutoff"]))
        self.assertLess(millis(dates["claimConfirmedBy"]), millis(dates["firstExpiry"]))
        self.assertLess(time_budget(72000, 192000, 25 * HOUR, 15 * MINUTE, 15 * MINUTE,
                                    HOUR, 24 * HOUR)["claimHeadroomMs"], 0)
        self.assertLess(time_budget(72000, 192000, MINUTE, 20 * MINUTE, MINUTE,
                                    6 * MINUTE, 15 * MINUTE)["claimHeadroomMs"], 0)


if __name__ == "__main__":
    unittest.main()
