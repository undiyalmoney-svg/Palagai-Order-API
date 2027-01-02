"""Intraday Nifty 50 backtester. Modelled 1-lot ATM option on ₹10,000. Never live-trades."""

from __future__ import annotations

from typing import Any

from costs import NIFTY_LOT, option_slippage_rs, options_round_trip

CAPITAL = 10_000
DELTA = 0.50
SQUARE_OFF = 15 * 60 + 15
ENTRY_CUT = 14 * 60 + 45
HOLIDAYS = {"2027-01-01"}


def _f(x, default=None):
    return default if x is None else x


def _ema_pair(b, fast: int, slow: int):
    return b.get(f"ema{fast}"), b.get(f"ema{slow}")


def signal(bars: list[dict], i: int, entry: str, spec: dict | None = None) -> str | None:
    spec = spec or {}
    b = bars[i]
    p = bars[i - 1] if i else None
    if b["atr"] is None or b["ema21"] is None:
        return None
    rng, atr = b["range"], b["atr"]
    expand = atr > 0 and rng >= 1.8 * atr

    def close_above(level):
        return level and b["c"] > level and p and p["c"] <= level

    def close_below(level):
        return level and b["c"] < level and p and p["c"] >= level

    e = entry
    if e == "orb15":
        if b["hm"] < 9 * 60 + 30:
            return None
        if close_above(b["or15_h"]):
            return "buy"
        if close_below(b["or15_l"]):
            return "sell"
    elif e == "orb30":
        if b["hm"] < 9 * 60 + 45:
            return None
        if close_above(b["or30_h"]):
            return "buy"
        if close_below(b["or30_l"]):
            return "sell"
    elif e == "pdh":
        if close_above(b["pdh"]):
            return "buy"
    elif e == "pdl":
        if close_below(b["pdl"]):
            return "sell"
    elif e == "first15":
        mode = spec.get("first15_mode") or "break"
        if mode != "retest":
            return signal(bars, i, "orb15", spec)
        if b["hm"] < 9 * 60 + 30 or not b["or15_h"] or not b["or15_l"]:
            return None
        broke_up = any(x["c"] > (x["or15_h"] or 1e18) for x in bars[max(0, i - 8) : i] if x["date"] == b["date"])
        broke_dn = any(x["c"] < (x["or15_l"] or -1e18) for x in bars[max(0, i - 8) : i] if x["date"] == b["date"])
        if broke_up and b["l"] <= b["or15_h"] <= b["h"] and b["c"] > b["or15_h"]:
            return "buy"
        if broke_dn and b["l"] <= b["or15_l"] <= b["h"] and b["c"] < b["or15_l"]:
            return "sell"
    elif e == "squeeze_break":
        widths = [x["bb_w"] for x in bars[max(0, i - 20) : i] if x.get("bb_w")]
        if widths and b["bb_w"] and b["bb_w"] <= min(widths) * 1.05:
            if b["bb_up"] and b["c"] > b["bb_up"]:
                return "buy"
            if b["bb_lo"] and b["c"] < b["bb_lo"]:
                return "sell"
    elif e == "inside_break" and p:
        if p["h"] < bars[i - 2]["h"] and p["l"] > bars[i - 2]["l"] if i >= 2 else False:
            if b["c"] > p["h"]:
                return "buy"
            if b["c"] < p["l"]:
                return "sell"
    elif e == "range_break":
        lb = int(spec.get("lookback") or 8)
        if i < lb + 4:
            return None
        hi = max(x["h"] for x in bars[i - lb : i])
        lo = min(x["l"] for x in bars[i - lb : i])
        if b["c"] > hi:
            return "buy"
        if b["c"] < lo:
            return "sell"
    elif e == "failed_break" and p and i >= 8:
        hi = max(x["h"] for x in bars[i - 8 : i])
        lo = min(x["l"] for x in bars[i - 8 : i])
        if p["h"] > hi and b["c"] < hi and b["bear"]:
            return "sell"
        if p["l"] < lo and b["c"] > lo and b["bull"]:
            return "buy"
    elif e == "consol_break" and i >= 16:
        window = bars[i - 12 : i]
        w = max(x["h"] for x in window) - min(x["l"] for x in window)
        if atr > 0 and w < 1.2 * atr:
            if b["c"] > max(x["h"] for x in window):
                return "buy"
            if b["c"] < min(x["l"] for x in window):
                return "sell"
    elif e == "range_exp":
        if expand and b["bull"] and b["c"] > (b["ema21"] or 0):
            return "buy"
        if expand and b["bear"] and b["c"] < (b["ema21"] or 1e12):
            return "sell"
    elif e in ("ema9_21", "ema_cross") and p:
        fast = int(spec.get("ema_fast") or 9)
        slow = int(spec.get("ema_slow") or 21)
        f0, s0 = _ema_pair(p, fast, slow)
        f1, s1 = _ema_pair(b, fast, slow)
        if not all(x is not None for x in (f0, s0, f1, s1)):
            return None
        if f0 <= s0 and f1 > s1:
            return "buy"
        if f0 >= s0 and f1 < s1:
            return "sell"
    elif e == "ema20_50" and p and b["ema20"] and b["ema50"] and p["ema20"] and p["ema50"]:
        if p["ema20"] <= p["ema50"] and b["ema20"] > b["ema50"]:
            return "buy"
        if p["ema20"] >= p["ema50"] and b["ema20"] < b["ema50"]:
            return "sell"
    elif e == "vwap_trend" and p and b["vwap"] and p["vwap"]:
        if p["c"] <= p["vwap"] and b["c"] > b["vwap"] and (b["ema9"] or 0) > (b["ema21"] or 0):
            return "buy"
        if p["c"] >= p["vwap"] and b["c"] < b["vwap"] and (b["ema9"] or 0) < (b["ema21"] or 1e12):
            return "sell"
    elif e == "supertrend" and p and b["st"] is not None and p["st"] is not None:
        if p["st_dir"] <= 0 and b["st_dir"] > 0:
            return "buy"
        if p["st_dir"] >= 0 and b["st_dir"] < 0:
            return "sell"
    elif e == "hh_hl" and i >= 6:
        highs = [x["h"] for x in bars[i - 6 : i + 1]]
        lows = [x["l"] for x in bars[i - 6 : i + 1]]
        if highs[-1] > max(highs[:-1]) and lows[-1] > min(lows[:-1]) and b["bull"]:
            return "buy"
    elif e == "lh_ll" and i >= 6:
        highs = [x["h"] for x in bars[i - 6 : i + 1]]
        lows = [x["l"] for x in bars[i - 6 : i + 1]]
        if highs[-1] < max(highs[:-1]) and lows[-1] < min(lows[:-1]) and b["bear"]:
            return "sell"
    elif e == "pullback" and b["ema21"] and b["atr"]:
        if b["c"] > b["ema21"] and b["l"] <= b["ema21"] <= b["h"] and b["bull"]:
            return "buy"
        if b["c"] < b["ema21"] and b["l"] <= b["ema21"] <= b["h"] and b["bear"]:
            return "sell"
    elif e == "ma_retest" and b["ema20"] and p:
        if p["l"] > p["ema20"] and b["l"] <= b["ema20"] and b["c"] > b["ema20"]:
            return "buy"
        if p["h"] < p["ema20"] and b["h"] >= b["ema20"] and b["c"] < b["ema20"]:
            return "sell"
    elif e == "adx_trend" and b["adx"] and b["pdi"] and b["mdi"]:
        if b["adx"] >= 25 and b["pdi"] > b["mdi"] and b["bull"] and expand:
            return "buy"
        if b["adx"] >= 25 and b["mdi"] > b["pdi"] and b["bear"] and expand:
            return "sell"
    elif e == "macd" and p and b["macdh"] is not None and p["macdh"] is not None:
        if p["macdh"] <= 0 < b["macdh"]:
            return "buy"
        if p["macdh"] >= 0 > b["macdh"]:
            return "sell"
    elif e == "rsi_os" and b["rsi"] is not None and p and p["rsi"] is not None:
        if p["rsi"] < 30 <= b["rsi"]:
            return "buy"
    elif e == "rsi_ob" and b["rsi"] is not None and p and p["rsi"] is not None:
        if p["rsi"] > 70 >= b["rsi"]:
            return "sell"
    elif e == "bb_rev" and b["bb_lo"] and b["bb_up"]:
        if b["l"] <= b["bb_lo"] and b["bull"]:
            return "buy"
        if b["h"] >= b["bb_up"] and b["bear"]:
            return "sell"
    elif e == "double_top" and i >= 20:
        hs = sorted([x["h"] for x in bars[i - 20 : i]], reverse=True)[:2]
        if len(hs) == 2 and abs(hs[0] - hs[1]) <= 0.15 * atr and b["c"] < b["ema21"]:
            return "sell"
    elif e == "double_bot" and i >= 20:
        ls = sorted([x["l"] for x in bars[i - 20 : i]])[:2]
        if len(ls) == 2 and abs(ls[0] - ls[1]) <= 0.15 * atr and b["c"] > b["ema21"]:
            return "buy"
    elif e == "support_rej" and b["pdl"] and b["atr"]:
        if abs(b["l"] - b["pdl"]) <= 0.25 * atr and b["bull"]:
            return "buy"
    elif e == "resist_rej" and b["pdh"] and b["atr"]:
        if abs(b["h"] - b["pdh"]) <= 0.25 * atr and b["bear"]:
            return "sell"
    elif e == "vwap_mr" and b["vwap"] and b["atr"]:
        if b["c"] < b["vwap"] - 0.6 * atr and b["bull"]:
            return "buy"
        if b["c"] > b["vwap"] + 0.6 * atr and b["bear"]:
            return "sell"
    elif e == "engulf" and p:
        if b["bull"] and p["bear"] and b["c"] >= p["o"] and b["o"] <= p["c"]:
            return "buy"
        if b["bear"] and p["bull"] and b["c"] <= p["o"] and b["o"] >= p["c"]:
            return "sell"
    elif e == "hammer" and b["range"] > 0:
        low_wick = min(b["o"], b["c"]) - b["l"]
        if low_wick >= 0.6 * b["range"] and b["body"] <= 0.35 * b["range"] and b["c"] > b["o"]:
            return "buy"
    elif e == "shooting" and b["range"] > 0:
        up_wick = b["h"] - max(b["o"], b["c"])
        if up_wick >= 0.6 * b["range"] and b["body"] <= 0.35 * b["range"] and b["c"] < b["o"]:
            return "sell"
    elif e == "inv_hammer" and b["range"] > 0:
        up_wick = b["h"] - max(b["o"], b["c"])
        if up_wick >= 0.6 * b["range"] and b["body"] <= 0.35 * b["range"] and b["bull"]:
            return "buy"
    elif e == "hanging" and b["range"] > 0:
        low_wick = min(b["o"], b["c"]) - b["l"]
        if low_wick >= 0.6 * b["range"] and b["body"] <= 0.35 * b["range"] and b["bear"] and (b["ema21"] or 0) < b["c"]:
            return "sell"
    elif e == "morning" and i >= 2:
        a, m, z = bars[i - 2], bars[i - 1], b
        if a["bear"] and m["range"] < a["range"] * 0.6 and z["bull"] and z["c"] > (a["o"] + a["c"]) / 2:
            return "buy"
    elif e == "evening" and i >= 2:
        a, m, z = bars[i - 2], bars[i - 1], b
        if a["bull"] and m["range"] < a["range"] * 0.6 and z["bear"] and z["c"] < (a["o"] + a["c"]) / 2:
            return "sell"
    elif e == "inside" and p:
        if b["h"] <= p["h"] and b["l"] >= p["l"]:
            return None
    elif e == "outside" and p:
        if b["h"] > p["h"] and b["l"] < p["l"]:
            return "buy" if b["bull"] else "sell"
    elif e == "soldiers" and i >= 2:
        if all(x["bull"] and x["c"] > x["o"] for x in bars[i - 2 : i + 1]):
            if bars[i]["c"] > bars[i - 1]["c"] > bars[i - 2]["c"]:
                return "buy"
    elif e == "crows" and i >= 2:
        trio = bars[i - 2 : i + 1]
        min_body = float(spec.get("crow_body") or 0)
        if all(x["bear"] for x in trio) and b["c"] < bars[i - 1]["c"] < bars[i - 2]["c"]:
            if all(x["range"] > 0 and x["body"] >= min_body * x["range"] for x in trio):
                return "sell"
    elif e == "doji" and b["range"] > 0 and b["body"] <= 0.15 * b["range"] and p:
        if p["bear"] and b["c"] > p["c"]:
            return "buy"
        if p["bull"] and b["c"] < p["c"]:
            return "sell"
    elif e == "pin" and b["range"] > 0:
        if (min(b["o"], b["c"]) - b["l"]) >= 0.66 * b["range"]:
            return "buy"
        if (b["h"] - max(b["o"], b["c"])) >= 0.66 * b["range"]:
            return "sell"
    elif e == "marubozu" and b["range"] > 0:
        after = spec.get("entry_after_hm")
        if after is not None and b["hm"] < int(after):
            return None
        body_pct = float(spec.get("body_pct") or 0.85)
        if b["body"] < body_pct * b["range"]:
            return None
        max_wick = spec.get("max_wick")
        if max_wick is not None:
            wick = b["range"] - b["body"]
            if wick > float(max_wick) * b["range"]:
                return None
        return "buy" if b["bull"] else "sell"
    elif e == "liq_sweep" and i >= 8:
        sh, slv = b["swing_h"], b["swing_l"]
        if b["h"] > sh and b["c"] < sh and b["bear"]:
            return "sell"
        if b["l"] < slv and b["c"] > slv and b["bull"]:
            return "buy"
    elif e == "stop_hunt":
        return signal(bars, i, "liq_sweep")
    elif e == "bos" and i >= 6:
        if b["c"] > max(x["h"] for x in bars[i - 6 : i]) and b["bull"]:
            return "buy"
        if b["c"] < min(x["l"] for x in bars[i - 6 : i]) and b["bear"]:
            return "sell"
    elif e == "choch" and p and b["st_dir"] != p["st_dir"]:
        return "buy" if b["st_dir"] > 0 else "sell"
    elif e == "ob_retest" and i >= 4 and b["atr"]:
        ob = bars[i - 3]
        if ob["bear"] and ob["range"] > 1.4 * (ob["atr"] or atr) and abs(b["h"] - ob["o"]) <= 0.3 * atr and b["bear"]:
            return "sell"
        if ob["bull"] and ob["range"] > 1.4 * (ob["atr"] or atr) and abs(b["l"] - ob["o"]) <= 0.3 * atr and b["bull"]:
            return "buy"
    elif e == "fvg" and i >= 2:
        min_gap = float(spec.get("fvg_min_atr") or 0) * atr
        mode = spec.get("fvg_mode") or "immediate"
        def _gap_side(a, z):
            if z["l"] > a["h"] and (z["l"] - a["h"]) >= min_gap:
                return "buy", a["h"], z["l"]
            if z["h"] < a["l"] and (a["l"] - z["h"]) >= min_gap:
                return "sell", z["h"], a["l"]
            return None, None, None
        if mode != "retest":
            side, _, _ = _gap_side(bars[i - 2], b)
            if side == "buy" and b["bull"]:
                return "buy"
            if side == "sell" and b["bear"]:
                return "sell"
        else:
            for k in range(max(2, i - 10), i):
                side, lo, hi = _gap_side(bars[k - 2], bars[k])
                if not side:
                    continue
                if side == "buy" and b["l"] <= hi and b["c"] >= lo and b["bull"]:
                    return "buy"
                if side == "sell" and b["h"] >= lo and b["c"] <= hi and b["bear"]:
                    return "sell"
    elif e == "eq_high_sweep" and i >= 16:
        highs = [x["h"] for x in bars[i - 16 : i]]
        top = max(highs)
        near = sum(1 for x in highs if abs(x - top) <= 0.15 * atr)
        if near >= 2 and b["h"] > top and b["c"] < top:
            return "sell"
    elif e == "eq_low_sweep" and i >= 16:
        lows = [x["l"] for x in bars[i - 16 : i]]
        bot = min(lows)
        near = sum(1 for x in lows if abs(x - bot) <= 0.15 * atr)
        if near >= 2 and b["l"] < bot and b["c"] > bot:
            return "buy"
    elif e == "pd_liq_sweep":
        if b["pdh"] and b["h"] > b["pdh"] and b["c"] < b["pdh"]:
            return "sell"
        if b["pdl"] and b["l"] < b["pdl"] and b["c"] > b["pdl"]:
            return "buy"
    elif e == "failed_bos" and i >= 6 and p:
        hi = max(x["h"] for x in bars[i - 6 : i])
        lo = min(x["l"] for x in bars[i - 6 : i])
        if p["c"] > hi and b["c"] < hi:
            return "sell"
        if p["c"] < lo and b["c"] > lo:
            return "buy"
    elif e == "rsi_vwap" and b["rsi"] is not None and b["vwap"]:
        if b["rsi"] < 35 and b["c"] < b["vwap"] and b["bull"]:
            return "buy"
        if b["rsi"] > 65 and b["c"] > b["vwap"] and b["bear"]:
            return "sell"
    elif e == "rsi_ema" and b["rsi"] is not None and b["ema21"]:
        if b["rsi"] < 32 and b["c"] > b["ema21"]:
            return "buy"
        if b["rsi"] > 68 and b["c"] < b["ema21"]:
            return "sell"
    elif e == "macd_ema" and b["macdh"] is not None and b["ema21"]:
        if b["macdh"] > 0 and b["c"] > b["ema21"] and b["bull"]:
            return "buy"
        if b["macdh"] < 0 and b["c"] < b["ema21"] and b["bear"]:
            return "sell"
    elif e == "st_rsi" and b["rsi"] is not None:
        if b["st_dir"] > 0 and b["rsi"] > 50 and expand:
            return "buy"
        if b["st_dir"] < 0 and b["rsi"] < 50 and expand:
            return "sell"
    elif e == "bb_rsi" and b["rsi"] is not None and b["bb_lo"] and b["bb_up"]:
        if b["l"] <= b["bb_lo"] and b["rsi"] < 35:
            return "buy"
        if b["h"] >= b["bb_up"] and b["rsi"] > 65:
            return "sell"
    elif e == "adx_ema" and b["adx"] and b["ema21"]:
        if b["adx"] > 22 and b["c"] > b["ema21"] and b["ema9"] and b["ema9"] > b["ema21"]:
            return "buy"
        if b["adx"] > 22 and b["c"] < b["ema21"] and b["ema9"] and b["ema9"] < b["ema21"]:
            return "sell"
    elif e == "vwap_exp" and b["vwap"]:
        if expand and b["c"] > b["vwap"] and b["bull"]:
            return "buy"
        if expand and b["c"] < b["vwap"] and b["bear"]:
            return "sell"
    elif e == "atr_pa":
        atr_use = b.get(spec.get("atr_field") or "atr") or b["atr"]
        if not atr_use:
            return None
        rm = float(spec.get("pa_range") or 1.5)
        bp = float(spec.get("pa_body") or 0.6)
        if b["range"] > rm * atr_use and b["body"] > bp * b["range"]:
            return "buy" if b["bull"] else "sell"
    elif e == "stoch_rsi" and b["rsi"] is not None:
        if b["stoch_k"] < 20 and b["rsi"] < 35 and b["bull"]:
            return "buy"
        if b["stoch_k"] > 80 and b["rsi"] > 65 and b["bear"]:
            return "sell"
    elif e == "ema_vol_candle" and p and b["ema21"]:
        if expand and b["c"] > b["ema21"] and b["bull"] and p["bear"]:
            return "buy"
        if expand and b["c"] < b["ema21"] and b["bear"] and p["bull"]:
            return "sell"
    elif e == "vwap_engulf_exp" and p and b["vwap"]:
        if expand and b["bull"] and p["bear"] and b["c"] > b["vwap"] and b["c"] >= p["o"]:
            return "buy"
        if expand and b["bear"] and p["bull"] and b["c"] < b["vwap"] and b["c"] <= p["o"]:
            return "sell"
    elif e == "pdl_rsi_ema" and b["rsi"] is not None and b["ema21"] and b["pdl"]:
        if b["l"] <= b["pdl"] and b["rsi"] < 40 and b["c"] > b["ema21"]:
            return "buy"
    elif e == "ema_inside_atr" and p and b["ema21"] and b["atr"]:
        if p["h"] <= bars[i - 2]["h"] and p["l"] >= bars[i - 2]["l"] if i >= 2 else False:
            if b["c"] > p["h"] and b["c"] > b["ema21"]:
                return "buy"
            if b["c"] < p["l"] and b["c"] < b["ema21"]:
                return "sell"
    elif e == "or_fade" and b["vwap"] and b["or30_h"] and b["hm"] >= 9 * 60 + 50:
        if b["h"] >= b["or30_h"] and b["c"] < b["vwap"] and b["bear"]:
            return "sell"
        if b["l"] <= (b["or30_l"] or b["c"]) and b["c"] > b["vwap"] and b["bull"]:
            return "buy"
    elif e == "nr7_break" and i >= 8:
        ranges = [x["range"] for x in bars[i - 7 : i]]
        if ranges and b["range"] > max(ranges) and min(ranges) == ranges[-1]:
            if b["c"] > max(x["h"] for x in bars[i - 7 : i]):
                return "buy"
            if b["c"] < min(x["l"] for x in bars[i - 7 : i]):
                return "sell"
    elif e == "rsi_exh" and b["rsi"] is not None and p and p["rsi"] is not None:
        if p["rsi"] >= 75 and b["rsi"] < p["rsi"] and b["bear"] and b["range"] <= (p["range"] or b["range"]):
            return "sell"
        if p["rsi"] <= 25 and b["rsi"] > p["rsi"] and b["bull"] and b["range"] <= (p["range"] or b["range"]):
            return "buy"
    elif e == "pdh_fail" and b["pdh"] and b["pdl"]:
        if b["h"] > b["pdh"] and b["c"] < b["pdh"] and b["bear"]:
            return "sell"
        if b["l"] < b["pdl"] and b["c"] > b["pdl"] and b["bull"]:
            return "buy"
    elif e == "vwap_stretch" and b["vwap"] and atr:
        if b["c"] > b["vwap"] + 1.2 * atr and b["bear"]:
            return "sell"
        if b["c"] < b["vwap"] - 1.2 * atr and b["bull"]:
            return "buy"
    elif e == "open_drive_fail" and b["hm"] >= 10 * 60 and b["hm"] <= 11 * 60 + 30 and b["day_open"]:
        if b["ses_h"] and b["h"] >= b["ses_h"] * 0.999 and b["c"] < b["day_open"] and b["bear"]:
            return "sell"
        if b["ses_l"] and b["l"] <= b["ses_l"] * 1.001 and b["c"] > b["day_open"] and b["bull"]:
            return "buy"
    elif e == "htf_pullback" and b["ema21"] and b.get("htf_up") is not None:
        if b["htf_up"] and b["l"] <= b["ema21"] <= b["h"] and b["c"] > b["ema21"] and b["bull"]:
            return "buy"
        if not b["htf_up"] and b["l"] <= b["ema21"] <= b["h"] and b["c"] < b["ema21"] and b["bear"]:
            return "sell"
    elif e == "bb_fail_follow" and b["bb_up"] and b["bb_lo"] and p:
        if p["c"] > p["bb_up"] and b["c"] < b["bb_up"] and b["bear"]:
            return "sell"
        if p["c"] < p["bb_lo"] and b["c"] > b["bb_lo"] and b["bull"]:
            return "buy"
    elif e == "second_expand" and i >= 2 and atr:
        prev_exp = p and p["atr"] and p["range"] >= 1.8 * p["atr"]
        if prev_exp and expand and b["bull"] and p["bull"]:
            return "buy"
        if prev_exp and expand and b["bear"] and p["bear"]:
            return "sell"
    elif e == "gap_fill" and b.get("gap_pct") is not None and b.get("pdc") and b["hm"] >= 9 * 60 + 30:
        if b["gap_pct"] >= 0.3 and b["c"] < b["day_open"] and b["bear"]:
            return "sell"
        if b["gap_pct"] <= -0.3 and b["c"] > b["day_open"] and b["bull"]:
            return "buy"
    elif e == "ib_fade" and b["or30_h"] and b["hm"] >= 10 * 60 + 15 and b["vwap"]:
        if b["h"] >= b["or30_h"] and b["c"] < b["or30_h"] and b["c"] < b["vwap"] and b["bear"]:
            return "sell"
        if b["or30_l"] and b["l"] <= b["or30_l"] and b["c"] > b["or30_l"] and b["c"] > b["vwap"] and b["bull"]:
            return "buy"
    elif e == "failed_orb" and b["or15_h"] and b["hm"] >= 9 * 60 + 45:
        if p and p["c"] > p["or15_h"] and b["c"] < b["or15_h"] and b["bear"]:
            return "sell"
        if p and b["or15_l"] and p["c"] < p["or15_l"] and b["c"] > b["or15_l"] and b["bull"]:
            return "buy"
    elif e == "stall_run" and i >= 3:
        prev3 = bars[i - 3 : i]
        if all(x["bull"] for x in prev3) and b["bear"] and b["c"] < prev3[-1]["o"]:
            return "sell"
        if all(x["bear"] for x in prev3) and b["bull"] and b["c"] > prev3[-1]["o"]:
            return "buy"
    elif e == "vwap_hold" and b["vwap"] and i >= 3:
        window = bars[i - 3 : i + 1]
        if all(x.get("vwap") and x["l"] <= x["vwap"] <= x["h"] for x in window) and b["bull"] and b["c"] > b["vwap"]:
            return "buy"
        if all(x.get("vwap") and x["l"] <= x["vwap"] <= x["h"] for x in window) and b["bear"] and b["c"] < b["vwap"]:
            return "sell"
    elif e == "zscore_rev" and b.get("z_vwap") is not None:
        z = b["z_vwap"]
        if z >= 1.5:
            return "sell"
        if z <= -1.5:
            return "buy"
    elif e == "rsi_div" and i >= 10 and b["rsi"] is not None:
        window = bars[i - 10 : i + 1]
        if any(x["rsi"] is None for x in window):
            return None
        px_hi_i = max(range(len(window)), key=lambda k: window[k]["h"])
        px_lo_i = min(range(len(window)), key=lambda k: window[k]["l"])
        rsi_hi_i = max(range(len(window)), key=lambda k: window[k]["rsi"])
        rsi_lo_i = min(range(len(window)), key=lambda k: window[k]["rsi"])
        if px_hi_i >= 6 and rsi_hi_i < px_hi_i - 2 and window[-1]["bear"] and window[-1]["h"] >= window[px_hi_i]["h"] * 0.999:
            return "sell"
        if px_lo_i >= 6 and rsi_lo_i < px_lo_i - 2 and window[-1]["bull"] and window[-1]["l"] <= window[px_lo_i]["l"] * 1.001:
            return "buy"
    elif e == "hour_fade" and b["hm"] >= 14 * 60 and b["vwap"] and atr:
        if b["c"] > b["vwap"] + 0.8 * atr and b["bear"]:
            return "sell"
        if b["c"] < b["vwap"] - 0.8 * atr and b["bull"]:
            return "buy"
    elif e == "fut_vol_break" and i >= 8 and b.get("fut_vol") and b.get("fut_vol_med"):
        if b["fut_vol"] < 1.5 * b["fut_vol_med"]:
            return None
        hi = max(x["h"] for x in bars[i - 8 : i])
        lo = min(x["l"] for x in bars[i - 8 : i])
        if b["c"] > hi:
            return "buy"
        if b["c"] < lo:
            return "sell"
    elif e == "consecutive_bounce" and i >= 4:
        prev4 = bars[i - 4 : i]
        if all(x["c"] < x["o"] for x in prev4) and b["bull"] and b["c"] > prev4[-1]["h"]:
            return "buy"
        if all(x["c"] > x["o"] for x in prev4) and b["bear"] and b["c"] < prev4[-1]["l"]:
            return "sell"
    elif e == "atr_pct_expand" and i >= 21 and atr:
        atrs = [x["atr"] for x in bars[i - 20 : i] if x.get("atr")]
        if atrs and atr <= min(atrs) * 1.15 and b["range"] >= 1.5 * atr:
            if b["bull"]:
                return "buy"
            if b["bear"]:
                return "sell"
    elif e == "bees_vwap_rev" and b.get("bees_z") is not None:
        if b["bees_z"] >= 1.4 and b["bear"]:
            return "sell"
        if b["bees_z"] <= -1.4 and b["bull"]:
            return "buy"
    elif e == "vwap_reclaim" and b.get("vwap") and i >= 4:
        prev = bars[i - 4 : i]
        if all(x.get("vwap") and x["h"] < x["vwap"] for x in prev) and b["c"] > b["vwap"] and b["bull"]:
            return "buy"
        if all(x.get("vwap") and x["l"] > x["vwap"] for x in prev) and b["c"] < b["vwap"] and b["bear"]:
            return "sell"
    elif e == "pd_sweep_displace" and p and b.get("pdh") and b.get("pdl"):
        vw = b.get("vwap")
        if p["h"] > p["pdh"] and p["c"] < p["pdh"] and vw and b["c"] < vw and b["bear"]:
            return "sell"
        if p["l"] < p["pdl"] and p["c"] > p["pdl"] and vw and b["c"] > vw and b["bull"]:
            return "buy"
    elif e == "ema_stack_pb" and b.get("ema9") and b.get("ema21") and b.get("ema50") and p:
        stacked_up = b["ema9"] > b["ema21"] > b["ema50"]
        stacked_dn = b["ema9"] < b["ema21"] < b["ema50"]
        if stacked_up and p["l"] > p["ema21"] and b["l"] <= b["ema21"] and b["c"] > b["ema9"] and b["bull"]:
            return "buy"
        if stacked_dn and p["h"] < p["ema21"] and b["h"] >= b["ema21"] and b["c"] < b["ema9"] and b["bear"]:
            return "sell"
    elif e == "gap_hold" and b.get("gap_pct") is not None and b.get("pdc") and b["hm"] >= 9 * 60 + 45:
        if b["gap_pct"] >= 0.25 and b["c"] > b["pdc"] and b["bull"] and expand:
            return "buy"
        if b["gap_pct"] <= -0.25 and b["c"] < b["pdc"] and b["bear"] and expand:
            return "sell"
    elif e == "open_atr_fade" and b.get("day_open") and atr and b["hm"] >= 10 * 60:
        dist = b["c"] - b["day_open"]
        if dist >= 1.5 * atr and b["bear"]:
            return "sell"
        if dist <= -1.5 * atr and b["bull"]:
            return "buy"
    elif e == "range_fail" and i >= 13 and p:
        hi = max(x["h"] for x in bars[i - 12 : i - 1])
        lo = min(x["l"] for x in bars[i - 12 : i - 1])
        if p["c"] > hi and b["c"] < hi and b["bear"]:
            return "sell"
        if p["c"] < lo and b["c"] > lo and b["bull"]:
            return "buy"
    elif e == "bbw_nr_expand" and i >= 21 and b.get("bb_w") is not None and atr:
        widths = [x["bb_w"] for x in bars[i - 20 : i] if x.get("bb_w") is not None]
        if widths and b["bb_w"] <= min(widths) * 1.02 and b["range"] >= 1.6 * atr:
            return "buy" if b["bull"] else "sell"
    elif e == "mtf_align" and b.get("htf_up") is not None and b.get("vwap") and b.get("ema21"):
        if b["htf_up"] and b["c"] > b["vwap"] and b["l"] <= b["ema21"] <= b["h"] and b["bull"]:
            return "buy"
        if (not b["htf_up"]) and b["c"] < b["vwap"] and b["l"] <= b["ema21"] <= b["h"] and b["bear"]:
            return "sell"
    elif e == "fut_price_vol" and b.get("fut_vol") and b.get("fut_vol_med") and b.get("fut_c") is not None:
        if b["fut_vol"] < 1.8 * b["fut_vol_med"]:
            return None
        fut_up = b["fut_c"] > (b.get("fut_o") or b["fut_c"])
        if expand and fut_up and b["bull"] and b["c"] > (b["ema21"] or 0):
            return "buy"
        if expand and (not fut_up) and b["bear"] and b["c"] < (b["ema21"] or 1e12):
            return "sell"
    elif e == "pivot_rej" and b.get("or30_h") and b.get("or30_l") and b["range"] > 0 and b["hm"] >= 10 * 60:
        up_wick = b["h"] - max(b["o"], b["c"])
        lo_wick = min(b["o"], b["c"]) - b["l"]
        if b["h"] >= b["or30_h"] and up_wick >= 0.5 * b["range"] and b["c"] < b["or30_h"] and b["bear"]:
            return "sell"
        if b["l"] <= b["or30_l"] and lo_wick >= 0.5 * b["range"] and b["c"] > b["or30_l"] and b["bull"]:
            return "buy"
    elif e == "climax_reverse" and i >= 4 and atr:
        prev4 = bars[i - 4 : i]
        if all(x["bull"] and x.get("atr") and x["range"] >= 1.4 * x["atr"] for x in prev4) and b["bear"] and b["c"] < prev4[-1]["o"]:
            return "sell"
        if all(x["bear"] and x.get("atr") and x["range"] >= 1.4 * x["atr"] for x in prev4) and b["bull"] and b["c"] > prev4[-1]["o"]:
            return "buy"
    elif e == "regime_switch":
        adx = b.get("adx") or 0
        if adx >= 25:
            return signal(bars, i, "ema_stack_pb", spec)
        return signal(bars, i, "open_atr_fade", spec)
    elif e == "mtf_hold_break" and b.get("htf_up") is not None and i >= 6 and b.get("vwap"):
        if b["htf_up"] and b["c"] > b["vwap"] and b["c"] > max(x["h"] for x in bars[i - 6 : i]) and b["bull"]:
            return "buy"
        if (not b["htf_up"]) and b["c"] < b["vwap"] and b["c"] < min(x["l"] for x in bars[i - 6 : i]) and b["bear"]:
            return "sell"
    elif e == "mtf_vwap_fail" and b.get("htf_up") is not None and p and b.get("vwap") and p.get("vwap"):
        if b["htf_up"] and p["c"] > p["vwap"] and b["c"] < b["vwap"] and b["bear"]:
            return "sell"
        if (not b["htf_up"]) and p["c"] < p["vwap"] and b["c"] > b["vwap"] and b["bull"]:
            return "buy"
    elif e == "mtf_dual_ema_pb" and b.get("htf_up") is not None and b.get("ema21") and b.get("htf_ema_tag"):
        if b["htf_up"] and b["l"] <= b["ema21"] <= b["h"] and b["c"] > b["ema21"] and b["bull"]:
            return "buy"
        if (not b["htf_up"]) and b["l"] <= b["ema21"] <= b["h"] and b["c"] < b["ema21"] and b["bear"]:
            return "sell"
    elif e == "fut_dry_fade" and b.get("fut_vol") is not None and b.get("fut_vol_med") and expand:
        if b["fut_vol"] < 0.6 * b["fut_vol_med"] and b["bull"]:
            return "sell"
        if b["fut_vol"] < 0.6 * b["fut_vol_med"] and b["bear"]:
            return "buy"
    elif e == "fut_impulse" and b.get("fut_vol") and b.get("fut_vol_med") and b.get("fut_c") is not None and b["hm"] <= 11 * 60:
        if b["fut_vol"] < 2.5 * b["fut_vol_med"]:
            return None
        fut_up = b["fut_c"] > (b.get("fut_o") or b["fut_c"])
        if expand and fut_up and b["bull"]:
            return "buy"
        if expand and (not fut_up) and b["bear"]:
            return "sell"
    elif e == "fut_vwap_cross" and b.get("fut_vwap") and b.get("fut_c") is not None and p and p.get("fut_c") is not None and p.get("fut_vwap") and b.get("fut_vol") and b.get("fut_vol_med"):
        if b["fut_vol"] < 1.5 * b["fut_vol_med"]:
            return None
        if p["fut_c"] <= p["fut_vwap"] and b["fut_c"] > b["fut_vwap"] and b["bull"]:
            return "buy"
        if p["fut_c"] >= p["fut_vwap"] and b["fut_c"] < b["fut_vwap"] and b["bear"]:
            return "sell"
    elif e == "session_mid_rej" and b.get("ses_h") and b.get("ses_l") and b["range"] > 0 and b["hm"] >= 10 * 60:
        mid = (b["ses_h"] + b["ses_l"]) / 2
        up_wick = b["h"] - max(b["o"], b["c"])
        lo_wick = min(b["o"], b["c"]) - b["l"]
        if b["h"] >= mid and b["c"] < mid and up_wick >= 0.45 * b["range"] and b["bear"]:
            return "sell"
        if b["l"] <= mid and b["c"] > mid and lo_wick >= 0.45 * b["range"] and b["bull"]:
            return "buy"
    elif e == "sweep_bos" and i >= 6:
        same = [x for x in bars[max(0, i - 24) : i] if x["date"] == b["date"]]
        if len(same) < 6:
            return None
        ses_lo = min(x["l"] for x in same)
        ses_hi = max(x["h"] for x in same)
        last3_hi = max(x["h"] for x in same[-3:])
        last3_lo = min(x["l"] for x in same[-3:])
        if b["l"] <= ses_lo and b["c"] > last3_hi and b["bull"]:
            return "buy"
        if b["h"] >= ses_hi and b["c"] < last3_lo and b["bear"]:
            return "sell"
    elif e == "atr_ratio_trend" and b.get("atr7") and b.get("atr21") and b.get("ema9") and b.get("ema21"):
        if b["atr7"] >= 1.2 * b["atr21"] and b["ema9"] > b["ema21"] and b["bull"] and b["c"] > b["ema9"]:
            return "buy"
        if b["atr7"] >= 1.2 * b["atr21"] and b["ema9"] < b["ema21"] and b["bear"] and b["c"] < b["ema9"]:
            return "sell"
    elif e == "atr_ratio_chop" and b.get("atr7") and b.get("atr21") and b.get("vwap") and atr:
        if b["atr7"] > 0.8 * b["atr21"]:
            return None
        if b["c"] > b["vwap"] + 0.8 * atr and b["bear"]:
            return "sell"
        if b["c"] < b["vwap"] - 0.8 * atr and b["bull"]:
            return "buy"
    elif e == "expand_stall" and p and p.get("atr"):
        if p["range"] >= 1.8 * p["atr"] and b["range"] <= 0.5 * p["range"]:
            if p["bull"] and b["bear"]:
                return "sell"
            if p["bear"] and b["bull"]:
                return "buy"
    return None


