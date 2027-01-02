"""Phase 6C capital bands. Never live-trades. Never mix OTM into ATM."""

import unittest

from phase6c import BANDS, angel_options_rt_parts, band_row, quote_bucket, rung_sensitivity


def rec(tape, capital=None, prem=None, reason=None, moneyness="atm"):
    q = {"tape": tape, "moneyness": moneyness}
    if tape:
        q.update({"capital_needed": capital, "prem": prem, "lot": 65, "contract": "X"})
    else:
        q["reason"] = reason or "no_listed_contract"
    return {"date": "2026-12-10", "side": "buy", "kind": "CE", "spot": 25300, "quotes": {"atm": q, "otm1": dict(q, moneyness="otm1")}}


class Phase6cTests(unittest.TestCase):
    def test_bands_span_10k_to_40k(self):
        self.assertEqual(BANDS[0], 10000)
        self.assertEqual(BANDS[-1], 40000)

    def test_eligible_mapped_affordable_are_separate(self):
        rows = [
            rec(False),
            rec(True, 13000, 200),
            rec(True, 9000, 138),
        ]
        eligible, mapped, unmapped = quote_bucket(rows, "atm")
        self.assertEqual(len(eligible), 3)
        self.assertEqual(len(mapped), 2)
        self.assertEqual(len(unmapped), 1)
        at_10k = band_row(3, mapped, 10000)
        at_15k = band_row(3, mapped, 15000)
        self.assertEqual(at_10k["affordable_signals"], 1)
        self.assertEqual(at_15k["affordable_signals"], 2)
        self.assertEqual(at_10k["mapped_signals"], 2)
        self.assertEqual(at_10k["eligible_signals"], 3)

    def test_otm_not_copied_into_atm(self):
        rows = [
            {
                "date": "2026-12-10", "side": "buy", "kind": "CE", "spot": 25300,
                "quotes": {
                    "atm": {"tape": True, "capital_needed": 20000, "prem": 307.69, "lot": 65, "moneyness": "atm"},
                    "otm1": {"tape": True, "capital_needed": 8000, "prem": 123.08, "lot": 65, "moneyness": "otm1"},
                },
            }
        ]
        atm = rung_sensitivity(rows, "atm")
        otm = rung_sensitivity(rows, "otm1")
        a10 = next(b for b in atm["bands"] if b["capital_rs"] == 10000)
        o10 = next(b for b in otm["bands"] if b["capital_rs"] == 10000)
        self.assertEqual(a10["affordable_signals"], 0)
        self.assertEqual(o10["affordable_signals"], 1)
        self.assertFalse(atm["otm_substituted_into_atm"])

    def test_angel_brokerage_is_20_per_order(self):
        parts = angel_options_rt_parts(100, 100, 65)
        self.assertEqual(parts["brokerage"], 40.0)
        self.assertGreater(parts["stt"], 0)
        self.assertFalse(parts.get("intro_discount_assumed"))


if __name__ == "__main__":
    unittest.main()
