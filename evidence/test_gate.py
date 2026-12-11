"""Exercise the public entry points using independently captured native bytes."""

import hashlib
import json
from pathlib import Path
import subprocess
import tempfile
import unittest

from capture import BINARY, bounds, read_json, sha
from timing import millis, preprod_upper_slot, utc

FIXTURE = Path(__file__).resolve().parent / "fixture"
HEADER = 40
RECORD = 88


class NativeGate(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.pins = read_json(FIXTURE / "pins.json")
        cls.observation = read_json(FIXTURE / "observation.json")

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.tmp = Path(tmp.name)
        self.ctx = FIXTURE / "small.json"
        self.bundle = FIXTURE / "small.slots"

    def command(self, *args, code=0):
        out = subprocess.run([BINARY, *args], capture_output=True, check=False)
        self.assertEqual(out.returncode, code, out.stdout)
        return json.loads(out.stdout) if out.stdout else None

    def invalid(self, data, context=None, pin=None):
        path = self.tmp / "claim.slots"
        path.write_bytes(data)
        result = self.command("verify", context or self.ctx, pin or self.pins["small"], path, code=2)
        self.assertEqual(result["outcome"], "INVALID")

    def test_native_schedule_and_header(self):
        for name, outcome in (("small", "VALID_K_ZERO"), ("large", "VALID_K_POSITIVE")):
            ctx, slots = [FIXTURE / f"{name}.{ext}" for ext in ("json", "slots")]
            claim = self.command("verify", ctx, self.pins[name], slots)
            self.assertEqual(claim["outcome"], outcome)
            self.assertEqual(claim["slotsChecked"], read_json(ctx)["epochLength"])
            self.assertEqual(claim["eligibleSlots"], self.observation["referenceSlots"][name])
            self.assertEqual(claim["eligibleSlots"], self.observation["forecast"]["referenceSlots"][name])
        header = FIXTURE / "native-header.cbor"
        self.command("match-header", FIXTURE/"large.json", self.pins["large"], FIXTURE/"large.slots", header)
        self.assertIn(self.observation["immutableTip"]["slot"], claim["eligibleSlots"])

    def test_context_provenance(self):
        obs = self.observation
        shelley = FIXTURE / "shelley-genesis.json"
        self.assertEqual(hashlib.blake2b(shelley.read_bytes(), digest_size=32).hexdigest(), obs["genesis"]["shelley"])
        h = bytes.fromhex(obs["genesis"]["shelley"]) + bytes.fromhex(obs["bootImmutableTip"]["hash"])
        self.assertEqual(hashlib.sha256(h).hexdigest(), obs["resetId"])
        self.assertEqual(obs["forecast"]["mark"], obs["set"])
        future = obs["forecast"]["protocolState"]
        nonce = bytes.fromhex(future["candidateNonce"]) + bytes.fromhex(future["lastEpochBlockNonce"])
        for name in ("small", "large"):
            f = FIXTURE / f"{name}.json"
            ctx = read_json(f)
            self.assertEqual(sha(f), self.pins[name])
            self.assertEqual(sha(FIXTURE / "observation.json"), ctx["observationSha256"])
            self.assertEqual(ctx["resetId"], obs["resetId"])
            self.assertEqual(ctx["genesis"], obs["genesis"])
            self.assertEqual(ctx["epochNonce"], hashlib.blake2b(nonce, digest_size=32).hexdigest())
            self.assertEqual(ctx["epochNonce"], obs["protocolState"]["epochNonce"])
            self.assertEqual(ctx["pointSlot"], obs["protocolState"]["lastSlot"])
            self.assertEqual(ctx["pointHash"], obs["immutableTip"]["hash"])
            self.assertEqual(ctx["poolStake"], obs["set"][ctx["poolId"]]["stake"])
            self.assertEqual(ctx["registeredVrfHash"], obs["set"][ctx["poolId"]]["vrf"])
            self.assertEqual(ctx["totalActiveStake"], obs["activeDistribution"]["pdTotalActiveStake"])

    def test_slot_coverage_and_bytes(self):
        b = self.bundle.read_bytes()
        header, r1, r2, rest = b[:HEADER], b[HEADER:HEADER+RECORD], b[HEADER+RECORD:HEADER+2*RECORD], b[HEADER+2*RECORD:]
        for name, bad in {
            "empty": b"", "missing first": header+r2+rest, "missing last": b[:-RECORD],
            "duplicate": header+r1+r1+rest, "reordered": header+r2+r1+rest,
            "altered slot": header+bytes(8)+r1[8:]+r2+rest, "malformed proof": header+r1[:8]+bytes(80)+r2+rest,
            "altered proof byte": b[:HEADER+17]+bytes([b[HEADER+17]^1])+b[HEADER+18:],
            "truncated proof": b[:-1], "extra record": b+r1, "trailing byte": b+b"\x00",
        }.items():
            with self.subTest(name):
                self.invalid(bad)

    def test_untrusted_event_cannot_repin_itself(self):
        good = read_json(self.ctx)
        for field, value in {
            "epoch": good["epoch"]+1, "genesis": {**good["genesis"], "shelley":"ff"*32},
            "networkMagic": 1, "resetId":"aa"*32, "epochNonce":"aa"*32,
            "vrfPublicKey":"ee"*32, "snapshot":"Mark", "poolId":"bb"*28,
            "poolStake": good["poolStake"]+100,
        }.items():
            with self.subTest(field):
                data = json.dumps({**good, field: value}).encode()
                supplied = self.tmp / "claim.json"
                supplied.write_bytes(data)
                forged = self.bundle.read_bytes()[:8] + hashlib.sha256(data).digest() + self.bundle.read_bytes()[HEADER:]
                self.invalid(forged, supplied)  # verifier uses the operator's original pin

    def test_pinned_context_semantics_and_proof_binding(self):
        other = read_json(FIXTURE/"large.json")
        cases = {
            "zero stake":{"poolStake":0}, "empty total":{"totalActiveStake":0},
            "stake too large":{"poolStake":2**64-1}, "empty interval":{"epochLength":0},
            "bad snapshot":{"snapshot":"Go"}, "degenerate f":{"activeSlotsCoeff":[1,1]},
            "wrong nonce":{"epochNonce":"ab"*32}, "bad nonce":{"epochNonce":"z0"},
            "wrong historical key":{"vrfPublicKey":other["vrfPublicKey"]},
            "different registered pair":{"vrfPublicKey":other["vrfPublicKey"], "registeredVrfHash":other["registeredVrfHash"]},
            "overflow":{"epoch":2**64-1}, "wrong era":{"era":"Babbage"}, "wrong magic":{"networkMagic":1},
        }
        for name, change in cases.items():
            with self.subTest(name):
                ctx = self.tmp / "operator.json"
                ctx.write_text(json.dumps({**read_json(self.ctx), **change}))
                pin = sha(ctx)
                b = self.bundle.read_bytes()
                self.invalid(b[:8]+bytes.fromhex(pin)+b[HEADER:], ctx, pin)

    def test_positive_proof_does_not_hide_bad_remainder(self):
        large = FIXTURE/"large.slots"
        # Preserve all early winning slots, then corrupt the last record.
        self.assertLess(self.observation["referenceSlots"]["large"][0], read_json(self.ctx)["endExclusive"]-1)
        self.invalid(large.read_bytes()[:-80]+bytes(80), FIXTURE/"large.json", self.pins["large"])

    def test_unavailable_context(self):
        for path, pin in ((self.tmp/"absent", self.pins["small"]), (self.ctx, "-")):
            res = self.command("verify", path, pin, self.bundle, code=3)
            self.assertEqual(res["outcome"], "INDETERMINATE")

    def test_unavailable_evidence_stream(self):
        for path in (self.tmp/"missing.slots", self.tmp):
            result = self.command("verify", self.ctx, self.pins["small"], path, code=3)
            self.assertEqual(result["outcome"], "INDETERMINATE")

    def test_cutoff_and_settlement_clock(self):
        genesis = read_json(FIXTURE / "shelley-genesis.json")
        obs = self.observation
        rule = bounds(genesis, obs["immutableTip"]["epoch"])
        self.assertEqual(rule, obs["timing"])
        self.assertEqual(rule["windowSlots"], 120)
        self.assertEqual(rule["freezeSlot"] - rule["cutoffSlot"], 2 * genesis["epochLength"])
        self.assertLess(obs["forecast"]["earlyQuery"]["immutableTip"]["slot"], rule["freezeSlot"])
        self.assertGreater(obs["forecast"]["earlyQuery"]["exitCode"], 0)
        self.assertLessEqual(rule["freezeSlot"], obs["forecast"]["immutableTip"]["slot"])
        self.assertLess(obs["forecast"]["immutableTip"]["slot"], rule["firstSlot"])
        self.assertEqual(preprod_upper_slot(1655769600000), 86400)
        self.assertEqual(preprod_upper_slot(1796683182000), 140999982)
        self.assertEqual(preprod_upper_slot(1796683182999), 140999982)
        self.assertEqual(millis(utc(rule["cutoffPosixMs"])), rule["cutoffPosixMs"])
        # A fractional window rounds up. It does not inherit this chain's 120.
        self.assertEqual(bounds({**genesis, "activeSlotsCoeff":0.19},3)["windowSlots"], 127)
        with self.assertRaises(ValueError):
            bounds({**genesis, "networkMagic":1}, 3)
        with self.assertRaises(ValueError):
            bounds(genesis, 0)
        with self.assertRaises(ValueError):
            bounds({**genesis, "epochLength":10}, 3)


if __name__ == "__main__":
    unittest.main()