def confirm_ok(bars, i, confirm: str | None, side: str) -> bool:
    if not confirm or confirm == "none":
        return True
    b = bars[i]
    if confirm == "ema21":
        if side == "buy":
            return b["ema21"] is not None and b["c"] > b["ema21"]
        return b["ema21"] is not None and b["c"] < b["ema21"]
    if confirm == "rsi50":
        if b["rsi"] is None:
            return False
        return b["rsi"] >= 50 if side == "buy" else b["rsi"] <= 50
    if confirm == "adx20":
        return b["adx"] is not None and b["adx"] >= 20
    if confirm == "vwap":
        if not b["vwap"]:
            return False
        return b["c"] > b["vwap"] if side == "buy" else b["c"] < b["vwap"]
    if confirm == "expand":
        return b["atr"] and b["range"] >= 1.4 * b["atr"]
    if confirm == "fut_vol":
        return bool(b.get("fut_vol") and b.get("fut_vol_med") and b["fut_vol"] >= 1.5 * b["fut_vol_med"])
    if confirm == "bees_vol":
        return bool(b.get("bees_vol") and b.get("bees_vol_med") and b["bees_vol"] >= 1.5 * b["bees_vol_med"])
    return True


def _atr_mult(stop_k, spec) -> float | None:
    if spec.get("atr_mult") is not None:
        return float(spec["atr_mult"])
    if stop_k and str(stop_k).startswith("atr"):
        try:
            return float(str(stop_k)[3:])
        except ValueError:
            return 1.5
    return None


