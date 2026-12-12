"""Loopback simulation of the preprod index only, with no submission or signing endpoint."""

from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import threading

from formats import encoded, parse
from settlement import CHECKPOINT, K, posix_sec


def block(slot, height, h, parent):
    return {"slot": slot, "height": height, "hash": h, "previous_block": parent, "time": posix_sec(slot)}


def responses(cutoff, anchor, txid, active, policy_id, address):
    accept = block(cutoff - 5, 1000, "a4" * 32, "a3" * 32)
    parent = block(cutoff, 1001, "b4" * 32, accept["hash"])
    first = block(cutoff + 2, 1002, anchor, parent["hash"])
    tip = block(cutoff + K * 20 + 3, 1002 + K, "c4" * 32, "c3" * 32)
    cp = block(86400, 40, CHECKPOINT, "a0" * 32)
    table = {
        "/": {"version": "0.1.0"},
        "/genesis": {"system_start": 1654041600, "network_magic": 1, "security_param": K},
        "/network/eras": [
            {
                "start": {"slot": 86400, "time": 1728000},
                "end": {"slot": tip["slot"] + 99, "time": posix_sec(tip["slot"] + 99) - 1654041600},
                "parameters": {"slot_length": 1},
            }
        ],
        "/blocks/latest": tip,
        "/blocks/slot/86400": cp,
    }
    for b in (accept, parent, first):
        for ref in (b["height"], b["hash"]):
            table[f"/blocks/{ref}"] = b
    table[f"/blocks/{accept['hash']}/next?count=1"] = [parent]
    table["/txs/" + txid] = {
        "hash": txid,
        "valid_contract": True,
        "block": accept["hash"],
        "slot": accept["slot"],
        "block_height": accept["height"],
        "index": 0,
        "invalid_before": str(cutoff - 6),
        "invalid_hereafter": str(cutoff),
    }
    table[f"/blocks/{accept['hash']}/txs?count=100&page=1&order=asc"] = [txid]
    table["/txs/" + txid + "/utxos"] = {
        "hash": txid,
        "outputs": [
            {
                "output_index": 0,
                "address": address,
                "amount": [
                    {"unit": "lovelace", "quantity": "20000000"},
                    {"unit": policy_id + "4b30", "quantity": "1"},
                ],
                "inline_datum": active,
                "reference_script_hash": None,
            }
        ],
    }
    return table


@contextmanager
def index_server(table):
    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            req = parse(self.rfile.read(int(self.headers["Content-Length"])))
            route = "POST " + req["method"]
            if route not in table:
                self.send_error(404)
                return
            self.reply(encoded({"id": req["id"], "jsonrpc": "2.0", "result": table[route]}))

        def do_GET(self):
            if self.path not in table:
                self.send_error(404)
                return
            value = table[self.path]
            raw = encoded(value() if callable(value) else value)
            self.reply(raw)

        def reply(self, raw):
            self.send_response(200)
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            try:
                self.wfile.write(raw)
            except (BrokenPipeError, ConnectionResetError):
                pass

        def log_message(self, *args):
            pass

    with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield f"http://127.0.0.1:{server.server_port}"
        finally:
            server.shutdown()
            thread.join()


def header_chain(cutoff, anchor, depth):
    """Simulated, fully linked preprod successors. Heights used for tests only."""
    from hashlib import sha256

    table = responses(cutoff, anchor, "13" * 32, "", "01" * 28, "")
    cp = block(86400, 46, CHECKPOINT, "a0" * 32)
    table["/blocks/slot/86400"] = table["/blocks/46"] = cp
    rows = [table["/blocks/1002"]]
    for i in range(1, depth + 1):
        h = sha256(bytes.fromhex(rows[-1]["hash"]) + b"test").hexdigest()
        row = block(cutoff + 2 + i, 1002 + i, h, rows[-1]["hash"])
        table[f"/blocks/{1002 + i}"] = table["/blocks/" + h] = row
        rows.append(row)
    for i in range(0, depth, 100):
        batch = rows[i + 1 : i + 101]
        table[f"/blocks/{rows[i]['hash']}/next?count={len(batch)}"] = batch
    table["/blocks/latest"] = rows[-1]
    return table


def yaci_history(deployment, slot):
    """Store 2.0.7 shapes. The local hashes and slot numbers are separate from preprod."""
    origin = int(deployment["settlementOriginMs"]) // 1000
    first = {
        "slot": 1,
        "height": 1,
        "time": origin + 1,
        "hash": deployment["settlementCheckpointHash"],
        "previous_block": "01" * 32,
    }
    purchase = {
        "slot": slot,
        "height": 2,
        "time": origin + slot,
        "hash": "d2" * 32,
        "previous_block": first["hash"],
    }
    from timing import utc

    era = {
        "start": {"slot": 0, "epoch": 0, "time": {"seconds": 0}},
        "end": {"slot": 600, "epoch": 1, "time": {"seconds": 600}},
        "parameters": {"epochLength": 600, "slotLength": {"milliseconds": 1000}, "safeZone": 300},
    }
    return {
        "POST queryNetwork/startTime": utc(origin * 1000),
        "POST queryNetwork/tip": {"id": purchase["hash"], "slot": slot},
        "POST queryLedgerState/eraSummaries": [era],
        "/blocks/1": first,
        "/blocks/2": purchase,
        "/blocks/latest": purchase,
        "/blocks/" + purchase["hash"]: purchase,
        f"/blocks/{purchase['hash']}/txs": [],
    }


def add_purchase(table, local, txid, pid, datum, address, cutoff):
    row = table["/blocks/2" if local else "/blocks/1000"]
    h, slot = row["height"], row["slot"]
    tx = {"hash": txid, "block_height": h, "slot": slot}
    out = {
        "address": address,
        "output_index": 0,
        "inline_datum": datum.hex(),
        "reference_script_hash": None,
        "amount": [{"unit": "lovelace", "quantity": "20000000"}, {"unit": pid + "4b30", "quantity": "1"}],
    }
    members = "/blocks/" + row["hash"] + "/txs"
    if local:
        tx.update(invalid=False, ttl=cutoff, validity_interval_start=slot)
        out.update(tx_hash=txid, script_ref=None)
        table[members].append({"tx_hash": txid, "block_number": h, "slot": slot})
        route = f"/addresses/{address}/utxos/{pid}4b30?count=2&page=1&order=asc"
        table[route] = [{**out, "block": row["hash"], "block_time": row["time"], "block_number": h}]
    else:
        members += "?count=100&page=1&order=asc"
        tx.update(
            valid_contract=True,
            block=row["hash"],
            invalid_before=str(slot),
            invalid_hereafter=str(cutoff),
            index=len(table[members]),
        )
        table[members].append(txid)
    table["/txs/" + txid] = tx
    table["/txs/" + txid + "/utxos"] = {"hash": txid, "outputs": [out]}
