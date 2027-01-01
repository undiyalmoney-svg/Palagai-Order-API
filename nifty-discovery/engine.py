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


def signal(bars: list[dict], i: int, entry: str) -> str | None:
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
        return signal(bars, i, "orb15")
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
        if i < 12:
            return None
        hi = max(x["h"] for x in bars[i - 8 : i])
        lo = min(x["l"] for x in bars[i - 8 : i])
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
    elif e == "ema9_21" and p and b["ema9"] and b["ema21"] and p["ema9"] and p["ema21"]:
        if p["ema9"] <= p["ema21"] and b["ema9"] > b["ema21"]:
            return "buy"
        if p["ema9"] >= p["ema21"] and b["ema9"] < b["ema21"]:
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
        if all(x["bear"] for x in bars[i - 2 : i + 1]) and b["c"] < bars[i - 1]["c"] < bars[i - 2]["c"]:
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
    elif e == "marubozu" and b["range"] > 0 and b["body"] >= 0.85 * b["range"]:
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
        a, z = bars[i - 2], b
        if z["l"] > a["h"] and b["bull"]:
            return "buy"
        if z["h"] < a["l"] and b["bear"]:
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
    elif e == "atr_pa" and b["atr"]:
        if b["range"] > 1.5 * b["atr"] and b["body"] > 0.6 * b["range"]:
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
    return True


def stops_targets(b, side, spec):
    atr = b["atr"] or (b["c"] * 0.002)
    cap = 1.5 * atr
    stop_k = spec.get("stop")
    tgt_k = spec.get("target")
    if side == "buy":
        if stop_k == "atr1.2":
            stop = b["c"] - 1.2 * atr
        elif stop_k == "atr2":
            stop = b["c"] - 2 * atr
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
        stop = max(stop, b["c"] - cap)
        risk = b["c"] - stop
        rr = {"rr1": 1, "rr1.25": 1.25, "rr1.5": 1.5, "rr2": 2, "rr3": 3}.get(tgt_k, 0)
        target = b["c"] + rr * risk if rr else None
    else:
        if stop_k == "atr1.2":
            stop = b["c"] + 1.2 * atr
        elif stop_k == "atr2":
            stop = b["c"] + 2 * atr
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
        stop = min(stop, b["c"] + cap)
        risk = stop - b["c"]
        rr = {"rr1": 1, "rr1.25": 1.25, "rr1.5": 1.5, "rr2": 2, "rr3": 3}.get(tgt_k, 0)
        target = b["c"] - rr * risk if rr else None
    if risk < 0.5:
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


def backtest(bars: list[dict], spec: dict[str, Any]) -> list[dict]:
    trades = []
    open_pos = None
    day = ""
    day_n = 0
    day_net = 0.0
    max_tr = int(spec.get("max_trades", 3))
    max_day_loss = float(spec.get("max_day_loss", -400))
    side_allow = spec.get("side", "both")
    for i, b in enumerate(bars):
        if b["date"] != day:
            if open_pos:
                prev = bars[i - 1]
                trades.append(_close(open_pos, prev, prev["c"], "session"))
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
                trades.append(_close(open_pos, b, stop, "stop_same_bar"))
                day_n += 1
                day_net += trades[-1]["net"]
                open_pos = None
            elif hit_stop:
                trades.append(_close(open_pos, b, stop, "stop"))
                day_n += 1
                day_net += trades[-1]["net"]
                open_pos = None
            elif hit_tgt:
                trades.append(_close(open_pos, b, target, "target"))
                day_n += 1
                day_net += trades[-1]["net"]
                open_pos = None
            elif b["hm"] >= SQUARE_OFF:
                trades.append(_close(open_pos, b, b["c"], "square_off"))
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
        side = signal(bars, i, spec["entry"])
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
        }
    if open_pos:
        last = bars[-1]
        trades.append(_close(open_pos, last, last["c"], "eod"))
    return trades


def _close(pos, b, px, why):
    gross, costs, net, prem = option_pnl(pos["side"], pos["entry"], px, pos["atr"])
    return {
        "date": pos["date"],
        "side": pos["side"],
        "entry": pos["entry"],
        "exit": px,
        "why": why,
        "gross": round(gross, 2),
        "costs": round(costs, 2),
        "net": round(net, 2),
        "prem": round(prem, 2),
        "hold": b["i"] - pos["i"],
        "weekday": b["weekday"],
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