def stops_targets(b, side, spec):
    atr = b["atr"] or (b["c"] * 0.002)
    stop_k = spec.get("stop")
    tgt_k = spec.get("target")
    sanity = 4.0 * atr
    mult = _atr_mult(stop_k, spec)
    if side == "buy":
        if mult is not None:
            stop = b["c"] - mult * atr
        elif stop_k == "swing":
            stop = min(b["swing_l"], b["l"]) - 0.1 * atr
        elif stop_k == "or_opp":
            stop = b["or15_l"] or (b["c"] - 1.5 * atr)
        elif stop_k == "candle":
            stop = b["l"] - 0.05 * atr
        else:
            stop = b["c"] - 1.5 * atr
        if stop >= b["c"]:
            return None, None, None
        risk = b["c"] - stop
        rr = {"rr1": 1, "rr1.25": 1.25, "rr1.5": 1.5, "rr2": 2, "rr3": 3}.get(tgt_k, 0)
        target = b["c"] + rr * risk if rr else None
    else:
        if mult is not None:
            stop = b["c"] + mult * atr
        elif stop_k == "swing":
            stop = max(b["swing_h"], b["h"]) + 0.1 * atr
        elif stop_k == "or_opp":
            stop = b["or15_h"] or (b["c"] + 1.5 * atr)
        elif stop_k == "candle":
            stop = b["h"] + 0.05 * atr
        else:
            stop = b["c"] + 1.5 * atr
        if stop <= b["c"]:
            return None, None, None
        risk = stop - b["c"]
        rr = {"rr1": 1, "rr1.25": 1.25, "rr1.5": 1.5, "rr2": 2, "rr3": 3}.get(tgt_k, 0)
        target = b["c"] - rr * risk if rr else None
    if risk < 0.5 or risk > sanity:
        return None, None, None
    return stop, target, risk


