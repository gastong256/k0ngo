"""Start and query the isolated native Conway chain used by the feasibility check."""

import contextlib
import hashlib
import json
import os
import signal
import subprocess
import time
from datetime import datetime, timezone

from formats import tool_environment

MAGIC = 731001
NODE_REV = "97036a66bcf8c89f687ae57a048eecc0389977ef"
GENESES = ("byron", "shelley", "alonzo", "conway", "dijkstra")


def write_json(path, obj):
    path.write_text(json.dumps(obj, sort_keys=True, indent=2, allow_nan=False) + "\n")


def read_json(path):
    return json.loads(path.read_bytes())


def cli(root, *args):
    return subprocess.check_output(["cardano-cli", *args], cwd=root, stderr=subprocess.PIPE,
                                   timeout=30, env=tool_environment())


def pool_id(root, index):
    return cli(root, "conway", "stake-pool", "id", "--cold-verification-key-file",
               f"pools-keys/pool{index}/cold.vkey", "--output-hex").decode().strip()


def genesis_hashes(root):
    hashes = {era: hashlib.blake2b((root / f"{era}-genesis.json").read_bytes(),
                                   digest_size=32).hexdigest() for era in GENESES}
    hashes["byron"] = cli(root, "byron", "genesis", "print-genesis-hash", "--genesis-json",
                          "byron-genesis.json").decode().strip()
    return hashes


def setup(root):
    # The caller supplies a new mode-0700 directory. CLI creates every key after umask.
    os.umask(0o077)
    for program, version in (("cardano-node", "11.0.1"), ("cardano-cli", "11.0.0.0")):
        observed = subprocess.check_output([program, "--version"], text=True, env=tool_environment())
        if not observed.startswith(f"{program} {version} -") or NODE_REV not in observed:
            raise ValueError(f"{program} build differs from the pinned release")
    start = datetime.fromtimestamp(int(time.time()) + 3, timezone.utc)
    cli(root, "conway", "genesis", "create-testnet-data", "--pools", "2", "--stake-delegators",
        "2", "--utxo-keys", "1", "--testnet-magic", str(MAGIC), "--total-supply",
        "1000000000000000", "--delegated-supply", "500000000000000",
        "--start-time", start.strftime("%Y-%m-%dT%H:%M:%SZ"), "--out-dir", ".")
    shelley = read_json(root / "shelley-genesis.json")
    byron = read_json(root / "byron-genesis.json")
    # Both protocols must have the same k. All hard forks through Conway occur at slot zero.
    k = 6
    byron["protocolConsts"]["k"] = k
    shelley.update(securityParam=k, activeSlotsCoeff=0.2, slotLength=0.1, epochLength=600,
                   slotsPerKESPeriod=129600)
    shelley["protocolParams"].update(protocolVersion={"major": 10, "minor": 0},
                                     decentralisationParam=0)
    stake = shelley["staking"]["stake"]
    funds = shelley["initialFunds"]
    addresses = {stake[a[-56:]]: a for a in funds if len(a) == 114 and a.startswith("00")}
    large, small = [addresses[pool_id(root, i)] for i in (1, 2)]
    total = funds[large] + funds[small]
    funds[small] = total // 1000
    funds[large] = total - funds[small]
    write_json(root / "byron-genesis.json", byron)
    write_json(root / "shelley-genesis.json", shelley)
    config = {
        "Protocol": "Cardano", "RequiresNetworkMagic": "RequiresMagic",
        "LastKnownBlockVersion-Major": 9, "LastKnownBlockVersion-Minor": 0,
        "LastKnownBlockVersion-Alt": 0, "ExperimentalHardForksEnabled": True,
        "ExperimentalProtocolsEnabled": True, "ConsensusMode": "PraosMode", "EnableP2P": True, "PeerSharing": False,
        "TurnOnLogging": True, "TurnOnLogMetrics": False, "UseTraceDispatcher": True,
        "TraceOptions": {"": {"backends": ["Stdout MachineFormat"], "severity": "Warning"}},
    }
    for era, digest in genesis_hashes(root).items():
        config[era.title() + "GenesisHash"] = digest
        config[era.title() + "GenesisFile"] = f"{era}-genesis.json"
    for era in ("Shelley", "Allegra", "Mary", "Alonzo", "Babbage", "Conway"):
        config[f"Test{era}HardForkAtEpoch"] = 0
    write_json(root / "config.json", config)
    write_json(root / "topology.json", {"localRoots": [], "publicRoots": [],
                                         "bootstrapPeers": None, "useLedgerAfterSlot": -1})


@contextlib.contextmanager
def node(root, producer):
    args = ["cardano-node", "run", "--config", "config.json", "--topology", "topology.json",
            "--database-path", "db", "--socket-path", "node.sock", "--host-addr", "127.0.0.1",
            "--port", "0", "+RTS", "-N2", "-RTS"]
    if producer:
        for flag, key in (("kes-key", "kes.skey"), ("vrf-key", "vrf.skey"),
                          ("operational-certificate", "opcert.cert")):
            args += [f"--shelley-{flag}", f"pools-keys/pool1/{key}"]
    with (root / "node.log").open("ab") as log:
        proc = subprocess.Popen(args, cwd=root, stdout=log, stderr=log, env=tool_environment())
        try:
            yield proc
        finally:
            if proc.poll() is None:
                proc.send_signal(signal.SIGINT)
                try:
                    proc.wait(timeout=15)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait()


def query(root, name, *args, immutable=True):
    target = "--immutable-tip" if immutable else "--volatile-tip"
    data = cli(root, "conway", "query", name, "--socket-path", "node.sock",
               "--testnet-magic", str(MAGIC), target, *args)
    return json.loads(data)


def wait_epoch(root, proc, epoch, minimum_slot=0):
    deadline = time.monotonic() + 240
    while time.monotonic() < deadline:
        if proc.poll() is not None:
            raise RuntimeError(f"node exited {proc.returncode}, see {root / 'node.log'}")
        if (root / "node.sock").is_socket():
            try:
                tip = query(root, "tip")
                if tip.get("epoch", -1) >= epoch and tip.get("slot", -1) >= minimum_slot:
                    return tip
            except (subprocess.CalledProcessError, json.JSONDecodeError):
                pass
        time.sleep(0.5)
    raise TimeoutError(f"immutable tip did not reach epoch {epoch}")
