#!/usr/bin/env python3
"""Phase 4 listed-option replay: next-bar only, no lookahead, no gap fill. Never live-trades."""

from __future__ import annotations

from datetime import date, datetime

from costs import NIFTY_LOT, options_round_trip_parts
from engine import CAPITAL, SQUARE_OFF
from option_exec import load_option_books

MONTHS = {
    "JAN": 1, "FEB": 2, "MAR": 3, "APR": 4, "MAY": 5, "JUN": 6,
    "JUL": 7, "AUG": 8, "SEP": 9, "OCT": 10, "NOV": 11, "DEC": 12,
}

ATM_MAX_DIST = 100  # nearest listed strike must be within 100 pts of spot or UNTESTABLE
SL_PCT = 0.30
TP_PCT = 0.60

EXEC_MODELS = ("next_close", "adverse", "conservative")


def expiry_date(exp: str | None) -> date | None:
    """Parse Angel-style 05JAN2027 or truncated 05JAN27 from the symbol."""
    if not exp or len(exp) < 7:
        return None
    try:
        day = int(exp[:2])
        mon = MONTHS[exp[2:5]]
        year = int(exp[5:])
        if year < 100:
            year += 2000
        return date(year, mon, day)
    except (KeyError, ValueError):
        return None


def iso_dt(iso: str) -> datetime:
    return datetime.fromisoformat(iso)


def pick_listed(series: dict, kind: str, spot: float, signal_iso: str, signal_date: str):
    """Nearest surviving expiry then nearest strike. Contract must already have a bar at or before the signal."""
    sig_d = date.fromisoformat(signal_date)
    eligible = []
    for book in series.values():
        if book.get("kind") != kind or not book.get("strike") or not book["bars"]:
            continue
        if book["bars"][0]["iso"] > signal_iso:
            continue
        exp = expiry_date(book.get("expiry"))
        if exp is None or exp < sig_d:
            continue
        dist = abs(book["strike"] - spot)
        if dist > ATM_MAX_DIST:
            continue
        eligible.append((exp, dist, book["strike"], book))
    if not eligible:
        return None
    eligible.sort()
    return eligible[0][-1]


def next_bar(book: dict, signal_iso: str, date_s: str):
    """First option 5m bar strictly after the signal timestamp, same session."""
    later = [b for b in book["bars"] if b["date"] == date_s and b["iso"] > signal_iso]
    return later[0] if later else None


def entry_fill(bar: dict, model: str) -> float:
    if model == "adverse":
        return float(bar["h"])
    if model == "conservative":
        return float(bar["c"]) + 0.10 + 0.003 * float(bar["c"])
    return float(bar["c"])


def exit_fill(bar: dict, model: str, why: str, stop_px: float, tgt_px: float | None) -> float:
    if model == "adverse":
        return max(0.05, float(bar["l"]))
    if why.startswith("stop"):
        raw = stop_px
    elif why == "target" and tgt_px is not None:
        raw = tgt_px
    else:
        raw = float(bar["c"])
    if model == "conservative":
        return max(0.05, raw - 0.10 - 0.003 * raw)
    return max(0.05, raw)