def atm_premium(spot: float, atr: float) -> float:
    """Weekly ATM proxy: ~0.45% of spot, floored at ₹80, capped so 1 lot fits ₹10k."""
    return max(80.0, min(CAPITAL / NIFTY_LOT - 1, 0.0045 * max(spot, 1.0), 80.0 + 0.8 * max(atr, 1.0)))


def option_pnl(side: str, entry_px: float, exit_px: float, atr: float) -> tuple[float, float, float, float]:
    """Modelled weekly ATM. Delta 0.50. 1 lot. Skip if premium*lot > 10k."""
    buy_prem = atm_premium(entry_px, atr)
    qty = NIFTY_LOT
    if buy_prem * qty > CAPITAL:
        return 0.0, 0.0, 0.0, buy_prem
    signed = (exit_px - entry_px) if side == "buy" else (entry_px - exit_px)
    sell_prem = max(0.05, buy_prem + DELTA * signed)
    charges = float(options_round_trip(buy_prem, sell_prem, qty))
    slip = option_slippage_rs(buy_prem, qty)
    gross = (sell_prem - buy_prem) * qty
    net = gross - charges - slip
    return gross, charges + slip, net, buy_prem


def index_points(side: str, entry_px: float, exit_px: float) -> tuple[float, float, float, None]:
    """Track A: signed Nifty index points. No brokerage — the index is not a tradable ₹10k vehicle."""
    signed = (exit_px - entry_px) if side == "buy" else (entry_px - exit_px)
    return signed, 0.0, signed, None


