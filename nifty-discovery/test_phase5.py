"""Phase 5 new-family detectors. Never live-trades."""

import unittest

from engine import signal


def bar(**kw):
    b = {
        "o": 25000, "h": 25010, "l": 24990, "c": 25005,
        "atr": 20, "range": 20, "body": 5, "bull": True, "bear": False,
        "ema9": 25010, "ema21": 24990, "ema50": 24950,
        "vwap": 25000, "pdh": 25100, "pdl": 24800, "pdc": 24950,
        "day_open": 24980, "gap_pct": 0.4, "hm": 10 * 60 + 15,
        "adx": 30, "or30_h": 25040, "or30_l": 24960, "bb_w": 0.01,
        "fut_vol": 2000, "fut_vol_med": 1000, "fut_o": 25000, "fut_c": 25020,
        "htf_up": True,
    }
    b.update(kw)
    return b


class Phase5SignalTests(unittest.TestCase):
    def test_vwap_reclaim_needs_four_bars_below(self):
        bars = [bar(h=24990, c=24980, vwap=25000, bull=False, bear=True) for _ in range(4)]
        bars.append(bar(c=25020, h=25030, l=24995, vwap=25000, bull=True, bear=False))
        self.assertEqual(signal(bars, 4, "vwap_reclaim"), "buy")

    def test_gap_hold_is_continuation_not_fill(self):
        bars = [bar() for _ in range(3)]
        b = bar(gap_pct=0.4, pdc=24900, c=25040, hm=9 * 60 + 50, range=40, atr=20, bull=True, bear=False)
        bars.append(b)
        self.assertEqual(signal(bars, 3, "gap_hold"), "buy")

    def test_regime_switch_uses_fade_when_adx_low(self):
        bars = [bar(adx=12, day_open=25000, c=24960, atr=20, hm=10 * 60 + 30, bull=True, bear=False) for _ in range(2)]
        bars[1]["c"] = 24960
        bars[1]["day_open"] = 25000
        bars[1]["atr"] = 20
        bars[1]["bull"] = True
        bars[1]["bear"] = False
        self.assertEqual(signal(bars, 1, "regime_switch"), "buy")


if __name__ == "__main__":
    unittest.main()
