"""Run the versioned wire vectors through the pinned compiler and UPLC evaluator."""
import json
from pathlib import Path
import subprocess
import tempfile
import unittest

HERE = Path(__file__).resolve().parent
VECTORS = HERE.parent / "protocol/v1/vectors.json"


def constr(index, *fields):
    return f"Constr {index} [{', '.join(fields)}]"


def address(p):
    payment = constr(0, "B #" + p["paymentKey"])
    stake = p["stake"]
    if stake is None:
        return constr(0, payment, constr(1))
    kind = {"key": 0, "script": 1}[stake["kind"]]
    return constr(0, payment, constr(0, constr(0, constr(kind, "B #" + stake["hash"]))))


class CompiledVectors(unittest.TestCase):
    module = "k0ngo/types"
    exports = []

    @classmethod
    def setUpClass(cls):
        cls.scripts = {}
        cls.tmp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(cls.tmp.cleanup)
        cls.definitions = {}
        for module, name in cls.exports:
            result = subprocess.run(["aiken", "export", "-m", module, "-n", name],
                                    cwd=HERE, check=True, stdout=subprocess.PIPE)
            export = json.loads(result.stdout)
            path = Path(cls.tmp.name) / (name + ".cbor")
            path.write_text(export["compiledCode"])
            cls.scripts[name] = path
            # Order named vector fields by the actual compiled schema.
            cls.definitions.update(export["definitions"])

    def record(self, name, value):
        module = "k0ngo/types" if name in ("Terms", "RiskConfig") else self.module
        definition, = self.definitions[f"{module}/{name}"]["anyOf"]
        fields = []
        for field in definition["fields"]:
            first, *rest = field["title"].split("_")
            item = value[first + "".join(part.capitalize() for part in rest)]
            kind = field["$ref"].split("/")[-1]
            if kind == "ByteArray":
                fields.append("B #" + item)
            elif kind == "Int":
                fields.append(f"I {int(item)}")
            elif kind == "Bool":
                fields.append(constr(int(item)))
            elif kind == "cardano~1address~1Address":
                fields.append(address(item))
            else:
                self.fail(f"unsupported vector field {kind}")
        return f"(con data ({constr(definition['index'], *fields)}))"

    def evaluate(self, name, *args):
        result = subprocess.run(["aiken", "uplc", "eval", "-c", self.scripts[name], *args],
                                check=True, stdout=subprocess.PIPE)
        return " ".join(json.loads(result.stdout)["result"].split()).replace(" )", ")")

    def qualifies(self, event, sig, terms, deployment=None):
        result = self.evaluate("qualifies_zero", self.record("Deployment", deployment or self.v["deployment"]),
                               self.record("Terms", terms), self.record("Event", event),
                               f"(con data (B #{sig}))")
        self.assertIn(result, ("(con bool True)", "(con bool False)"))
        return result == "(con bool True)"


class WireVectors(CompiledVectors):
    exports = [("k0ngo/types", "receipt_lovelace"), ("k0ngo/wire", "event_message"), ("k0ngo/wire", "qualifies_zero")]

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.v = json.loads(VECTORS.read_bytes())
        cls.table = json.loads((VECTORS.parent / "transitions.json").read_bytes())

    def test_tagged_amounts_from_transition_table(self):
        kinds = ["ProviderPremium", "ServiceFee", "Payout", "ReserveReturn"]
        for row in self.table["transitions"]:
            for payment in row["receipts"]:
                with self.subTest(action=row["action"], kind=payment["kind"]):
                    index = kinds.index(payment["kind"])
                    for top_up in (0, 123):
                        got = self.evaluate("receipt_lovelace", f"(con data ({constr(index)}))",
                                            f"(con data (I {top_up}))")
                        principal = int(self.table["lovelace"][payment["amount"]])
                        self.assertEqual(got, f"(con integer {principal + top_up})")

    def test_golden_bytes_and_classification(self):
        self.assertEqual([v["name"] for v in self.v["cases"]], ["zero", "positive"])
        for v in self.v["cases"]:
            with self.subTest(case=v["name"]):
                e = v["event"]
                actual = self.evaluate("event_message", self.record("Event", e))
                self.assertEqual(actual, f"(con bytestring #{v['messageHex']})")
                terms = {**self.v["terms"], "pool": e["pool"]}
                self.assertEqual(self.qualifies(e, v["signature"], terms), v["qualifiesZero"])

    def test_every_field_and_signature_mutation(self):
        zero = self.v["cases"][0]
        mutations = self.v["mutationsOfZero"]
        self.assertEqual({m["field"] for m in mutations}, set(zero["event"]) | {"signature"})
        for m in mutations:
            with self.subTest(mutation=m["name"]):
                e, sig = zero["event"].copy(), zero["signature"]
                if m["field"] == "signature":
                    sig = m["value"]
                else:
                    e[m["field"]] = m["value"]
                self.assertFalse(self.qualifies(e, sig, self.v["terms"]))

    def test_signed_fact_matches_independent_policy_and_authority(self):
        zero = self.v["cases"][0]
        e, sig, t, d = zero["event"], zero["signature"], self.v["terms"], self.v["deployment"]
        for key, wrong in [("attestorKey", "dc" * 32), ("pool", "fc" * 28),
                           ("epoch", "6"), ("deploymentId", "ef" * 32)]:
            with self.subTest(term=key):
                self.assertFalse(self.qualifies(e, sig, {**t, key: wrong}))
        for key, wrong in [("checkpointHash", "ab" * 32), ("systemStartMs", str(int(d["systemStartMs"]) + 1000)),
                           ("settingsPolicy", "ad" * 28), ("feeAddress", t["buyer"])]:
            with self.subTest(parameter=key):
                self.assertFalse(self.qualifies(e, sig, t, {**d, key: wrong}))
        other = {**t, "policyId": "ba" * 28, "beneficiary": t["buyer"]}
        self.assertTrue(self.qualifies(e, sig, other))
        print(f"Checked both canonical messages, {len(self.v['mutationsOfZero'])} mutations, policy binding and reuse.")


if __name__ == "__main__":
    unittest.main(verbosity=2)