def backtest(bars: list[dict], spec: dict[str, Any]) -> list[dict]:
    trades = []
    open_pos = None
    day = ""
    day_n = 0
    day_net = 0.0
    max_tr = int(spec.get("max_trades", 3))
    pnl_mode = spec.get("pnl_mode") or "option"
    max_day_loss = float(spec.get("max_day_loss", -400 if pnl_mode != "points" else -40))
    side_allow = spec.get("side", "both")
    for i, b in enumerate(bars):
        if b["date"] != day:
            if open_pos:
                prev = bars[i - 1]
                trades.append(_close(open_pos, prev, prev["c"], "session", pnl_mode))
                open_pos = None
            day = b["date"]
            day_n = 0
            day_net = 0.0
        if open_pos:
            stop, target = open_pos["stop"], open_pos["target"]
            hit_stop = hit_tgt = False
            if open_pos["side"] == "buy":
                hit_stop = b["l"] <= stop
                hit_tgt = target is not None and b["h"] >= target
            else:
                hit_stop = b["h"] >= stop
                hit_tgt = target is not None and b["l"] <= target
            if hit_stop and hit_tgt:
                trades.append(_close(open_pos, b, stop, "stop_same_bar", pnl_mode))
                day_n += 1
                day_net += trades[-1]["net"]
                open_pos = None
            elif hit_stop:
                trades.append(_close(open_pos, b, stop, "stop", pnl_mode))
                day_n += 1
                day_net += trades[-1]["net"]
                open_pos = None
            elif hit_tgt:
                trades.append(_close(open_pos, b, target, "target", pnl_mode))
                day_n += 1
                day_net += trades[-1]["net"]
                open_pos = None
            elif b["hm"] >= SQUARE_OFF:
                trades.append(_close(open_pos, b, b["c"], "square_off", pnl_mode))
                day_n += 1
                day_net += trades[-1]["net"]
                open_pos = None
            continue
        if b["hm"] < 9 * 60 + 20 or b["hm"] > ENTRY_CUT:
            continue
        if day_n >= max_tr or day_net <= max_day_loss:
            continue
        if i < 30:
            continue
        side = signal(bars, i, spec["entry"], spec)
        if not side:
            continue
        if side_allow == "long" and side != "buy":
            continue
        if side_allow == "short" and side != "sell":
            continue
        if not confirm_ok(bars, i, spec.get("confirm"), side):
            continue
        stop, target, risk = stops_targets(b, side, spec)
        if stop is None:
            continue
        if pnl_mode != "points":
            prem = atm_premium(b["c"], b["atr"] or 40)
            if prem * NIFTY_LOT > CAPITAL:
                continue
        open_pos = {
            "side": side,
            "entry": b["c"],
            "stop": stop,
            "target": target,
            "risk": risk,
            "i": i,
            "date": b["date"],
            "atr": b["atr"] or 40,
            "iso": b["iso"],
            "gap_pct": b.get("gap_pct"),
            "weekday": b.get("weekday"),
            "rsi": b.get("rsi"),
            "adx": b.get("adx"),
            "ema_up": (b.get("ema9") or 0) > (b.get("ema21") or 0),
        }
    if open_pos:
        last = bars[-1]
        trades.append(_close(open_pos, last, last["c"], "eod", pnl_mode))
    return trades