def replay_signal(trade: dict, series: dict, model: str, exit_mode: str = "premium"):
    """Map one index signal onto listed prints. Never uses the signal candle. Never fills gaps."""
    kind = "CE" if trade["side"] == "buy" else "PE"
    signal_iso = trade.get("iso")
    if not signal_iso:
        return {"skip": "UNTESTABLE_no_signal_iso"}
    book = pick_listed(series, kind, trade["entry"], signal_iso, trade["date"])
    if not book:
        return {
            "skip": "UNTESTABLE_no_listed_atm",
            "kind": kind,
            "spot": trade["entry"],
            "date": trade["date"],
            "signal_iso": signal_iso,
        }
    entry_bar = next_bar(book, signal_iso, trade["date"])
    if not entry_bar or entry_bar["v"] <= 0:
        return {
            "skip": "UNTESTABLE_no_next_bar",
            "contract": book["name"],
            "kind": kind,
            "signal_iso": signal_iso,
        }
    buy_prem = entry_fill(entry_bar, model)
    lot = int(book.get("lot") or NIFTY_LOT)
    capital_needed = buy_prem * lot
    if capital_needed > CAPITAL:
        return {
            "skip": "capital_exceeds_10k",
            "contract": book["name"],
            "prem": round(buy_prem, 2),
            "lot": lot,
            "capital_needed": round(capital_needed, 2),
            "signal_iso": signal_iso,
            "entry_iso": entry_bar["iso"],
        }

    session = [b for b in book["bars"] if b["date"] == trade["date"] and b["iso"] > entry_bar["iso"]]
    stop_px = buy_prem * (1 - SL_PCT)
    tgt_px = buy_prem * (1 + TP_PCT)
    exit_bar = None
    why = None
    ambiguous = False

    if exit_mode == "time_sync":
        want = trade.get("exit_iso") or signal_iso
        later = [b for b in session if b["iso"] >= want]
        if not later:
            later = session[-1:] if session else []
        if not later:
            return {"skip": "UNTESTABLE_no_exit_bar", "contract": book["name"], "signal_iso": signal_iso}
        exit_bar = later[0]
        why = "time_sync_" + (trade.get("why") or "spot_exit")
        if exit_bar["l"] <= stop_px and tgt_px and exit_bar["h"] >= tgt_px:
            why = "stop_same_bar"
            ambiguous = True
        elif exit_bar["l"] <= stop_px:
            why = "stop"
        elif tgt_px and exit_bar["h"] >= tgt_px:
            why = "target"
    else:
        for b in session:
            hit_stop = b["l"] <= stop_px
            hit_tgt = b["h"] >= tgt_px
            if hit_stop and hit_tgt:
                exit_bar, why, ambiguous = b, "stop_same_bar", True
                break
            if hit_stop:
                exit_bar, why = b, "stop"
                break
            if hit_tgt:
                exit_bar, why = b, "target"
                break
            if b["hm"] >= SQUARE_OFF:
                exit_bar, why = b, "square_off"
                break
        if exit_bar is None:
            if not session:
                return {"skip": "UNTESTABLE_no_path", "contract": book["name"], "signal_iso": signal_iso}
            exit_bar, why = session[-1], "eod"

    sell_prem = exit_fill(exit_bar, model, why, stop_px, tgt_px)
    parts = options_round_trip_parts(buy_prem, sell_prem, lot)
    slip = 0.0
    if model == "next_close":
        slip = 0.05 * 1 * lot * 2 + 0.001 * buy_prem * lot
    gross = (sell_prem - buy_prem) * lot
    net = gross - parts["total"] - slip
    return {
        "skip": None,
        "contract": book["name"],
        "kind": kind,
        "strike": book["strike"],
        "expiry": book.get("expiry"),
        "lot": lot,
        "date": trade["date"],
        "side": trade["side"],
        "spot_entry": trade["entry"],
        "spot_exit": trade["exit"],
        "signal_iso": signal_iso,
        "entry_iso": entry_bar["iso"],
        "exit_iso": exit_bar["iso"],
        "signal_candle": signal_iso,
        "entry_candle": entry_bar["iso"],
        "exit_candle": exit_bar["iso"],
        "why": why,
        "ambiguous_stop_and_target": ambiguous,
        "prem": round(buy_prem, 2),
        "exit_prem": round(sell_prem, 2),
        "capital_needed": round(capital_needed, 2),
        "gross": round(gross, 2),
        "costs": round(parts["total"] + slip, 2),
        "charges_parts": {k: round(v, 4) if isinstance(v, float) else v for k, v in parts.items()},
        "slip_rs": round(slip, 2),
        "net": round(net, 2),
        "model": model,
        "exit_mode": exit_mode,
        "unit": "listed_option_estimated_rs",
        "execution_is_exchange_fill": False,
        "bid_ask": False,
        "volume": entry_bar["v"],
    }


def replay_all(trades, series, model, exit_mode="premium"):
    filled, skipped = [], []
    for t in trades:
        row = replay_signal(t, series, model, exit_mode=exit_mode)
        (skipped if row.get("skip") else filled).append(row)
    return filled, skipped


def skip_counts(skipped):
    out = {}
    for s in skipped:
        k = s.get("skip") or "unknown"
        out[k] = out.get(k, 0) + 1
    return out


def option_quality(series: dict) -> dict:
    out = {}
    for name, book in series.items():
        bars = book.get("bars") or []
        if not bars:
            out[name] = {"n": 0}
            continue
        seen = set()
        dups = bad = 0
        for b in bars:
            if b["iso"] in seen:
                dups += 1
            seen.add(b["iso"])
            if not (b["h"] >= max(b["o"], b["c"], b["l"]) and b["l"] <= min(b["o"], b["c"], b["h"])):
                bad += 1
        out[name] = {
            "kind": book.get("kind"),
            "strike": book.get("strike"),
            "expiry": book.get("expiry"),
            "lot": book.get("lot") or NIFTY_LOT,
            "n": len(bars),
            "first": bars[0]["iso"],
            "last": bars[-1]["iso"],
            "sessions": len({b["date"] for b in bars}),
            "duplicates": dups,
            "bad_ohlc": bad,
            "volume_gt_0": sum(1 for b in bars if b["v"] > 0),
            "silent_fill": False,
        }
    return out
