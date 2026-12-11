"""Loopback simulation of the preprod index only, with no submission or signing endpoint."""

from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import threading

from formats import encoded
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
        def do_GET(self):
            if self.path not in table:
                self.send_error(404)
                return
            value = table[self.path]
            raw = encoded(value() if callable(value) else value)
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
