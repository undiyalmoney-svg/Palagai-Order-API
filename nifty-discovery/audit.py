#!/usr/bin/env python3
"""Read-only audit of cycle-1 published results. Does not write last-cycle.json. No grids."""

from __future__ import annotations

import json
import time
from datetime import datetime
from pathlib import Path

import engine as eng
from cycle import DATA, filter_trades, load_books, split_days
from engine import backtest, metrics, option_pnl
from verify import CANDIDATES, check_trade_math, independent_metrics

ROOT = Path(__file__).resolve().parent
CYCLE1 = ROOT / "last-cycle.json"
OUT = ROOT / "last-audit.json"

ORIGINAL_STOPS = eng.stops_targets


def cycle1_stops(b, side, spec):
    """Replica of cycle-1 stops: named ATR, then silently cap at 1.5×ATR."""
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


def inspect_raw(path: Path) -> dict:
    raw = json.loads(path.read_text())
    tfs = {}
    for key, rows in raw.items():
        if not rows:
            tfs[key] = {"raw_candles": 0}
            continue
        first, last = rows[0][0], rows[-1][0]
        holiday = sum(1 for r in rows if str(r[0]).startswith("2027-01-01"))
        dates = []
        vol_nonzero = 0
        for r in rows:
            iso = str(r[0])
            try:
                dt = datetime.fromisoformat(iso)
            except ValueError:
                continue
            dates.append(dt.date().isoformat())
            if float(r[5] or 0) > 0:
                vol_nonzero += 1
        uniq = sorted(set(dates))
        tfs[key] = {
            "raw_candles": len(rows),
            "raw_first": first,
            "raw_last": last,
            "raw_sessions_incl_holiday": len(uniq),
            "holiday_2027_01_01_bars": holiday,
            "bars_with_volume_gt_0": vol_nonzero,
            "volume_field_present": True,
        }
    return tfs


def original_by_id() -> dict:
    pub = json.loads(CYCLE1.read_text())
    out = {}
    for row in pub.get("all") or []:
        out[row["id"]] = row
    board = {r["name"].split(" / ")[0].lower(): r for r in pub.get("leaderboard") or []}
    return {"published": pub, "by_id": out, "board": board}


def run_one(bars, hyp, days, stop_fn):
    eng.stops_targets = stop_fn
    try:
        trades = backtest(bars, hyp)
    finally:
        eng.stops_targets = ORIGINAL_STOPS
    train_d, val_d, oos_d = split_days(days)
    all_m = independent_metrics(trades, days)
    eng_m = metrics(trades, days)
    return {
        "all": all_m,
        "oos": independent_metrics(filter_trades(trades, oos_d), sorted(oos_d)),
        "train": independent_metrics(filter_trades(trades, train_d), sorted(train_d)),
        "val": independent_metrics(filter_trades(trades, val_d), sorted(val_d)),
        "math_errors": check_trade_math(trades),
        "engine_metrics_match": all_m["net"] == eng_m["net"] and all_m["gross"] == eng_m["gross"],
        "n_trades": len(trades),
        "trade_sample": [
            {k: t[k] for k in ("date", "side", "entry", "exit", "stop", "why", "gross", "costs", "net")}
            for t in trades[:3]
        ],
        "pnl_identity_ok": all(abs(round(t["gross"] - t["costs"] - t["net"], 2)) <= 0.05 for t in trades),
    }


