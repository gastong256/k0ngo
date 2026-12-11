"""Bounded prospective covered chain for the Yaci financial integration.

The Mesh test exchanges only public files with this command. Private node and
attestor keys are freshly generated under the ignored build directory.
"""
import argparse
import hashlib
import json
import threading
from contextlib import contextmanager, nullcontext
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import os
import signal
import subprocess
import tempfile
import time
from pathlib import Path
from urllib.error import URLError
from urllib.request import Request, build_opener

from capture import header_at, point, schedule
from covered import block_wire, load_indices, read_block
from formats import HERE, Invalid, Unavailable, create_file, encoded, parse, require
from live_pipeline import submit_metadata
from network import cli as cardano
from network import genesis_hashes, node, pool_id, query, read_json, setup, wait_epoch
from settlement import NoRedirect
from timing import bounds, millis

EPOCH = 5
KOIOS = "https://preprod.koios.rest/api/v1/"
BLOCK_FIELDS = "hash,parent_hash,abs_slot,block_height,block_time"
HEADER_ADAPTER_VERSION = "1.0.0"


def koios(route, body=None):
    req = Request(KOIOS + route, data=None if body is None else encoded(body),
                  headers={"Accept": "application/json", "Content-Type": "application/json"})
    with build_opener(NoRedirect()).open(req, timeout=10) as response:
        data = response.read(262145)
    require(len(data) <= 262144, "preprod response too large")
    return parse(data)


def blocks(where):
    return [{"hash": b["hash"], "previous_block": b["parent_hash"], "height": b["block_height"],
             "time": b["block_time"], "slot": b["abs_slot"]}
            for b in koios("blocks?" + where + "&select=" + BLOCK_FIELDS + "&limit=1")]


def preprod_has_transaction(txid):
    try:
        rows = koios("tx_info?_tx_hashes={" + txid + "}&select=tx_hash")
        require(isinstance(rows, list) and len(rows) <= 1 and
                all(isinstance(r, dict) and r.get("tx_hash") == txid for r in rows),
                "inconsistent preprod transaction response")
        return bool(rows)
    except (URLError, TimeoutError, Invalid, Unavailable):
        return None


def reveal(cutoff, last_time):
    # A response cache may lag the chain. Only the bracketed canonical pair can pass.
    while time.time() < last_time:
        result = blocks(f"abs_slot=gte.{cutoff + 1}&order=abs_slot.asc")
        if result:
            first = result[0]
            parent, = blocks(f"block_height=eq.{first['height'] - 1}")
            require(parent["hash"] == first["previous_block"] and parent["slot"] < cutoff + 1 <= first["slot"],
                    "preprod entropy block or parent changed")
            return first
        time.sleep(3)
    raise TimeoutError("no canonical preprod entropy block within covered E-2")


