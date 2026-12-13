"""Recovery scenarios over disposable journals and an instrumented command bridge."""

from copy import deepcopy
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import k0ngo_preprod as operator


class Ledger:
    def __init__(self, path):
        self.journal = path
        self.calls = []
        self.tip = 120
        self.indexed = None
        self.failure = None
        self.deferred = None
        self.build_failure = None
        self.body = {"txid": "ab" * 32, "signed": "ff", "payer": "buyer", "grossLovelace": "1000000",
                     "feeLovelace": "200000", "invalidBefore": 100, "invalidHereafter": 240,
                     "inputs": [{"txHash": "ef" * 32, "outputIndex": 0, "address": "buyer"}],
                     "collateral": [{"txHash": "cd" * 32, "outputIndex": 0, "address": "buyer"}],
                     "references": [], "outputs": []}

    def mesh(self, action, **payload):
        self.calls.append((action, deepcopy(payload)))
        if action == "status":
            return self.indexed or {"status": "missing", "tip": self.tip}
        if action == "submit":
            # An external process can observe both reservations before the POST.
            disk = operator.read(self.journal)
            pending = payload["pending"]
            assert disk["pending_tx"] == pending and pending["attempts"] >= 1
            assert disk["budget"]["committedLovelace"] == int(pending["grossLovelace"])
            if self.failure:
                raise self.failure
            if self.deferred:
                return {"status": "deferred", "reason": self.deferred}
            return {"status": "submitted", "txid": pending["txid"]}
        if self.build_failure:
            raise self.build_failure
        return deepcopy(self.body)


