"""Phase 6E evidence gates. Never live-trades. Never mix OTM into ATM."""

import unittest

from cycle import split_days
from phase6e import concentration, gates, med, mean, scale_fills


class Phase6eTests(unittest.TestCase):
    def test_split_is_chronological(self):
        days = [f"2026-01-{i:02d}" for i in range(1, 11)]
        tr, va, te = split_days(days)
        self.assertLess(max(tr), min(va))
        self.assertLess(max(va), min(te))

    def test_median_can_disagree_with_mean(self):
        nets = [-10, -10, -10, -10, 100]
        self.assertGreater(mean(nets), med(nets))
        conc = concentration(nets)
        self.assertGreater(conc["top_10pct_days_share_of_gross_profit"], 50)

    def test_promotion_fails_without_bid_ask_and_auth(self):
        split = {
            "train": {"n_days": 100, "median_day_rs": 10, "concentration": {"top_10pct_days_share_of_gross_profit": 20}},
            "val": {"n_days": 30, "median_day_rs": 10, "concentration": {"top_10pct_days_share_of_gross_profit": 20}},
            "test": {"n_days": 80, "median_day_rs": 10, "concentration": {"top_10pct_days_share_of_gross_profit": 20}, "max_dd_rs": -100},
            "all": {"n_days": 210, "median_day_rs": 10, "max_dd_rs": -100, "concentration": {"top_10pct_days_share_of_gross_profit": 20}},
            "metrics_train": {"net": 100, "profit_factor": 1.2, "win_rate": 55},
            "metrics_val": {"net": 40, "profit_factor": 1.2, "win_rate": 55},
            "metrics_test": {"net": 50, "profit_factor": 1.2, "win_rate": 55},
        }
        g = gates(split, 10_000, 10, 10, False, 60, "gap")
        self.assertFalse(g["passed"])
        self.assertFalse(g["paper_candidate"])
        self.assertIn("bid_ask_measured", g["failed_gates"])
        self.assertIn("explicit_paper_authorization", g["failed_gates"])

    def test_scale_fills_worsens_net(self):
        fills = [{"date": "2026-12-10", "gross": 100, "charges_parts": {"total": 40}, "slip_rs": 10, "prem": 100, "lot": 65, "net": 50, "costs": 50}]
        worse = scale_fills(fills, charge_mult=2.0)
        self.assertLess(worse[0]["net"], fills[0]["net"])


if __name__ == "__main__":
    unittest.main()
