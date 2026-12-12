"""Evaluate the frozen v2 wire vectors and profile predicates directly in UPLC."""
import json
import unittest

from test_protocol import CompiledVectors, VECTORS, constr
from policy_context import span


class ProfileVectors(CompiledVectors):
    module = "k0ngo/v2"
    exports = [("k0ngo/v2", name) for name in ("event_message", "qualifies_zero", "new_risk", "schedule")]

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.v = json.loads((VECTORS.parents[1] / "v2/vectors.json").read_bytes())
        cls.legacy = json.loads(VECTORS.read_bytes())

    def terms(self, entry, e):
        d = entry["manifest"]["deployment"]
        return {**self.legacy["terms"], "pool": e["pool"], "epoch": e["epoch"],
                "deploymentId": entry["manifest"]["deploymentId"], "attestorKey": d["attestorKey"],
                "quoteUntilMs": entry["windows"]["cutoff"]}

    def test_golden_facts_and_all_mutations(self):
        for p in self.v["profiles"]:
            d = p["manifest"]["deployment"]
            for c in p["cases"]:
                e, sig = c["event"], c["signature"]
                self.assertEqual(self.evaluate("event_message", self.record("Event", e)),
                                 f"(con bytestring #{c['messageHex']})")
                t = self.terms(p, e)
                self.assertEqual(self.qualifies(e, sig, t, d), c["qualifiesZero"])
                if c["qualifiesZero"]:
                    self.assertTrue(self.qualifies(e, sig, {**t, "policyId": "ab" * 28, "beneficiary": t["buyer"]}, d))
                    for field, value in self.v["mutationsOfZero"].items():
                        with self.subTest(profile=d["profile"], mutation=field):
                            changed = e if field == "signature" else {**e, field: value}
                            self.assertFalse(self.qualifies(changed, value if field == "signature" else sig, t, d))
        local, public = self.v["profiles"]
        a, b = local["cases"][0], public["cases"][0]
        t, d = self.terms(public, b["event"]), public["manifest"]["deployment"]
        self.assertFalse(self.qualifies(a["event"], a["signature"], t, d))
        self.assertFalse(self.qualifies(b["event"], self.v["localSignatureOnPublicV2"], t, d))

    def test_authenticated_admission_and_clock_derivation(self):
        for p in self.v["profiles"]:
            d = p["manifest"]["deployment"]
            t = self.terms(p, p["cases"][0]["event"])
            w = {k: int(v) for k, v in p["windows"].items()}
            current = {"paused": False, "deploymentId": t["deploymentId"], "attestorKey": d["attestorKey"]}
            schedule = self.evaluate("schedule", self.record("Deployment", d), "(con data (I 5))")
            ordered = ["opens", "cutoff", "settlementCutoffSlot", "entropyTargetSlot", "claimFrom", "claimUntil"]
            expected = constr(0, constr(0, *(f"I {w[k]}" for k in ordered)))
            self.assertEqual(schedule, f"(con data ({expected}))")

            def permits(terms=t, config=current, deployment=d, lo=w["opens"], hi=w["cutoff"]):
                return self.evaluate("new_risk", self.record("Deployment", deployment), self.record("Terms", terms),
                                     self.record("RiskConfig", config), f"(con data ({span(lo, hi)}))") == "(con bool True)"

            self.assertTrue(permits())
            self.assertFalse(permits(dict(t, quoteUntilMs=w["cutoff"] + 1000), hi=w["opens"]+1000))
            self.assertFalse(permits(hi=w["cutoff"] + 1000))
            self.assertFalse(permits(config=dict(current, paused=True)))
            for wrong_key in ("", "11" * 32):
                self.assertFalse(permits(dict(t, attestorKey=wrong_key), dict(current, attestorKey=wrong_key)))
            extended_terms = self.record("Terms", t).removesuffix("]))") + ", I 1]))"
            self.assertEqual(self.evaluate("new_risk", self.record("Deployment", d), extended_terms,
                                           self.record("RiskConfig", current), f"(con data ({span(w['opens'], w['cutoff'])}))"),
                             "(con bool False)")
            self.assertFalse(permits(deployment=dict(d, settlementOriginMs="1655769600999")))
            self.assertFalse(permits(deployment=dict(d, profile=3)))
            self.assertFalse(permits(deployment=dict(d, settingsPolicy="ad"*28)))


if __name__ == "__main__":
    unittest.main(verbosity=2)