class Recovery(unittest.TestCase):
    def setUp(self):
        self.temp = TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        parent = Path(self.temp.name)
        self.path = parent / "journal.json"
        self.result = parent / "result.json"
        self.ledger = Ledger(self.path)
        self.at = 1_800_000_000_000
        now = patch.object(operator, "now_ms", side_effect=lambda: self.at)
        now.start()
        self.addCleanup(now.stop)
        slot = patch.object(operator, "preprod_slot", return_value=120)
        slot.start()
        self.addCleanup(slot.stop)
        self.s = {
            "format": 1, "deployment_id": "ab" * 32, "phase": "startup", "claim_until_utc": operator.utc(self.at + 200000),
            "pending_tx": None, "worker_enabled": False,
            "release": {}, "pins": {}, "roles": {"buyer": "buyer", "provider": "provider"},
            "precommit": {"bootSlot": 2, "epoch": 32}, "receipts": {},
            "events": {"small": {"receipts": {}, "policy": {"seed": {}}, "pool": "small"},
                       "large": {"receipts": {}, "policy": {"seed": {}}, "pool": "large"}},
            "paths": {"native": str(parent)},
            "windows": {"cutoff": self.at + 60000, "settlementCutoffSlot": 240, "claimFrom": self.at + 100000,
                        "claimUntil": self.at + 200000},
            "budget": {"committedLovelace": 0},
        }
        operator.atomic(self.path, operator.encoded(self.s), create=True)

    def resume(self):
        return operator.Operator(self.path, operator.read(self.path), self.ledger)

    def confirmation(self):
        return {"status": "confirmed", "hash": self.ledger.body["txid"], "block": "aa" * 32, "slot": "210"}

    def test_crash_before_submit_keeps_the_exact_body(self):
        # Hard stop after saving the attempt but before the transport returns.
        self.ledger.failure = KeyboardInterrupt()
        with self.assertRaises(KeyboardInterrupt):
            self.resume().planned("accept", "small")
        self.ledger.failure = None
        self.at += 46_000
        self.assertEqual(self.resume().step(False)["status"], "WAITING_EXTERNAL")
        sends = [data["pending"] for action, data in self.ledger.calls if action == "submit"]
        self.assertEqual([p["attempts"] for p in sends], [1, 2])
        self.assertEqual(len({(p["signed"], p["txid"]) for p in sends}), 1)
        self.assertEqual([action for action, _ in self.ledger.calls].count("accept"), 1)

    def test_crash_after_persist_before_first_attempt_can_retire_unsent_body(self):
        with patch.object(operator.Operator, "reconcile", side_effect=KeyboardInterrupt):
            with self.assertRaises(KeyboardInterrupt):
                self.resume().planned("accept", "small")
        self.ledger.tip = 240
        self.assertEqual(self.resume().step(False)["status"], "WAITING_EXTERNAL")
        state = operator.read(self.path)
        self.assertIsNone(state["pending_tx"])
        self.assertEqual(state["retired_unsent"][0]["attempts"], 0)
        self.assertEqual(state["budget"]["committedLovelace"], 0)
        self.assertTrue(all(action != "submit" for action, _ in self.ledger.calls))

    def test_timeout_after_submit_and_delayed_index_then_restart(self):
        self.ledger.failure = operator.OperationError("submit timed out")
        self.assertEqual(self.resume().planned("accept", "small")["status"], "UNCERTAIN_TX")
        self.at += 5_000
        self.assertEqual(self.resume().step(False)["status"], "UNCERTAIN_TX")
        self.ledger.indexed = self.confirmation()
        self.assertEqual(self.resume().step(False)["status"], "WAITING_EXTERNAL")
        s = operator.read(self.path)
        self.assertIsNone(s["pending_tx"])
        self.assertEqual(s["events"]["small"]["receipts"]["accept"]["confirmation"], self.confirmation())
        self.assertEqual([action for action, _ in self.ledger.calls].count("submit"), 1)

    def test_pre_send_deferral_keeps_same_body_and_does_not_count_as_send(self):
        self.ledger.deferred = "inputs"
        self.assertEqual(self.resume().planned("accept", "small")["status"], "WAITING_EXTERNAL")
        s = operator.read(self.path)
        self.assertEqual(s["pending_tx"]["attempts"], 0)
        self.at += 46_000
        self.ledger.deferred = None
        self.assertEqual(self.resume().step(False)["status"], "WAITING_EXTERNAL")
        self.assertEqual(operator.read(self.path)["pending_tx"]["txid"], s["pending_tx"]["txid"])

    def test_expiry_of_attempted_body_does_not_authorize_replacement(self):
        self.resume().planned("accept", "small")
        self.ledger.tip = 240
        self.assertEqual(self.resume().step(False)["status"], "UNCERTAIN_TX")
        self.assertEqual(operator.read(self.path)["pending_tx"]["txid"], self.ledger.body["txid"])

    def test_duplicate_inputs_missed_cutoff_and_budget_fail_before_submission(self):
        for change, message in (
            ({"collateral": self.ledger.body["inputs"]}, "duplicate"),
            ({"invalidHereafter": 241}, "cutoff"), ({"grossLovelace": "250000001"}, "gross"),
        ):
            with self.subTest(change=change), patch.dict(self.ledger.body, change):
                with self.assertRaisesRegex(operator.Unavailable, message):
                    self.resume().planned("accept", "small")
        self.assertTrue(all(action != "submit" for action, _ in self.ledger.calls))
        self.assertIsNone(operator.read(self.path)["pending_tx"])

    def test_timed_out_earlier_than_signing_autonomously_retries(self):
        self.ledger.build_failure = operator.OperationError("Mesh expire unavailable (LIVE_WINDOW_NOT_OPEN)")
        self.assertEqual(self.resume().planned("expire", "small")["status"], "WAITING_EXTERNAL")
        self.ledger.build_failure = None
        self.ledger.body["payer"] = "provider"
        self.assertEqual(self.resume().planned("expire", "small")["status"], "WAITING_EXTERNAL")

    def test_missed_second_purchase_still_captures_first(self):
        self.s["events"]["small"]["receipts"]["accept"] = {"txid": "fe" * 32}
        self.at = self.s["windows"]["cutoff"]
        op = operator.Operator(self.path, self.s, self.ledger)
        with patch.object(op, "capture", return_value={"status": "WAITING_EXTERNAL"}) as capture:
            op.startup()
        capture.assert_called_once()
        self.assertEqual(operator.read(self.path)["phase"], "capture")
        self.assertIn("fewer than two", operator.read(self.path)["incomplete"])

    def test_2159_does_not_start_claim_2160_does(self):
        e = self.s["events"]["small"]
        e["receipts"]["accept"] = {"txid": "aa" * 32}
        e["scan"] = {"outcome": "VALID_K_ZERO"}
        self.at = self.s["windows"]["claimFrom"]
        op = operator.Operator(self.path, self.s, self.ledger)
        p = self.path.with_name("certificate.json")
        operator.write_once(p, {"certificate": "synthetic test"})
        with patch.object(op, "attest", return_value=2159), patch.object(op, "planned") as planned:
            result = op.settle()
            self.assertEqual(result["status"], "WAITING_EXTERNAL")
            self.assertIn("2159/2160", result["reason"])
            planned.assert_not_called()
        def issue(entry):
            entry["certificate"] = {"path": str(p), "sha256": operator.sha(p)}
            return 2160
        with patch.object(op, "attest", side_effect=issue), patch.object(op, "planned") as planned:
            op.settle()
            planned.assert_called_once_with("claim", "small", policy=e["policy"], certificate=operator.read(p))

    def test_complete_requires_both_terminal_transactions_to_still_be_canonical(self):
        self.at = self.s["windows"]["claimUntil"]
        self.s["phase"] = "settlement"
        entries = [
            ("small", "claim", "VALID_K_ZERO", "a1" * 32),
            ("large", "expire", "VALID_K_POSITIVE", "a2" * 32),
        ]
        for name, action, outcome, txid in entries:
            e = self.s["events"][name]
            p = self.path.with_name(name + "-certificate.json")
            audit = self.path.with_name(name + "-audit.json")
            for file in (p, audit):
                operator.write_once(file, {"kind": "disposable state-machine fixture"})
            e.update(scan={"outcome": outcome}, certificate={"path": str(p), "sha256": operator.sha(p),
                     "audit": str(audit), "audit_sha256": operator.sha(audit)})
            e["receipts"] = {"accept": {}, action: {"txid": txid, "confirmation": {"block": "a3" * 32}}}
        op = operator.Operator(self.path, self.s, self.ledger)
        seen = {"status": "confirmed", "block": "a3" * 32}
        with patch.object(op, "mesh", side_effect=[seen, {"status": "missing"}]):
            self.assertEqual(op.settle()["status"], "UNCERTAIN_TX")
        with patch.object(op, "mesh", side_effect=[seen, seen]):
            result = op.settle()
        self.assertEqual(result["status"], "COMPLETE")
        self.assertEqual(operator.read(self.path)["phase"], "complete")
        self.assertEqual(len(result["evidence"]), 4)

    def test_tick_emits_runner_report_when_disabled(self):
        with patch.object(operator, "inspect_state"), patch.object(operator.Bridge, "from_state") as bridge:
            bridge.return_value.wallets = {}
            operator.advance(self.path, self.result, True)
        got = operator.read(self.result)
        self.assertEqual(set(got), {"format", "deployment_id", "status", "reason", "evidence",
                                    "next_check_utc", "claim_until_utc"})
        self.assertEqual(got["status"], "BLOCKED")
        self.assertEqual(got["evidence"], [str(self.path)])
        self.assertEqual(self.result.stat().st_mode & 0o777, 0o600)

    def test_wrong_network_fails_without_opening_a_wallet(self):
        # Test the persisted admission guard independently of provider failures.
        self.s["release"] = {"deployment": {"version": 2, "profile": 1}, "settlement": {"name": "yaci"}}
        self.s["operator_revision"] = "aa" * 20
        self.s["paths"]["operator"] = str(operator.ROOT)
        operator.atomic(self.path, operator.encoded(self.s))
        with patch.object(operator, "revision", return_value=self.s["operator_revision"]), \
             patch.object(operator, "windows", return_value=self.s["windows"]), \
             patch.object(operator.Bridge, "from_state") as bridge:
            operator.advance(self.path, self.result, False)
        self.assertEqual(operator.read(self.result)["status"], "BLOCKED")
        bridge.assert_not_called()

    def test_plan_preserves_native_and_preprod_boundaries(self):
        t = self.at
        got = operator.plan(t - 1_788_000, t, t + 192_000, t + 86_592_000, t + 40_000)
        self.assertEqual(got["nativeE2FromUtc"], operator.utc(t + 12000))
        self.assertEqual(got["lastNativeSubmissionTargetUtc"], operator.utc(t + 60000))
        self.assertEqual(got["nativeE2UntilUtc"], operator.utc(t + 72000))
        self.assertEqual(got["claimHeadroomSeconds"], 17220)
        self.assertFalse(got["firstExpiryFitsDeadline"])


if __name__ == "__main__":
    unittest.main()
