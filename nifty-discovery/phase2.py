#!/usr/bin/env python3
"""Phase 2: walk-forward the 7 verified cells, optimize Marubozu + Multi-Candle, discover new families.

Does not rewrite last-cycle.json. No live orders.
"""

from __future__ import annotations

import json
import time
from collections import defaultdict
from pathlib import Path

import engine as eng
from audit import ORIGINAL_STOPS, cycle1_stops
from cycle import filter_trades, load_books, split_days, status_of
from engine import backtest, metrics
from hypotheses import fingerprint, generate
from verify import CANDIDATES, check_trade_math, folds, independent_metrics, attach_htf

ROOT = Path(__file__).resolve().parent
OUT = ROOT / "last-phase2.json"
CYCLE1 = ROOT / "last-cycle.json"
SEEN_ENTRIES = {h["entry"] for h in generate()} | {
    "or_fade", "nr7_break", "rsi_exh", "pdh_fail", "vwap_stretch", "open_drive_fail",
    "htf_pullback", "bb_fail_follow", "second_expand",
}


def _run(bars, hyp, stop_fn):
    eng.stops_targets = stop_fn
    try:
        return backtest(bars, hyp)
    finally:
        eng.stops_targets = ORIGINAL_STOPS


def daily_book(trades, days):
    by = {d: 0.0 for d in days}
    for t in trades:
        by[t["date"]] = by.get(t["date"], 0.0) + t["net"]
    ordered = [(d, by[d]) for d in days]
    vals = [v for _, v in ordered]
    traded = [(d, v) for d, v in ordered if any(t["date"] == d for t in trades)]
    green = [v for v in vals if v > 0]
    red = [v for v in vals if v < 0]
    zero = [v for v in vals if v == 0]
    streak = max_red = 0
    for v in vals:
        if v < 0:
            streak += 1
            max_red = max(max_red, streak)
        else:
            streak = 0
    months = defaultdict(float)
    month_days = defaultdict(int)
    month_green = defaultdict(int)
    for d, v in ordered:
        m = d[:7]
        months[m] += v
        month_days[m] += 1
        if v > 0:
            month_green[m] += 1
    n_days = max(1, len(days))
    net = sum(vals)
    return {
        "trading_days": len(days),
        "days_with_fills": len(traded),
        "flat_days": len(zero),
        "avg_day_all_sessions": round(net / n_days, 2),
        "avg_day_traded_only": round(sum(v for _, v in traded) / max(1, len(traded)), 2),
        "pct_green_days": round(100 * len(green) / n_days, 2),
        "pct_red_days": round(100 * len(red) / n_days, 2),
        "avg_green_day": round(sum(green) / len(green), 2) if green else 0,
        "avg_red_day": round(sum(red) / len(red), 2) if red else 0,
        "best_day": round(max(vals), 2) if vals else 0,
        "worst_day": round(min(vals), 2) if vals else 0,
        "max_consecutive_red_days": max_red,
        "target_250_ok": (net / n_days) >= 250,
        "months": [
            {
                "month": m,
                "net": round(months[m], 2),
                "days": month_days[m],
                "avg_day": round(months[m] / max(1, month_days[m]), 2),
                "green_days": month_green[m],
                "green": months[m] > 0,
            }
            for m in sorted(months)
        ],
        "months_green": sum(1 for m in months if months[m] > 0),
        "months_total": len(months),
    }


