"""Ledger-shaped Plutus V3 contexts for evaluating the built policy offline.

Addresses, terms and the detached signatures come from the public v1 vectors.
Inputs and transaction references here are synthetic. Budgets measure phase two.
"""
from dataclasses import dataclass, field
import json
from pathlib import Path
import subprocess

from test_protocol import VECTORS, address, constr

V = json.loads(VECTORS.read_bytes())
D, TERMS = V["deployment"], V["terms"]
ZERO, POSITIVE = V["cases"]
SEED_TX = "11" * 32
TOKEN = "4b30"
C, FEE = 20_000_000, 200_000
PRINCIPALS = (3_000_000, 2_000_000, C, C)
OPENS = int(D["systemStartMs"])
CUTOFF = int(TERMS["quoteUntilMs"])
CLAIM_FROM = OPENS + 360_000
CLAIM_UNTIL = CLAIM_FROM + 172_800_000


def integer(n):
    return f"I {int(n)}"


def raw(hex_bytes):
    return "B #" + hex_bytes


def sequence(items):
    return "List [" + ", ".join(items) + "]"


def mapping(pairs):
    return "Map [" + ", ".join(f"({k}, {v})" for k, v in pairs) + "]"


def assets(coins):
    return mapping((raw(p), mapping((raw(n), integer(q)) for n, q in sorted(names.items())))
                   for p, names in sorted(coins.items()))


def value(ada, tokens=None):
    return assets({"": {"": ada}, **(tokens or {})})


def ref(txid, index):
    return constr(0, raw(txid), integer(index))


def script_address(policy):
    return constr(0, constr(1, raw(policy)), constr(1))


def span(lo, hi):
    return constr(0, constr(0, constr(1, integer(lo)), constr(1)),
                 constr(0, constr(1, integer(hi)), constr(0)))


def policy_datum(active, terms):
    t = terms
    return constr(int(active), constr(0, raw(t["policyId"]), raw(t["deploymentId"]),
                  address(t["provider"]), address(t["buyer"]), address(t["beneficiary"]),
                  raw(t["pool"]), integer(t["epoch"]), integer(t["quoteUntilMs"]), raw(t["attestorKey"])))


def claim(cert=ZERO):
    e = cert["event"]
    event = constr(0, integer(e["version"]), raw(e["deploymentId"]), raw(e["settlementGenesis"]),
                   raw(e["coveredReset"]), raw(e["pool"]), integer(e["epoch"]), integer(e["firstSlot"]),
                   integer(e["endExclusive"]), raw(e["vrfKeyHash"]), raw(e["contextDigest"]),
                   raw(e["evidenceDigest"]), raw(e["anchorHash"]), integer(e["verifierVersion"]),
                   raw(e["attestorKey"]), integer(e["result"]))
    return constr(2, event, raw(cert["signature"]))


@dataclass
class Output:
    address: str
    value: str
    datum: str = constr(0)
    reference_script: str = constr(1)

    def data(self):
        return constr(0, self.address, self.value, self.datum, self.reference_script)


@dataclass
class Input:
    ref: str
    out: Output

    def data(self):
        return constr(0, self.ref, self.out.data())


def settings(paused=False, key=TERMS["attestorKey"], domain=TERMS["deploymentId"]):
    policy = D["settingsPolicy"]
    config = constr(0, constr(0, constr(int(paused)), raw(domain), raw(key)))
    datum = constr(0, config, constr(1), constr(1))
    return Input(ref("22" * 32, 0), Output(script_address(policy),
                 value(3_000_000, {policy: {"73657474696e6773": 1}}), constr(2, datum)))


@dataclass(frozen=True)
class Instance:
    policy: str
    index: int
    script: Path
    terms: dict

    @property
    def seed(self):
        return ref(SEED_TX, self.index)

    def state_ref(self, active):
        return ref(("44" if active else "33") * 32, self.index)

    def state(self, active):
        return Output(script_address(self.policy), value(C, {self.policy: {TOKEN: 1}}),
                      constr(2, policy_datum(active, self.terms)))

    def receipt(self, kind, top_up=0):
        recipients = (self.terms["provider"], D["feeAddress"], self.terms["beneficiary"], self.terms["provider"])
        tag = constr(0, integer(1), raw(self.policy), constr(kind), integer(top_up))
        return Output(address(recipients[kind]), value(PRINCIPALS[kind] + top_up), constr(2, tag))


@dataclass
class Witness:
    instance: Instance
    redeemer: str
    spent_ref: str | None = None
    datum: str | None = None

    def purpose(self):
        if self.spent_ref is None:
            return constr(0, raw(self.instance.policy))
        return constr(1, self.spent_ref)

    def info(self):
        if self.spent_ref is None:
            return self.purpose()
        datum_option = constr(1) if self.datum is None else constr(0, self.datum)
        return constr(1, self.spent_ref, datum_option)


