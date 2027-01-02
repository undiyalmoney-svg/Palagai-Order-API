#!/usr/bin/env python3
"""Replay spot signals on listed Nifty CE/PE prints. Never fills missing option bars. Never live-trades."""

from __future__ import annotations

import json
import re
import statistics
from datetime import datetime
from pathlib import Path

from costs import NIFTY_LOT, option_slippage_rs, options_round_trip
from engine import CAPITAL, SQUARE_OFF
from indicators import parse_bars

OPT = Path("/tmp/nifty-option-ohlcv.json")
EXTRA = Path("/tmp/nifty-extra-ohlcv.json")

NAME_RE = re.compile(r"NIFTY(\d{2}[A-Z]{3}\d{2})(\d+)(CE|PE)$")


def _parse_name(name: str) -> dict | None:
    m = NAME_RE.match(name)
    if not m:
        return None
    return {"expiry": m.group(1), "strike": int(m.group(2)), "kind": m.group(3)}


def _index_series(candles: list) -> dict:
    bars = parse_bars(candles)
    by_iso = {b["iso"]: b for b in bars}
    by_hm = {(b["date"], b["hm"]): b for b in bars}
    return {"bars": bars, "by_iso": by_iso, "by_hm": by_hm}


def load_option_books() -> dict:
    series = {}
    if OPT.exists():
        raw = json.loads(OPT.read_text())
        for name, blob in (raw.get("series") or {}).items():
            meta = _parse_name(name)
            if not meta:
                series[name] = {**_index_series(blob["candles"]), "kind": "FUT", "strike": None, "expiry": None, "name": name}
                continue
            series[name] = {**_index_series(blob["candles"]), **meta, "name": name}
    if EXTRA.exists():
        extra = json.loads(EXTRA.read_text())
        for name, blob in extra.items():
            candles = blob.get("candles") or []
            if name.startswith("NIFTYBEES"):
                series[name] = {**_index_series(candles), "kind": "ETF", "strike": None, "expiry": None, "name": name}
                continue
            meta = _parse_name(name)
            if not meta or not candles:
                continue
            series[name] = {**_index_series(candles), **meta, "name": name}
    return series


