"""Cross-check the Python operator's Go wire boundary and the Gate R coordinates."""
import json
import unittest

from formats import HERE, Invalid, Unavailable, encoded, native
from profile_v2 import check_anchor_time, check_purchase_time, deployment_id, event_message, windows

VECTORS = HERE.parent / "protocol/v2/vectors.json"


class ProfileV2(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.vectors = json.loads(VECTORS.read_bytes())
        cls.profiles = cls.vectors["profiles"]

    def test_versioned_public_files_and_canonical_bytes(self):
        self.assertEqual(self.vectors["rejectedV1Release"],
                         json.loads((HERE / "fixture/financial/release.json").read_bytes()))
        old = self.vectors["rejectedV1Release"]["deployment"]
        with self.assertRaises(Invalid):
            deployment_id(old)
        for p in self.profiles:
            d = p["manifest"]["deployment"]
            self.assertEqual(deployment_id(d), p["manifest"]["deploymentId"])
            self.assertEqual(native("v2-deployment-cbor", data=encoded(d)), p["deploymentCbor"])
            self.assertEqual(windows(d, 5), {k: int(v) for k, v in p["windows"].items()})
            for case in p["cases"]:
                self.assertEqual(event_message(case["event"]).hex(), case["messageHex"])
                with self.assertRaises(Invalid):
                    native("event-bytes", data=encoded(case["event"]))
            for invalid in [dict(d, profile=3), dict(d, claimMs="0"), dict(d, systemStartMs=123),
                            dict(d, checkpointSlot="06")]:
                with self.assertRaises(Invalid):
                    deployment_id(invalid)

    def test_purchase_clock_and_local_observation(self):
        for p in self.profiles:
            d = p["manifest"]["deployment"]
            w = windows(d, 5)
            end, cutoff = w["settlementCutoffSlot"], w["cutoff"]
            check_purchase_time(d, 5, cutoff, end - 2, end, end - 1, cutoff - 1)
            for args in [(cutoff+1000, end-2, end, end-1), (cutoff, end-1, end+1, end-1),
                         (cutoff, end, end, end), (cutoff, end-2, end, end)]:
                with self.assertRaises(Invalid):
                    check_purchase_time(d, 5, *args, cutoff-1)
            if d["profile"] == 1:
                self.assertNotEqual(end + 1, w["entropyTargetSlot"])
                for observed in [None, cutoff, cutoff-1001]:
                    with self.assertRaises(Unavailable):
                        check_purchase_time(d, 5, cutoff, end-2, end, end-1, observed)
            else:
                self.assertEqual(end + 1, w["entropyTargetSlot"])
                check_purchase_time(d, 5, cutoff, end-2, end, end-1)

    def test_entropy_position_and_observed_depth(self):
        for p in self.profiles:
            d = p["manifest"]["deployment"]
            w = windows(d, 5)
            target = w["entropyTargetSlot"]
            depth = 6 if d["profile"] == 1 else 2160
            # Use the recorded parent and block, plus synthetic tip coordinates at the two depth boundaries.
            parent = {"slot": 141336475, "height": 5517769,
                      "hash": "3e348b1ff5dfca19d560f8457c7836ca8a4bb575df2d8b80d8a8f4a953b9ad8b"}
            block = json.loads((HERE / "fixture/financial/measurements.json").read_bytes())["inclusion"]["preprodBlock"]
            anchor = dict(block, parent=block["previous_block"])
            tip = {"height": block["height"] + depth, "slot": block["slot"] + depth * 20}
            args = (parent, anchor, tip, 1864, 1868)
            check_anchor_time(d, 5, *args)
            for change in [(0, dict(parent, slot=target)), (1, dict(anchor, slot=target-1)),
                           (0, dict(parent, hash="ff"*32)), (0, dict(parent, height=parent["height"]-1)),
                           (1, dict(anchor, slot=target+60)), (2, dict(tip, height=tip["height"]-1)),
                           (3, 1799), (4, args[3]), (4, 2400)]:
                wrong = list(args)
                wrong[change[0]] = change[1]
                with self.assertRaises(Unavailable):
                    check_anchor_time(d, 5, *wrong)


if __name__ == "__main__":
    unittest.main(verbosity=2)
