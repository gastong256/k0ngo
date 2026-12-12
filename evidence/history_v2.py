"""Authenticated history for the two v2 deployments. Only the operator selects connections."""

import hashlib
import os
import time
from urllib.parse import urlsplit

from era_observer import EraObserver
from formats import (
    HERE,
    PREPROD_GENESIS,
    Unavailable,
    create_file,
    decimal,
    digest,
    encoded,
    fields,
    hex_bytes,
    parse,
    read_file,
    require,
    uint,
)
from policy_binding import applied_policy
from profile_v2 import check_anchor_time, check_purchase_time, windows
from settlement import CHECKPOINT, K, HistoryIndex, Preprod, anchor_identity, posix_sec, preprod_slot
from timing import millis

BYRON = "d4b8de7a11d929a323373cbab6c1a9bdc931beffff11db111cf9d57356ee1937"


class PendingDepth(Unavailable):
    def __init__(self, available, required):
        super().__init__("canonical preprod anchor awaiting successors")
        self.available, self.required = available, required


def now_ms():
    return time.time_ns() // 1_000_000


def local_endpoint(key):
    # The scaffold owns the public root .env. A dedicated observer may export
    # that same key when it runs elsewhere.
    value = os.environ.get(key)
    if value is None:
        for line in read_file(HERE.parent / ".env", 16384).decode().splitlines():
            name, sep, text = line.strip().partition("=")
            if sep and name == key:
                value = text.strip().strip("\"'")
                break
    require(
        value and urlsplit(value).hostname in ("127.0.0.1", "::1", "localhost"),
        f"the isolated settlement connection {key} is unavailable",
    )
    return value


def canonical_order(first, last):
    if first["height"] == last["height"]:
        return first == last
    distance = last["height"] - first["height"]
    return 0 < distance <= last["slot"] - first["slot"]


def provenance(p):
    d = p["deployment"]
    return {
        "deploymentId": p["deploymentId"],
        "profile": d["profile"],
        "settlementGenesis": d["settlementGenesis"],
        "settlementCheckpointHash": d["settlementCheckpointHash"],
        "entropyChain": "preprod",
        "entropyShelleyGenesis": PREPROD_GENESIS,
        "entropyByronGenesis": BYRON,
        "verifierVersion": 2,
    }


def locator(root, p):
    item = fields(parse(read_file(root / "acceptance.json", 2048)), "seed", "acceptanceTx")
    hex_bytes(item["acceptanceTx"], 32)
    return {**item, "policyId": applied_policy(p, item["seed"])}


class EntropyIndex(Preprod):
    def __init__(self, endpoint, config):
        super().__init__(endpoint)
        self.check_config(config)

    @staticmethod
    def check_config(config):
        genesis = parse(read_file(config, 128 * 1024))
        require(
            genesis["ShelleyGenesisHash"] == PREPROD_GENESIS and genesis["ByronGenesisHash"] == BYRON,
            "configured preprod genesis digests differ",
        )

    def first_at_or_after(self, target):
        tip = self.block("latest")
        require(tip["slot"] >= target, "future preprod anchor not available")
        high, step = tip["height"], 1
        low = max(46, high - step)
        while low > 46 and self.block(low)["slot"] >= target:
            high, step = low, 2 * step
            low = max(46, high - step)
        while high - low > 1:
            mid = (low + high) // 2
            if self.block(mid)["slot"] < target:
                low = mid
            else:
                high = mid
        return self.block(high)

    def identity(self, opens, end):
        super().identity(opens, end)
        cp = self.block(46)
        require(
            cp["height"] == 46 and cp["slot"] == 86400 and cp["hash"] == CHECKPOINT,
            "wrong canonical preprod Shelley checkpoint",
        )