def charge_breakdown_example():
    """One ATM example so the report can name each line. Not a live quote."""
    buy, sell, qty = 100.0, 110.0, 65
    from costs import BROKERAGE_OPT_RT, gst, option_slippage_rs, options_round_trip

    buy_val, sell_val = buy * qty, sell * qty
    turnover = buy_val + sell_val
    brokerage = BROKERAGE_OPT_RT
    stt = 0.0015 * sell_val
    txn = 0.0003553 * turnover
    sebi = 10.0 * turnover / 1e7
    stamp = 0.00003 * buy_val
    ipft = 0.01 * turnover / 1e7
    g = gst(brokerage, txn, sebi)
    slip = option_slippage_rs(buy, qty)
    return {
        "example": "buy premium ₹100, sell ₹110, 1 lot 65 (illustration, not a trade)",
        "brokerage_rt": brokerage,
        "stt_sell_premium_0_15pct": round(stt, 4),
        "exchange_txn_0_03553pct": round(txn, 4),
        "sebi": round(sebi, 6),
        "stamp_buy_0_003pct": round(stamp, 4),
        "ipft": round(ipft, 6),
        "gst_18pct_on_brokerage_txn_sebi": round(g, 4),
        "options_round_trip_sum": round(options_round_trip(buy, sell, qty), 4),
        "slippage_1tick_each_side_plus_0_10pct_premium": round(slip, 4),
        "included_in_trade_costs_field": "options_round_trip + slippage (spread model)",
    }


