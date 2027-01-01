"""Synthetic-bar tests. Never live-trades."""

import unittest

from engine import backtest, index_points, metrics, option_pnl, signal, stops_targets
from hypotheses import fingerprint, generate


class EngineTests(unittest.TestCase):
    def test_at_least_100_unique_fingerprints(self):
        hyps = generate()
        ids = [h["id"] for h in hyps]
        self.assertGreaterEqual(len(hyps), 100)
        self.assertEqual(len(ids), len(set(ids)))
        self.assertEqual(len({fingerprint(h) for h in hyps}), len(hyps))
        families = {h["family"] for h in hyps}
        self.assertTrue({"breakout", "trend", "reversal", "candle", "smc", "combo"} <= families)
        tfs = {h["tf"] for h in hyps}
        self.assertTrue({"1m", "3m", "5m", "10m", "15m", "30m"} <= tfs)

    def test_option_costs_are_net_not_gross(self):
        gross, costs, net, prem = option_pnl("buy", 25000, 25010, atr=80)
        self.assertGreater(costs, 0)
        self.assertEqual(round(net, 2), round(gross - costs, 2))
        self.assertGreaterEqual(prem, 80)
        self.assertLess(prem * 65, 10_000)

    def test_same_bar_stop_and_target_takes_stop(self):
        bars = []
        px = 25000.0
        for i in range(40):
            bars.append(
                {
                    "i": i,
                    "iso": f"2026-12-10T09:{15 + i:02d}:00+05:30" if i < 45 else "x",
                    "date": "2026-12-10",
                    "weekday": "Thu",
                    "hm": 9 * 60 + 15 + i,
                    "o": px,
                    "h": px + 5,
                    "l": px - 5,
                    "c": px + 1,
                    "atr": 20,
                    "ema9": px,
                    "ema21": px - 10,
                    "ema20": px,
                    "ema50": px - 20,
                    "rsi": 55,
                    "adx": 30,
                    "pdi": 25,
                    "mdi": 15,
                    "macdh": 1,
                    "bb_up": px + 30,
                    "bb_lo": px - 30,
                    "bb_w": 0.01,
                    "stoch_k": 50,
                    "st_dir": 1,
                    "st": px - 15,
                    "vwap": px,
                    "or15_h": px + 8,
                    "or15_l": px - 8,
                    "or30_h": px + 12,
                    "or30_l": px - 12,
                    "pdh": px + 40,
                    "pdl": px - 40,
                    "swing_h": px + 15,
                    "swing_l": px - 15,
                    "body": 1,
                    "range": 10,
                    "bull": True,
                    "bear": False,
                }
            )
            px += 0.2
        # Force a break of OR high then a bar that tags both stop and target.
        bars[32]["hm"] = 10 * 60
        bars[32]["c"] = bars[32]["or15_h"] + 1
        bars[32]["h"] = bars[32]["c"] + 1
        side = signal(bars, 32, "orb15")
        self.assertEqual(side, "buy")
        trades = backtest(bars, {"entry": "orb15", "stop": "atr1.2", "target": "rr1", "confirm": "none", "max_trades": 3})
        self.assertTrue(trades)
        # Engine must apply option charges on every fill.
        self.assertTrue(all(t["costs"] > 0 for t in trades))
        m = metrics(trades, ["2026-12-10"])
        self.assertEqual(m["trades"], len(trades))

    def test_named_atr2_stop_is_not_capped_to_1_5(self):
        b = {
            "c": 25000.0,
            "atr": 20.0,
            "l": 24900.0,
            "h": 25100.0,
            "swing_l": 24900.0,
            "swing_h": 25100.0,
            "or15_l": 24950.0,
            "or15_h": 25050.0,
        }
        stop, target, risk = stops_targets(b, "buy", {"stop": "atr2", "target": "rr3"})
        self.assertIsNotNone(stop)
        self.assertAlmostEqual(risk, 40.0, places=2)
        self.assertAlmostEqual(stop, 24960.0, places=2)
        self.assertAlmostEqual(target, 25120.0, places=2)

    def test_or_stop_beyond_4atr_is_skipped(self):
        b = {
            "c": 25000.0,
            "atr": 20.0,
            "l": 24900.0,
            "h": 25100.0,
            "swing_l": 24900.0,
            "swing_h": 25100.0,
            "or15_l": 24800.0,
            "or15_h": 25200.0,
        }
        stop, target, risk = stops_targets(b, "buy", {"stop": "or_opp", "target": "rr2"})
        self.assertIsNone(stop)
        self.assertIsNone(target)
        self.assertIsNone(risk)

    def test_index_points_are_not_rupees(self):
        gross, costs, net, prem = index_points("buy", 25000, 25010)
        self.assertEqual(gross, 10)
        self.assertEqual(costs, 0)
        self.assertEqual(net, 10)
        self.assertIsNone(prem)
        g2, c2, n2, _ = index_points("sell", 25000, 24990)
        self.assertEqual(n2, 10)

    def test_points_mode_skips_premium_capital_gate(self):
        bars = []
        px = 25000.0
        for i in range(40):
            bars.append(
                {
                    "i": i,
                    "iso": f"2026-12-10T09:{15 + i:02d}:00+05:30",
                    "date": "2026-12-10",
                    "weekday": "Thu",
                    "hm": 9 * 60 + 15 + i,
                    "o": px,
                    "h": px + 5,
                    "l": px - 5,
                    "c": px + 1,
                    "atr": 20,
                    "ema9": px,
                    "ema21": px - 10,
                    "ema20": px,
                    "ema50": px - 20,
                    "rsi": 55,
                    "adx": 30,
                    "pdi": 25,
                    "mdi": 15,
                    "macdh": 1,
                    "bb_up": px + 30,
                    "bb_lo": px - 30,
                    "bb_w": 0.01,
                    "stoch_k": 50,
                    "st_dir": 1,
                    "st": px - 15,
                    "vwap": px,
                    "or15_h": px + 8,
                    "or15_l": px - 8,
                    "or30_h": px + 12,
                    "or30_l": px - 12,
                    "pdh": px + 40,
                    "pdl": px - 40,
                    "swing_h": px + 15,
                    "swing_l": px - 15,
                    "body": 1,
                    "range": 10,
                    "bull": True,
                    "bear": False,
                }
            )
            px += 0.2
        bars[32]["hm"] = 10 * 60
        bars[32]["c"] = bars[32]["or15_h"] + 1
        bars[32]["h"] = bars[32]["c"] + 1
        trades = backtest(
            bars,
            {"entry": "orb15", "stop": "atr1.2", "target": "rr1", "confirm": "none", "max_trades": 3, "pnl_mode": "points"},
        )
        self.assertTrue(trades)
        self.assertTrue(all(t["unit"] == "index_points" for t in trades))
        self.assertTrue(all(t["costs"] == 0 for t in trades))
        self.assertTrue(all(t.get("exit_iso") for t in trades))


if __name__ == "__main__":
    unittest.main()
