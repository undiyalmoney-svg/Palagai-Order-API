"""Phase 6 detectors. Never live-trades."""

import unittest

from engine import signal


def bar(**kw):
    b = {
        "o": 25000, "h": 25010, "l": 24990, "c": 25005,
        "atr": 20, "atr7": 24, "atr21": 18, "range": 20, "body": 5,
        "bull": True, "bear": False, "ema9": 25010, "ema21": 24990,
        "vwap": 25000, "hm": 10 * 60 + 15, "date": "2026-12-10",
        "ses_h": 25040, "ses_l": 24960, "htf_up": True, "htf_ema_tag": True,
        "fut_vol": 500, "fut_vol_med": 1000, "fut_o": 25000, "fut_c": 25020,
        "fut_vwap": 25000,
    }
    b.update(kw)
    return b


class Phase6SignalTests(unittest.TestCase):
    def test_fut_dry_fade_sells_expansion_without_fut_volume(self):
        bars = [bar() for _ in range(3)]
        b = bar(range=40, atr=20, bull=True, bear=False, fut_vol=400, fut_vol_med=1000, c=25020)
        bars.append(b)
        self.assertEqual(signal(bars, 3, "fut_dry_fade"), "sell")

    def test_atr_ratio_trend_needs_expansion_regime(self):
        bars = [bar(atr7=24, atr21=18, ema9=25020, ema21=24980, bull=True, c=25030)]
        self.assertEqual(signal(bars, 0, "atr_ratio_trend"), "buy")

    def test_mtf_hold_break_needs_htf_and_range_break(self):
        bars = [bar(h=25000 + i, c=25000 + i, l=24990) for i in range(7)]
        bars[-1] = bar(h=25080, c=25070, l=25020, vwap=25010, htf_up=True, bull=True, bear=False)
        self.assertEqual(signal(bars, 6, "mtf_hold_break"), "buy")


if __name__ == "__main__":
    unittest.main()
