"""Recovery scenarios over disposable journals and an instrumented command bridge."""

from contextlib import redirect_stdout
from copy import deepcopy
from io import StringIO
import json
import os
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import k0ngo_preprod as operator
import formats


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

    def test_reserved_external_input_never_reaches_submission(self):
        for field in ("inputs", "collateral"):
            with self.subTest(field=field):
                u = self.ledger.body[field][0]
                self.s["preserve_utxos"] = [operator.utxo_ref(f"{u['txHash']}#{u['outputIndex']}")]
                operator.atomic(self.path, operator.encoded(self.s))
                with self.assertRaisesRegex(operator.Unavailable, "reserved external input"):
                    self.resume().planned("accept", "small")
                self.assertIsNone(operator.read(self.path)["pending_tx"])
                self.assertNotIn("submit", [a for a, _ in self.ledger.calls])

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
            operator.advance(self.path, self.result, True, {})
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
            operator.advance(self.path, self.result, False, {})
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


class WrappedCommands(unittest.TestCase):
    """Use disposable journal data and executable probes in place of external services."""

    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.journal = self.root / "journal.json"
        self.result = self.root / "result.json"
        fixture = operator.EVIDENCE / "fixture/v2/preprod"
        self.pins = operator.read(fixture / "release-pins.json")
        deployment = operator.read(fixture / "small/policy.json")["deployment"]
        pools = {name: operator.read(fixture / name / "policy.json")["pool"] for name in ("small", "large")}
        config = self.root / "config.json"
        config.write_text("{}")
        wallets = {role: str(self.root / role) for role in ("provider", "buyer")}
        for wallet in wallets.values():
            Path(wallet).touch(mode=0o600)
        self.key = "inert-demeter-marker"
        self.wrapper = {
            "PATH": str(self.root) + os.pathsep + os.environ.get("PATH", os.defpath),
            "DEMETER_API_KEY": self.key, "K0NGO_PREPROD_PROJECT_ID": self.key,
            "INDEXER_URL": f"https://{self.key}.invalid",
            "K0NGO_BUYER_WALLET": wallets["buyer"], "K0NGO_PROVIDER_WALLET": wallets["provider"],
            "K0NGO_PREPROD_CONFIG": str(config), "K0NGO_ATTESTOR_KEY": str(self.root / "attestor"),
            "K0NGO_TEST_WALLET": wallets["provider"], "MNEMONIC": "inert", "UNRELATED_PRIVATE_SETTING": "inert",
        }
        self.revision = "12" * 20
        codec = self.probe("praos", "assert sys.argv[1] == 'v2-deployment-id'\n"
                           f"print(json.dumps({self.pins['deploymentId']!r}))")
        binary = patch.object(formats, "BINARY", codec)
        binary.start()
        self.addCleanup(binary.stop)
        # Compute the fixture's clock without recording a wrapped invocation.
        with patch("profile_v2.deployment_id", return_value=self.pins["deploymentId"]):
            windows = operator.windows(deployment, 32)
        self.state = {
            "format": 1, "deployment_id": self.pins["deploymentId"], "pins": self.pins,
            "operator_revision": self.revision, "runtime_sha256": {"codec": "pinned fixture"},
            "phase": "capture", "worker_enabled": False, "pending_tx": None, "precommit": {"epoch": 32, "pools": pools},
            "release": {"deployment": deployment, "deploymentId": self.pins["deploymentId"], "settlement": {"name": "preprod"}},
            "budget": {"maxGrossLovelace": operator.BUDGET, "maxProspectivePolicies": 2, "committedLovelace": 0},
            "events": {n: {"pool": pool, "scope": str(self.root / (n + "-event")), "receipts": {}} for n, pool in pools.items()},
            "windows": windows, "claim_until_utc": operator.utc(windows["claimUntil"]),
            "paths": {"operator": str(operator.ROOT), "native": str(self.root), "wallets": wallets,
                      "config": str(config), "config_sha256": operator.sha(config), "attestor": None, "credential": None},
        }

    def probe(self, name, body):
        path = self.root / name
        path.write_text(f"#!{sys.executable}\nimport json, os, sys\nfrom pathlib import Path\n"
                        "with Path(__file__).with_suffix('.observed').open('a') as log:\n"
                        "    print(json.dumps(sorted(os.environ)), file=log)\n" + body + "\n")
        path.chmod(0o700)
        return path

    def observed(self, name):
        return [set(json.loads(line)) & (self.wrapper.keys() - {"PATH"})
                for line in (self.root / (name + ".observed")).read_text().splitlines()]

    def invoke(self, command):
        operator.atomic(self.journal, operator.encoded(self.state))

        def runtime():
            # Wrapper credentials have already been taken out of the process environment.
            self.assertFalse((self.wrapper.keys() - {"PATH", "UNRELATED_PRIVATE_SETTING"}) & os.environ.keys())
            return {"codec": "pinned fixture"}

        argv = ["k0ngo_preprod.py", command, "--journal", str(self.journal), "--result", str(self.result)]
        with (patch.dict(os.environ, self.wrapper, clear=True), patch.object(sys, "argv", argv),
              patch.object(operator.signal, "alarm"), patch.object(operator.signal, "signal"), patch.object(os, "umask"),
              patch.object(operator, "revision", return_value=self.revision), patch.object(operator, "runtime_pins", runtime),
              patch.object(operator, "now_ms", return_value=self.state["windows"]["cutoff"] + 15_000)):
            self.assertEqual(operator.main(), 0)
        return operator.read(self.result)

    def test_wrapped_tick_reconciles_with_provider_access_but_codec_receives_no_markers(self):
        self.state.update(phase="settlement", worker_enabled=True, roles={"buyer": "fixture-buyer"})
        self.state["precommit"]["bootSlot"] = 6
        self.state["pending_tx"] = {
            "txid": "aa" * 32, "signed": "ff", "payer": "fixture-buyer", "action": "claim",
            "invalidBefore": 100, "invalidHereafter": 240, "attempts": 1,
            "inputs": [{"txHash": "ab" * 32, "outputIndex": 0}], "collateral": [], "references": [],
            "feeLovelace": "200000", "grossLovelace": "1000000",
        }
        self.probe("node", f"assert os.environ['DEMETER_API_KEY'] == {self.key!r}\n"
                   "assert json.load(sys.stdin)['action'] == 'status'\n"
                   "print(json.dumps({'status': 'missing', 'tip': 250}))")
        report = self.invoke("tick")
        self.assertEqual(report["status"], "UNCERTAIN_TX")
        self.assertIn("near or past expiry", report["reason"])
        self.assertEqual(self.observed("praos"), [set(), set()])
        self.assertEqual(self.observed("node"), [{"DEMETER_API_KEY", "K0NGO_PREPROD_CONFIG"}])
        self.assertEqual(operator.read(self.journal), self.state)
        self.assertNotIn(self.key, self.result.read_text() + self.journal.read_text())

    def test_wrapped_advance_capture_keeps_settlement_credentials_out_of_covered_cli(self):
        entry = self.state["events"]["small"]
        entry.update(receipts={"accept": {"txid": "ac" * 32}}, policy={"seed": {"txHash": "ab" * 32, "outputIndex": 0}})
        self.state["anchor"] = {"anchor": {"hash": "ae" * 32}}
        path = self.root / "anchor.tx"
        path.write_bytes(b"inert fixture")
        self.state["native_pending"] = {"txid": "ad" * 32, "signed_path": str(path),
                                        "sha256": operator.sha(path), "attempts": 0}
        (self.root / "db/immutable").mkdir(parents=True)
        self.probe("cardano-cli", "assert sys.argv[1:4] == ['conway', 'transaction', 'submit']\n"
                   "assert sys.argv[sys.argv.index('--testnet-magic') + 1] == '731001'")
        self.assertIn("native anchor's immutable inclusion", self.invoke("advance")["reason"])
        self.assertEqual(self.observed("praos"), [set(), set()])
        self.assertEqual(self.observed("cardano-cli"), [set()])
        pending = operator.read(self.journal)["native_pending"]
        self.assertEqual((pending["attempts"], pending["txid"]), (1, self.state["native_pending"]["txid"]))

    def test_runtime_pin_mismatch_stops_before_codec(self):
        self.state["runtime_sha256"] = {}
        self.assertEqual(self.invoke("tick")["status"], "BLOCKED")
        self.assertFalse((self.root / "praos.observed").exists())

    def test_wrapped_preflight_accepts_the_single_wallet_locator(self):
        wallets = {role: str(self.root / f"wallet-{role}.json") for role in operator.ROLES}
        expected = {key: wallets[role] for role, key in operator.ROLES.items()}
        self.probe("node", "assert json.load(sys.stdin) == {'action': 'preflight'}\n"
                   f"assert {{name: os.environ[name] for name in {tuple(expected)!r}}} == {expected!r}\n"
                   f"assert os.environ['DEMETER_API_KEY'] == {self.key!r}\n"
                   "print(json.dumps({'roles': ['provider', 'buyer']}))")
        wrapper = {key: value for key, value in self.wrapper.items() if key not in expected}
        allowed = {"DEMETER_API_KEY", "K0NGO_PREPROD_CONFIG", *expected}
        argv = ["k0ngo_preprod.py", "preflight", "--as-of", "2026-12-13T07:47:53Z"]
        for index, wallet in enumerate(wallets.values(), 1):
            with (self.subTest(wallet=Path(wallet).name),
                  patch.dict(os.environ, {**wrapper, "K0NGO_TEST_WALLET": wallet}, clear=True),
                  patch.object(sys, "argv", argv), patch.object(operator.signal, "alarm"),
                  patch.object(operator.signal, "signal"), patch.object(os, "umask"),
                  patch.object(operator.Bridge, "live_history", return_value={"checked": True}),
                  patch.object(operator, "public_attestor", return_value="fixture-public-key"),
                  redirect_stdout(StringIO()) as out):
                self.assertEqual(operator.main(), 0)
                report = json.loads(out.getvalue())
                self.assertEqual(report["mesh"]["roles"], ["provider", "buyer"])
                self.assertNotIn(self.key, out.getvalue())
                self.assertEqual(self.observed("node"), [allowed] * index)

    def test_legacy_wallet_cannot_fill_missing_explicit_roles_for_startup(self):
        settings = {"K0NGO_PREPROD_CONFIG": self.wrapper["K0NGO_PREPROD_CONFIG"],
                    "K0NGO_TEST_WALLET": str(self.root / "wallet-provider.json")}
        with self.assertRaisesRegex(operator.Unavailable, "K0NGO_PROVIDER_WALLET and K0NGO_BUYER_WALLET"):
            operator.Bridge.environment(settings)

    def test_wrapped_preflight_rejects_unrecognized_and_partial_paths(self):
        settings = {"K0NGO_PREPROD_CONFIG": self.wrapper["K0NGO_PREPROD_CONFIG"]}
        for wallet in (self.root / "personal.json", self.root / "elsewhere/wallet-provider.json"):
            with self.subTest(wallet=wallet), self.assertRaises(operator.Unavailable):
                operator.Bridge.environment({**settings, "K0NGO_TEST_WALLET": str(wallet)}, preflight=True)
        settings.update(K0NGO_TEST_WALLET=str(self.root / "wallet-provider.json"),
                        K0NGO_PROVIDER_WALLET=self.wrapper["K0NGO_PROVIDER_WALLET"])
        with self.assertRaisesRegex(operator.Unavailable, "K0NGO_PROVIDER_WALLET and K0NGO_BUYER_WALLET"):
            operator.Bridge.environment(settings, preflight=True)

    def test_restarted_operator_preserves_the_pinned_wallets_and_credential_source(self):
        file = self.root / "provider.env"
        file.write_text('DEMETER_API_KEY="inert-journal-key"')
        file.chmod(0o600)
        self.state["paths"]["credential"] = str(file)
        with patch.dict(os.environ, self.wrapper, clear=True):
            settings = operator.take_operator_settings()
            bridge = operator.Bridge.from_state(self.state, settings)
            self.assertEqual(bridge.access().for_url(operator.DEMETER), "inert-journal-key")
            file.unlink()
            with self.assertRaises(operator.Unavailable):
                bridge.access()
            settings["K0NGO_BUYER_WALLET"] = self.wrapper["K0NGO_PROVIDER_WALLET"]
            with self.assertRaisesRegex(operator.Unavailable, "runner wallet path differs"):
                operator.Bridge.from_state(self.state, settings)

    def test_bridge_grants_pipeline_and_mesh_only_each_operations_inputs(self):
        with patch.dict(os.environ, self.wrapper, clear=True):
            bridge = operator.Bridge.environment(operator.take_operator_settings())
            with patch.object(operator, "child", return_value=(0, b"{}")) as child:
                for action in ("anchor", "freeze", "attest", "prove", "verify"):
                    bridge.pipeline(self.root, action)
                    expected = {"PATH": self.wrapper["PATH"], "K0NGO_AUTHORITY": str(self.root)}
                    if action in ("anchor", "freeze", "attest"):
                        expected["K0NGO_PREPROD_PROJECT_ID"] = self.key
                    if action == "attest":
                        expected["K0NGO_ATTESTOR_KEY"] = self.wrapper["K0NGO_ATTESTOR_KEY"]
                    self.assertEqual(child.call_args.kwargs["env"], expected)
                for action, roles in (("preflight", ("buyer", "provider")), ("offer", ("provider",)),
                                      ("accept", ("buyer",)), ("status", ())):
                    bridge.mesh(action)
                    expected = {k: self.wrapper[k] for k in ("PATH", "K0NGO_PREPROD_CONFIG", "DEMETER_API_KEY")}
                    for role in roles:
                        key = operator.ROLES[role]
                        expected[key] = self.wrapper[key]
                    self.assertEqual(child.call_args.kwargs["env"], expected)


if __name__ == "__main__":
    unittest.main()