class KoiosEntropy(EntropyIndex):
    """Read canonical preprod headers and Ogmios eras through the Koios v1 API."""

    def __init__(self, endpoint, config):
        HistoryIndex.__init__(self, endpoint)
        self.headers["Content-Type"] = "application/json"
        self.check_config(config)

    def genesis(self):
        (row,) = self.get("genesis?select=networkmagic,systemstart,securityparam")

        def quantity(v):
            return decimal(v) if type(v) is str else uint(v)

        return {
            "network_magic": quantity(row["networkmagic"]),
            "system_start": row["systemstart"],
            "security_param": quantity(row["securityparam"]),
        }

    def eras(self):
        data = self.get(
            "ogmios", encoded({"jsonrpc": "2.0", "method": "queryLedgerState/eraSummaries", "id": "clock"})
        )
        eras = []
        for e in data["result"]:
            if e.get("end") is None:
                continue
            ms = uint(e["parameters"]["slotLength"]["milliseconds"])
            require(ms % 1000 == 0, "unsupported preprod era clock")
            eras.append(
                {
                    **{
                        key: {"slot": e[key]["slot"], "time": e[key]["time"]["seconds"]}
                        for key in ("start", "end")
                    },
                    "parameters": {"slot_length": ms // 1000},
                }
            )
        return eras

    def api_version(self):
        return "1.0.0"  # Version of this Koios v1 projection onto the history format.

    def rows(self, query, limit):
        select = "hash,parent_hash,abs_slot,block_height,block_time"
        rows = self.get(f"blocks?{query}&select={select}&limit={limit}")
        require(type(rows) is list and len(rows) <= limit, "unexpected preprod header page")
        return [
            {
                "hash": r["hash"],
                "previous_block": r["parent_hash"],
                "height": r["block_height"],
                "slot": r["abs_slot"],
                "time": r["block_time"],
            }
            for r in rows
        ]

    def block(self, ref):
        if ref == "latest":
            (tip,) = self.get("tip?select=hash,abs_slot,block_height")
            point = self.block(tip["hash"])
            require(
                point["slot"] == uint(tip["abs_slot"]) and point["height"] == uint(tip["block_height"]),
                "inconsistent preprod tip",
            )
            return point
        if type(ref) is int:
            query = f"block_height=eq.{uint(ref)}"
        elif ref == "slot/86400":
            query = "abs_slot=eq.86400"
        else:
            hex_bytes(ref, 32)
            query = "hash=eq." + ref
        (row,) = self.rows(query, 1)
        return self.point(row)

    def first_at_or_after(self, target):
        # Ask the index for the candidate. anchor() independently checks its
        # canonical height, authenticated clock and immediate predecessor.
        rows = self.rows(f"abs_slot=gte.{uint(target)}&order=abs_slot.asc", 1)
        require(rows, "future preprod anchor not available")
        return self.point(rows[0])

    def successors(self, current, size):
        return self.rows(f"block_height=gt.{current['height']}&order=block_height.asc", size)


class YaciIndex(HistoryIndex):
    """Yaci Store 2.0.7 on the ledger connection used by the scaffold."""

    def __init__(self, endpoint, ogmios, genesis, deployment):
        super().__init__(endpoint)  # A preprod credential must never reach Yaci.
        self.clock = EraObserver(ogmios)
        raw = read_file(genesis, 2 * 1024 * 1024)
        g = parse(raw)
        self.origin = millis(g["systemStart"])
        require(
            hashlib.blake2b(raw, digest_size=32).hexdigest() == deployment["settlementGenesis"]
            and uint(g["networkMagic"]) == 42
            and uint(g["securityParam"]) == 100
            and g["slotLength"] == 1
            and type(g["slotLength"]) in (int, float)
            and self.origin == decimal(deployment["settlementOriginMs"]),
            "local raw Shelley genesis or clock differs",
        )
        self.checkpoint_hash = deployment["settlementCheckpointHash"]

    def point(self, row):
        slot, height = uint(row["slot"]), uint(row["height"])
        require(uint(row["time"]) * 1000 == self.origin + slot * 1000, "local block clock differs")
        hex_bytes(row["hash"], 32)
        parent = row["previous_block"]
        hex_bytes(parent, 32)
        return {"slot": slot, "height": height, "hash": row["hash"], "parent": parent}

    def checkpoint(self):
        cp = self.block(1)
        require(cp["height"] == 1 and cp["hash"] == self.checkpoint_hash, "local settlement reset changed")
        return cp

    def successors(self, current, size):
        # Store 2.0.7 has canonical single-height reads, not the Blockfrost /next route.
        return [self.get(f"blocks/{h}") for h in range(current["height"] + 1, current["height"] + size + 1)]

    def purchase(self, audit, p, *, observe):
        txid, pid = audit["acceptanceTx"], audit["policyId"]
        cp = self.checkpoint()
        tx = self.get("txs/" + txid)
        h = uint(tx["block_height"])
        block = self.block(h)
        lo, hi = uint(tx["validity_interval_start"]), uint(tx["ttl"])
        require(
            tx["hash"] == txid
            and tx["invalid"] is False
            and block["height"] == h
            and block["slot"] == uint(tx["slot"]),
            "local transaction or block differs",
        )
        self.link(cp, block)
        # The Store returns the complete block's summaries, without ledger tx indices.
        members = self.get(f"blocks/{block['hash']}/txs")
        require(
            type(members) is list
            and len(members) <= 4096
            and sum(
                row["tx_hash"] == txid
                and uint(row["block_number"]) == h
                and uint(row["slot"]) == block["slot"]
                for row in members
            )
            == 1,
            "local purchase absent from canonical block",
        )
        output, quote = self.active_output(txid, pid, p, local=True)
        if observe:
            self.unspent(txid, pid, output, block)
        tip = self.block("latest")
        era = self.clock.coverage(self, lo, hi)
        require(
            canonical_order(block, tip)
            and canonical_order(block, era["nodePoint"])
            and self.block(tip["height"]) == tip
            and self.block(h) == block
            and self.checkpoint() == cp,
            "local canonical history changed",
        )
        return {**audit, **output, "block": block, "validitySlots": [lo, hi], "quoteUntilMs": quote}, era

    def unspent(self, txid, pid, output, block):
        # A reported transaction (including an invalid one) is insufficient.
        # Observe its exact ledger UTxO before cutoff. Resolution may spend it later.
        addr = output["stateAddress"]
        unit = pid + "4b30"
        rows = self.get(f"addresses/{addr}/utxos/{unit}?count=2&page=1&order=asc")
        require(
            type(rows) is list and len(rows) == 1, "unique confirmed local Active unavailable in UTxO set"
        )
        row = rows[0]
        datum = row["inline_datum"]
        require(
            row["tx_hash"] == txid
            and uint(row["output_index"]) == output["activeOutputIndex"]
            and row["address"] == addr
            and sorted((v["unit"], v["quantity"]) for v in row["amount"])
            == sorted([("lovelace", "20000000"), (unit, "1")])
            and len(datum) <= 8192
            and digest(hex_bytes(datum, len(datum) // 2)) == output["activeDatumSha256"]
            and row["reference_script_hash"] is None
            and row["block"] == block["hash"]
            and uint(row["block_number"]) == block["height"]
            and uint(row["block_time"]) * 1000 == self.origin + block["slot"] * 1000,
            "unspent Active differs",
        )


class Histories:
    def __init__(self, root, p):
        self.root, self.p = root, p
        self.d, self.epoch = p["deployment"], decimal(p["epoch"])
        self.w = windows(self.d, self.epoch)
        self.local = self.d["profile"] == 1
        source = fields(
            parse(read_file(root / "history.json", 8192)),
            "preprodApi",
            "preprodUrl",
            "preprodConfig",
            *(("yaciGenesis",) if self.local else ()),
        )
        self.api = source["preprodApi"]
        require(
            self.api == "blockfrost" or (self.local and self.api == "koios"),
            "unsupported settlement or entropy history API",
        )
        reader = KoiosEntropy if self.api == "koios" else EntropyIndex
        self.entropy = reader(source["preprodUrl"], root / source["preprodConfig"])
        endpoint = local_endpoint("INDEXER_URL") if self.local else source["preprodUrl"]
        ogmios = local_endpoint("OGMIOS_URL") if self.local else None
        self.settlement = (
            YaciIndex(endpoint, ogmios, root / source["yaciGenesis"], self.d)
            if self.local
            else self.entropy
        )
        self.source_digest = digest(encoded([source, endpoint, ogmios]))

    def anchor(self, chain):
        anchor = self.entropy.anchor(
            chain["anchorHash"], preprod_slot(self.w["opens"]), self.w["entropyTargetSlot"] - 1, False
        )
        require(
            posix_sec(anchor["block"]["slot"]) * 1000
            <= decimal(self.d["systemStartMs"]) + uint(chain["inclusion"]["slot"]) * 100,
            "native inclusion predates the selected preprod block",
        )
        return {**anchor, "sourceApi": self.api}

    def reveal(self):
        target = self.w["entropyTargetSlot"]
        found = self.entropy.first_at_or_after(target)
        pair = self.entropy.anchor(found["hash"], preprod_slot(self.w["opens"]), target - 1, False)
        require(pair["block"] == found, "candidate entropy block differs from canonical history")
        at = now_ms()
        require(
            posix_sec(pair["block"]["slot"]) * 1000 <= at, "entropy block is ahead of the observer clock"
        )
        fixed = {
            "deploymentId": self.p["deploymentId"],
            "sourceSha256": self.source_digest,
            "targetSlot": target,
            "anchor": pair["block"],
            "parent": pair["parent"],
        }
        path = self.root / "entropy-seen.json"
        try:
            create_file(path, encoded({**fixed, "observedAtMs": at}))
        except FileExistsError:
            pass
        record = fields(parse(read_file(path, 2048)), *fixed, "observedAtMs")
        require(all(record[k] == v for k, v in fixed.items()), "first observed entropy block changed")
        return record

    def local_record(self, audit, *, observe):
        receipt, era = self.settlement.purchase(audit, self.p, observe=observe)
        fixed = {
            "deploymentId": self.p["deploymentId"],
            "settlementGenesis": self.d["settlementGenesis"],
            "blockOneHash": self.d["settlementCheckpointHash"],
            "sourceSha256": self.source_digest,
            "purchase": receipt,
        }
        directory = self.root / "observed"
        path = directory / (audit["acceptanceTx"] + "-" + audit["policyId"] + ".json")

        def timely(at):
            check_purchase_time(
                self.d,
                self.epoch,
                receipt["quoteUntilMs"],
                *receipt["validitySlots"],
                receipt["block"]["slot"],
                at,
            )

        if observe:
            at = now_ms()  # Read *after* canonical membership and the live UTxO were checked.
            timely(at)
            directory.mkdir(mode=0o700, exist_ok=True)
            try:
                create_file(path, encoded({**fixed, "observedAtMs": at, "observedEra": era}))
            except FileExistsError:
                pass  # A retry must preserve the first authenticated observation.
        record = fields(parse(read_file(path, 16384)), *fixed, "observedAtMs", "observedEra")
        require(
            all(record[k] == v for k, v in fixed.items()),
            "first observation differs from canonical purchase",
        )
        timely(record["observedAtMs"])
        return record

    def observe(self):
        require(self.local, "pre-cutoff local observation requires the Yaci profile")
        record = self.local_record(locator(self.root, self.p), observe=True)
        return {"acceptanceTx": record["purchase"]["acceptanceTx"], "observedAtMs": record["observedAtMs"]}

    def confirmed(self, obs):
        now = now_ms()
        require(now >= self.w["claimFrom"], "covered epoch has not ended")
        chain = obs["coveredHistory"]
        anchor = self.anchor(chain)
        require(
            anchor_identity(anchor, source_api=self.api) == anchor_identity(obs["preprodAnchor"], source_api=self.api),
            "preprod anchor changed since freeze",
        )
        start, tip = anchor["block"], self.entropy.block("latest")
        depth = 6 if self.local else K
        require(
            self.entropy.block(tip["height"]) == tip
            and canonical_order(start, tip)
            and posix_sec(tip["slot"]) * 1000 <= now_ms(),
            "preprod tip is inconsistent",
        )
        available = tip["height"] - start["height"]
        if available < depth:
            raise PendingDepth(available, depth)
        check_anchor_time(
            self.d,
            self.epoch,
            anchor["parent"],
            start,
            tip,
            chain["inclusion"]["slot"],
            chain["descendant"]["slot"],
        )
        last = self.entropy.block(start["height"] + depth)
        require(
            last["height"] == start["height"] + depth and canonical_order(last, tip),
            "canonical depth endpoint differs",
        )
        self.entropy.link(start, last)
        depth_at = now_ms()
        audit = locator(self.root, self.p)
        if self.local:
            record = self.local_record(audit, observe=False)
            proof = {
                **record["purchase"],
                "observedAtMs": record["observedAtMs"],
                "observedEra": record["observedEra"],
            }
        else:
            proof = {
                **self.entropy.acceptance(
                    audit, self.p, preprod_slot(self.w["opens"]), self.w["settlementCutoffSlot"], anchor
                ),
                "seed": audit["seed"],
            }
        require(
            self.entropy.block(start["height"]) == start
            and self.entropy.block(last["height"]) == last
            and self.settlement.block(proof["block"]["height"]) == proof["block"],
            "canonical membership changed during verification",
        )
        native_start = decimal(self.d["systemStartMs"])
        return {**proof, **provenance(self.p), "templateHash": self.p["templateHash"]}, {
            "anchor": start,
            "apiVersion": anchor["apiVersion"],
            "depth": depth,
            "depthBlock": last,
            "tip": tip,
            "depthCheckedAtMs": depth_at,
            "purchaseCutoffMs": self.w["cutoff"],
            "entropyTargetSlot": self.w["entropyTargetSlot"],
            "nativeInclusionMs": native_start + chain["inclusion"]["slot"] * 100,
            "candidateFreezeMs": native_start + (600 * self.epoch - 120) * 100,
            "epochEndMs": native_start + (self.epoch + 1) * 60_000,
            "claimFromMs": self.w["claimFrom"],
            "claimUntilMs": self.w["claimUntil"],
        }