@dataclass
class Transaction:
    validity: str
    inputs: list = field(default_factory=list)
    references: list = field(default_factory=list)
    outputs: list = field(default_factory=list)
    mint: dict = field(default_factory=dict)
    signers: list = field(default_factory=list)
    witnesses: list = field(default_factory=list)

    def context(self, witness):
        # The ledger orders Spend before Mint. All IDs here are 32 bytes and all
        # indices are single digits, so the remaining references sort lexically.
        witnesses = sorted(self.witnesses, key=lambda w: (w.spent_ref is None, w.purpose()))
        tx_info = constr(0, sequence(i.data() for i in sorted(self.inputs, key=lambda i: i.ref)),
                         sequence(i.data() for i in self.references), sequence(o.data() for o in self.outputs),
                         integer(FEE), assets(self.mint), sequence([]), mapping([]), self.validity,
                         sequence(raw(s) for s in sorted(set(self.signers))),
                         mapping((w.purpose(), w.redeemer) for w in witnesses), mapping([]),
                         raw("77" * 32), mapping([]), sequence([]), constr(1), constr(1))
        return f"(con data ({constr(0, tx_info, witness.redeemer, witness.info())}))"


def transaction(action, *instances):
    """Balanced positive baselines. A distinct key input pays the network fee."""
    windows = {"Issue": (OPENS, CUTOFF), "Accept": (OPENS, CUTOFF),
               "Cancel": (CUTOFF, CUTOFF + 1000), "Claim": (CLAIM_FROM, CLAIM_UNTIL),
               "Expire": (CLAIM_UNTIL, CLAIM_UNTIL + 1000)}
    tx = Transaction(span(*windows[action]))
    fee_address = address(TERMS["buyer"])
    change = 3_000_000
    buyer_premium = len(instances) * 5_000_000 if action == "Accept" else 0
    tx.inputs.append(Input(ref("55" * 32, 0), Output(fee_address, value(FEE + change + buyer_premium))))
    tx.outputs.append(Output(fee_address, value(change)))
    if action in ("Issue", "Accept"):
        tx.references.append(settings())
    for p in instances:
        if action == "Issue":
            tx.inputs.append(Input(p.seed, Output(address(p.terms["provider"]), value(C))))
            tx.signers.append(p.terms["provider"]["paymentKey"])
            tx.mint[p.policy] = {TOKEN: 1}
            tx.outputs.append(p.state(False))
            tx.witnesses.append(Witness(p, constr(0)))
            continue

        active = action in ("Claim", "Expire")
        tx.inputs.append(Input(p.state_ref(active), p.state(active)))
        redeemer = {"Accept": constr(0), "Cancel": constr(1), "Claim": claim(), "Expire": constr(3)}[action]
        tx.witnesses.append(Witness(p, redeemer, p.state_ref(active), policy_datum(active, p.terms)))
        if action == "Accept":
            tx.signers.append(p.terms["buyer"]["paymentKey"])
            tx.outputs.extend([p.state(True), p.receipt(0), p.receipt(1)])
        else:
            if action == "Cancel":
                tx.signers.append(p.terms["provider"]["paymentKey"])
            tx.mint[p.policy] = {TOKEN: -1}
            tx.witnesses.append(Witness(p, constr(1)))
            tx.outputs.append(p.receipt(2 if action == "Claim" else 3))
    return tx


def apply(blueprint, parameter, target):
    subprocess.run(["aiken", "blueprint", "apply", "-i", blueprint, "-o", target,
                    "-m", "k0ngo", "-v", "policy", parameter], check=True, capture_output=True)


def instances(directory, blueprint):
    first = directory / "deployment.json"
    apply(blueprint, V["abiCbor"]["deployment"], first)
    results = []
    for index in (0, 1):
        target = directory / f"seed-{index}.json"
        apply(first, f"d8799f5820{SEED_TX}{index:02x}ff", target)
        mint, spend = (next(v for v in json.loads(target.read_bytes())["validators"]
                            if v["title"] == f"k0ngo.policy.{purpose}") for purpose in ("mint", "spend"))
        assert mint["hash"] == spend["hash"] and mint["compiledCode"] == spend["compiledCode"]
        script = directory / f"policy-{index}.cbor"
        script.write_text(mint["compiledCode"])
        results.append(Instance(mint["hash"], index, script, {**TERMS, "policyId": mint["hash"]}))
    assert results[0].policy != results[1].policy
    return results
