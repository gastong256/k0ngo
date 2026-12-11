"""UTC/POSIX mapping for the pinned pure-Conway profile and the preprod segment."""

from datetime import datetime, timezone, timedelta
from fractions import Fraction
from math import ceil

PREPROD_SHELLEY_SLOT = 86400
PREPROD_SHELLEY_MS = 1655769600000
PREPROD_SLOT_MS = 1000
UTC_EPOCH = datetime(1970, 1, 1, tzinfo=timezone.utc)


def millis(iso):
    delta = datetime.fromisoformat(iso) - UTC_EPOCH
    if delta.microseconds % 1000:
        raise ValueError("expected integral milliseconds")
    return delta // timedelta(milliseconds=1)


def utc(ms):
    return (UTC_EPOCH + timedelta(milliseconds=ms)).isoformat().replace("+00:00", "Z")


def preprod_upper_slot(ms):
    if ms < PREPROD_SHELLEY_MS:
        raise ValueError("outside the supported preprod slot segment")
    return PREPROD_SHELLEY_SLOT + (ms - PREPROD_SHELLEY_MS) // PREPROD_SLOT_MS


def bounds(genesis, epoch):
    # Activated only by capture after confirming pure Conway/PV10, exact era
    # history and this genesis with our own pinned node.
    if genesis["networkMagic"] != 731001 or genesis["protocolParams"]["protocolVersion"] != {"major": 10, "minor": 0}:
        raise ValueError("cutoff rule requires the controlled PV10 Conway genesis")
    if type(epoch) is not int or epoch < 3:
        raise ValueError("target must leave two earlier epochs and a purchase window")
    f = Fraction(str(genesis["activeSlotsCoeff"]))
    k, length = genesis["securityParam"], genesis["epochLength"]
    slot_ms = Fraction(str(genesis["slotLength"])) * 1000
    if not 0 < f < 1 or k <= 0 or slot_ms <= 0 or slot_ms.denominator != 1:
        raise ValueError("unsupported timing parameters")
    window = ceil(4 * k / f)
    if window >= length:
        raise ValueError("no evolving randomness interval in the preceding epoch")
    first = epoch * length
    freeze = first - window
    # One full epoch ahead of the freeze, plus another epoch for the previous
    # header-hash contribution. This is a conservative pilot choice in slots.
    cutoff = freeze - 2 * length
    start_ms = millis(genesis["systemStart"])
    cutoff_ms = start_ms + cutoff * int(slot_ms)
    return {"firstSlot": first, "windowSlots": window, "freezeSlot": freeze,
            "cutoffSlot": cutoff, "cutoffPosixMs": cutoff_ms,
            "latestPreprodInvalidHereafter": preprod_upper_slot(cutoff_ms)}
