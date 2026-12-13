"""Prospective source selection, authenticated transport and subprocess isolation."""

from io import BytesIO
from urllib.error import HTTPError
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

from formats import PREPROD_GENESIS, Unavailable, encoded
from history_v2 import BYRON, EntropyIndex
import pipeline
from preprod_access import BLOCKFROST, DEMETER, demeter_access
from settlement import HistoryIndex, NoRedirect, posix_sec
from test_index import header_chain
import yaci_scenario as scenario


class ProspectiveHistory(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.config = self.root / "config.json"
        self.config.write_bytes(encoded({"ByronGenesisHash": BYRON, "ShelleyGenesisHash": PREPROD_GENESIS}))
        self.file = self.root / "operator.env"
        self.key = "preprod-fixture-key"
        self.contents = 'DEMETER_API_KEY=' + json.dumps(self.key) + '\n'
        self.file.write_text("# local data\n\n" + self.contents)
        self.file.chmod(0o600)
        self.table = header_chain(100000, "bc" * 32, 1)
        self.table["/"]["version"] = "2.0.0-beta.4"
        self.tip = self.table["/blocks/latest"]
        self.now = posix_sec(self.tip["slot"]) * 1000
        env = patch.dict(os.environ)
        env.start()
        self.addCleanup(env.stop)
        for name in ("K0NGO_PREPROD_PROJECT_ID", "DEMETER_API_KEY", "K0NGO_TEST_PREPROD_ENV_FILE"):
            os.environ.pop(name, None)

    def get_row(self, route):
        return self.table["/" + route]

    def test_select_and_record_both_sources_before_native_setup(self):
        with (patch.object(HistoryIndex, "get", side_effect=self.get_row),
              patch.object(scenario, "now_ms", return_value=self.now)):
            source, access, receipt = scenario.prepare_history(self.root, self.config, self.root / "yaci", self.file)
        self.assertEqual(source, {"preprodApi": "blockfrost", "preprodUrl": DEMETER})
        self.assertEqual(access.for_url(DEMETER), self.key)
        self.assertEqual([receipt["apiVersion"], receipt["tip"]["height"]], ["2.0.0-beta.4", self.tip["height"]])
        self.assertNotIn(self.key, repr((source, access, receipt)))
        for name, _ in scenario.POOLS:
            self.assertEqual(json.loads((self.root / name / "history.json").read_bytes()),
                             {**source, "preprodConfig": str(self.config), "yaciGenesis": str(self.root / "yaci")})

    def test_default_uses_only_the_keyless_koios_reader(self):
        with (patch.object(scenario, "KoiosEntropy", autospec=True) as koios,
              patch.object(scenario, "EntropyIndex") as demeter,
              patch.object(scenario, "now_ms", return_value=self.now)):
            reader = koios.return_value
            reader.block.side_effect = lambda ref: EntropyIndex.point(self.table[f"/blocks/{ref}"])
            reader.api_version.return_value = "1.0.0"
            source, access, _ = scenario.preflight_entropy(self.config, None)
        self.assertEqual(source, {"preprodApi": "koios", "preprodUrl": "https://preprod.koios.rest/api/v1"})
        koios.assert_called_once_with(source["preprodUrl"], self.config)
        demeter.assert_not_called()
        self.assertIsNone(access)

    def test_preflight_retries_transport_on_the_same_source_before_pinning(self):
        outage = Unavailable("historical index read failed")
        outage.__cause__ = HTTPError("https://invalid.example", 503, "unavailable", {}, None)
        pinned = ({"preprodApi": "koios"}, None, {"tip": self.tip})
        with (patch.object(scenario, "preflight_entropy", side_effect=[outage, pinned]) as probe,
              patch.object(scenario.time, "sleep") as sleep):
            self.assertEqual(scenario.prepare_history(self.root, self.config, self.root / "yaci", None), pinned)
            self.assertEqual([c.args for c in probe.call_args_list], [(self.config, None)] * 2)
            sleep.assert_called_once_with(1)

    def test_preflight_stops_on_identity_mismatch_and_after_transport_budget(self):
        failure = Unavailable("wrong checkpoint")
        with (patch.object(scenario, "preflight_entropy", side_effect=failure) as probe,
              patch.object(scenario.time, "sleep") as sleep):
            with self.assertRaisesRegex(Unavailable, "wrong checkpoint"):
                scenario.prepare_history(self.root, self.config, self.root / "yaci", self.file)
            self.assertEqual(probe.call_count, 1)
            sleep.assert_not_called()
            failure.__cause__ = HTTPError("https://invalid.example", 404, "missing", {}, None)
            with self.assertRaisesRegex(Unavailable, "HTTP 404"):
                scenario.prepare_history(self.root, self.config, self.root / "yaci", self.file)
            self.assertEqual(probe.call_count, 4)
            self.assertFalse((self.root / "small").exists())

    def test_invalid_private_configuration_never_falls_back_or_starts_a_draw(self):
        os.environ.update(K0NGO_PREPROD_CONFIG=str(self.config), K0NGO_YACI_GENESIS=str(self.root / "yaci"))
        link = self.root / "link"
        link.symlink_to(self.file)
        with patch.object(scenario, "KoiosEntropy") as default, patch.object(scenario, "setup") as native:
            for path, content, mode in (
                (self.root / "missing", None, None), (link, None, None), (self.file, self.contents, 0o640),
                (self.file, self.contents * 2, 0o600), (self.file, self.contents + 'INDEXER_URL="https://example.org"', 0o600),
                (self.file, "DEMETER_API_KEY=$(whoami)", 0o600), (self.file, "", 0o600),
                (self.file, 'DEMETER_API_KEY="bad/key"', 0o600),
            ):
                if content is not None:
                    self.file.write_text(content)
                    self.file.chmod(mode)
                os.environ["K0NGO_TEST_PREPROD_ENV_FILE"] = str(path)
                with self.assertRaisesRegex(Unavailable, "failed preflight"):
                    scenario.run(self.root, self.root, self.root / "node.json")
            default.assert_not_called()
            native.assert_not_called()
        self.assertFalse((self.root / "plan.json").exists())
        self.assertFalse((self.root / "small").exists())

    def test_file_owner_and_official_blockfrost_credential_binding(self):
        with patch("formats.os.getuid", return_value=self.file.stat().st_uid + 1), self.assertRaises(Unavailable):
            demeter_access(self.file)
        with patch.dict(os.environ, K0NGO_PREPROD_PROJECT_ID=self.key):
            reader = EntropyIndex(BLOCKFROST, self.config)
            self.assertEqual(reader.headers["project_id"], self.key)
            with self.assertRaisesRegex(Unavailable, "endpoint differ"):
                EntropyIndex(DEMETER, self.config)

    def test_wrong_network_and_stale_future_or_replaced_tip_fail_preflight(self):
        with patch.object(HistoryIndex, "get", side_effect=self.get_row):
            for at in (self.now + 300001, self.now - 1):
                with patch.object(scenario, "now_ms", return_value=at), self.assertRaisesRegex(Unavailable, "stale"):
                    scenario.preflight_entropy(self.config, self.file)
            with (patch.dict(self.table, {"/blocks/1002": self.tip}), self.assertRaisesRegex(Unavailable, "predecessor")):
                scenario.preflight_entropy(self.config, self.file)
            with patch.dict(self.table["/genesis"], network_magic=42), self.assertRaisesRegex(Unavailable, "genesis"):
                scenario.preflight_entropy(self.config, self.file)
            with (patch.dict(self.table, {"/blocks/" + self.tip["hash"]: self.table["/blocks/1002"]}),
                  self.assertRaisesRegex(Unavailable, "canonical history")):
                scenario.preflight_entropy(self.config, self.file)

    def test_exact_demeter_request_and_no_redirect_or_cross_origin_credential(self):
        access = demeter_access(self.file)
        for base in ("http://localhost", DEMETER + ".invalid", DEMETER.replace("preprod", "preview"),
                     BLOCKFROST, "https://preprod.koios.rest/api/v1", DEMETER + "?proxy=1"):
            with self.assertRaisesRegex(Unavailable, "endpoint differ"):
                EntropyIndex(base, self.config, access)
        reader = EntropyIndex(DEMETER, self.config, access)
        with patch.object(reader.client, "open", return_value=BytesIO(b'{"version":"2.0.0-beta.4"}')) as get:
            self.assertEqual(reader.api_version(), "2.0.0-beta.4")
        request, = get.call_args.args
        self.assertEqual(request.full_url, DEMETER + "/")
        self.assertEqual(request.get_header("Project_id"), self.key)
        self.assertEqual(request.get_header("User-agent"), "k0ngo-preprod-access-check/1")
        with patch.object(reader.client, "open", return_value=BytesIO(encoded({"version": "1.0.0+" + self.key}))):
            with self.assertRaisesRegex(Unavailable, "unsafe settlement API version"):
                reader.api_version()
        redirect, = [h for h in reader.client.handlers if isinstance(h, NoRedirect)]
        self.assertIsNone(redirect.redirect_request(request, None, 302, "", {}, "https://example.org"))
        self.assertNotIn("project_id", HistoryIndex("http://localhost").headers)

    def test_wrapper_transport_is_private_to_the_configured_service(self):
        os.environ.update(DEMETER_API_KEY=self.key, K0NGO_PREPROD_PROJECT_ID=self.key,
                          INDEXER_URL=f"https://{self.key}.cardano-preprod.blockfrost-m1.dmtr.host/api/v0")
        def check(_, access):
            self.assertEqual(access.for_url(DEMETER), self.key)
            with self.assertRaises(Unavailable):
                access.for_url(BLOCKFROST)
            self.assertFalse({"INDEXER_URL", "DEMETER_API_KEY", "K0NGO_PREPROD_PROJECT_ID"} & os.environ.keys())
        with patch.object(pipeline, "run", side_effect=check):
            pipeline.cli(["anchor"])

    def test_authenticated_pipeline_child_drops_key_before_running_any_native_helper(self):
        access = demeter_access(self.file)
        env = scenario.environment(self.root)
        env["INDEXER_URL"] = "http://127.0.0.1:8080"

        def dispatch(command, *, env, **_):
            # Execute the real CLI dispatch in an isolated environment and inspect
            # what a further native helper inherits at entry to the operation.
            self.assertEqual(command[3:], ["--demeter", "anchor"])
            self.assertNotIn(self.key, repr(command))
            with patch.dict(os.environ, env, clear=True), patch.object(pipeline, "run", side_effect=operation):
                response = pipeline.cli(command[3:])
            return subprocess.CompletedProcess(command, 0, encoded(response))

        def operation(args, credential):
            self.assertEqual(args, ["anchor"])
            self.assertEqual(os.environ["INDEXER_URL"], "http://127.0.0.1:8080")
            self.assertEqual(credential.for_url(DEMETER), self.key)
            with self.assertRaises(Unavailable):
                credential.for_url(BLOCKFROST)
            inherited = subprocess.check_output([sys.executable, "-c",
                'import os; print("K0NGO_PREPROD_PROJECT_ID" in os.environ or "DEMETER_API_KEY" in os.environ)'])
            self.assertEqual(inherited.strip(), b"False")
            return {"checked": True}

        # Patch only the scenario launcher, keeping subprocess real inside operation.
        with patch.object(scenario, "subprocess", wraps=subprocess) as launcher:
            launcher.run.side_effect = dispatch
            self.assertEqual(scenario.pipeline_until(env, scenario.now_ms() + 10000, "anchor", access=access),
                             {"checked": True})
            for action in ("prove", "verify", "observe", "export"):
                with self.assertRaisesRegex(Unavailable, "unexpected authenticated operation"):
                    scenario.pipeline_until(env, scenario.now_ms() + 10000, action, access=access)
        self.assertNotIn("K0NGO_PREPROD_PROJECT_ID", env)
        self.assertNotIn("K0NGO_PREPROD_PROJECT_ID", os.environ)
