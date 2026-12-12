"""Read the Yaci node's Ogmios v7 era horizon and match its tip to the settlement index."""

from urllib.parse import urlsplit

from formats import encoded, hex_bytes, require, uint
from settlement import HistoryIndex
from timing import millis


class EraObserver(HistoryIndex):
    def __init__(self, endpoint):
        uri = urlsplit(endpoint)
        require(uri.scheme in ("http", "https", "ws", "wss"), "unsupported local Ogmios connection")
        # The installed Ogmios serves stateless queries as HTTP POST at the same path.
        scheme = {"ws": "http", "wss": "https"}.get(uri.scheme, uri.scheme)
        super().__init__(uri._replace(scheme=scheme).geturl())
        self.headers["Content-Type"] = "application/json"

    def query(self, method):
        request = {"jsonrpc": "2.0", "method": method, "id": "k0ngo-era"}
        response = self.get("", encoded(request))
        require(
            response["jsonrpc"] == "2.0" and response["id"] == request["id"] and "error" not in response,
            "local Ogmios query failed",
        )
        return response["result"]

    def coverage(self, index, lo, hi):
        origin = millis(self.query("queryNetwork/startTime"))
        require(origin == index.origin, "local node and index clocks differ")
        summaries = self.query("queryLedgerState/eraSummaries")
        tip = self.query("queryNetwork/tip")
        hex_bytes(tip["id"], 32)
        point = index.block(tip["id"])
        require(
            point["hash"] == tip["id"]
            and point["slot"] == uint(tip["slot"])
            and index.block(point["height"]) == point,
            "era source tip differs from settlement index",
        )
        require(type(summaries) is list and 0 < len(summaries) <= 32, "local era history unavailable")
        previous_end = None
        coverage = None
        for i, era in enumerate(summaries):
            start = era["start"]
            first = (uint(start["slot"]), uint(start["time"]["seconds"]))
            require(i == 0 or previous_end == first, "discontinuous local era history")
            ms = uint(era["parameters"]["slotLength"]["milliseconds"])
            require(ms > 0, "invalid local era clock")
            last = None
            if "end" in era:
                end = era["end"]
                last = (uint(end["slot"]), uint(end["time"]["seconds"]))
                require(
                    last[0] >= first[0] and (last[0] - first[0]) * ms == (last[1] - first[1]) * 1000,
                    "local era endpoints disagree with its slot length",
                )
            else:
                # Ogmios v7 omits end only for the final EraUnbounded.
                require(i == len(summaries) - 1, "missing interior local era horizon")
            if (
                first[0] <= lo < hi
                and (last is None or hi <= last[0])
                and ms == 1000
                and first[0] == first[1]
            ):
                coverage = {
                    "startSlot": first[0],
                    "endSlot": None if last is None else last[0],
                    "slotLengthMs": ms,
                    "nodePoint": point,
                    "systemStartMs": origin,
                }
            previous_end = last
        require(coverage is not None, "local era history does not cover the whole acceptance")
        return coverage
