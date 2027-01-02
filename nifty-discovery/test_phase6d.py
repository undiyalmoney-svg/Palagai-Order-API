"""Phase 6D vehicles. Never live-trades. OTM is not ATM."""

import unittest

from phase6d import angel_equity_mis_rt, otm_strike, replay_on_book


def book(name, kind, strike, bars, lot=65):
    return {"name": name, "kind": kind, "strike": strike, "expiry": "05JAN27", "lot": lot, "bars": bars}


def bar(iso, hm, c, date="2026-12-10", v=10, h=None, l=None):
    return {"iso": iso, "date": date, "hm": hm, "o": c, "h": h or c + 5, "l": l or max(0.05, c - 5), "c": c, "v": v}


class Phase6dTests(unittest.TestCase):
    def test_otm_is_not_atm(self):
        self.assertEqual(otm_strike("CE", 25300, 1), 25400)
        self.assertEqual(otm_strike("PE", 25300, 1), 25200)
        self.assertNotEqual(otm_strike("CE", 25300, 1), 25300)

    def test_raised_capital_fills_what_10k_skips(self):
        b = book("NIFTY05JAN2725300CE", "CE", 25300, [
            bar("2026-12-10T10:00:00+05:30", 600, 200),
            bar("2026-12-10T10:05:00+05:30", 605, 200),
            bar("2026-12-10T10:10:00+05:30", 610, 180),
        ])
        trade = {"iso": "2026-12-10T10:00:00+05:30", "date": "2026-12-10", "side": "buy"}
        skip = replay_on_book(trade, b, "next_close", 10_000)
        fill = replay_on_book(trade, b, "next_close", 30_000)
        self.assertTrue(skip.get("skip", "").startswith("capital_exceeds"))
        self.assertIsNone(fill.get("skip"))
        self.assertEqual(fill["capital_needed"], 13000)

    def test_missing_book_not_invented(self):
        trade = {"iso": "2026-12-10T10:00:00+05:30", "date": "2026-12-10", "side": "buy"}
        q = replay_on_book(trade, None, "next_close", 10_000)
        self.assertEqual(q["skip"], "UNTESTABLE_no_listed_contract")

    def test_angel_equity_min_brokerage(self):
        parts = angel_equity_mis_rt(100, 101, 1)
        self.assertGreaterEqual(parts["brokerage"], 10.0)
        self.assertIn("not a contract note", parts["source"])


if __name__ == "__main__":
    unittest.main()