def wfo(bars, hyp, days, stop_fn):
    trades = _run(bars, hyp, stop_fn)
    rows = []
    for train_d, test_d in folds(days, 4):
        tr = independent_metrics(filter_trades(trades, train_d), sorted(train_d))
        te = independent_metrics(filter_trades(trades, test_d), sorted(test_d))
        rows.append({
            "train_net": tr["net"], "train_pf": tr["profit_factor"], "train_trades": tr["trades"],
            "test_net": te["net"], "test_pf": te["profit_factor"], "test_trades": te["trades"],
            "test_wr": te["win_rate"], "test_dd": te["max_dd"], "test_avg_day": te["avg_day"],
        })
    pfs = [r["test_pf"] for r in rows if r["test_trades"] >= 4]
    return {
        "folds": rows,
        "median_test_pf": round(sorted(pfs)[len(pfs) // 2], 2) if pfs else 0,
        "folds_pf_gt_1": sum(1 for r in rows if r["test_pf"] > 1 and r["test_trades"] >= 4),
        "fold_count": len(rows),
        "collapsed": any(r["test_net"] <= 0 and r["test_trades"] >= 4 for r in rows),
    }


def pack(bars, hyp, days, stop_fn, source):
    trades = _run(bars, hyp, stop_fn)
    train_d, val_d, oos_d = split_days(days)
    rec = {
        "id": fingerprint({**hyp, "confirm": hyp.get("confirm") or "none"}),
        "name": hyp["name"],
        "family": hyp["family"],
        "tf": hyp["tf"],
        "entry": hyp["entry"],
        "source": source,
        "params": {k: hyp[k] for k in hyp if k not in ("name",)},
        "train": independent_metrics(filter_trades(trades, train_d), sorted(train_d)),
        "val": independent_metrics(filter_trades(trades, val_d), sorted(val_d)),
        "oos": independent_metrics(filter_trades(trades, oos_d), sorted(oos_d)),
        "all": independent_metrics(trades, days),
        "daily": daily_book(trades, days),
        "walk": wfo(bars, hyp, days, stop_fn),
        "math_errors": check_trade_math(trades),
        "engine_match": metrics(trades, days)["net"] == independent_metrics(trades, days)["net"],
    }
    rec["status"] = status_of(rec["train"], rec["val"], rec["oos"])
    rec["executable_at_10k"] = rec["all"]["max_dd"] > -5000 and rec["oos"]["max_dd"] > -5000
    rec["collapses_oos"] = rec["oos"]["net"] <= 0 or rec["oos"]["profit_factor"] < 1 or rec["walk"]["collapsed"]
    return rec


def stability_pick(rows):
    scored = []
    for r in rows:
        oos, walk = r["oos"], r["walk"]
        if oos["trades"] < 8 or oos["net"] <= 0 or oos["profit_factor"] < 1:
            continue
        if r["train"]["net"] <= 0:
            continue
        if oos["win_rate"] > 75 or oos["profit_factor"] > 6:
            continue
        score = (
            walk["median_test_pf"] * 30
            + walk["folds_pf_gt_1"] * 8
            + min(oos["profit_factor"], 3) * 10
            + oos["avg_day"] * 0.02
            + r["all"]["max_dd"] / 40
        )
        scored.append((score, r))
    if not scored:
        return None
    scored.sort(key=lambda x: x[0], reverse=True)
    return scored[0][1]


def grid_marubozu(books):
    bars = books["5m"]
    days = sorted({b["date"] for b in bars})
    rows = []
    for body in (0.75, 0.85, 0.95):
        for wick in (None, 0.15, 0.25):
            for confirm in ("none", "expand", "ema21", "vwap"):
                for stop in ("or_opp", "atr1.2", "candle"):
                    for tgt in ("rr2", "rr3", "eod"):
                        for after in (None, 9 * 60 + 45):
                            if wick is not None and (1 - body) > wick + 1e-9:
                                continue
                            h = {
                                "name": f"Marubozu b{body} w{wick} {confirm} {stop} {tgt} t{after} 5m",
                                "family": "candle",
                                "entry": "marubozu",
                                "confirm": confirm,
                                "stop": stop,
                                "target": tgt,
                                "tf": "5m",
                                "side": "both",
                                "max_trades": 3,
                                "max_day_loss": -400,
                                "body_pct": body,
                            }
                            if wick is not None:
                                h["max_wick"] = wick
                            if after is not None:
                                h["entry_after_hm"] = after
                            rows.append(pack(bars, h, days, ORIGINAL_STOPS, "opt_marubozu"))
    return rows


def grid_range(books):
    bars = books["30m"]
    days = sorted({b["date"] for b in bars})
    rows = []
    for lb in (2, 3, 4, 8):
        for confirm in ("none", "adx20", "expand", "vwap"):
            for stop in ("candle", "atr1.2", "swing"):
                for tgt in ("eod", "rr2", "rr3"):
                    h = {
                        "name": f"Range-break {lb} {confirm} {stop} {tgt} 30m",
                        "family": "breakout",
                        "entry": "range_break",
                        "confirm": confirm,
                        "stop": stop,
                        "target": tgt,
                        "tf": "30m",
                        "side": "both",
                        "max_trades": 2,
                        "max_day_loss": -400,
                        "lookback": lb,
                    }
                    rows.append(pack(bars, h, days, ORIGINAL_STOPS, "opt_range"))
    return rows


def light_grids(books):
    out = []
    # EMA 15m: pairs x atr x eod/rr2
    bars, days = books["15m"], sorted({b["date"] for b in books["15m"]})
    for fast, slow in ((8, 21), (9, 21), (20, 50)):
        for am in (1.0, 1.2, 1.5):
            h = {
                "name": f"EMA {fast}/{slow} ATR{am} eod 15m",
                "family": "trend", "entry": "ema_cross", "confirm": "none",
                "stop": f"atr{am}", "target": "eod", "tf": "15m", "side": "both",
                "max_trades": 3, "max_day_loss": -400, "ema_fast": fast, "ema_slow": slow, "atr_mult": am,
            }
            out.append(pack(bars, h, days, ORIGINAL_STOPS, "opt_ema"))
    bars5, days5 = books["5m"], sorted({b["date"] for b in books["5m"]})
    for confirm in ("none", "expand", "ema21"):
        for stop in ("or_opp", "atr1.2"):
            for tgt in ("rr2", "rr3"):
                h = {
                    "name": f"FVG {confirm} {stop} {tgt} 5m",
                    "family": "smc", "entry": "fvg", "confirm": confirm, "stop": stop, "target": tgt,
                    "tf": "5m", "side": "both", "max_trades": 3, "max_day_loss": -400,
                }
                out.append(pack(bars5, h, days5, ORIGINAL_STOPS, "opt_fvg"))
    for field in ("atr", "atr7"):
        for rm in (1.5, 2.0):
            h = {
                "name": f"ATR-PA {field} x{rm} eod 15m",
                "family": "combo", "entry": "atr_pa", "confirm": "ema21", "stop": "atr1.2", "target": "eod",
                "tf": "15m", "side": "both", "max_trades": 3, "max_day_loss": -400,
                "atr_field": field, "pa_range": rm, "pa_body": 0.6,
            }
            out.append(pack(bars, h, days, ORIGINAL_STOPS, "opt_atrpa"))
    for confirm in ("none", "rsi50", "ema21"):
        for stop in ("atr1.2", "atr2"):
            h = {
                "name": f"Crows {confirm} {stop} rr3 5m",
                "family": "candle", "entry": "crows", "confirm": confirm, "stop": stop, "target": "rr3",
                "tf": "5m", "side": "both", "max_trades": 3, "max_day_loss": -400,
            }
            out.append(pack(bars5, h, days5, ORIGINAL_STOPS, "opt_crows"))
    for mode in ("break", "retest"):
        for stop in ("or_opp", "candle"):
            for tgt in ("rr2", "eod"):
                h = {
                    "name": f"First15 {mode} {stop} {tgt} 15m",
                    "family": "breakout", "entry": "first15", "confirm": "none", "stop": stop, "target": tgt,
                    "tf": "15m", "side": "both", "max_trades": 2, "max_day_loss": -400, "first15_mode": mode,
                }
                out.append(pack(bars, h, days, ORIGINAL_STOPS, "opt_first15"))
    return out


def new_hyps():
    return [
        {"name": "Gap-fill after 09:30 / 15m / atr1.2 / rr2", "family": "reversal", "entry": "gap_fill", "confirm": "none", "stop": "atr1.2", "target": "rr2", "tf": "15m", "side": "both", "max_trades": 2, "max_day_loss": -400},
        {"name": "Initial-balance fade / 15m / candle / rr2", "family": "reversal", "entry": "ib_fade", "confirm": "none", "stop": "candle", "target": "rr2", "tf": "15m", "side": "both", "max_trades": 2, "max_day_loss": -400},
        {"name": "Failed OR close-back / 5m / atr1.2 / rr2", "family": "breakout", "entry": "failed_orb", "confirm": "none", "stop": "atr1.2", "target": "rr2", "tf": "5m", "side": "both", "max_trades": 2, "max_day_loss": -400},
        {"name": "3-bar run stall / 5m / candle / rr2", "family": "reversal", "entry": "stall_run", "confirm": "none", "stop": "candle", "target": "rr2", "tf": "5m", "side": "both", "max_trades": 3, "max_day_loss": -400},
        {"name": "VWAP 3-bar hold / 15m / atr1.2 / eod", "family": "trend", "entry": "vwap_hold", "confirm": "none", "stop": "atr1.2", "target": "eod", "tf": "15m", "side": "both", "max_trades": 2, "max_day_loss": -400},
        {"name": "Gap-fill / 5m / atr1.5 / rr2", "family": "reversal", "entry": "gap_fill", "confirm": "ema21", "stop": "atr1.5", "target": "rr2", "tf": "5m", "side": "both", "max_trades": 2, "max_day_loss": -400},
        {"name": "Failed OR / 15m / candle / rr2", "family": "smc", "entry": "failed_orb", "confirm": "vwap", "stop": "candle", "target": "rr2", "tf": "15m", "side": "both", "max_trades": 2, "max_day_loss": -400},
        {"name": "Stall run / 15m / atr1.2 / rr2", "family": "reversal", "entry": "stall_run", "confirm": "ema21", "stop": "atr1.2", "target": "rr2", "tf": "15m", "side": "both", "max_trades": 2, "max_day_loss": -400},
    ]


def slim(r):
    a, o = r["all"], r["oos"]
    return {
        "name": r["name"], "family": r["family"], "tf": r["tf"], "status": r["status"],
        "source": r["source"], "executable_at_10k": r["executable_at_10k"],
        "collapses_oos": r["collapses_oos"],
        "trades": a["trades"], "win_rate": a["win_rate"], "profit_factor": a["profit_factor"],
        "gross": a["gross"], "costs": a["costs"], "net": a["net"], "avg_day": a["avg_day"],
        "max_dd": a["max_dd"], "expectancy": a["expectancy"],
        "oos_pf": o["profit_factor"], "oos_net": o["net"], "oos_trades": o["trades"],
        "oos_avg_day": o["avg_day"], "oos_wr": o["win_rate"], "oos_dd": o["max_dd"],
        "train_net": r["train"]["net"], "val_net": r["val"]["net"],
        "walk_median_pf": r["walk"]["median_test_pf"], "walk_folds_gt1": r["walk"]["folds_pf_gt_1"],
        "pct_green_days": r["daily"]["pct_green_days"], "worst_day": r["daily"]["worst_day"],
        "months_green": r["daily"]["months_green"], "months_total": r["daily"]["months_total"],
        "target_250_ok": r["daily"]["target_250_ok"],
    }


def run():
    t0 = time.time()
    print("load", flush=True)
    books = load_books(Path("/tmp/nifty-ohlcv.json"))
    attach_htf(books["5m"], books["15m"])
    days_by = {tf: sorted({b["date"] for b in bars}) for tf, bars in books.items()}
    originals = []
    print("walk-forward originals (cycle-1 stops)", flush=True)
    for h in CANDIDATES:
        rec = pack(books[h["tf"]], h, days_by[h["tf"]], cycle1_stops, "original_cycle1")
        originals.append(rec)
        print(f"  {h['name']}: oos_pf {rec['oos']['profit_factor']} oos_net {rec['oos']['net']} collapse {rec['collapses_oos']} {rec['status']}", flush=True)

    print("marubozu grid", flush=True)
    maru = grid_marubozu(books)
    pick_m = stability_pick(maru)
    print("range grid", flush=True)
    rang = grid_range(books)
    pick_r = stability_pick(rang)
    print("light grids other five", flush=True)
    light = light_grids(books)
    picks_other = {}
    for src, entry in (("opt_ema", "ema_cross"), ("opt_fvg", "fvg"), ("opt_atrpa", "atr_pa"), ("opt_crows", "crows"), ("opt_first15", "first15")):
        picks_other[src] = stability_pick([r for r in light if r["source"] == src])
        print(f"  {src}: {(picks_other[src] or {}).get('name')}", flush=True)

    print("new families", flush=True)
    fresh = []
    for h in new_hyps():
        if h["entry"] in SEEN_ENTRIES and False:
            pass
        rec = pack(books[h["tf"]], h, days_by[h["tf"]], ORIGINAL_STOPS, "new_family")
        fresh.append(rec)
        print(f"  {h['name']}: {rec['status']} oos_day {rec['oos']['avg_day']} n {rec['all']['trades']}", flush=True)

    orig_m = next(r for r in originals if r["entry"] == "marubozu")
    orig_r = next(r for r in originals if r["entry"] == "range_break")

    def vs(orig, pick):
        if not pick:
            return None
        better = (
            pick["oos"]["profit_factor"] >= orig["oos"]["profit_factor"]
            and pick["oos"]["net"] >= orig["oos"]["net"]
            and pick["all"]["max_dd"] >= orig["all"]["max_dd"] * 1.2
        )
        return {
            "pick": pick["name"],
            "retained": bool(better),
            "oos_pf_orig": orig["oos"]["profit_factor"],
            "oos_pf_opt": pick["oos"]["profit_factor"],
            "oos_net_orig": orig["oos"]["net"],
            "oos_net_opt": pick["oos"]["net"],
            "all_dd_orig": orig["all"]["max_dd"],
            "all_dd_opt": pick["all"]["max_dd"],
            "oos_avg_day_orig": orig["oos"]["avg_day"],
            "oos_avg_day_opt": pick["oos"]["avg_day"],
        }

    comparisons = {
        "marubozu": vs(orig_m, pick_m),
        "range_break": vs(orig_r, pick_r),
        "ema": vs(next(r for r in originals if r["entry"] == "ema9_21"), picks_other.get("opt_ema")),
        "fvg": vs(next(r for r in originals if r["entry"] == "fvg"), picks_other.get("opt_fvg")),
        "atr_pa": vs(next(r for r in originals if r["entry"] == "atr_pa"), picks_other.get("opt_atrpa")),
        "crows": vs(next(r for r in originals if r["entry"] == "crows"), picks_other.get("opt_crows")),
        "first15": vs(next(r for r in originals if r["entry"] == "first15"), picks_other.get("opt_first15")),
    }

    pool = list(originals)
    for pick, key in ((pick_m, "marubozu"), (pick_r, "range_break")):
        if pick and comparisons[key] and comparisons[key]["retained"]:
            pool.append(pick)
    for src, p in picks_other.items():
        key = {"opt_ema": "ema", "opt_fvg": "fvg", "opt_atrpa": "atr_pa", "opt_crows": "crows", "opt_first15": "first15"}[src]
        if p and comparisons[key] and comparisons[key]["retained"]:
            pool.append(p)
    pool.extend(fresh)

    def rank_key(r):
        bonus = 50_000 if r["status"] == "HISTORICALLY VALIDATED" else (10_000 if r["status"] == "PROMISING" else 0)
        return bonus + r["oos"]["profit_factor"] * 40 + r["oos"]["avg_day"] * 0.5 + r["oos"]["max_dd"] / 20 + r["walk"]["median_test_pf"] * 20

    pool.sort(key=rank_key, reverse=True)
    board = []
    for i, r in enumerate(pool[:10], 1):
        s = slim(r)
        s["rank"] = i
        board.append(s)

    paper = [
        slim(r) for r in pool
        if r["status"] == "PROMISING"
        and r["executable_at_10k"]
        and r["oos"]["profit_factor"] >= 1.2
        and r["oos"]["trades"] >= 12
        and r["walk"]["folds_pf_gt_1"] >= 2
    ]
    for p in paper:
        p["status"] = "PAPER-TRADING"

    best5 = [slim(r) | {"daily": r["daily"], "walk": r["walk"]} for r in pool[:5]]
    failures = []
    for r in originals:
        reasons = []
        if r["collapses_oos"]:
            reasons.append("OOS net/PF failed or a walk-forward fold went red")
        if r["all"]["max_dd"] <= -5000:
            reasons.append(f"all-sample DD {r['all']['max_dd']} exceeds a ₹10k book")
        if r["oos"]["trades"] < 20:
            reasons.append(f"OOS sample {r['oos']['trades']} < 20")
        if r["daily"]["pct_green_days"] < 40:
            reasons.append(f"only {r['daily']['pct_green_days']}% of sessions green")
        if not r["daily"]["target_250_ok"]:
            reasons.append(f"avg day ₹{r['daily']['avg_day_all_sessions']} < ₹250")
        failures.append({"name": r["name"], "status": r["status"], "reasons": reasons})

    feasibility = {
        "target_rs": 250,
        "any_original_hits_250_all_sessions": any(r["daily"]["target_250_ok"] for r in originals),
        "any_historically_validated": any(r["status"] == "HISTORICALLY VALIDATED" for r in pool),
        "paper_trading_count": len(paper),
        "note": (
            "₹250/day is total net / all sessions in the tape, including no-trade days. "
            "Marubozu all-sample ₹647/day is on 67 5m sessions with DD −₹7,805 and OOS n=13. "
            "That is not a validated ₹250 every day, and not executable at ₹10k."
        ),
    }

    report = {
        "cycle": "nifty-50-phase2-1",
        "ran_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "seconds": round(time.time() - t0, 1),
        "last_cycle_json_not_modified": True,
        "live_trading": False,
        "data_audit": {
            "instrument": "Nifty 50 spot/index OHLCV (Angel 99926000). P&L = modelled 1-lot ATM option, delta 0.50, lot 65.",
            "not_futures": True,
            "not_listed_options": True,
            "pnl_is_actual_rupees": False,
            "pnl_is_modelled_rupees": True,
            "start_15m": days_by["15m"][0],
            "end_15m": days_by["15m"][-1],
            "trading_days_15m": len(days_by["15m"]),
            "trading_days_5m": len(days_by["5m"]),
            "trading_days_30m": len(days_by["30m"]),
            "timeframes": ["1m", "3m", "5m", "10m", "15m", "30m"],
            "data_source": "Angel getCandleData → /tmp/nifty-ohlcv.json. Fetch script UNKNOWN (not in repo).",
            "costs": "Zerodha NSE option: ₹40 RT brokerage, STT 0.15% sell prem, txn, GST, SEBI, stamp, IPFT, 1-tick slip, 0.10% spread model.",
            "sizing": "Always 1 lot. Skip if premium×65 > ₹10,000. No compounding, no futures SPAN.",
        },
        "grid_counts": {"marubozu": len(maru), "range": len(rang), "other_five": len(light), "new": len(fresh)},
        "originals": [
            {**slim(r), "daily": r["daily"], "walk": r["walk"], "train": r["train"], "val": r["val"], "oos": r["oos"], "all": r["all"]}
            for r in originals
        ],
        "comparisons": comparisons,
        "optimized_picks": {
            "marubozu": slim(pick_m) if pick_m else None,
            "range_break": slim(pick_r) if pick_r else None,
            **{k: (slim(v) if v else None) for k, v in picks_other.items()},
        },
        "new_families": [slim(r) for r in fresh],
        "oos_leaderboard": board,
        "best5": best5,
        "failures": failures,
        "paper_trading": paper,
        "historically_validated": sum(1 for r in pool if r["status"] == "HISTORICALLY VALIDATED"),
        "promising": sum(1 for r in pool if r["status"] == "PROMISING"),
        "feasibility_250": feasibility,
    }
    OUT.write_text(json.dumps(report, indent=2))
    print(json.dumps({
        "seconds": report["seconds"],
        "grids": report["grid_counts"],
        "validated": report["historically_validated"],
        "promising": report["promising"],
        "paper": len(paper),
        "leaderboard": [(b["rank"], b["name"], b["status"], b["oos_pf"], b["oos_avg_day"]) for b in board[:8]],
        "feasibility": feasibility,
        "comparisons": comparisons,
    }, indent=2, default=str))
    return report


if __name__ == "__main__":
    run()