@contextmanager
def public_headers(first):
    """Read a fresh canonical preprod header view before verification and again
    before each issuance attempt. Serve that one coherent view within the
    pipeline's local three-second request deadline. There are no tx fixtures.
    """
    view = {}

    def era_history():
        reply = koios("ogmios", {"jsonrpc": "2.0", "method": "queryLedgerState/eraSummaries", "id": "clock"})
        require(all(type(e["parameters"]["slotLength"]["milliseconds"]) is int
                    and e["parameters"]["slotLength"]["milliseconds"] % 1000 == 0 for e in reply["result"]),
                "unsupported settlement era slot length")
        return [{**{k: {"slot": era[k]["slot"], "time": era[k]["time"]["seconds"]} for k in ("start", "end")},
                 "parameters": {"slot_length": era["parameters"]["slotLength"]["milliseconds"] // 1000}}
                for era in reply["result"] if era.get("end") is not None]

    def refresh():
        nonlocal view
        n = first["height"]
        with ThreadPoolExecutor(max_workers=2) as worker:
            headers = worker.map(blocks, ["abs_slot=eq.86400", "hash=eq." + first["hash"],
                                           f"block_height=eq.{n}", f"block_height=eq.{n-1}"])
            genesis = worker.submit(koios, "genesis?select=networkmagic,systemstart,securityparam")
            eras = worker.submit(era_history)
            (cp,), (by_hash,), (canonical,), (parent,) = headers
            g, = genesis.result()
            history = eras.result()
        tip, = koios("tip?select=hash,abs_slot,block_height")
        latest, = blocks("hash=eq." + tip["hash"])
        require(latest["height"] == tip["block_height"] and latest["slot"] == tip["abs_slot"], "tip changed during read")
        view = {"/": {"version": HEADER_ADAPTER_VERSION}, "/genesis": {"network_magic": int(g["networkmagic"]),
                "system_start": g["systemstart"], "security_param": int(g["securityparam"])},
                "/blocks/slot/86400": cp, "/network/eras": history, "/blocks/latest": latest,
                "/blocks/" + first["hash"]: by_hash, f"/blocks/{n}": canonical, f"/blocks/{n-1}": parent}
        return latest["height"] - canonical["height"]

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            try:
                body = encoded(view[self.path])
            except KeyError:
                self.send_error(404)
                return
            except Exception:
                self.send_error(503)
                return
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            try:
                self.wfile.write(body)
            except BrokenPipeError:
                pass

        def log_message(self, *args):
            pass

    with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield f"http://127.0.0.1:{server.server_port}", refresh
        finally:
            server.shutdown()
            thread.join()


def publish(dest, obj):
    create_file(dest, encoded(obj))


def cli(scope, key, *args):
    env = {**os.environ, "K0NGO_AUTHORITY": str(scope)}
    env.pop("K0NGO_ATTESTOR_KEY", None)
    if key is not None:
        env["K0NGO_ATTESTOR_KEY"] = str(key)
    p = subprocess.run(["python3", "-B", HERE / "pipeline.py", *args], env=env,
                       capture_output=True, timeout=35)
    return p.returncode, parse(p.stdout)


def run(root, out, connection_file):
    # Set the population and budget before creating keys or querying a schedule.
    publish(out / "plan.json", {"coveredChain": "k0ngo-native-conway", "settlementTest": "yaci",
        "entropyChain": "preprod", "epochs": [EPOCH], "poolIndices": [2, 1], "slotsPerPool": 600,
        "smallGenesisStakeFraction": "1/1000", "smallModeledZeroProbability": "0.8747",
        "maxNativeSeconds": 440, "maxResets": 1,
        "expiryWaitSeconds": int(os.environ.get("K0NGO_EXPIRY_WAIT_SECONDS", "0"))})
    setup(root)
    private = root / "attestor.pem"
    subprocess.run(["openssl", "genpkey", "-algorithm", "ED25519", "-out", private], check=True)
    pub = subprocess.check_output(["openssl", "pkey", "-in", private, "-pubout", "-outform", "DER"])[-32:].hex()
    genesis = read_json(root / "shelley-genesis.json")
    start = millis(genesis["systemStart"])
    limit = bounds(genesis, EPOCH)
    cutoff = limit["latestPreprodInvalidHereafter"]
    pools = {name: pool_id(root, i) for name, i in (("small", 2), ("large", 1))}
    with node(root, True) as producer:
        boot = point(wait_epoch(root, producer, 0))
        header_at(root, boot)
        registered = query(root, "stake-pools", "--output-json")
        # Query returns bech32 pool IDs. Check both independently derived IDs.
        for i in (1, 2):
            bech32 = cardano(root, "conway", "stake-pool", "id", "--cold-verification-key-file",
                             f"pools-keys/pool{i}/cold.vkey", "--output-bech32").decode().strip()
            require(bech32 in registered, "selected pool is not registered")
        reset = hashlib.sha256(bytes.fromhex(genesis_hashes(root)["shelley"] + boot["hash"])).hexdigest()
        publish(connection_file, {"node": str(root), "boot": str(boot["slot"])})
        publish(out / "covered.json", {"systemStartMs": str(start), "checkpointSlot": str(boot["slot"]),
            "checkpointHash": boot["hash"], "coveredReset": reset, "pools": pools, "epoch": str(EPOCH),
            "attestorKey": pub, "cutoffMs": str(limit["cutoffPosixMs"])})
        wait_epoch(root, producer, EPOCH - 2)
        first = reveal(cutoff, (start + (EPOCH - 1) * 60000) / 1000 - 7)
        txid = submit_metadata(root, first["hash"])
        print("Native E-2 metadata", txid, "preprod anchor", first["hash"], flush=True)
        wait_epoch(root, producer, EPOCH, EPOCH * 600 + 70)
    with node(root, False) as reader:
        wait_epoch(root, reader, EPOCH)
        idx = load_indices(root, set(), (EPOCH - 2) * 600, (EPOCH - 1) * 600)
        slot = next(s for s in sorted(idx) if read_block(idx, s)["anchors"].get(txid) == first["hash"])
        create_file(out / "native-inclusion.cbor", block_wire(idx, slot))
        publish(out / "inclusion.json", {"nativeSlot": slot, "nativeTx": txid, "preprodBlock": first})
        purchases = read_json(out / "purchases.json")
        configured = os.environ.get("K0NGO_PREPROD_URL")
        source = nullcontext((configured, lambda: None)) if configured else public_headers(first)
        with source as (url, refresh):
            refresh()
            results = {}
            for name, i in (("small", 2), ("large", 1)):
                proof, cert = root / (name + ".slots"), root / (name + ".cert")
                scope = root / name
                scope.mkdir()
                p = purchases[name]
                require(p["policy"]["pool"] == pools[name] and p["policy"]["epoch"] == str(EPOCH)
                        and p["policy"]["attestorKey"] == pub and p["policy"]["deployment"]["coveredReset"] == reset
                        and p["acceptedMs"] < limit["cutoffPosixMs"], "purchase did not bind the timely scenario")
                publish(scope / "policy.json", p["policy"])
                publish(scope / "acceptance.json", p["locator"])
                publish(scope / "sources.json", {"coveredNode": str(root), "vrfVkey": str(root / f"pools-keys/pool{i}/vrf.vkey"),
                    "bootSlot": boot["slot"], "inclusionSlot": slot, "inclusionTx": txid, "preprodUrl": url})
                for args in [("freeze",), ("prove", root / f"pools-keys/pool{i}/vrf.skey", proof), ("verify", proof)]:
                    code, response = cli(scope, None, *args)
                    if args[0] == "freeze" and code == 3 and not (scope / "frozen").exists():
                        # Retry the same acquisition point on transient HTTP failure.
                        code, response = cli(scope, None, *args)
                    require(code == 0, f"{args[0]} failed: {response}")
                reference = [r["slotNumber"] for r in schedule(root, i, "--current")]
                require(response["slotsChecked"] == 600 and response["eligibleSlots"] == reference,
                        "native result differs from the independent Haskell schedule")
                publish(out / (name + "-scan.json"), {**response, "haskellEligibleSlots": reference})
                # Independently corroborate the locator before making the signing key available.
                on_preprod = preprod_has_transaction(p["locator"]["acceptanceTx"])
                confirmations = refresh()
                code, signed = cli(scope, private if on_preprod else None, "attest", proof, cert)
                require(code in (0, 3) and cert.exists() == (code == 0) and (code != 0 or on_preprod),
                        "unexpected or uncorroborated attestation")
                archive = out / name
                args = [proof, archive, cert] if code == 0 else [proof, archive]
                export_code, _ = cli(scope, None, "export", *args)
                require(export_code == 0, "cannot export verified evidence")
                results[name] = {"outcome": response["outcome"], "checked": 600, "eligible": len(reference),
                    "preprodAcceptanceFound": on_preprod,
                    "observedPreprodSuccessors": confirmations, "attestExit": code, "issuance": signed.get("reason", "certified")}
                publish(out / (name + "-verification.json"), results[name])
                print(name, json.dumps(results[name]), flush=True)
    # Readers use this publication to decide the collector has finished.
    publish(out / "verifications.json", results)


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("public_directory", type=Path)
    ap.add_argument("connection_file", type=Path, help="fresh private file for the live quote reader")
    args = ap.parse_args()
    os.umask(0o077)
    def stop(*_):
        raise RuntimeError("prospective native scenario cancelled or timed out")
    for sig in (signal.SIGINT, signal.SIGTERM, signal.SIGALRM):
        signal.signal(sig, stop)
    signal.alarm(440)
    # Keep generated keys out of the public evidence directory, including on interruption.
    if os.environ.get("K0NGO_RETAIN_NATIVE_TEST_STATE") == "1":
        # Keep this exact draw available to the local operator for diagnosis.
        # The path is under the ignored build tree and mkdtemp creates mode 0700.
        private_root = Path(tempfile.mkdtemp(prefix="financial-native-", dir=HERE / "build"))
        run(private_root, args.public_directory.resolve(), args.connection_file.resolve())
    else:
        with tempfile.TemporaryDirectory(prefix="native-", dir=HERE / "build") as tmp:
            run(Path(tmp), args.public_directory.resolve(), args.connection_file.resolve())