def run():
    t0 = time.time()
    raw = inspect_raw(DATA)
    print("loading books", flush=True)
    books = load_books(DATA)
    used = {}
    for tf, bars in books.items():
        days = sorted({b["date"] for b in bars})
        used[tf] = {
            "used_candles": len(bars),
            "used_first": bars[0]["iso"] if bars else None,
            "used_last": bars[-1]["iso"] if bars else None,
            "trading_days": len(days),
            "first_session": days[0] if days else None,
            "last_session": days[-1] if days else None,
        }
    orig = original_by_id()
    rows = []
    for h in CANDIDATES:
        days = sorted({b["date"] for b in books[h["tf"]]})
        pub = orig["by_id"].get(h["id"], {})
        replay = run_one(books[h["tf"]], h, days, cycle1_stops)
        current = run_one(books[h["tf"]], h, days, ORIGINAL_STOPS)
        pub_all_net = None
        pub_costs = None
        for b in orig["published"].get("leaderboard") or []:
            if b.get("name") and h["name"].split(",")[0].split("/")[0].strip().lower() in b["name"].lower():
                pass
        # Match published row by fingerprint id prefix in last-cycle all[].
        pub_oos = (pub.get("oos") or {})
        # Leaderboard stores all-sample net as all_net.
        board = next((x for x in orig["published"].get("leaderboard") or [] if x.get("name") and h["entry"] in (
            "ema9_21", "marubozu", "fvg", "atr_pa", "range_break", "crows", "first15"
        ) and (
            (h["entry"] == "ema9_21" and "EMA 9/21" in x["name"])
            or (h["entry"] == "marubozu" and x["name"].startswith("Marubozu"))
            or (h["entry"] == "fvg" and x["name"].startswith("Fair value"))
            or (h["entry"] == "atr_pa" and x["name"].startswith("ATR +"))
            or (h["entry"] == "range_break" and x["name"].startswith("Multi-candle"))
            or (h["entry"] == "crows" and x["name"].startswith("Three black"))
            or (h["entry"] == "first15" and x["name"].startswith("First 15"))
        )), None)
        original_all_net = board["all_net"] if board else None
        original_costs = board["costs"] if board else None
        replay_match = (
            original_all_net is not None
            and abs(replay["all"]["net"] - original_all_net) <= 0.05
            and abs(replay["all"]["costs"] - (original_costs or 0)) <= 0.05
        )
        rows.append({
            "id": h["id"],
            "name": h["name"],
            "family": h["family"],
            "tf": h["tf"],
            "original_leaderboard_is_oos_for_wr_pf_dd_trades": True,
            "original": {
                "all_net": original_all_net,
                "all_costs": original_costs,
                "all_avg_day": board.get("all_avg_day") if board else None,
                "oos_net": pub_oos.get("net"),
                "oos_gross": pub_oos.get("gross"),
                "oos_costs": pub_oos.get("costs"),
                "oos_win_rate": pub_oos.get("win_rate"),
                "oos_profit_factor": pub_oos.get("profit_factor"),
                "oos_max_dd": pub_oos.get("max_dd"),
                "oos_trades": pub_oos.get("trades"),
                "oos_avg_day": pub_oos.get("avg_day"),
            },
            "verified_cycle1_replay": replay,
            "verified_current_engine": current,
            "cycle1_replay_matches_published_all_net": replay_match,
            "delta_all_net_current_minus_original": (
                None if original_all_net is None else round(current["all"]["net"] - original_all_net, 2)
            ),
        })
        print(
            f"{h['name']}: orig_net={original_all_net} replay={replay['all']['net']} "
            f"match={replay_match} current={current['all']['net']} err={replay['math_errors']}",
            flush=True,
        )

    g, c, n, p = option_pnl("buy", 25000, 25010, 80)
    report = {
        "cycle": "nifty-50-audit-1",
        "ran_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "seconds": round(time.time() - t0, 1),
        "last_cycle_json_not_modified": True,
        "optimization_run": False,
        "live_trading": False,
        "instrument": {
            "price_series": "Nifty 50 spot/index OHLCV",
            "angel_token": "99926000",
            "exchange_segment": "NSE AMXIDX (index)",
            "not_nifty_futures": True,
            "not_listed_option_chain": True,
            "pnl_vehicle": "Modelled 1-lot Nifty ATM option: delta 0.50, lot 65, premium max(80, min(10000/65-1, 0.45% spot, 80+0.8*ATR))",
            "futures_note": "1 Nifty futures lot is not used. Notional ~ index*65 is not executable at ₹10,000 SPAN.",
            "volume": "Index volume from Angel is 0 on this file. Volume confirmation is range expansion.",
        },
        "data_source": {
            "file": str(DATA),
            "loader": "cycle.load_books → indicators.parse_bars + enrich",
            "fetch": "Angel SmartAPI getCandleData (token 99926000). Fetch script is not in this repo; candles sit in /tmp/nifty-ohlcv.json.",
            "holiday_rule": "parse_bars drops 2027-01-01",
            "session_filter": "IST 09:15–15:30",
        },
        "raw_tape": raw,
        "used_tape": used,
        "trading_costs": {
            "schedule": "Zerodha NSE F&O option rates in nifty-discovery/costs.py — not an Angel fee card",
            "included": {
                "brokerage": "₹40 round-trip flat (Zerodha F&O options)",
                "stt": "0.15% of sell premium",
                "exchange_txn": "0.03553% of turnover",
                "gst": "18% of (brokerage + txn + SEBI)",
                "sebi": "₹10 / crore of turnover",
                "stamp": "0.003% of buy premium value",
                "ipft": "₹0.01 / crore of turnover (included, not in the user list)",
                "slippage": "1 tick (₹0.05) each side × 65",
                "bid_ask_spread": "model 0.10% of entry premium × 65 — not a live option quote",
            },
            "missing_or_unknown": [
                "Live option chain bid/ask (UNKNOWN — modelled)",
                "Angel One brokerage if it differs from Zerodha ₹40 RT (UNKNOWN)",
                "DP charges (N/A for F&O)",
                "Call/put assignment/exercise STT (not modelled; positions square off same day)",
                "Listed-premium path (P&L uses index points × 0.50 delta, not CE/PE prints)",
            ],
            "example_line": charge_breakdown_example(),
            "pnl_method": "gross = (sell_prem - buy_prem) * 65; net = gross - options_round_trip - slippage. Ranked on NET.",
            "assumptions": [
                "Entry at signal bar close.",
                "Same-bar stop and target fills the stop.",
                "Square-off 15:15 IST, no new entry after 14:45.",
                "Max 2–3 trades/day, −₹400 day halt.",
                "Skip first 30 bars of the series and before 09:20.",
                "Premium is a formula, not an exchange print.",
            ],
            "identity_check_one_fill": {
                "option_pnl_buy_25000_to_25010": {"gross": g, "costs": c, "net": n, "prem": p, "net_is_gross_minus_costs": abs(round(g - c - n, 2)) <= 0.05},
            },
        },
        "strategies": rows,
    }
    OUT.write_text(json.dumps(report, indent=2))
    print(json.dumps({"seconds": report["seconds"], "n": len(rows), "out": str(OUT)}, indent=2))
    return report


if __name__ == "__main__":
    run()
