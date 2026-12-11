"""V2 evidence wire and clock interface. Source acquisition and signing use separate entry points."""

from formats import MAX_INT, Invalid, Unavailable, decimal, encoded, hex_bytes, native, uint
from timing import PREPROD_SHELLEY_MS, PREPROD_SHELLEY_SLOT, preprod_upper_slot


def deployment_id(deployment):
    return native("v2-deployment-id", data=encoded(deployment))


def event_message(event):
    return bytes.fromhex(native("v2-event-bytes", data=encoded(event)))


def windows(deployment, epoch):
    deployment_id(deployment)  # Check the complete deployment with the version-specific wire codec.
    if not 3 <= uint(epoch) <= 2**32 - 1:
        raise Invalid("unsupported covered epoch")
    start = decimal(deployment["systemStartMs"])
    origin = decimal(deployment["settlementOriginMs"])
    first = 600 * epoch
    opens = max(origin, (start + 100 * decimal(deployment["checkpointSlot"]) + 999) // 1000 * 1000)
    cutoff = (start + 100 * (first - 1320)) // 1000 * 1000
    claim_from = (start + 100 * (first + 600) + 999) // 1000 * 1000
    local = deployment["profile"] == 1
    claim_until = claim_from + (900_000 if local else 86_400_000)
    if opens >= cutoff or claim_until + 1000 > MAX_INT:
        raise Invalid("unusable policy interval")
    return {"opens": opens, "cutoff": cutoff, "claimFrom": claim_from, "claimUntil": claim_until,
            "settlementCutoffSlot": (0 if local else PREPROD_SHELLEY_SLOT) + (cutoff - origin) // 1000,
            "entropyTargetSlot": preprod_upper_slot(cutoff) + 1}


def check_purchase_time(deployment, epoch, quote_until_ms, lo_slot, hi_slot, block_slot, observed_ms=None):
    """Check time only after the trusted reader establishes the block, transaction and Active output."""
    w = windows(deployment, epoch)
    origin_slot = 0 if deployment["profile"] == 1 else PREPROD_SHELLEY_SLOT
    origin = decimal(deployment["settlementOriginMs"])

    def at(slot):
        if uint(slot) < origin_slot:
            raise Invalid("slot precedes the supported settlement segment")
        return uint(origin + (slot - origin_slot) * 1000)

    lo, hi, block_ms = at(lo_slot), at(hi_slot), at(block_slot)
    if not (w["opens"] <= lo <= block_ms < hi <= uint(quote_until_ms) <= w["cutoff"]) or quote_until_ms % 1000:
        raise Invalid("acceptance outside its authenticated interval")
    if deployment["profile"] == 1 and (observed_ms is None or not block_ms <= uint(observed_ms) < w["cutoff"]):
        raise Unavailable("missing timely independent observation of local purchase")


def check_anchor_time(deployment, epoch, parent, anchor, tip, inclusion_slot, descendant_slot):
    """Check coordinates after the readers have authenticated the canonical headers and native inclusion."""
    target = windows(deployment, epoch)["entropyTargetSlot"]
    first = epoch * 600
    required = 6 if deployment["profile"] == 1 else 2160
    depth = uint(tip["height"]) - uint(anchor["height"])
    anchor_slot = uint(anchor["slot"])
    anchor_ms = PREPROD_SHELLEY_MS + (anchor_slot - PREPROD_SHELLEY_SLOT) * 1000
    inclusion_ms = decimal(deployment["systemStartMs"]) + uint(inclusion_slot) * 100
    if not (hex_bytes(parent["hash"], 32) == hex_bytes(anchor["parent"], 32) and
            uint(parent["height"]) + 1 == anchor["height"] and
            PREPROD_SHELLEY_SLOT <= uint(parent["slot"]) < target <= anchor_slot < uint(tip["slot"]) and
            depth >= required and anchor_ms <= inclusion_ms and
            first - 1200 <= inclusion_slot < uint(descendant_slot) < first - 600):
        raise Unavailable("anchor selection, depth or covered chronology is inconclusive")