def attach_volume(index_bars: list, other_bars: list, vol_field: str, med_field: str, z_field: str | None = None):
    """Copy real volume from FUT or NIFTYBEES onto index bars. Never copies 0-volume index as genuine."""
    by_iso = {b["iso"]: b for b in other_bars}
    by_hm = {(b["date"], b["hm"]): b for b in other_bars}
    buf = []
    pv = vv = 0.0
    day = ""
    diffs = []
    other_by_day = {}
    for b in other_bars:
        other_by_day.setdefault(b["date"], []).append(b)
    vol_vwap_by_iso = {}
    z_by_iso = {}
    for d, rows in other_by_day.items():
        pv = vv = 0.0
        diffs = []
        for b in rows:
            tp = (b["h"] + b["l"] + b["c"]) / 3
            if b["v"] > 0:
                pv += tp * b["v"]
                vv += b["v"]
            vw = pv / vv if vv else None
            vol_vwap_by_iso[b["iso"]] = vw
            if vw is not None:
                diffs.append(b["c"] - vw)
                if len(diffs) >= 6:
                    sd = statistics.pstdev(diffs)
                    z_by_iso[b["iso"]] = diffs[-1] / sd if sd > 1e-9 else 0.0
    for b in index_bars:
        o = by_iso.get(b["iso"]) or by_hm.get((b["date"], b["hm"]))
        if o and o["v"] > 0:
            b[vol_field] = o["v"]
            buf.append(o["v"])
            if len(buf) > 20:
                buf.pop(0)
            b[med_field] = sorted(buf)[len(buf) // 2]
            if vol_field == "fut_vol":
                b["fut_o"] = o["o"]
                b["fut_c"] = o["c"]
                b["fut_h"] = o["h"]
                b["fut_l"] = o["l"]
                b["fut_vwap"] = vol_vwap_by_iso.get(o["iso"])
            if z_field:
                b[z_field] = z_by_iso.get(o["iso"])
                b["bees_vwap"] = vol_vwap_by_iso.get(o["iso"])
                b["bees_px"] = o["c"]
        else:
            b[vol_field] = None
            b[med_field] = sorted(buf)[len(buf) // 2] if buf else None
            if vol_field == "fut_vol":
                b["fut_o"] = None
                b["fut_c"] = None
                b["fut_h"] = None
                b["fut_l"] = None
                b["fut_vwap"] = None
            if z_field:
                b[z_field] = None


def find_bar(book: dict, iso: str, date: str, hm: int):
    return book["by_iso"].get(iso) or book["by_hm"].get((date, hm))


def pick_contract(series: dict, side: str, spot: float, date: str) -> dict | None:
    kind = "CE" if side == "buy" else "PE"
    cands = []
    for book in series.values():
        if book.get("kind") != kind or not book["bars"]:
            continue
        if book["bars"][0]["date"] > date or book["bars"][-1]["date"] < date:
            continue
        cands.append(book)
    if not cands:
        return None
    cands.sort(key=lambda b: (abs((b["strike"] or 0) - spot), -(b["strike"] or 0) if kind == "PE" else (b["strike"] or 0)))
    return cands[0]


def replay_trade(trade: dict, series: dict, sl_pct=0.30, tp_pct=0.60, mode="premium", slip_ticks=1, spread_pct=0.001):
    """Execute one spot signal on listed option prints. Skip if bar/capital missing. Do not fill gaps."""
    book = pick_contract(series, trade["side"], trade["entry"], trade["date"])
    if not book:
        return {"skip": "no_listed_contract", "trade": trade}
    entry_bar = find_bar(book, trade["iso"], trade["date"], _hm(trade["iso"]))
    if not entry_bar or entry_bar["v"] <= 0:
        return {"skip": "no_option_bar", "contract": book["name"], "trade": trade}
    buy_prem = entry_bar["c"]
    capital_needed = buy_prem * NIFTY_LOT
    if capital_needed > CAPITAL:
        return {
            "skip": "premium_exceeds_10k",
            "contract": book["name"],
            "prem": buy_prem,
            "capital_needed": round(capital_needed, 2),
            "trade": trade,
        }
    session = [b for b in book["bars"] if b["date"] == trade["date"] and b["hm"] >= entry_bar["hm"]]
    if not session:
        return {"skip": "no_session_path", "contract": book["name"], "trade": trade}

    exit_px = None
    why = None
    if mode == "premium":
        stop = buy_prem * (1 - sl_pct)
        target = buy_prem * (1 + tp_pct)
        for b in session[1:]:
            hit_stop = b["l"] <= stop
            hit_tgt = b["h"] >= target
            if hit_stop and hit_tgt:
                exit_px, why = stop, "stop_same_bar"
                break
            if hit_stop:
                exit_px, why = stop, "stop"
                break
            if hit_tgt:
                exit_px, why = target, "target"
                break
            if b["hm"] >= SQUARE_OFF:
                exit_px, why = b["c"], "square_off"
                break
        if exit_px is None:
            exit_px, why = session[-1]["c"], "eod"
    else:
        # Time-sync: option close at the same IST stamp as the spot exit.
        exit_iso = trade.get("exit_iso")
        exit_bar = None
        if exit_iso:
            exit_bar = find_bar(book, exit_iso, trade["date"], _hm(exit_iso))
        if not exit_bar:
            # last option bar at or after spot exit hm, else last of day
            want = _hm(trade.get("exit_iso") or trade["iso"])
            later = [b for b in session if b["hm"] >= want]
            exit_bar = later[0] if later else session[-1]
        exit_px, why = exit_bar["c"], "time_sync_" + (trade.get("why") or "spot_exit")

    sell_prem = max(0.05, float(exit_px))
    charges = float(options_round_trip(buy_prem, sell_prem, NIFTY_LOT))
    slip = option_slippage_rs(buy_prem, NIFTY_LOT, ticks=slip_ticks, spread_pct=spread_pct)
    gross = (sell_prem - buy_prem) * NIFTY_LOT
    net = gross - charges - slip
    return {
        "skip": None,
        "contract": book["name"],
        "kind": book["kind"],
        "strike": book["strike"],
        "date": trade["date"],
        "side": trade["side"],
        "spot_entry": trade["entry"],
        "spot_exit": trade["exit"],
        "spot_net_synthetic": trade.get("net"),
        "prem": round(buy_prem, 2),
        "exit_prem": round(sell_prem, 2),
        "capital_needed": round(capital_needed, 2),
        "gross": round(gross, 2),
        "costs": round(charges + slip, 2),
        "net": round(net, 2),
        "why": why,
        "mode": mode,
        "unit": "actual_option_rs",
        "iso": entry_bar["iso"],
        "volume": entry_bar["v"],
    }


def _hm(iso: str | None) -> int:
    if not iso:
        return 0
    dt = datetime.fromisoformat(iso)
    return dt.hour * 60 + dt.minute


def replay_trades(trades, series, **kwargs):
    filled, skipped = [], []
    for t in trades:
        row = replay_trade(t, series, **kwargs)
        (skipped if row.get("skip") else filled).append(row)
    return filled, skipped


def coverage_report(series: dict) -> dict:
    out = {}
    for name, book in series.items():
        bars = book["bars"]
        if not bars:
            out[name] = {"n": 0}
            continue
        vol = sum(1 for b in bars if b["v"] > 0)
        closes = [b["c"] for b in bars]
        prem_lot = [c * NIFTY_LOT for c in closes]
        fit = sum(1 for x in prem_lot if x <= CAPITAL)
        out[name] = {
            "kind": book.get("kind"),
            "strike": book.get("strike"),
            "n": len(bars),
            "first": bars[0]["iso"],
            "last": bars[-1]["iso"],
            "sessions": len({b["date"] for b in bars}),
            "volume_gt_0": vol,
            "close_min": round(min(closes), 2),
            "close_med": round(sorted(closes)[len(closes) // 2], 2),
            "close_max": round(max(closes), 2),
            "lot_cost_med": round(sorted(prem_lot)[len(prem_lot) // 2], 2),
            "bars_fitting_10k": fit,
            "pct_bars_fitting_10k": round(100 * fit / len(bars), 1),
            "bid_ask": "not in Angel getCandleData",
            "oi": "not in Angel getCandleData",
            "iv": "not in Angel getCandleData",
        }
    return out