def _close(pos, b, px, why, pnl_mode="option"):
    if pnl_mode == "points":
        gross, costs, net, prem = index_points(pos["side"], pos["entry"], px)
        unit = "index_points"
    else:
        gross, costs, net, prem = option_pnl(pos["side"], pos["entry"], px, pos["atr"])
        unit = "synthetic_option_rs"
    return {
        "date": pos["date"],
        "side": pos["side"],
        "entry": round(pos["entry"], 2),
        "exit": round(px, 2),
        "stop": round(pos["stop"], 2),
        "target": round(pos["target"], 2) if pos["target"] is not None else None,
        "risk": round(pos["risk"], 2),
        "why": why,
        "gross": round(gross, 2),
        "costs": round(costs, 2),
        "net": round(net, 2),
        "prem": round(prem, 2) if prem is not None else None,
        "hold": b["i"] - pos["i"],
        "weekday": pos.get("weekday") or b["weekday"],
        "gap_pct": pos.get("gap_pct"),
        "rsi": pos.get("rsi"),
        "adx": pos.get("adx"),
        "ema_up": pos.get("ema_up"),
        "iso": pos.get("iso"),
        "exit_iso": b.get("iso"),
        "unit": unit,
    }


def metrics(trades: list[dict], days: list[str]) -> dict[str, Any]:
    if not trades:
        return {
            "trades": 0,
            "wins": 0,
            "losses": 0,
            "win_rate": 0,
            "gross": 0,
            "costs": 0,
            "net": 0,
            "avg_trade": 0,
            "avg_day": 0,
            "profit_factor": 0,
            "max_dd": 0,
            "expectancy": 0,
            "max_lose_streak": 0,
            "days": len(days),
            "days_traded": 0,
            "green_days": 0,
        }
    nets = [t["net"] for t in trades]
    wins = [n for n in nets if n > 0]
    losses = [n for n in nets if n <= 0]
    by = {}
    for t in trades:
        by[t["date"]] = by.get(t["date"], 0) + t["net"]
    eq = 0
    peak = 0
    dd = 0
    streak = max_st = 0
    for n in nets:
        eq += n
        peak = max(peak, eq)
        dd = min(dd, eq - peak)
        if n <= 0:
            streak += 1
            max_st = max(max_st, streak)
        else:
            streak = 0
    gp = sum(wins)
    gl = abs(sum(losses))
    n_days = max(1, len(days))
    return {
        "trades": len(trades),
        "wins": len(wins),
        "losses": len(losses),
        "win_rate": round(100 * len(wins) / len(trades), 2),
        "gross": round(sum(t["gross"] for t in trades), 2),
        "costs": round(sum(t["costs"] for t in trades), 2),
        "net": round(sum(nets), 2),
        "avg_trade": round(sum(nets) / len(trades), 2),
        "avg_day": round(sum(nets) / n_days, 2),
        "profit_factor": round(gp / gl, 2) if gl > 0 else (9.99 if gp > 0 else 0),
        "max_dd": round(dd, 2),
        "expectancy": round(sum(nets) / len(trades), 2),
        "max_lose_streak": max_st,
        "days": n_days,
        "days_traded": len(by),
        "green_days": sum(1 for v in by.values() if v > 0),
    }
