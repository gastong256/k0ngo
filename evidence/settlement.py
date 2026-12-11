"""Historical reads on one operator-selected Blockfrost-compatible preprod index."""

import os
import re
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

from formats import SHELLEY_MS, Unavailable, decimal, digest, hex_bytes, native, parse, require, uint

CHECKPOINT = "c971bfb21d2732457f9febf79d9b02b20b9a3bef12c561a78b818bcb8b35a574"
SHELLEY_SLOT = 86400
K = 2160


def preprod_slot(ms):
    require(ms >= SHELLEY_MS, "time outside preprod Shelley segment")
    return SHELLEY_SLOT + (ms - SHELLEY_MS) // 1000


def posix_sec(slot):
    return SHELLEY_MS // 1000 + slot - SHELLEY_SLOT


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


class Preprod:
    def __init__(self, endpoint):
        url = urlsplit(endpoint)
        local = url.scheme == "http" and url.hostname in ("127.0.0.1", "::1")
        require(
            (url.scheme == "https" or local)
            and url.hostname
            and not (url.username or url.password or url.query or url.fragment),
            "unsupported authority URL",
        )
        self.endpoint = endpoint.rstrip("/")
        self.client = build_opener(NoRedirect())
        self.headers = {"Accept": "application/json"}
        if token := os.environ.get("K0NGO_PREPROD_PROJECT_ID"):
            self.headers["project_id"] = token

    def get(self, route):
        try:
            req = Request(self.endpoint + "/" + route, headers=self.headers)
            with self.client.open(req, timeout=3) as response:
                raw = response.read(256 * 1024 + 1)
            require(len(raw) <= 256 * 1024, "preprod response exceeds limit")
            return parse(raw)
        except Exception as err:
            raise Unavailable("preprod historical read failed") from err

    def block(self, ref):
        return self.point(self.get("blocks/" + str(ref)))

    @staticmethod
    def point(row):
        slot = uint(row["slot"])
        require(
            slot >= SHELLEY_SLOT and uint(row["time"]) == posix_sec(slot), "unsupported preprod block clock"
        )
        hex_bytes(row["hash"], 32)
        hex_bytes(row["previous_block"], 32)
        return {
            "height": uint(row["height"]),
            "slot": slot,
            "hash": row["hash"],
            "parent": row["previous_block"],
        }

    def identity(self, opens, end):
        g = self.get("genesis")
        require(
            uint(g["network_magic"]) == 1
            and uint(g["system_start"]) == 1654041600
            and uint(g["security_param"]) == K,
            "unexpected settlement genesis or stability parameter",
        )
        cp = self.block("slot/86400")
        require(cp["hash"] == CHECKPOINT and cp["slot"] == SHELLEY_SLOT, "preprod checkpoint differs")
        eras = self.get("network/eras")
        require(isinstance(eras, list) and len(eras) <= 32, "unavailable preprod era history")
        for era in eras:
            start, last = era["start"], era["end"]
            if last is None:
                continue
            a, b = uint(start["slot"]), uint(last["slot"])
            if (
                SHELLEY_SLOT <= a <= opens < end <= b
                and uint(era["parameters"]["slot_length"]) == 1
                and all(1654041600 + uint(p["time"]) == posix_sec(p["slot"]) for p in (start, last))
            ):
                return
        raise Unavailable("unsupported preprod era or time horizon")

    def anchor(self, anchor_hash, opens, cutoff, final):
        block = self.block(anchor_hash)
        n = block["height"]
        require(
            n > 0 and block["hash"] == anchor_hash and self.block(n) == block,
            "entropy block left canonical history",
        )
        parent = self.block(n - 1)
        require(
            parent["height"] == n - 1
            and parent["hash"] == block["parent"]
            and parent["slot"] < cutoff + 1 <= block["slot"],
            "incorrect entropy block or parent",
        )
        self.identity(opens, block["slot"] + 1)
        version = self.get("")["version"]
        require(
            type(version) is str and re.fullmatch(r"[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}", version),
            "unsupported settlement API version response",
        )
        tip = self.block("latest")
        require(
            tip["slot"] >= block["slot"] and tip["height"] >= n + (K if final else 0),
            "preprod anchor has insufficient confirmations",
        )
        return {"block": block, "parent": parent, "apiVersion": version, "checkpointHash": CHECKPOINT}

    def link_acceptance(self, accepted, parent):
        count = parent["height"] - accepted["height"]
        require(0 <= count <= 8192, "unsupported acceptance-to-anchor range")
        current = accepted
        while current["height"] < parent["height"]:
            size = min(100, parent["height"] - current["height"])
            rows = self.get(f"blocks/{current['hash']}/next?count={size}")
            require(type(rows) is list and len(rows) == size, "incomplete preprod ancestry")
            for row in rows:
                nxt = self.point(row)
                require(
                    nxt["height"] == current["height"] + 1
                    and nxt["parent"] == current["hash"]
                    and nxt["slot"] > current["slot"],
                    "discontinuous preprod ancestry",
                )
                current = nxt
        require(current == parent, "acceptance did not lead to the entropy block")

    def acceptance(self, audit, policy, opens, cutoff, anchor):
        txid, pid = audit["acceptanceTx"], audit["policyId"]
        hex_bytes(txid, 32)
        hex_bytes(pid, 28)
        tx = self.get("txs/" + txid)
        h = uint(tx["block_height"])
        block = self.block(h)
        lo, hi = decimal(tx["invalid_before"]), decimal(tx["invalid_hereafter"])
        require(
            tx["hash"] == txid
            and tx["valid_contract"] is True
            and h == block["height"]
            and block["hash"] == tx["block"]
            and block["slot"] == uint(tx["slot"])
            and opens <= lo <= block["slot"] < hi <= cutoff
            and h < anchor["block"]["height"],
            "acceptance unavailable on canonical pre-cutoff history",
        )
        self.link_acceptance(block, anchor["parent"])
        i = uint(tx["index"], 65535)
        rows = self.get(f"blocks/{block['hash']}/txs?count=100&page={1 + i // 100}&order=asc")
        require(
            type(rows) is list and i % 100 < len(rows) <= 100 and rows[i % 100] == txid,
            "acceptance is absent at the confirmed block index",
        )
        utxos = self.get("txs/" + txid + "/utxos")
        require(utxos["hash"] == txid, "wrong acceptance transaction outputs")
        state = []
        for out in utxos["outputs"]:
            if any(v["unit"] == pid + "4b30" for v in out["amount"]):
                state.append(out)
        require(len(state) == 1, "missing unique accepted state output")
        (out,) = state
        amounts = sorted((v["unit"], v["quantity"]) for v in out["amount"])
        require(
            amounts == sorted([("lovelace", "20000000"), (pid + "4b30", "1")])
            and out["reference_script_hash"] is None,
            "unexpected accepted state value",
        )
        datum = out["inline_datum"]
        require(type(datum) is str and 0 < len(datum) <= 8192, "unavailable Active datum")
        datum_wire = hex_bytes(datum, len(datum) // 2)
        view = native("active-view", data=datum_wire)
        require(
            view["policyId"] == pid
            and view["address"] == out["address"]
            and all(view[k] == policy[k] for k in ("deploymentId", "epoch", "pool", "attestorKey"))
            and view["quoteUntilMs"] % 1000 == 0
            and hi <= preprod_slot(view["quoteUntilMs"]) <= cutoff,
            "confirmed Active terms differ",
        )
        return {
            "acceptanceTx": txid,
            "policyId": pid,
            "block": block,
            "index": i,
            "activeOutputIndex": uint(out["output_index"], 65535),
            "activeDatumSha256": digest(datum_wire),
            "stateAddress": view["address"],
            "validitySlots": [lo, hi],
        }
