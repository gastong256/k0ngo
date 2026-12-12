"""Historical reads on one operator-selected Blockfrost-compatible preprod index."""

import os
import re
import time
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

from formats import SHELLEY_MS, Unavailable, decimal, digest, fields, hex_bytes, native, parse, require, uint
from preprod_access import project_access

CHECKPOINT = "c971bfb21d2732457f9febf79d9b02b20b9a3bef12c561a78b818bcb8b35a574"
SHELLEY_SLOT = 86400
K = 2160


def preprod_slot(ms):
    require(ms >= SHELLEY_MS, "time outside preprod Shelley segment")
    return SHELLEY_SLOT + (ms - SHELLEY_MS) // 1000


def posix_sec(slot):
    return SHELLEY_MS // 1000 + slot - SHELLEY_SLOT


def canonical_order(first, last):
    distance = last["height"] - first["height"]
    if distance == 0:
        return first == last
    return (
        0 < distance <= last["slot"] - first["slot"] and first["hash"] != last["hash"]
        and (distance != 1 or last["parent"] == first["hash"])
    )


def check_api_version(version):
    # Numeric release components keep the existing three-digit bound.
    number = r"(?:0|[1-9][0-9]{0,2})"
    identifier = r"[A-Za-z0-9-]+"
    suffix = rf"{identifier}(?:\.{identifier})*"
    match = isinstance(version, str) and len(version) <= 96 and re.fullmatch(
        rf"{number}\.{number}\.{number}(?:-({suffix}))?(?:\+{suffix})?", version
    )
    require(
        match and all(not (part.isdigit() and len(part) > 1 and part.startswith("0"))
                      for part in (match[1] or "").split(".")),
        "unsupported settlement API version response",
    )


def anchor_identity(anchor, *, source_api=None):
    """Project a validated observation onto its chain identity, retaining provenance in the original."""
    fields(anchor, "block", "parent", "checkpointHash", "apiVersion", *(("sourceApi",) if source_api else ()))
    check_api_version(anchor["apiVersion"])
    if source_api:
        require(anchor["sourceApi"] == source_api, "preprod history adapter changed")
    for point in (anchor["block"], anchor["parent"]):
        fields(point, "height", "slot", "hash", "parent")
        uint(point["height"])
        uint(point["slot"])
        hex_bytes(point["hash"], 32)
        hex_bytes(point["parent"], 32)
    hex_bytes(anchor["checkpointHash"], 32)
    return anchor["block"], anchor["parent"], anchor["checkpointHash"], source_api


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


class HistoryIndex:
    def __init__(self, endpoint, token=None):
        url = urlsplit(endpoint)
        local = url.scheme == "http" and url.hostname in ("127.0.0.1", "::1", "localhost")
        require(
            (url.scheme == "https" or local)
            and url.hostname
            and not (url.username or url.password or url.query or url.fragment),
            "unsupported authority URL",
        )
        self.endpoint = endpoint.rstrip("/")
        self.client = build_opener(NoRedirect())
        self.headers = {"Accept": "application/json", "User-Agent": "k0ngo-preprod-access-check/1"}
        if token:
            self.headers["project_id"] = token

    def get(self, route, body=None):
        try:
            req = Request(self.endpoint + "/" + route, data=body, headers=self.headers)
            deadline = time.monotonic() + 3
            for attempt in range(2):
                remaining = deadline - time.monotonic()
                require(remaining > 0, "history read deadline exceeded")
                try:
                    with self.client.open(req, timeout=remaining) as response:
                        raw = response.read(256 * 1024 + 1)
                    break
                except HTTPError as err:
                    err.close()
                    if (body is not None or attempt or err.code not in (502, 503, 504)
                            or err.headers.get("Retry-After") is not None):
                        raise
                except (TimeoutError, URLError, ConnectionError):
                    if body is not None or attempt:
                        raise
                require(deadline - time.monotonic() > 0.2, "history read deadline exceeded")
                time.sleep(0.2)
            require(len(raw) <= 256 * 1024, "history response exceeds limit")
            return parse(raw)
        except Exception as err:
            raise Unavailable("historical index read failed") from err

    def block(self, ref):
        return self.point(self.get("blocks/" + str(ref)))

    def successors(self, current, size):
        return self.get(f"blocks/{current['hash']}/next?count={size}")

    def link(self, first, last):
        count = last["height"] - first["height"]
        require(0 <= count <= 8192, "unsupported ancestry range")
        current = first
        seen = {first["hash"]}
        while current["height"] < last["height"]:
            size = min(100, last["height"] - current["height"])
            rows = self.successors(current, size)
            require(type(rows) is list and len(rows) == size, "incomplete index ancestry")
            for row in rows:
                nxt = self.point(row)
                require(
                    nxt["height"] == current["height"] + 1
                    and nxt["parent"] == current["hash"]
                    and nxt["slot"] > current["slot"] and nxt["hash"] not in seen,
                    "discontinuous index ancestry",
                )
                seen.add(nxt["hash"])
                current = nxt
        require(current == last, "canonical ancestry endpoints differ")

    def active_output(self, txid, pid, policy, *, local=False):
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
            and out["reference_script_hash"] is None and out.get("script_ref") is None
            and (not local or out["tx_hash"] == txid),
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
            and view["quoteUntilMs"] % 1000 == 0,
            "confirmed Active terms differ",
        )
        terms = {}
        if policy.get("version") == 2:
            terms = {"activeDatumCbor": datum, "beneficiaryCbor": view["beneficiaryCbor"],
                     "quoteUntilMs": view["quoteUntilMs"], "payoutLovelace": "20000000"}
        return {
            **terms,
            "activeOutputIndex": uint(out["output_index"], 65535),
            "activeDatumSha256": digest(datum_wire),
            "stateAddress": view["address"],
        }, view["quoteUntilMs"]


