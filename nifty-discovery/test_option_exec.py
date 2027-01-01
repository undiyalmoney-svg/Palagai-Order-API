"""Listed-print replay must skip gaps and 10k overflows. Never live-trades."""

import unittest

from option_exec import pick_contract, replay_trade


def book(name, kind, strike, bars):
    by_iso = {b["iso"]: b for b in bars}
    by_hm = {(b["date"], b["hm"]): b for b in bars}
    return {"name": name, "kind": kind, "strike": strike, "expiry": "05JAN27", "bars": bars, "by_iso": by_iso, "by_hm": by_hm}


def bar(iso, hm, c, v=10, date="2026-12-10"):
    return {"iso": iso, "date": date, "hm": hm, "o": c, "h": c + 2, "l": c - 2, "c": c, "v": v}


class OptionExecTests(unittest.TestCase):
    def test_skips_missing_option_bar(self):
        series = {
            "NIFTY05JAN2725300CE": book(
                "NIFTY05JAN2725300CE",
                "CE",
                25300,
                [bar("2026-12-10T10:00:00+05:30", 600, 120)],
            )
        }
        trade = {
            "side": "buy",
            "entry": 25300,
            "exit": 25320,
            "date": "2026-12-10",
            "iso": "2026-12-10T11:00:00+05:30",
            "net": 1,
        }
        row = replay_trade(trade, series)
        self.assertEqual(row["skip"], "no_option_bar")

    def test_skips_premium_over_10k(self):
        series = {
            "NIFTY05JAN2725300CE": book(
                "NIFTY05JAN2725300CE",
                "CE",
                25300,
                [
                    bar("2026-12-10T10:00:00+05:30", 600, 200),
                    bar("2026-12-10T10:05:00+05:30", 605, 210),
                ],
            )
        }
        trade = {
            "side": "buy",
            "entry": 25300,
            "exit": 25320,
            "date": "2026-12-10",
            "iso": "2026-12-10T10:00:00+05:30",
            "net": 1,
        }
        row = replay_trade(trade, series)
        self.assertEqual(row["skip"], "premium_exceeds_10k")
        self.assertGreater(row["capital_needed"], 10_000)

    def test_fill_uses_actual_premium_not_delta_model(self):
        series = {
            "NIFTY05JAN2725300PE": book(
                "NIFTY05JAN2725300PE",
                "PE",
                25300,
                [
                    bar("2026-12-10T10:00:00+05:30", 600, 90),
                    bar("2026-12-10T10:05:00+05:30", 605, 70),
                    bar("2026-12-10T15:15:00+05:30", 915, 70),
                ],
            )
        }
        trade = {
            "side": "sell",
            "entry": 25300,
            "exit": 25280,
            "date": "2026-12-10",
            "iso": "2026-12-10T10:00:00+05:30",
            "net": 99,
        }
        row = replay_trade(trade, series, sl_pct=0.30, tp_pct=0.60)
        self.assertIsNone(row["skip"])
        self.assertEqual(row["prem"], 90)
        self.assertEqual(row["unit"], "actual_option_rs")
        self.assertLess(row["capital_needed"], 10_000)
        self.assertLess(row["net"], 0)

    def test_pick_nearest_strike(self):
        series = {
            "a": book("a", "CE", 25100, [bar("2026-12-10T10:00:00+05:30", 600, 80)]),
            "b": book("b", "CE", 25300, [bar("2026-12-10T10:00:00+05:30", 600, 80)]),
        }
        hit = pick_contract(series, "buy", 25290, "2026-12-10")
        self.assertEqual(hit["strike"], 25300)


if __name__ == "__main__":
    unittest.main()
