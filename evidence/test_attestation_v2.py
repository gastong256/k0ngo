"""Checks at v2 CLI, history and signing boundaries. All simulated readers are local to tests."""

import copy
import os
from pathlib import Path
import shutil
import tempfile
import unittest
from unittest.mock import patch

from formats import HERE, Invalid, Unavailable, encoded, parse, digest
import history_v2
from live_pipeline import active_datum, check_cancellation
import pipeline
from policy_binding import applied_policy
from preprod_access import DEMETER
from profile_v2 import windows
from test_index import add_purchase, header_chain, index_server, yaci_history

FIXTURES = HERE / "fixture/v2"


def load(path):
    return parse(path.read_bytes())


class AttestationV2(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        (self.root / "frozen").mkdir()
        env = patch.dict(os.environ, {"K0NGO_AUTHORITY": str(self.root)})
        env.start()
        self.addCleanup(env.stop)
        self.denied = self.root / "denied.json"

    def select(self, profile, name):
        folder = FIXTURES / profile
        self.case = folder / name
        self.policy = load(self.case / "policy.json")
        self.proofs = self.case / "proofs.slots"
        shutil.copyfile(folder / "release-pins.json", self.root / "release-pins.json")
        shutil.copyfile(self.case / "policy.json", self.root / "policy.json")
        for f in ("context.json", "observation.json", "pins.json"):
            shutil.copyfile(self.case / f, self.root / "frozen" / f)

    def test_native_archives_and_portable_signatures(self):
        for profile in ("yaci", "preprod"):
            for name in ("large", "small"):
                self.select(profile, name)
                cert = load(self.case / "certificate.json")
                result = pipeline.run(["import", self.case])
                self.assertEqual(result["slotsChecked"], 600)
                self.assertEqual(cert["event"]["result"], int(bool(result["eligibleSlots"])))
                self.assertEqual(
                    result, pipeline.run(["inspect", self.proofs, self.case / "certificate.json"])
                )
                self.assertEqual(
                    cert["event"]["contextDigest"], digest((self.case / "context.json").read_bytes())
                )

    def test_public_input_authority_and_signature_checked_before_scan(self):
        self.select("preprod", "small")
        sparse = self.root / "large"
        with sparse.open("wb") as f:
            f.truncate(2**30)
        other = FIXTURES / "yaci/small/certificate.json"
        cert = load(self.case / "certificate.json")
        path = self.root / "certificate.json"
        with patch.object(pipeline, "check", side_effect=AssertionError("unexpected epoch scan")) as scan:
            for data in (
                other.read_bytes(),
                b'{"event":null,"event":null}',
                b"{}\x00",
                encoded({**cert, "extra": False}),
                encoded({**cert, "signature": "00" * 64}),
                *[
                    encoded({**cert, "event": {**cert["event"], key: value}})
                    for key, value in (
                        ("profile", 1),
                        ("version", 1),
                        ("attestorKey", "bb" * 32),
                        ("epoch", "4"),
                        ("nonce", "ab" * 32),
                        ("pool", False),
                        ("result", True),
                        ("result", 1),
                    )
                ],
            ):
                path.write_bytes(data)
                with self.assertRaises(Invalid):
                    pipeline.run(["inspect", self.proofs, path])
            archive = self.root / "archive"
            shutil.copytree(self.case, archive)
            (archive / "certificate.json").write_bytes(b"[]")
            manifest = load(archive / "sha256.json")
            (archive / "sha256.json").write_bytes(encoded({**manifest, "certificate.json": digest(b"[]")}))
            for args in (
                ["import", archive],
                ["inspect", self.proofs, sparse],
                ["verify", sparse],
                ["attest", self.proofs, self.denied, "--isZero"],
                ["attest", self.proofs, self.denied, "--contextUrl", "http://127.0.0.1"],
            ):
                with self.assertRaises(Invalid):
                    pipeline.run(args)
            scan.assert_not_called()
        self.assertFalse(self.denied.exists())

    def test_no_issuance_from_wrong_authority_invalid_or_unavailable_input(self):
        self.select("preprod", "large")
        b = self.proofs.read_bytes()
        bad = self.root / "bad"
        with patch.object(pipeline, "sign", side_effect=AssertionError("unexpected signing request")):
            for wire in (
                b[:-88],
                b + b"X",
                b[:128] + b[40:128] + b[216:],
                b[:-80] + bytes(80),
                b[:8] + bytes(32) + b[40:],
                encoded({"isZero": True, "messageHex": "00"}),
            ):
                bad.write_bytes(wire)
                with self.assertRaises(Invalid):
                    pipeline.run(["attest", bad, self.denied])
            with self.assertRaises(Unavailable):
                pipeline.run(["attest", self.proofs, self.denied])
            pins = self.root / "release-pins.json"
            trusted = load(pins)
            for key, value in (
                ("profile", True),
                ("profile", 1),
                ("attestorKey", "44" * 32),
                ("templateHash", "aa" * 28),
                ("deploymentId", "aa" * 32),
            ):
                pins.write_bytes(encoded({**trusted, key: value}))
                with self.assertRaises(Unavailable):
                    pipeline.run(["attest", self.proofs, self.denied])
            pins.write_bytes(encoded(trusted))
            p = self.root / "policy.json"
            for extra in ({"isZero": True}, {"contextUrl": "http://127.0.0.1"}, {"epochNonce": "aa" * 32}):
                p.write_bytes(encoded({**self.policy, **extra}))
                with self.assertRaises(Unavailable):
                    pipeline.run(["attest", self.proofs, self.denied])
            shutil.copyfile(HERE / "fixture/pipeline/small/policy.json", p)
            with self.assertRaises(Unavailable):
                pipeline.run(["attest", self.proofs, self.denied])
        self.assertFalse(self.denied.exists())

    def histories(self, local):
        profile = "yaci" if local else "preprod"
        self.select(profile, "small")
        d = self.policy["deployment"]
        data = FIXTURES / profile
        audit = load(data / "measurements.json")["cases"]["small"]["acceptance"]
        if (HERE.parent / "blueprint/plutus.json").exists():
            self.assertEqual(applied_policy(self.policy, audit["seed"]), audit["policyId"])
            self.assertNotEqual(
                applied_policy(self.policy, {**audit["seed"], "outputIndex": 33}), audit["policyId"]
            )
        loc = {k: audit[k] for k in ("seed", "acceptanceTx")}
        (self.root / "acceptance.json").write_bytes(encoded(loc))
        # History tests exercise the reader independently of the optional central build.
        # The live CLI roundtrip always derives H from Aiken and the real blueprint.
        binding = patch.object(history_v2, "applied_policy", return_value=audit["policyId"])
        binding.start()
        self.addCleanup(binding.stop)
        w = windows(d, int(self.policy["epoch"]))
        config = self.root / "config.json"
        config.write_bytes(
            encoded(
                {"ShelleyGenesisHash": history_v2.PREPROD_GENESIS, "ByronGenesisHash": history_v2.BYRON}
            )
        )
        s = {"preprodApi": "blockfrost", "preprodUrl": "http://127.0.0.1:1", "preprodConfig": str(config)}
        if local:
            s["yaciGenesis"] = str(data / "simulated-shelley-genesis.json")
        (self.root / "history.json").write_bytes(encoded(s))
        env = patch.dict(
            os.environ, {"INDEXER_URL": "http://127.0.0.1:2", "OGMIOS_URL": "http://127.0.0.1:3"}
        )
        env.start()
        self.addCleanup(env.stop)
        h = history_v2.Histories(self.root, self.policy)
        obs = load(self.case / "observation.json")
        target = w["entropyTargetSlot"] - 1
        entropy = header_chain(target, obs["coveredHistory"]["anchorHash"], 6 if local else 2160)
        settlement = yaci_history(d, audit["block"]["slot"]) if local else entropy
        h.entropy.get = lambda route: entropy["/" + route]
        h.settlement.get = lambda route: settlement["/" + route]
        if local:
            h.settlement.clock.query = lambda method: settlement["POST " + method]
        datum = active_datum(
            load(HERE.parent / "protocol/v1/vectors.json"), self.policy, w["cutoff"], audit["policyId"]
        )
        add_purchase(
            settlement,
            local,
            audit["acceptanceTx"],
            audit["policyId"],
            datum,
            audit["stateAddress"],
            w["settlementCutoffSlot"],
        )
        # Use the test index's selected parent/height; the published observation retains the actual capture separately.
        obs["preprodAnchor"] = h.anchor(obs["coveredHistory"])
        return h, obs, audit, settlement, entropy

    def test_first_entropy_observation_is_stable(self):
        h, _, _, _, table = self.histories(False)
        table["/blocks/latest"] = table["/blocks/1002"]
        first = h.reveal()
        self.assertEqual(first, h.reveal())
        self.assertLess(first["parent"]["slot"], first["targetSlot"])
        self.assertGreaterEqual(first["anchor"]["slot"], first["targetSlot"])
        table["/blocks/1001"] = {**table["/blocks/1001"], "hash": "00" * 32}
        with self.assertRaises(Unavailable):
            h.reveal()

    def test_local_pipeline_anchors_only_on_the_selected_demeter_source(self):
        _, _, _, _, table = self.histories(True)
        path = self.root / "history.json"
        source = {**load(path), "preprodUrl": DEMETER}
        path.write_bytes(encoded(source))
        table["/blocks/latest"] = table["/blocks/1002"]
        # Synthetic header responses exercise the same dispatch and history files as the strict run.
        def mock_get(reader, route):
            self.assertEqual(reader.endpoint, DEMETER)
            self.assertEqual(reader.headers["project_id"], "preprod-test-only")
            return table["/" + route]
        with (patch.object(history_v2.EntropyIndex, "get", mock_get),
              patch.dict(os.environ, K0NGO_PREPROD_PROJECT_ID="preprod-test-only")):
            found = pipeline.cli(["--demeter", "anchor"])
        self.assertEqual(found["anchor"]["hash"], table["/blocks/1002"]["hash"])
        self.assertLess(found["parent"]["slot"], found["targetSlot"])
        self.assertGreaterEqual(found["anchor"]["slot"], found["targetSlot"])
        original = (self.root / "entropy-seen.json").read_bytes()
        path.write_bytes(encoded({**source, "preprodApi": "koios", "preprodUrl": "https://preprod.koios.rest/api/v1"}))
        with patch.dict(os.environ, K0NGO_PREPROD_PROJECT_ID="preprod-test-only"), self.assertRaises(Unavailable):
            pipeline.cli(["--demeter", "anchor"])
        self.assertEqual(original, (self.root / "entropy-seen.json").read_bytes())

    def test_cancellation_and_bounded_history_timeout_publish_nothing(self):
        self.select("preprod", "small")
        d = self.policy["deployment"]
        w = windows(d, int(self.policy["epoch"]))
        obs = load(self.case / "observation.json")
        table = header_chain(w["entropyTargetSlot"] - 1, obs["coveredHistory"]["anchorHash"], 2160)
        with index_server(table) as url:
            (self.root / "history.json").write_bytes(
                encoded({"preprodApi": "blockfrost", "preprodUrl": url, "preprodConfig": "config.json"})
            )
            (self.root / "config.json").write_bytes(
                encoded(
                    {"ShelleyGenesisHash": history_v2.PREPROD_GENESIS, "ByronGenesisHash": history_v2.BYRON}
                )
            )
            (self.root / "sources.json").write_bytes(
                encoded(
                    {
                        "coveredNode": "unavailable",
                        "vrfVkey": "key.vkey",
                        "bootSlot": 1,
                        "inclusionSlot": obs["coveredHistory"]["inclusion"]["slot"],
                        "inclusionTx": obs["coveredHistory"]["inclusionTx"],
                    }
                )
            )
            s = pipeline.source_at(self.root, 2)
            h = history_v2.Histories(self.root, self.policy)
            (self.root / "frozen/source.sha256").write_text(
                digest(encoded([s["sourceDigest"], h.source_digest]))
            )
            env = {
                k: v
                for k, v in os.environ.items()
                if k not in ("K0NGO_ATTESTOR_KEY", "K0NGO_PREPROD_PROJECT_ID")
            }
            check_cancellation(env, table, self.proofs, self.denied)

    def test_local_first_read_then_canonical_recheck(self):
        h, obs, audit, settlement, _ = self.histories(True)
        w = h.w
        (route,) = [k for k in settlement if k.startswith("/addresses")]
        (row,) = settlement[route]
        with patch.object(history_v2, "now_ms", return_value=w["cutoff"] - 1):
            for altered in (
                [],
                [{**row, "output_index": 1}],
                [{**row, "inline_datum": "01"}],
                [{**row, "block": "de" * 32}],
                [{**row, "amount": row["amount"][:1]}],
            ):
                settlement[route] = altered
                with self.assertRaises(Unavailable):
                    h.observe()
            settlement[route] = [row]
            with (
                patch.object(history_v2, "now_ms", return_value=w["cutoff"]),
                self.assertRaises(Unavailable),
            ):
                h.observe()
            receipt = h.observe()
        self.assertEqual(receipt["observedAtMs"], w["cutoff"] - 1)
        del settlement[route]  # The policy can already have spent the Active output.
        proof, depth = h.confirmed(obs)
        self.assertEqual(proof["payoutLovelace"], "20000000")
        self.assertEqual(proof["quoteUntilMs"], w["cutoff"])
        self.assertIn(proof["beneficiaryCbor"], proof["activeDatumCbor"])
        self.assertEqual(digest(bytes.fromhex(proof["activeDatumCbor"])), proof["activeDatumSha256"])
        self.assertEqual(
            (proof["observedAtMs"], proof["policyId"], depth["depth"]),
            (receipt["observedAtMs"], audit["policyId"], 6),
        )
        with (
            patch.object(history_v2, "now_ms", return_value=w["claimFrom"] - 1),
            self.assertRaises(Unavailable),
        ):
            h.confirmed(obs)
        for route, field, replacement in (
            ("/blocks/1", "hash", "ab" * 32),
            ("/blocks/2", "previous_block", "ab" * 32),
            ("/txs/" + audit["acceptanceTx"], "ttl", w["settlementCutoffSlot"] + 1),
        ):
            previous = settlement[route]
            settlement[route] = {**previous, field: replacement}
            with self.assertRaises((Invalid, Unavailable)):
                h.confirmed(obs)
            settlement[route] = previous
        (path,) = (self.root / "observed").iterdir()
        path.unlink()
        with self.assertRaises(FileNotFoundError):
            h.confirmed(obs)
        (self.root / "acceptance.json").write_bytes(encoded(audit))
        with self.assertRaises(Invalid):
            h.confirmed(obs)

    def test_local_era_horizon_and_provider_consistency(self):
        h, _, audit, table, _ = self.histories(True)
        cp, tip = table["/blocks/1"], table["/blocks/latest"]
        (era,) = table["POST queryLedgerState/eraSummaries"]
        start, end = era["start"], era["end"]
        clock = "POST queryLedgerState/eraSummaries"
        with patch.object(history_v2, "now_ms", return_value=h.w["cutoff"] - 1):
            for route, value in (
                (clock, []),
                (clock, [{**era, "start": {**start, "slot": end["slot"]}}]),
                (clock, [{**era, "end": {"slot": tip["slot"] + 1, "time": {"seconds": tip["slot"] + 1}}}]),
                (clock, [{**era, "end": {**end, "time": {"seconds": 1}}}]),
                (
                    clock,
                    [{**era, "parameters": {**era["parameters"], "slotLength": {"milliseconds": 2000}}}],
                ),
                (clock, [{k: v for k, v in era.items() if k != "end"}, era]),
                ("POST queryNetwork/startTime", "2020-01-01T00:00:00Z"),
                ("POST queryNetwork/tip", {"id": tip["hash"], "slot": tip["slot"] + 1}),
                ("/blocks/latest", {**tip, "hash": cp["hash"]}),
                ("/blocks/latest", {**tip, "height": 3}),
            ):
                with (
                    self.subTest(route=route),
                    patch.dict(table, {route: value}),
                    self.assertRaises((Invalid, Unavailable)),
                ):
                    h.observe()
            with patch.dict(table, {clock: [{k: v for k, v in era.items() if k != "end"}]}):
                self.assertEqual(h.observe()["acceptanceTx"], audit["acceptanceTx"])

    def test_native_inclusion_and_both_depth_boundaries(self):
        for local, depth in ((False, 2160), (True, 6)):
            h, obs, _, _, table = self.histories(local)
            if local:
                with patch.object(history_v2, "now_ms", return_value=h.w["cutoff"] - 1):
                    h.observe()
            proof, stability = h.confirmed(obs)
            self.assertEqual(stability["depth"], depth)
            tip = table["/blocks/latest"]
            table["/blocks/latest"] = table[f"/blocks/{1002 + depth - 1}"]
            with self.assertRaises(history_v2.PendingDepth) as pending:
                h.confirmed(obs)
            self.assertEqual((pending.exception.available, pending.exception.required), (depth - 1, depth))
            table["/blocks/latest"] = tip
            self.assertEqual(h.confirmed(obs)[1]["depth"], depth)
            route = next(k for k in table if obs["coveredHistory"]["anchorHash"] + "/next" in k)
            saved = table[route]
            table[route] = [dict(saved[0], previous_block="ff" * 32), *saved[1:]]
            with self.assertRaises(Unavailable):
                h.confirmed(obs)
            table[route] = saved
            wrong = copy.deepcopy(obs)
            wrong["coveredHistory"]["descendant"] = wrong["coveredHistory"]["inclusion"]
            with self.assertRaises(Unavailable):
                h.confirmed(wrong)
            if not local:
                route = "/blocks/" + proof["block"]["hash"] + "/next?count=1"
                table[route] = []
                with self.assertRaises(Unavailable):
                    h.confirmed(obs)

    def test_anchor_refresh_keeps_frozen_provenance_and_rechecks_chain_identity(self):
        h, obs, _, _, table = self.histories(False)
        captured = encoded(obs)
        for version in ("0.1.1", "2.0.0-beta.4+build.001"):
            table["/"]["version"] = version
            _, confirmation = h.confirmed(obs)
            self.assertEqual(confirmation["apiVersion"], version)
            self.assertEqual(confirmation["depth"], 2160)
            self.assertEqual(encoded(obs), captured)
        frozen = obs["preprodAnchor"]
        self.assertEqual(frozen["apiVersion"], "0.1.0")
        with patch.dict(frozen, apiVersion="2.0.0-beta.4"):
            self.assertEqual(h.confirmed(obs)[1]["apiVersion"], version)
        for obj, key, value in (
            (frozen["block"], "hash", "01" * 32), (frozen["parent"], "slot", frozen["parent"]["slot"] - 1),
            (frozen, "checkpointHash", "02" * 32), (frozen, "sourceApi", "koios"),
            (frozen, "apiVersion", "unknown"), (table["/"], "version", None),
            (table["/genesis"], "network_magic", 2),
        ):
            with self.subTest(key=key), patch.dict(obj, {key: value}), self.assertRaises(Unavailable):
                h.confirmed(obs)


if __name__ == "__main__":
    unittest.main(verbosity=2)
