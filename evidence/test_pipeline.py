"""Public CLI and source boundary tests using the retained native attestation cases."""

import copy
from io import BytesIO
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import time
import unittest
from unittest.mock import patch
from urllib.error import HTTPError

from formats import HERE, Invalid, Unavailable, digest, encoded, native, parse
import pipeline
from live_pipeline import active_datum
from policy_binding import applied_policy
from settlement import K, Preprod, check_api_version, posix_sec, preprod_slot
from test_index import header_chain, responses
from yaci_scenario import preprod_has_transaction

CASES = HERE / "fixture/pipeline"
VECTORS = parse((HERE.parent / "protocol/v1/vectors.json").read_bytes())
NAMES = {
    "context.json",
    "policy.json",
    "observation.json",
    "pins.json",
    "proofs.slots",
    "certificate.json",
    "sha256.json",
}


class Attestation(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.scope = self.root / "authority"
        (self.scope / "frozen").mkdir(parents=True)
        self.select("small")
        self.cert = self.root / "incoming.json"
        self.denied = self.root / "issued.json"

    def select(self, name):
        self.case = CASES / name
        self.proofs = self.case / "proofs.slots"
        shutil.copyfile(self.case / "policy.json", self.scope / "policy.json")
        for f in ("context.json", "observation.json", "pins.json"):
            shutil.copyfile(self.case / f, self.scope / "frozen" / f)

    def command(self, *args, code=0):
        env = {**os.environ, "K0NGO_AUTHORITY": str(self.scope)}
        env.pop("K0NGO_ATTESTOR_KEY", None)
        proc = subprocess.run(
            ["python3", HERE / "pipeline.py", *args], env=env, capture_output=True, timeout=35
        )
        self.assertEqual(proc.returncode, code, (args[0], proc.stdout))
        self.assertFalse(proc.stderr)
        result = parse(proc.stdout)
        if code:
            self.assertEqual(result["outcome"], {2: "INVALID", 3: "INDETERMINATE"}[code])
            self.assertFalse(self.denied.exists())
        return result

    def test_prospective_lookup_distinguishes_absence_from_unavailable(self):
        txid = "ab" * 32
        for reply, expected in [([], False), ([{"tx_hash": txid}], True), ({}, None),
                                ([{}], None), ([{"tx_hash": "cd" * 32}], None)]:
            with self.subTest(reply=reply), patch("yaci_scenario.koios", return_value=reply):
                self.assertIs(preprod_has_transaction(txid), expected)
        for error in (Invalid("invalid document"), Unavailable("oversized document"), TimeoutError()):
            with self.subTest(error=error), patch("yaci_scenario.koios", side_effect=error):
                self.assertIsNone(preprod_has_transaction(txid))

    def test_replay_public_prospective_purchases_and_native_epoch(self):
        archive = HERE / "fixture/financial"
        record = parse((archive / "measurements.json").read_bytes())
        release = parse((archive / "release.json").read_bytes())
        self.assertEqual(release["settlement"]["name"], "yaci")
        self.assertEqual(set(record["purchases"]), {"small", "large"})
        inc = record["inclusion"]
        block = native("native-block", data=(archive / "native-inclusion.cbor").read_bytes())
        self.assertEqual(block["slot"], inc["nativeSlot"])
        self.assertEqual(block["anchors"][inc["nativeTx"]], inc["preprodBlock"]["hash"])
        for name, purchase in record["purchases"].items():
            with self.subTest(pool=name):
                case = archive / name
                for file, expected in parse((case / "sha256.json").read_bytes()).items():
                    self.assertEqual(digest((case / file).read_bytes()), expected)
                ctx = case / "context.json"
                obs = parse((case / "observation.json").read_bytes())
                self.assertGreater(obs["activePool"]["individualPoolStake"]["numerator"], 0)
                self.assertEqual(obs["coveredHistory"]["inclusion"]["hash"], block["hash"])
                self.assertEqual(obs["preprodAnchor"]["block"]["hash"], inc["preprodBlock"]["hash"])
                scan = native("verify", ctx, digest(ctx.read_bytes()), case / "proofs.slots")
                self.assertEqual(scan["slotsChecked"], 600)
                self.assertEqual(scan["eligibleSlots"], purchase["haskellEligibleSlots"])
                self.assertEqual(scan["outcome"], purchase["native"]["outcome"])
                unit = purchase["id"] + "4b30"
                state, = [o for o in purchase["confirmedTaggedOutputs"] if any(a["unit"] == unit for a in o["amount"])]
                self.assertEqual({a["unit"]: a["quantity"] for a in state["amount"]}, {"lovelace": "20000000", unit: "1"})
                active = native("active-view", data=bytes.fromhex(state["datum"]))
                policy = parse((case / "policy.json").read_bytes())
                self.assertEqual(active["address"], state["address"])
                self.assertEqual(active["policyId"], purchase["id"])
                for key in ("deploymentId", "epoch", "pool", "attestorKey"):
                    self.assertEqual(active[key], policy[key])
                self.assertLess(int(purchase["acceptedMs"]), active["quoteUntilMs"])
                self.assertEqual(purchase["native"]["attestExit"], 3)
                self.assertFalse((case / "certificate.json").exists())

    def test_preprod_epoch_48_purchased_policies_and_unsigned_native_proofs(self):
        archive = HERE / "fixture/preprod-48"
        public = HERE.parent / "deployment/preprod"
        release = parse((public / "release.json").read_bytes())
        pilot = parse((public / "pilot.json").read_bytes())
        catalog = parse((public / "catalog.json").read_bytes())
        record = parse((archive / "measurement.json").read_bytes())
        self.assertEqual(record["deploymentId"], release["deploymentId"])
        self.assertEqual(record["epoch"], pilot["epoch"])
        inclusion = record["nativeInclusion"]
        block = native("native-block", data=bytes.fromhex(inclusion["blockCbor"]))
        anchor = record["preprodAnchor"]
        self.assertEqual(block["slot"], inclusion["slot"])
        self.assertEqual(block["anchors"][inclusion["txId"]], anchor["hash"])
        shutil.copyfile(public / "pins.json", self.scope / "release-pins.json")
        for name, count in (("small", 0), ("large", 126)):
            with self.subTest(pool=name):
                case = archive / name
                policy = parse((case / "policy.json").read_bytes())
                purchase = record["pools"][name]
                locator, = [entry for entry in catalog if entry["transactions"] == [purchase["acceptanceTx"]]]
                self.assertEqual(policy["pool"], locator["policy"]["quote"]["pool"])
                self.assertEqual(policy["pool"], pilot["pools"][name])
                self.assertEqual(policy["epoch"], str(pilot["epoch"]))
                self.assertEqual(policy["deployment"], release["deployment"])
                seed = locator["policy"]["seed"]
                self.assertEqual(applied_policy(policy, {"txId": seed["txHash"], "outputIndex": seed["outputIndex"]}),
                                 purchase["policyId"])
                observation = parse((case / "observation.json").read_bytes())
                self.assertEqual(observation["settlement"], "preprod")
                self.assertEqual(observation["preprodAnchor"]["block"], anchor)
                self.assertEqual(observation["coveredHistory"]["inclusion"]["hash"], block["hash"])
                shutil.copyfile(case / "policy.json", self.scope / "policy.json")
                for member in ("context.json", "observation.json", "pins.json"):
                    shutil.copyfile(case / member, self.scope / "frozen" / member)
                result = self.command("import", case)
                self.assertEqual(result["eligibleSlots"], purchase["eligibleSlotsHaskell"])
                self.assertEqual((result["slotsChecked"], len(result["eligibleSlots"])), (600, count))
                self.assertEqual(result["outcome"], "VALID_K_POSITIVE" if count else "VALID_K_ZERO")
                self.assertNotIn("certificateSha256", result)

    def test_both_full_scans_certificates_and_portable_archives(self):
        measured = parse((CASES / "measurements.json").read_bytes())["cases"]
        for name, want in (("small", "VALID_K_ZERO"), ("large", "VALID_K_POSITIVE")):
            self.select(name)
            r = self.command("verify", self.proofs)
            self.assertEqual(
                (r["outcome"], r["slotsChecked"], len(r["eligibleSlots"])),
                (want, 600, measured[name]["eligible"]),
            )
            self.assertEqual(r["evidenceDigest"], digest(self.proofs.read_bytes()))
            self.assertEqual(r["contextDigest"], digest((self.case / "context.json").read_bytes()))
            c = self.command("inspect", self.proofs, self.case / "certificate.json")
            out = self.root / name
            self.command("export", self.proofs, out, self.case / "certificate.json")
            self.assertEqual(set(f.name for f in out.iterdir()), NAMES)
            self.assertEqual(self.command("import", out), c)
            for k, h in parse((out / "sha256.json").read_bytes()).items():
                self.assertEqual(h, digest((out / k).read_bytes()))
            self.assertEqual(digest((out / "certificate.json").read_bytes()), c["certificateSha256"])

    def test_invalid_proofs_and_positive_suffix_cannot_issue(self):
        source = self.proofs.read_bytes()
        bad = self.root / "bad.slots"
        for name, b in {
            "wrong version": b"K0NGO-R2" + source[8:],
            "wrong context": source[:8] + bytes(32) + source[40:],
            "missing": source[:-88],
            "duplicate": source[:128] + source[40:128] + source[216:],
            "altered slot": source[:-88] + bytes(8) + source[-80:],
            "trailing": source + b"\0",
            "altered proof": source[:-80] + bytes(80),
        }.items():
            with self.subTest(name):
                bad.write_bytes(b)
                self.command("attest", bad, self.denied, code=2)
        self.select("large")
        b = self.proofs.read_bytes()
        bad.write_bytes(b[:-80] + bytes(80))
        self.command("attest", bad, self.denied, code=2)

    def test_claimant_cannot_select_signing_bytes_authority_or_node(self):
        for fields in (
            {"isZero": True},
            {"messageHex": "00"},
            {"contextUrl": "http://127.0.0.1"},
            {"attestorKey": "fc" * 32},
            {"totalActiveStake": 1},
            {"epochNonce": "00" * 32},
        ):
            self.cert.write_bytes(encoded(fields))
            self.command("attest", self.cert, self.denied, code=2)
            self.command("attest", self.proofs, self.denied, *fields.keys(), code=2)
        self.command("attest", self.proofs, self.denied, code=3)  # no provider configuration
        self.command("verify", self.root / "missing", code=3)
        self.command("verify", self.root, code=3)
        os.mkfifo(self.root / "pipe")
        self.command("verify", self.root / "pipe", code=3)

    def test_untrusted_archive_cannot_become_its_own_authority(self):
        archive = self.root / "changed"
        shutil.copytree(self.case, archive)
        for field, change in (
            ("epoch", 4),
            ("networkMagic", 1),
            ("poolStake", 1),
            ("totalActiveStake", 1),
            ("registeredVrfHash", "11" * 32),
            ("vrfPublicKey", "55" * 32),
            ("epochNonce", "66" * 32),
        ):
            with self.subTest(field):
                ctx = parse((self.case / "context.json").read_bytes())
                (archive / "context.json").write_bytes(encoded({**ctx, field: change}))
                newpin = digest((archive / "context.json").read_bytes())
                pins = parse((self.case / "pins.json").read_bytes())
                (archive / "pins.json").write_bytes(encoded({**pins, "contextSha256": newpin}))
                proof = self.proofs.read_bytes()
                (archive / "proofs.slots").write_bytes(proof[:8] + bytes.fromhex(newpin) + proof[40:])
                hashes = {k: digest((archive / k).read_bytes()) for k in NAMES - {"sha256.json"}}
                (archive / "sha256.json").write_bytes(encoded(hashes))
                self.command("import", archive, code=2)
        (archive / "private.pem").touch()
        self.command("import", archive, code=2)

    def test_authority_policy_profile_and_historical_capture(self):
        p = parse((self.scope / "policy.json").read_bytes())
        for changes in (
            {"epoch": "4"},
            {"epoch": "03"},
            {"pool": "aa" * 28},
            {"version": 2},
            {"deployment": {**p["deployment"], "settlementGenesis": "aa" * 32}},
            {"deployment": {**p["deployment"], "checkpointSlot": "1"}},
            {"url": "http://localhost"},
        ):
            with self.subTest(changes=list(changes)):
                (self.scope / "policy.json").write_bytes(encoded({**p, **changes}))
                self.command("attest", self.proofs, self.denied, code=3)
        self.select("small")
        # Gate R carries genuine historical evidence and no prospective observation.
        for src, dest in (("small.json", "context.json"), ("observation.json", "observation.json")):
            shutil.copyfile(HERE / "fixture" / src, self.scope / "frozen" / dest)
        self.command("attest", HERE / "fixture/small.slots", self.denied, code=3)

    def test_signed_integer_spelling_at_both_file_boundaries(self):
        for directory in (CASES, HERE / "fixture/financial-v2"):
            case = directory / "small"
            if directory != CASES:
                shutil.copyfile(directory / "release-pins.json", self.scope / "release-pins.json")
            shutil.copyfile(case / "policy.json", self.scope / "policy.json")
            for name in ("context.json", "observation.json", "pins.json"):
                shutil.copyfile(case / name, self.scope / "frozen" / name)
            raw = encoded(parse((case / "certificate.json").read_bytes())).rstrip()
            field = b'"result":0'
            self.assertEqual(raw.count(field), 1)
            self.cert.write_bytes(raw.ljust(8192))
            self.assertEqual(self.command("inspect", case / "proofs.slots", self.cert)["outcome"], "VALID_K_ZERO")
            for bad in (
                *(raw.replace(field, b'"result":' + v) for v in
                  (b"-0", b"0.0", b"0e0", b"-1", b"false", b"01", b"1e-9999")),
                raw.replace(field, br'"result":0,"\u0072esult":0'),
                raw.replace(field, b'"result":0,"result":0'),
                raw.replace(field, b'"res\xffult":0'),
                raw.ljust(8193),
            ):
                with self.subTest(version=directory.name, size=len(bad)):
                    self.cert.write_bytes(bad)
                    self.command("inspect", case / "proofs.slots", self.cert, code=2)
        self.assertEqual(parse(b'{"activeSlotsCoeff":0.2}')["activeSlotsCoeff"], 0.2)

    def test_certificate_schema_signature_and_authorized_outcome(self):
        good = (self.case / "certificate.json").read_bytes()
        c = parse(good)
        for name, bad in {
            "trailing": good + b"{}",
            "duplicate": good.replace(b'"result":0', b'"result":1,"result":0'),
            "extra": encoded({**c, "isZero": True}),
            "missing result": encoded(
                {**c, "event": {k: v for k, v in c["event"].items() if k != "result"}}
            ),
            "null": encoded({**c, "event": {**c["event"], "result": None}}),
            "unknown signer": encoded({**c, "event": {**c["event"], "attestorKey": "aa" * 32}}),
            "wrong version": encoded({**c, "event": {**c["event"], "verifierVersion": 2}}),
            "noncanonical integer": encoded({**c, "event": {**c["event"], "epoch": "03"}}),
            "wrong type": encoded({**c, "event": {**c["event"], "result": False}}),
            "wrong case": good.replace(b'"result"', b'"Result"'),
            "wrong signature": encoded({**c, "signature": "01" * 64}),
            "truncated signature": encoded({**c, "signature": "00" * 63}),
            "numeric slot": encoded({**c, "event": {**c["event"], "firstSlot": 1800}}),
        }.items():
            with self.subTest(name):
                self.cert.write_bytes(bad)
                self.command("inspect", self.proofs, self.cert, code=2)
        self.select("large")
        c = parse((self.case / "certificate.json").read_bytes())
        self.assertEqual(c["event"]["result"], 1)
        self.cert.write_bytes(encoded({**c, "event": {**c["event"], "result": 0}}))
        self.command("inspect", self.proofs, self.cert, code=2)
        self.command("inspect", self.proofs, CASES / "small/certificate.json", code=2)

    def test_large_and_malformed_inputs_precede_expensive_scan(self):
        sparse = self.root / "huge"
        with sparse.open("wb") as f:
            f.truncate(1024**3)
        archive = self.root / "upload"
        shutil.copytree(self.case, archive)
        (archive / "certificate.json").write_bytes(b"[]")
        hashes = parse((archive / "sha256.json").read_bytes())
        hashes["certificate.json"] = digest(b"[]")
        (archive / "sha256.json").write_bytes(encoded(hashes))
        start = time.monotonic()
        with (
            patch.dict(os.environ, {"K0NGO_AUTHORITY": str(self.scope)}),
            patch.object(pipeline, "check") as scan,
        ):
            for args in (
                ["verify", sparse],
                ["inspect", self.proofs, sparse],
                ["export", self.proofs, self.root / "out", sparse],
                ["import", archive],
            ):
                with self.assertRaises(Invalid):
                    pipeline.run(args)
            scan.assert_not_called()
        print(
            f"1 GiB sparse proof/certificate and malformed import preflight: zero native scans, {time.monotonic() - start:.3f} s"
        )

    def test_actual_conway_metadata_and_body_commitment(self):
        b = (CASES / "inclusion.cbor").read_bytes()
        hist = parse((self.case / "observation.json").read_bytes())["coveredHistory"]
        got = native("native-block", data=b)
        self.assertEqual({k: got[k] for k in hist["inclusion"]}, hist["inclusion"])
        self.assertEqual(got["anchors"][hist["inclusionTx"]], hist["anchorHash"])
        corrupt = b.replace(bytes.fromhex(hist["anchorHash"]), bytes(32))
        self.assertNotEqual(corrupt, b)
        with self.assertRaises(Invalid):
            native("native-block", data=corrupt)

    def test_native_profile_and_entire_slot_sequence_preflight(self):
        ctx_path = self.root / "context"
        original = parse((self.case / "context.json").read_bytes())
        for field, val in (
            ("slotLengthMs", 101),
            ("epochLength", 601),
            ("securityParam", 7),
            ("activeSlotsCoeff", [1, 4]),
            ("epoch", 2**32),
            ("poolStake", 0),
        ):
            ctx_path.write_bytes(encoded({**original, field: val}))
            r = subprocess.run(
                [HERE / "build/praos", "verify", ctx_path, digest(ctx_path.read_bytes()), self.proofs],
                capture_output=True,
            )
            self.assertEqual(r.returncode, 2)
        data = bytearray(self.proofs.read_bytes())
        data[48:128] = bytes(80)  # crypto would reject the first proof
        data[-88:-80] = bytes(8)  # structural preflight must find the last bad slot first
        bad = self.root / "bad.slots"
        bad.write_bytes(data)
        r = subprocess.run(
            [
                HERE / "build/praos",
                "verify",
                self.case / "context.json",
                digest((self.case / "context.json").read_bytes()),
                bad,
            ],
            capture_output=True,
        )
        self.assertEqual(
            (r.returncode, parse(r.stdout)["reason"]), (2, "incomplete or unordered slot sequence")
        )

    def test_preprod_canonicality_confirmation_and_active_binding(self):
        # Source-adapter test using only public v1 ABI vectors and deterministic history.
        p = {**VECTORS["cases"][0]["event"]}
        view = native("active-view", data=bytes.fromhex(VECTORS["abiCbor"]["active"]))
        cutoff = preprod_slot(view["quoteUntilMs"])
        opens = cutoff - 30
        txid = "13" * 32
        audit = {"policyId": view["policyId"], "acceptanceTx": txid}
        original = responses(
            cutoff, p["anchorHash"], txid, VECTORS["abiCbor"]["active"], view["policyId"], view["address"]
        )
        idx = Preprod("http://127.0.0.1")
        tx = "/txs/" + txid
        cases = [
            ("/genesis", "network_magic", 2),
            ("/blocks/slot/86400", "hash", "ab" * 32),
            ("/blocks/1001", "slot", cutoff + 1),
            ("/blocks/1001", "hash", "ab" * 32),
            ("/blocks/1001", "previous_block", "88" * 32),
            ("/blocks/1002", "hash", "11" * 32),
            ("/blocks/latest", "height", 1003),
            (tx, "valid_contract", False),
            (tx, "invalid_before", None),
            (tx, "block", "cc" * 32),
            (tx, "invalid_hereafter", str(cutoff + 1)),
            (tx + "/utxos", "outputs", []),
        ]
        for route, key, value in [(None, None, None), *cases]:
            with self.subTest(route=route, key=key):
                data = copy.deepcopy(original)
                if route:
                    data[route][key] = value
                idx.get = lambda path: data["/" + path]

                def check():
                    anchor = idx.anchor(p["anchorHash"], opens, cutoff, True)
                    return idx.acceptance(audit, p, opens, cutoff, anchor)

                if route:
                    with self.assertRaises((Unavailable, Invalid)):
                        check()
                else:
                    self.assertEqual(check()["activeOutputIndex"], 0)
        with patch("policy_binding.BLUEPRINT", self.root / "absent"):
            with self.assertRaises((Unavailable, FileNotFoundError)):
                applied_policy(p, {"txId": "00" * 32, "outputIndex": 0})

    def test_v1_depth_rechecks_linked_canonical_headers(self):
        cutoff = 141300000
        anchor = "4f" * 32
        table = header_chain(cutoff, anchor, K)
        tip = table["/blocks/latest"]
        idx = Preprod("http://localhost")
        idx.get = lambda path: table["/" + path]

        def final():
            return idx.anchor(anchor, cutoff - 100, cutoff, True)

        self.assertEqual(final()["block"]["hash"], anchor)
        page = "/blocks/" + anchor + "/next?count=100"
        rows = table[page]
        for path, value in (
            ("/blocks/latest", table["/blocks/" + str(tip["height"] - 1)]),
            ("/blocks/latest", dict(tip, hash="ff" * 32)),
            ("/blocks/latest", dict(tip, slot=cutoff + 2, time=posix_sec(cutoff + 2))),
            (page, rows[:-1]),
            (page, [dict(rows[0], previous_block="ff" * 32), *rows[1:]]),
            (page, [dict(rows[0], time=rows[0]["time"] + 1), *rows[1:]]),
            ("/blocks/" + str(tip["height"]), dict(tip, hash="ff" * 32)),
        ):
            with self.subTest(route=path), patch.dict(table, {path: value}), self.assertRaises(Unavailable):
                final()

        # The initial chain can be sound and roll back during the page walk.
        tips = iter([tip, table["/blocks/" + str(tip["height"] - 1)]])
        idx.get = lambda path: next(tips) if path == "blocks/latest" else table["/" + path]
        with self.assertRaises(Unavailable):
            final()

    def test_history_retries_only_transient_reads_within_the_budget(self):
        idx = Preprod("http://localhost")
        for code, headers, succeeds in (
            (503, {}, True), (504, {}, True), (503, {"Retry-After": "30"}, False),
            (403, {}, False), (404, {}, False), (429, {}, False),
        ):
            replies = [HTTPError("http://localhost", code, "", headers, None), BytesIO(b'{"version":"2.0.0-beta.4"}')]
            with self.subTest(code=code, headers=headers), patch.object(idx.client, "open", side_effect=replies) as read:
                if succeeds:
                    self.assertEqual(idx.api_version(), "2.0.0-beta.4")
                    self.assertEqual(read.call_count, 2)
                else:
                    with self.assertRaises(Unavailable):
                        idx.api_version()
                    self.assertEqual(read.call_count, 1)
        with patch.object(idx.client, "open", side_effect=ConnectionResetError()) as read:
            with self.assertRaises(Unavailable):
                idx.api_version()
            self.assertEqual(read.call_count, 2)
        for raw in (b"{}", b"[]", b"invalid"):
            with patch.object(idx.client, "open", return_value=BytesIO(raw)) as read, self.assertRaises(Unavailable):
                idx.api_version()
            read.assert_called_once()

    def test_supported_versions_are_bounded_semver(self):
        for version in ("2.0.0-beta.4", "2.0.0-rc.0+build.0004", "0.1.1+001"):
            check_api_version(version)
        for version in (None, 2, "", "2.0", "02.0.0", "2.0.0-beta.01", "2.0.0-", "2.0.0+",
                        "2.0.0-a..b", "2.0.0-ß", "2.0.0/a", "2.0.0\n", "2.0.0+" + "a" * 96):
            with self.subTest(version=version), self.assertRaises(Unavailable):
                check_api_version(version)

    def test_v1_provider_patch_preserves_frozen_purchase_and_audit(self):
        p, opens, cutoff = pipeline.policy_at(self.scope)
        observation = self.scope / "frozen/observation.json"
        captured = observation.read_bytes()
        obs = parse(captured)
        audit = parse((CASES / "simulated-acceptances.json").read_bytes())["small"]
        locator = {k: audit[k] for k in ("acceptanceTx", "seed")}
        (self.scope / "acceptance.json").write_bytes(encoded(locator))
        source = {"sourceDigest": "ab" * 32, "preprodUrl": "http://localhost", "coveredNode": self.scope}
        (self.scope / "frozen/source.sha256").write_text(source["sourceDigest"])
        datum = active_datum(VECTORS, p, posix_sec(cutoff) * 1000, audit["policyId"])
        table = responses(cutoff, obs["coveredHistory"]["anchorHash"], audit["acceptanceTx"],
                          datum.hex(), audit["policyId"], audit["stateAddress"])
        idx = Preprod(source["preprodUrl"])
        idx.get = lambda path: table["/" + path]
        with (
            patch.object(pipeline, "source_at", return_value=source),
            patch.object(pipeline.covered, "history", return_value=obs["coveredHistory"]),
            patch.object(pipeline, "Preprod", return_value=idx),
        ):
            for version in ("0.1.0", "0.1.1", "2.0.0-beta.4", "2.0.0+build.01"):
                table["/"]["version"] = version
                self.assertEqual(pipeline.confirm(self.scope, p, obs, opens, cutoff), (audit, {"apiVersion": version}))
            with patch.dict(table["/blocks/1001"], previous_block="cc" * 32), self.assertRaises(Unavailable):
                pipeline.confirm(self.scope, p, obs, opens, cutoff)
            for version in (None, "unknown"):
                table["/"]["version"] = version
                with self.assertRaises(Unavailable):
                    pipeline.confirm(self.scope, p, obs, opens, cutoff)
        self.assertEqual(obs, parse(captured))
        self.assertEqual(observation.read_bytes(), captured)


if __name__ == "__main__":
    unittest.main(verbosity=2)
