"""Phase 4 mapping: next-bar, no lookahead, capital skip, stop-first. Never live-trades."""

import unittest

from option_phase4 import expiry_date, pick_listed, replay_signal


def book(name, kind, strike, expiry, bars, lot=65):
    by_iso = {b["iso"]: b for b in bars}
    by_hm = {(b["date"], b["hm"]): b for b in bars}
    return {
        "name": name, "kind": kind, "strike": strike, "expiry": expiry, "lot": lot,
        "bars": bars, "by_iso": by_iso, "by_hm": by_hm,
    }


def bar(iso, hm, c, v=10, date="2026-12-28", h=None, l=None):
    return {
        "iso": iso, "date": date, "hm": hm, "o": c, "h": c + 5 if h is None else h,
        "l": c - 5 if l is None else l, "c": c, "v": v,
    }


class Phase4MapTests(unittest.TestCase):
    def test_expiry_parses_truncated_symbol(self):
        self.assertEqual(str(expiry_date("05JAN27")), "2027-01-05")
        self.assertEqual(str(expiry_date("05JAN2027")), "2027-01-05")

    def test_far_atm_is_untestable(self):
        series = {
            "x": book(
                "NIFTY05JAN2725300CE", "CE", 25300, "05JAN2027",
                [bar("2026-12-02T10:00:00+05:30", 600, 90, date="2026-12-02")],
            )
        }
        hit = pick_listed(series, "CE", 26000.0, "2026-12-02T10:15:00+05:30", "2026-12-02")
        self.assertIsNone(hit)

    def test_contract_starting_after_signal_is_untestable(self):
        series = {
            "x": book(
                "NIFTY05JAN2725300CE", "CE", 25300, "05JAN2027",
                [bar("2026-12-10T10:00:00+05:30", 600, 90, date="2026-12-10")],
            )
        }
        hit = pick_listed(series, "CE", 25300.0, "2026-12-02T10:15:00+05:30", "2026-12-02")
        self.assertIsNone(hit)

    def test_enters_next_bar_not_signal_bar(self):
        series = {
            "x": book(
                "NIFTY05JAN2725300PE", "PE", 25300, "05JAN2027",
                [
                    bar("2026-12-28T10:00:00+05:30", 600, 90),
                    bar("2026-12-28T10:05:00+05:30", 605, 88),
                    bar("2026-12-28T10:10:00+05:30", 610, 70, l=60, h=90),
                    bar("2026-12-28T15:15:00+05:30", 915, 70),
                ],
            )
        }
        trade = {
            "side": "sell", "entry": 25310, "exit": 25280, "date": "2026-12-28",
            "iso": "2026-12-28T10:00:00+05:30", "why": "signal",
        }
        row = replay_signal(trade, series, "next_close")
        self.assertIsNone(row.get("skip"))
        self.assertEqual(row["entry_iso"], "2026-12-28T10:05:00+05:30")
        self.assertNotEqual(row["entry_iso"], row["signal_iso"])
        self.assertEqual(row["prem"], 88)

    def test_capital_skip(self):
        series = {
            "x": book(
                "NIFTY05JAN2725300CE", "CE", 25300, "05JAN2027",
                [
                    bar("2026-12-28T10:00:00+05:30", 600, 200),
                    bar("2026-12-28T10:05:00+05:30", 605, 200),
                ],
            )
        }
        trade = {
            "side": "buy", "entry": 25300, "exit": 25320, "date": "2026-12-28",
            "iso": "2026-12-28T10:00:00+05:30",
        }
        row = replay_signal(trade, series, "next_close")
        self.assertEqual(row["skip"], "capital_exceeds_10k")

    def test_same_bar_stop_and_target_is_stop(self):
        series = {
            "x": book(
                "NIFTY05JAN2725300PE", "PE", 25300, "05JAN2027",
                [
                    bar("2026-12-28T10:00:00+05:30", 600, 90),
                    bar("2026-12-28T10:05:00+05:30", 605, 100),
                    bar("2026-12-28T10:10:00+05:30", 610, 100, l=50, h=200),
                ],
            )
        }
        trade = {
            "side": "sell", "entry": 25300, "exit": 25280, "date": "2026-12-28",
            "iso": "2026-12-28T10:00:00+05:30",
        }
        row = replay_signal(trade, series, "next_close")
        self.assertIsNone(row.get("skip"))
        self.assertEqual(row["why"], "stop_same_bar")
        self.assertTrue(row["ambiguous_stop_and_target"])


if __name__ == "__main__":
    unittest.main()