class Preprod(HistoryIndex):
    def __init__(self, endpoint, access=None):
        if access is None:
            access = project_access(os.environ.get("K0NGO_PREPROD_PROJECT_ID"), os.environ.get("DEMETER_API_KEY"))
        super().__init__(endpoint, access.for_url(endpoint) if access else None)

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

    def genesis(self):
        return self.get("genesis")

    def eras(self):
        return self.get("network/eras")

    def api_version(self):
        info = self.get("")
        require(type(info) is dict and "version" in info, "missing settlement API version")
        version = info["version"]
        key = self.headers.get("project_id")
        require(not key or not isinstance(version, str) or key not in version, "unsafe settlement API version")
        return version

    def identity(self, opens, end):
        g = self.genesis()
        require(
            uint(g["network_magic"]) == 1
            and uint(g["system_start"]) == 1654041600
            and uint(g["security_param"]) == K,
            "unexpected settlement genesis or stability parameter",
        )
        cp = self.block("slot/86400")
        require(
            cp["hash"] == CHECKPOINT and cp["slot"] == SHELLEY_SLOT and cp["height"] == 46
            and self.block(46) == cp and self.block(CHECKPOINT) == cp,
            "preprod checkpoint differs",
        )
        eras = self.eras()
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
        version = self.api_version()
        check_api_version(version)
        tip = self.block("latest")
        require(
            tip["slot"] >= block["slot"] and tip["height"] >= n + (K if final else 0),
            "preprod anchor has insufficient confirmations",
        )
        if final:
            depth = self.block(n + K)
            require(
                depth["height"] == n + K and canonical_order(depth, tip)
                and self.block(tip["height"]) == tip,
                "inconsistent canonical depth or tip",
            )
            self.link(block, depth)
            current_tip = self.block("latest")
            require(
                canonical_order(tip, current_tip) and self.block(current_tip["height"]) == current_tip
                and self.block(tip["height"]) == tip and self.block(n + K) == depth and self.block(n) == block,
                "canonical history changed during finality verification",
            )
        return {"block": block, "parent": parent, "apiVersion": version, "checkpointHash": CHECKPOINT}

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
        self.link(block, anchor["parent"])
        i = uint(tx["index"], 65535)
        rows = self.get(f"blocks/{block['hash']}/txs?count=100&page={1 + i // 100}&order=asc")
        require(
            type(rows) is list and i % 100 < len(rows) <= 100 and rows[i % 100] == txid,
            "acceptance is absent at the confirmed block index",
        )
        output, quote = self.active_output(txid, pid, policy)
        require(hi <= preprod_slot(quote) <= cutoff, "confirmed quote outside purchase window")
        return {
            "acceptanceTx": txid,
            "policyId": pid,
            "block": block,
            "index": i,
            "validitySlots": [lo, hi],
            **output,
        }
