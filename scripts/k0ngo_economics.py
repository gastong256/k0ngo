"""Illustrative underwriting arithmetic for one prospective fixed-payout policy."""

import argparse
from dataclasses import asdict, dataclass, replace
from decimal import Decimal, InvalidOperation, ROUND_HALF_EVEN, localcontext
import json
import math


@dataclass(frozen=True)
class Assumptions:
    f: float = 0.05
    stake: float = 0.00005
    slots: int = 432_000
    payout: int = 20_000_000
    premium: int = 5_000_000
    service_fee: int = 2_000_000
    provider_tx: int = 400_000
    service_tx: int = 100_000
    verification: int = 300_000
    buyer_tx: int = 300_000
    annual_rate: Decimal = Decimal("0.08")
    lock_hours: int = 168


def analyze(a: Assumptions) -> dict:
    if not 0 <= a.f <= 1 or not 0 < a.stake <= 1 or not 1 <= a.slots < 2**53:
        raise ValueError("require 0 <= f <= 1, 0 < stake <= 1, and 1 <= slots < 2^53")
    if a.payout <= 0 or not 0 <= a.service_fee <= a.premium:
        raise ValueError("require positive payout and a service fee between zero and the premium")
    if min(a.provider_tx, a.service_tx, a.verification, a.buyer_tx, a.lock_hours) < 0:
        raise ValueError("costs and lock hours must be nonnegative")
    if not a.annual_rate.is_finite() or a.annual_rate < 0:
        raise ValueError("annual capital rate must be finite and nonnegative")

    log_survival = -math.inf if a.f == 1 else a.stake * math.log1p(-a.f)
    p = -math.expm1(log_survival)
    q = math.exp(a.slots * log_survival)
    provider_premium = a.premium - a.service_fee
    with localcontext() as ctx:
        ctx.prec = 50
        expected = a.payout * Decimal(str(q))
        capital = a.payout * a.annual_rate * a.lock_hours / (365 * 24)
        provider_result = provider_premium - expected - a.provider_tx - capital
        money = {
            "expected_payout": expected,
            "provider_net_premium": provider_premium,
            "provider_transaction_cost": a.provider_tx,
            "provider_capital_cost": capital,
            "provider_expected_result_before_risk_load": provider_result,
            "protocol_fee_revenue": a.service_fee,
            "service_transaction_cost": a.service_tx,
            "service_verification_cost": a.verification,
            "service_contribution_before_overhead": a.service_fee - a.service_tx - a.verification,
            "buyer_upfront_cost": a.premium + a.buyer_tx,
        }
        rounded = {name: int(Decimal(value).to_integral_value(rounding=ROUND_HALF_EVEN))
                   for name, value in money.items()}
    inputs = asdict(a)
    inputs["annual_rate"] = str(a.annual_rate)
    return {"inputs": inputs, "p": p, "q": q, "expected_eligible_slots": a.slots * p,
            "lovelace": rounded}


def sensitivity(a: Assumptions) -> dict:
    cases = {
        "lower_stake": replace(a, stake=max(math.ulp(0.0), a.stake / 5)),
        "higher_stake": replace(a, stake=min(1.0, a.stake * 2)),
        "double_payout": replace(a, payout=a.payout * 2),
        "lower_service_fee": replace(a, service_fee=a.service_fee // 2),
        "double_operating_costs": replace(a, provider_tx=a.provider_tx * 2, service_tx=a.service_tx * 2,
                                          verification=a.verification * 2, buyer_tx=a.buyer_tx * 2),
        "double_lock": replace(a, lock_hours=a.lock_hours * 2),
    }
    return {name: analyze(case) for name, case in cases.items()}


def decimal_rate(text: str) -> Decimal:
    try:
        return Decimal(text)
    except InvalidOperation as error:
        raise argparse.ArgumentTypeError("expected a decimal capital rate") from error


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    for name, value in asdict(Assumptions()).items():
        convert = decimal_rate if isinstance(value, Decimal) else type(value)
        parser.add_argument("--" + name.replace("_", "-"), type=convert, default=value)
    parser.add_argument("--sensitivity", action="store_true", help="compare one change at a time")
    args = vars(parser.parse_args())
    compare = args.pop("sensitivity")
    a = Assumptions(**args)
    try:
        data = {"model": "illustrative independent slots with fixed prospective stake",
                "baseline": analyze(a)}
        if compare:
            data["sensitivity"] = sensitivity(a)
    except (ValueError, ArithmeticError) as error:
        parser.error(str(error))
    print(json.dumps(data, indent=2, allow_nan=False))


if __name__ == "__main__":
    main()
