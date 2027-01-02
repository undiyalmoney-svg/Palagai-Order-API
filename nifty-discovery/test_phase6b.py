"""Phase 6B ATM vs 1-step ITM/OTM quotes. Never live-trades."""

import unittest

from phase6b import nearby_strikes, quote_entry


def book(name, kind, strike, bars, lot=65):
    return {
        "name": name, "kind": kind, "strike": strike, "expiry": "05JAN27", "lot": lot,
        "bars": bars,
    }


def bar(iso, hm, c, v=10, date="2026-12-10"):
    return {"iso": iso, "date": date, "hm": hm, "o": c, "h": c + 2, "l": c - 2, "c": c, "v": v}


class Phase6bTests(unittest.TestCase):
    def test_ce_otm_is_higher_strike(self):
        r = nearby_strikes("CE", 25300)
        self.assertEqual(r["atm"], 25300)
        self.assertEqual(r["otm1"], 25400)
        self.assertEqual(r["itm1"], 25200)

    def test_pe_otm_is_lower_strike(self):
        r = nearby_strikes("PE", 25300)
        self.assertEqual(r["otm1"], 25200)
        self.assertEqual(r["itm1"], 25400)

    def test_premium_times_lot_is_capital(self):
        b = book(
            "NIFTY05JAN2725300CE", "CE", 25300,
            [
                bar("2026-12-10T10:00:00+05:30", 600, 200),
                bar("2026-12-10T10:05:00+05:30", 605, 200),
            ],
        )
        trade = {"iso": "2026-12-10T10:00:00+05:30", "date": "2026-12-10", "side": "buy", "entry": 25300}
        q = quote_entry(b, trade)
        self.assertTrue(q["tape"])
        self.assertEqual(q["prem"], 200)
        self.assertEqual(q["capital_needed"], 13000)
        self.assertFalse(q["affordable_10k"])

    def test_missing_book_is_tape_false_not_invented(self):
        trade = {"iso": "2026-12-10T10:00:00+05:30", "date": "2026-12-10"}
        q = quote_entry(None, trade)
        self.assertFalse(q["tape"])
        self.assertEqual(q["reason"], "no_listed_contract")


if __name__ == "__main__":
    unittest.main()
