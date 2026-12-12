"""Exercise both purposes of the applied CIP-57 program in the Aiken CEK evaluator."""
from dataclasses import replace
import hashlib
import json
from pathlib import Path
import random
import subprocess
import tempfile
import unittest

from policy_context import (
    C, PRINCIPALS, SEED_TX, TOKEN, fixture,
    Input, Output, address, claim, constr, instances, integer, policy_datum, raw, ref,
    script_address, settings, span, transaction, value,
)


class Policy(unittest.TestCase):
    profile = 0  # Issued v1 policies. Subclasses run the same ledger checks for v2.

    @classmethod
    def setUpClass(cls):
        tmp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(tmp.cleanup)
        blueprint = Path(__file__).resolve().parent.parent / "blueprint/plutus.json"
        cls.f = fixture(cls.profile)
        cls.zero, cls.positive = cls.f.cases
        cls.a, cls.b = instances(Path(tmp.name), blueprint, cls.f)
        template = next(v for v in json.loads(blueprint.read_bytes())["validators"]
                        if v["title"] == f"{cls.f.module}.policy.mint")
        if template["hash"] != cls.f.template_hash:
            raise AssertionError(f"Template differs from the signed fixture for {cls.f.module}")
        print(f"Applied policy fixture: {cls.f.module}, profile {cls.profile}, template {template['hash']}")
        cls.template = Path(tmp.name) / "template.cbor"
        cls.template.write_text(template["compiledCode"])
        cls.serializer = Path(tmp.name) / "serialise.uplc"
        cls.serializer.write_text("(program 1.1.0 (builtin serialiseData))")
        print("Template CBOR bytes:", len(template["compiledCode"]) // 2)
        print("Applied CBOR bytes:", cls.a.script.stat().st_size // 2)
        print("Aiken applied IDs, synthetic seeds 0 and 1:", cls.a.policy, cls.b.policy)

    def evaluate(self, tx, witness, valid, *, parameters=()):
        script = self.template if parameters else witness.instance.script
        args = [f"(con data ({data}))" for data in parameters]
        result = subprocess.run(["aiken", "uplc", "eval", "-c", script, *args,
                                 tx.context(witness)], capture_output=True, text=True)
        if not valid:
            self.assertEqual(result.returncode, 1, result.stdout)
            # Only CEK validation/decoding failures count. CLI, parsing and
            # budget errors must fail the suite.
            self.assertRegex(result.stderr, r"(?m)^(the validator crashed / exited prematurely|unexpected empty list|failed to deserialise PlutusData using \w+)$")
            self.assertRegex(result.stderr, r"Costs\n-+\ncpu: [1-9]\d*\nmemory: [1-9]\d*")
            return
        self.assertEqual(result.returncode, 0, result.stderr)
        measured = json.loads(result.stdout)
        self.assertEqual(measured["result"], "(con unit ())")
        return measured["cpu"], measured["mem"]

    def accept(self, tx):
        budgets = [self.evaluate(tx, w, True) for w in tx.witnesses]
        return tuple(map(sum, zip(*budgets)))

    def reject(self, tx, witness=0):
        self.evaluate(tx, tx.witnesses[witness], False)

    def test_funded_transitions_and_execution_units(self):
        # Each terminal measurement includes both Spend and Mint(Burn).
        for count in (1, 2):
            policies = (self.a, self.b)[:count]
            for action in ("Issue", "Accept", "Cancel", "Claim", "Expire"):
                with self.subTest(count=count, action=action):
                    tx = transaction(action, *policies)
                    cpu, mem = self.accept(tx)
                    print(f"{action} x{count}: cpu={cpu} memory={mem} witnesses={len(tx.witnesses)}")
                    # Preprod epoch 330 limits. These are phase-two fixtures.
                    self.assertLess(cpu, 10_000_000_000)
                    self.assertLess(mem, 17_500_000)

    def test_issue_requires_consumed_seed_at_full_provider_address_and_signature(self):
        for mistake in ("unspent", "reference only", "wrong index", "different stake", "buyer signs"):
            with self.subTest(mistake=mistake):
                tx = transaction("Issue", self.a)
                seed = tx.inputs[-1]
                if mistake == "unspent":
                    tx.inputs.pop()
                elif mistake == "reference only":
                    tx.references.append(tx.inputs.pop())
                elif mistake == "wrong index":
                    seed.ref = self.b.seed
                elif mistake == "different stake":
                    seed.out.address = address({**self.f.terms["provider"], "stake": None})
                else:
                    tx.signers = [self.f.terms["buyer"]["paymentKey"]]
                self.reject(tx)

    def test_raw_applied_parameters_have_canonical_shape_even_with_matching_authority(self):
        # Pass constants directly to the template, including shapes that a
        # well-behaved CIP-57 parameter encoder already refuses to construct.
        d = self.f.deployment
        if self.profile:
            fields = [integer(2), integer(self.profile), raw(d["templateHash"]), raw(d["settingsPolicy"]),
                      raw(d["attestorKey"]), raw(d["settlementGenesis"]), integer(d["settlementOriginMs"]),
                      raw(d["settlementCheckpointHash"])]
        else:
            fields = [integer(1), raw(d["settlementGenesis"]), raw(d["settingsPolicy"])]
        fields.extend([raw(d["coveredReset"]), integer(d["systemStartMs"]), integer(d["checkpointSlot"]),
                       raw(d["checkpointHash"]), address(d["feeAddress"])])
        canonical = constr(0, *fields)
        cbor = bytes.fromhex(self.f.deployment_cbor)
        cases = [
            (canonical, cbor, True),
            (constr(1, *fields), bytes.fromhex("d87a") + cbor[2:], False),
            (constr(0, *fields, integer(0)), cbor[:-1] + bytes.fromhex("00ff"), False),
            (constr(0, *fields[:-1], fields[-1][:-1] + ", I 0]"), cbor[:-2] + bytes.fromhex("00ffff"), False),
        ]
        for deployment, encoded, valid in cases:
            # The pinned D and Terms agree even in the malformed cases.
            result = subprocess.run(["aiken", "uplc", "eval", self.serializer, f"(con data ({deployment}))"],
                                    check=True, capture_output=True, text=True)
            encoded_result = " ".join(json.loads(result.stdout)["result"].split()).replace(" )", ")")
            self.assertEqual(encoded_result, f"(con bytestring #{encoded.hex()})")
            prefix = f"K0NGO/DEPLOY/{d['version']}".encode("ascii")
            domain = hashlib.sha256(prefix + encoded).hexdigest()
            p = replace(self.a, terms={**self.a.terms, "deploymentId": domain})
            tx = transaction("Issue", p)
            tx.references = [settings(self.f, domain=domain)]
            self.evaluate(tx, tx.witnesses[0], valid, parameters=(deployment, p.seed))
        for seed, valid in ((ref(SEED_TX, 65535), True), (ref(SEED_TX, 65536), False),
                            (ref(SEED_TX, -1), False), (ref("ab", 0), False),
                            (constr(1, raw(SEED_TX), integer(0)), False),
                            (constr(0, raw(SEED_TX), integer(0), integer(0)), False)):
            tx = transaction("Issue", self.a)
            tx.inputs[-1].ref = seed
            self.evaluate(tx, tx.witnesses[0], valid, parameters=(canonical, seed))

    def test_mint_is_exact_under_own_policy_and_composes_with_unrelated_mint(self):
        for action, index, quantity in (("Issue", 0, 1), ("Accept", 0, 0),
                                        ("Cancel", 1, -1), ("Claim", 1, -1), ("Expire", 1, -1)):
            tx = transaction(action, self.a)
            tx.mint[self.b.policy] = {"44": 1}
            self.accept(tx)
            for bad in ({TOKEN: quantity + 2}, {"00": 1}, {TOKEN: quantity or 1, "00": -1},
                        *([{}] if quantity else [])):
                with self.subTest(action=action, minted=bad):
                    tx.mint = {self.a.policy: bad} if bad else {}
                    self.reject(tx, index)
                    if quantity == -1:
                        self.reject(tx, 0)

    def test_state_authenticity_on_issue_continuation_and_both_exit_purposes(self):
        a = self.a
        changes = {
            "short": {"value": value(C - 1, {a.policy: {TOKEN: 1}})},
            "excess ADA": {"value": value(C + 1, {a.policy: {TOKEN: 1}})},
            "duplicate amount": {"value": value(C, {a.policy: {TOKEN: 2}})},
            "donation": {"value": value(C)},
            "other instance": {"value": value(C, {self.b.policy: {TOKEN: 1}})},
            "additional asset": {"value": value(C, {a.policy: {TOKEN: 1, "ff": 1}})},
            "different script": {"address": script_address(self.b.policy)},
            "stake credential": {"address": constr(0, constr(1, raw(a.policy)),
                                                   constr(0, constr(0, constr(0, raw(a.policy)))))},
            "no inline": {"datum": constr(0)},
            "datum hash": {"datum": constr(1, raw("00" * 32))},
            "reference script": {"reference_script": constr(0, raw(a.policy))},
            "malformed datum": {"datum": constr(2, constr(1, integer(0)))},
        }
        for name, change in changes.items():
            for action in ("Issue", "Accept", "Expire"):
                with self.subTest(action=action, change=name):
                    tx = transaction(action, a)
                    if action == "Expire":
                        tx.inputs[-1].out = replace(tx.inputs[-1].out, **change)
                        self.reject(tx, 1)
                    else:
                        tx.outputs[1] = replace(tx.outputs[1], **change)
                    self.reject(tx)

    def test_identity_and_inline_datum_match_the_actual_spend_and_mint_purposes(self):
        a = self.a
        tx = transaction("Issue", a)
        tx.outputs[-1].datum = constr(2, policy_datum(False, self.b.terms))
        self.reject(tx)
        tx.outputs[-1] = a.state(True)
        self.reject(tx)
        tx = transaction("Accept", a)
        tx.witnesses[0].spent_ref = self.b.state_ref(False)
        self.reject(tx)
        tx = transaction("Accept", a)
        tx.witnesses[0].datum = policy_datum(False, {**a.terms, "beneficiary": self.f.terms["buyer"]})
        self.reject(tx)
        tx.witnesses[0].datum = None
        self.reject(tx)

    def test_state_is_unique_and_terminal_burn_consumes_that_state(self):
        a = self.a
        for action in ("Issue", "Accept"):
            tx = transaction(action, a)
            tx.outputs.append(tx.outputs[1])
            self.reject(tx)
        for action in ("Cancel", "Claim", "Expire"):
            tx = transaction(action, a)
            tx.outputs.append(a.state(action != "Cancel"))
            self.reject(tx)
            self.reject(tx, 1)
            tx = transaction(action, a)
            tx.references.append(tx.inputs.pop())
            self.reject(tx)
            self.reject(tx, 1)
        tx = transaction("Accept", a)
        tx.inputs.append(replace(tx.inputs[-1], ref=self.b.state_ref(False)))
        self.reject(tx)

    def test_accept_keeps_every_term_and_requires_the_named_buyer(self):
        a = self.a
        changes = {"provider": self.f.terms["buyer"], "buyer": self.f.terms["provider"], "beneficiary": self.f.terms["buyer"],
                   "policyId": self.b.policy, "pool": self.b.policy, "quoteUntilMs": self.f.cutoff - 1000,
                   "attestorKey": "12" * 32, "epoch": 6, "deploymentId": "01" * 32}
        for field, other in changes.items():
            with self.subTest(field=field):
                tx = transaction("Accept", a)
                tx.outputs[1].datum = constr(2, policy_datum(True, {**a.terms, field: other}))
                self.reject(tx)
        tx = transaction("Accept", a)
        tx.outputs[1] = a.state(False)
        self.reject(tx)
        tx = transaction("Accept", a)
        tx.signers = [self.f.terms["provider"]["paymentKey"]]
        self.reject(tx)

    def test_deployment_cutoff_even_for_an_early_purchase_and_a_well_formed_quote(self):
        for action in ("Issue", "Accept"):
            late = replace(self.a, terms={**self.a.terms, "quoteUntilMs": self.f.cutoff + 60_000})
            tx = transaction(action, late)
            tx.validity = span(self.f.opens, self.f.opens + 1000)
            self.reject(tx)
            short = replace(self.a, terms={**self.a.terms, "quoteUntilMs": self.f.cutoff - 1000})
            tx = transaction(action, short)
            tx.validity = span(self.f.cutoff - 2000, self.f.cutoff - 1000)
            self.accept(tx)
            tx.validity = span(self.f.cutoff - 2000, self.f.cutoff)
            self.reject(tx)
            for lo, hi in ((self.f.cutoff, self.f.cutoff + 1000), (self.f.cutoff - 1000, self.f.cutoff + 1000),
                           (self.f.opens - 1000, self.f.opens + 1000)):
                tx = transaction(action, self.a)
                tx.validity = span(lo, hi)
                self.reject(tx)

    def test_finite_half_open_intervals_across_boundaries(self):
        rng = random.Random(0x4B30)
        for action, first, last in (("Accept", self.f.opens, self.f.cutoff), ("Claim", self.f.claim_from, self.f.claim_until),
                                    ("Expire", self.f.claim_until, 2**63 - 1),
                                    ("Cancel", int(self.f.deployment.get("settlementOriginMs", 1655769600000)), 2**63 - 1)):
            tx = transaction(action, self.a)
            edges = (first, last - last % 1000)
            spans = [(e + a * 1000, e + b * 1000) for e in edges
                     for a, b in [(-1, 0), (0, 1), (-1, 1), (0, 0), (1, 0)]]
            for _ in range(45):
                lo = rng.choice(edges) + rng.randint(-8, 8) * 1000 + rng.choice((0, 0, 1))
                spans.append((lo, lo + rng.randint(-1, 8) * 1000))
            for lo, hi in spans:
                with self.subTest(action=action, lo=lo, hi=hi):
                    tx.validity = span(lo, hi)
                    allowed = first <= lo < hi <= last and lo % 1000 == hi % 1000 == 0
                    self.evaluate(tx, tx.witnesses[0], allowed)
            for lower, upper in ((constr(0), constr(1, integer(first + 1000))),
                                 (constr(1, integer(first)), constr(2))):
                tx.validity = constr(0, constr(0, lower, constr(1)), constr(0, upper, constr(0)))
                self.reject(tx)

    def test_offer_and_active_exits_cannot_be_exchanged_or_replayed(self):
        a = self.a
        tx = transaction("Cancel", a)
        tx.signers = [self.f.terms["buyer"]["paymentKey"]]
        self.evaluate(tx, tx.witnesses[1], True)  # A burn alone cannot authorize cancellation.
        self.reject(tx)
        for action in ("Accept", "Cancel", "Claim", "Expire"):
            tx = transaction(action, a)
            wrong_phase = action in ("Accept", "Cancel")
            tx.inputs[-1].out = a.state(wrong_phase)
            tx.witnesses[0].datum = policy_datum(wrong_phase, a.terms)
            self.reject(tx)
        # A second submission using the old input loses the ledger UTxO race.
        # Trying to use the actual payout as a new Active fails both purposes.
        first = transaction("Claim", a)
        self.accept(first)
        replay = transaction("Claim", a)
        replay.inputs[-1] = Input(ref("77" * 32, 1), first.outputs[1])
        replay.witnesses[0].spent_ref = replay.inputs[-1].ref
        self.reject(replay)
        self.reject(replay, 1)

    def test_exact_signed_zero_and_fail_closed_redeemer_decoding(self):
        tx = transaction("Claim", self.a)
        for mutation in [*self.f.mutations,
                         {"name": "short signature", "field": "signature", "value": "ab"}]:
            with self.subTest(mutation=mutation["name"]):
                cert = {**self.zero, "event": self.zero["event"].copy()}
                dest = cert if mutation["field"] == "signature" else cert["event"]
                dest[mutation["field"]] = mutation["value"]
                tx.witnesses[0].redeemer = claim(cert)
                self.reject(tx)
        for field, wrong in (("pool", self.b.policy), ("epoch", 6), ("attestorKey", "99" * 32),
                             ("deploymentId", "ab" * 32)):
            other = replace(self.a, terms={**self.a.terms, field: wrong})
            tx = transaction("Claim", other)
            # Both epochs are inside their respective claim windows here.
            tx.validity = span(self.f.claim_from + 60_000, self.f.claim_from + 61_000)
            self.reject(tx)
        positive_pool = replace(self.a, terms={**self.a.terms, "pool": self.positive["event"]["pool"]})
        tx = transaction("Claim", positive_pool)
        tx.witnesses[0].redeemer = claim(self.positive)
        self.reject(tx)
        tx = transaction("Claim", self.a)
        for malformed in (constr(2, integer(0), raw(self.zero["signature"])), constr(2), constr(7),
                          claim(self.zero)[:-1] + ", I 0]"):
            tx.witnesses[0].redeemer = malformed
            self.reject(tx)

    def test_settings_admit_new_risk_and_leave_all_exits_live(self):
        changed = ([], [settings(self.f, paused=True)], [settings(self.f, paused=True, pending_pause=False)],
                   [settings(self.f, key="ab" * 32)], [settings(self.f, domain="ab" * 32)])
        for refs in changed:
            for action in ("Issue", "Accept", "Cancel", "Claim", "Expire"):
                with self.subTest(action=action, refs=len(refs)):
                    tx = transaction(action, self.a)
                    tx.references = refs
                    if action in ("Issue", "Accept"):
                        self.reject(tx)
                    else:
                        self.accept(tx)
        genuine = settings(self.f)
        policy = self.f.deployment["settingsPolicy"]
        wrong_refs = (
            [genuine, replace(genuine, ref=ref("22" * 32, 1))],
            [replace(genuine, out=replace(genuine.out, address=script_address(self.a.policy)))],
            [replace(genuine, out=replace(genuine.out, value=value(3_000_000, {self.a.policy: {"73657474696e6773": 1}})))],
            [replace(genuine, out=replace(genuine.out, value=value(3_000_000, {policy: {"73657474696e6773": 2}})))],
            [replace(genuine, out=replace(genuine.out, value=value(3_000_000, {policy: {"73657474696e6773": 1, "ff": 1}})))],
            [replace(genuine, out=replace(genuine.out, reference_script=constr(0, raw(self.a.policy))))],
            [replace(genuine, out=replace(genuine.out, datum=constr(1, raw("ee" * 32))))],
        )
        for refs in wrong_refs:
            for action in ("Issue", "Accept"):
                tx = transaction(action, self.a)
                tx.references = refs
                self.reject(tx)
        for action in ("Issue", "Accept"):
            tx = transaction(action, self.a)
            tx.references = [settings(self.f, pending_pause=True)]
            self.accept(tx)

    def test_receipts_require_exact_tag_full_address_value_and_unique_match(self):
        a = self.a
        for action, kind, index in (("Accept", 0, 2), ("Accept", 1, 3), ("Claim", 2, 1),
                                    ("Cancel", 3, 1), ("Expire", 3, 1)):
            source = a.receipt(kind)
            wrong_stake = address({"paymentKey": [self.f.terms["provider"], self.f.deployment["feeAddress"],
                                  self.f.terms["beneficiary"], self.f.terms["provider"]][kind]["paymentKey"],
                                  "stake": {"kind": "key", "hash": self.b.policy}})
            for name, out in (
                ("wrong address", replace(source, address=wrong_stake)),
                ("short", replace(source, value=value(PRINCIPALS[kind] - 1))),
                ("extra ADA", replace(source, value=value(PRINCIPALS[kind] + 1))),
                ("asset", replace(source, value=value(PRINCIPALS[kind], {self.b.policy: {TOKEN: 1}}))),
                ("wrong purpose", a.receipt((kind + 1) % 4)), ("wrong policy", self.b.receipt(kind)),
                ("other receipt version", a.receipt(kind, version=3 - self.f.deployment["version"])),
                ("untagged", replace(source, datum=constr(0))),
                ("reference script", replace(source, reference_script=constr(0, raw(self.b.policy)))),
                ("negative top-up", a.receipt(kind, -1)), ("overflow", a.receipt(kind, 2**63 - PRINCIPALS[kind])),
            ):
                with self.subTest(action=action, kind=kind, mistake=name):
                    tx = transaction(action, a)
                    tx.outputs[index] = out
                    self.reject(tx)
            # Matching tag is ambiguous even with a wrong address or malformed remainder.
            for extra in (source, replace(source, address=wrong_stake),
                          replace(source, datum=constr(2, constr(0, integer(self.f.deployment["version"]), raw(a.policy), constr(kind), raw("ff"))))):
                tx = transaction(action, a)
                tx.outputs.append(extra)
                self.reject(tx)

    def test_external_topups_and_change_across_amounts_and_output_orders(self):
        rng = random.Random(20000000)
        for action, kind, index in (("Accept", 0, 2), ("Accept", 1, 3), ("Claim", 2, 1), ("Expire", 3, 1)):
            for _ in range(12):
                tx = transaction(action, self.a)
                top_up = rng.randrange(0, 1_000_000)
                receipt = self.a.receipt(kind, top_up)
                tx.outputs[index] = receipt
                tx.outputs[0].value = value(3_000_000 - top_up)
                tx.outputs[0].datum = constr(2, integer(17))  # unrelated inline datum
                rng.shuffle(tx.outputs)
                self.accept(tx)
                receipt.value = value(PRINCIPALS[kind] + top_up + rng.choice((-1, 1)))
                self.reject(tx)

    def test_two_instances_cannot_share_premium_fee_or_payout(self):
        # All obligations in this batch pay the same full address.
        parties = {"beneficiary": self.f.deployment["feeAddress"], "provider": self.f.deployment["feeAddress"]}
        a, b = (replace(p, terms={**p.terms, **parties}) for p in (self.a, self.b))
        for action, index, kind in (("Accept", 5, 0), ("Accept", 6, 1), ("Claim", 2, 2)):
            tx = transaction(action, a, b)
            self.accept(tx)
            tx.outputs.pop(index)  # only B's tag is missing
            for w in tx.witnesses:
                valid = w.instance == a or w.spent_ref is None
                self.evaluate(tx, w, valid)
            # Even twice the principal in A's single, correctly topped-up
            # receipt fails B's obligation. The reusable certificate is valid.
            first_index = 2 + kind if action == "Accept" else 1
            tx.outputs[first_index] = a.receipt(kind, PRINCIPALS[kind])
            self.reject(tx, 1 if action == "Accept" else 2)
        tx = transaction("Accept", a)
        tx.outputs[2] = a.receipt(0, PRINCIPALS[1])
        tx.outputs.pop(3)
        self.reject(tx)


class V2Checks:
    def test_settings_nft_requires_a_well_formed_current_datum(self):
        key = raw(self.f.terms["attestorKey"])
        domain = raw(self.f.terms["deploymentId"])
        config = constr(0, constr(0), domain, key)
        current = constr(0, config)
        absent = constr(1)
        malformed = [
            constr(0, config, absent, absent),                         # no typed Settings wrapper
            constr(0, constr(0, constr(0, integer(0), domain, key)), absent, absent),
            constr(0, constr(0, constr(0, constr(0, integer(0)), domain, key)), absent, absent),
            constr(1, current, absent, absent),                        # wrong library constructor
            constr(0, current, absent),                                # missing next_apply
        ]
        for action in ("Issue", "Accept"):
            for datum in malformed:
                with self.subTest(action=action, datum=datum):
                    tx = transaction(action, self.a)
                    tx.references[0].out.datum = constr(2, datum)
                    self.reject(tx)

    def test_mint_and_spend_redeemers_require_the_declared_arity(self):
        for action, index, constructor in (("Issue", 0, 0), ("Accept", 0, 0), ("Cancel", 0, 1),
                                            ("Expire", 0, 3), ("Expire", 1, 1)):
            with self.subTest(action=action, purpose=index):
                tx = transaction(action, self.a)
                tx.witnesses[index].redeemer = constr(constructor, integer(0))
                self.reject(tx, index)

    def test_authority_profile_and_signature_domain(self):
        # Settings and the quote cannot jointly substitute a different release key.
        other = fixture(3 - self.profile)
        changed = replace(self.a, terms={**self.a.terms, "attestorKey": other.terms["attestorKey"]})
        for action in ("Issue", "Accept"):
            tx = transaction(action, changed)
            tx.references = [settings(self.f, key=other.terms["attestorKey"])]
            self.reject(tx)

        # Each signature below is genuine for its own message. Only the
        # unmodified zero fact under this release can discharge its obligation.
        wrong_reset = {**self.zero["event"], "coveredReset": "ab" * 32}
        for cert in (other.cases[0], fixture(0).cases[0],
                     {**self.zero, "signature": self.f.controls["legacyPrefix"]},
                     {"event": wrong_reset, "signature": self.f.controls["otherReset"]}):
            tx = transaction("Claim", self.a)
            tx.witnesses[0].redeemer = claim(cert)
            self.reject(tx)


class IsolatedPolicy(V2Checks, Policy):
    profile = 1


class PreprodPolicy(V2Checks, Policy):
    profile = 2


if __name__ == "__main__":
    unittest.main(verbosity=2)
