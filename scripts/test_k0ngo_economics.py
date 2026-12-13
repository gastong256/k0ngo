from dataclasses import replace
from decimal import Decimal
import unittest

from k0ngo_economics import Assumptions, analyze, sensitivity


class EconomicsTest(unittest.TestCase):
    def test_independent_square_root_example_and_cash_flows(self):
        a = Assumptions(f=.75, stake=.5, slots=2, payout=100, premium=32, service_fee=5,
                        provider_tx=2, service_tx=1, verification=3, buyer_tx=4,
                        annual_rate=Decimal(".08"), lock_hours=4380)
        result = analyze(a)
        self.assertEqual(result["p"], .5)
        self.assertEqual(result["q"], .25)
        self.assertEqual(result["expected_eligible_slots"], 1)
        self.assertEqual(result["lovelace"], {
            "expected_payout": 25, "provider_net_premium": 27,
            "provider_transaction_cost": 2, "provider_capital_cost": 4,
            "provider_expected_result_before_risk_load": -4, "protocol_fee_revenue": 5,
            "service_transaction_cost": 1, "service_verification_cost": 3,
            "service_contribution_before_overhead": 1, "buyer_upfront_cost": 36,
        })

    def test_tiny_probability_and_normal_case(self):
        small = analyze(Assumptions(f=1e-18, stake=.5, slots=10**15))
        self.assertAlmostEqual(small["p"] / 5e-19, 1.0, places=15)
        self.assertAlmostEqual(small["q"], 0.9995001249791693, places=15)
        self.assertAlmostEqual(analyze(Assumptions())["q"], .330240, places=6)
        self.assertAlmostEqual(analyze(Assumptions(stake=.00001))["q"], .801246, places=6)

    def test_boundaries_and_rounding(self):
        a = Assumptions(f=.5, stake=1, slots=1, payout=1, premium=0, service_fee=0,
                        provider_tx=0, annual_rate=Decimal(0), lock_hours=0)
        self.assertEqual(analyze(a)["lovelace"]["expected_payout"], 0)  # 0.5 rounds to even
        self.assertEqual(analyze(replace(a, payout=3))["lovelace"]["expected_payout"], 2)
        self.assertEqual(analyze(replace(a, f=0))["q"], 1)
        self.assertEqual(analyze(replace(a, f=1))["q"], 0)
        for bad in ({"f": float("nan")}, {"stake": 0}, {"slots": 0}, {"slots": 2**53},
                    {"payout": 0}, {"service_fee": 1}, {"provider_tx": -1}, {"lock_hours": -1},
                    {"annual_rate": Decimal("Infinity")}):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                analyze(replace(a, **bad))

    def test_sensitivity_changes_one_assumption_group_at_a_time(self):
        a = Assumptions()
        current = analyze(a)
        cases = sensitivity(a)
        self.assertGreater(cases["lower_stake"]["q"], current["q"])
        self.assertLess(cases["higher_stake"]["q"], current["q"])
        for name in ("double_payout", "lower_service_fee", "double_operating_costs", "double_lock"):
            self.assertEqual(cases[name]["q"], current["q"])
        money = current["lovelace"]
        self.assertEqual(cases["lower_service_fee"]["lovelace"]["provider_net_premium"],
                         money["provider_net_premium"] + a.service_fee // 2)
        self.assertLess(cases["double_lock"]["lovelace"]["provider_expected_result_before_risk_load"],
                        money["provider_expected_result_before_risk_load"])


if __name__ == "__main__":
    unittest.main()
