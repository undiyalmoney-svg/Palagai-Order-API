#!/usr/bin/env python3
"""Phase 3: data-quality, option-print availability, Track A/B/C. Does not rewrite last-cycle.json."""

from __future__ import annotations

import json
import time
from pathlib import Path

import engine as eng
from audit import ORIGINAL_STOPS, cycle1_stops
from cycle import filter_trades, load_books, split_days, status_of
from engine import backtest
from hypotheses import fingerprint
from option_exec import attach_volume, coverage_report, load_option_books, replay_trades
from phase2 import daily_book, wfo
from verify import CANDIDATES, folds, independent_metrics

ROOT = Path(__file__).resolve().parent
OUT = ROOT / "last-phase3.json"
CYCLE1 = ROOT / "last-cycle.json"
QUALITY = ROOT / "last-data-quality.json"
FUT_KEY = "NIFTY25JAN27FUT"
BEES_KEY = "NIFTYBEES-EQ"


def _run(bars, hyp, stop_fn):
    eng.stops_targets = stop_fn
    try:
        return backtest(bars, hyp)
    finally:
        eng.stops_targets = ORIGINAL_STOPS


def status_points(train, val, oos) -> str:
    """Track A is index points, not rupees. Never HISTORICALLY VALIDATED — the index is not a ₹10k vehicle."""
    if oos["trades"] < 12 or oos["net"] <= 0 or oos["profit_factor"] < 1.05:
        return "FAILED"
    if train["net"] <= 0 or val["net"] <= 0:
        return "FAILED"
    if oos["win_rate"] > 75 or oos["profit_factor"] > 6:
        return "FAILED"
    return "PROMISING"


def status_option_prints(train, val, oos, n_skip_capital: int) -> str:
    """Track C: actual listed prints. Sample is listed-contract weeks only. No HV. No paper desk log."""
    if oos["trades"] < 8 or oos["net"] <= 0 or oos["profit_factor"] < 1.05:
        return "FAILED"
    if train["net"] <= 0:
        return "FAILED"
    if oos["win_rate"] > 75 or oos["profit_factor"] > 6:
        return "FAILED"
    return "PROMISING"


def pack_points(bars, hyp, days, stop_fn, source):
    h = dict(hyp)
    h["pnl_mode"] = "points"
    trades = _run(bars, h, stop_fn)
    train_d, val_d, oos_d = split_days(days)
    rec = {
        "id": fingerprint({**h, "confirm": h.get("confirm") or "none"}),
        "name": h["name"],
        "family": h["family"],
        "tf": h["tf"],
        "entry": h["entry"],
        "source": source,
        "unit": "index_points",
        "pnl_is_rupees": False,
        "params": {k: h[k] for k in h if k not in ("name",)},
        "train": independent_metrics(filter_trades(trades, train_d), sorted(train_d)),
        "val": independent_metrics(filter_trades(trades, val_d), sorted(val_d)),
        "oos": independent_metrics(filter_trades(trades, oos_d), sorted(oos_d)),
        "all": independent_metrics(trades, days),
        "walk": wfo(bars, h, days, stop_fn),
        "daily": daily_book(trades, days),
        "n_trades": len(trades),
    }
    rec["status"] = status_points(rec["train"], rec["val"], rec["oos"])
    rec["executable_at_10k"] = False
    rec["capital_note"] = "Index points are not a cash P&L. Nifty FUT SPAN is well above ₹10,000."
    return rec, trades


def new_hyps():
    return [
        {"name": "VWAP z-score reversion ATR1.2 1:2 5m", "family": "mean_reversion", "entry": "zscore_rev", "confirm": "none", "stop": "atr1.2", "target": "rr2", "tf": "5m", "side": "both", "max_trades": 3},
        {"name": "RSI divergence candle 1:2 5m", "family": "momentum_divergence", "entry": "rsi_div", "confirm": "none", "stop": "candle", "target": "rr2", "tf": "5m", "side": "both", "max_trades": 2},
        {"name": "Late-day VWAP fade ATR1.2 EOD 5m", "family": "intraday_seasonality", "entry": "hour_fade", "confirm": "none", "stop": "atr1.2", "target": "eod", "tf": "5m", "side": "both", "max_trades": 2},
        {"name": "FUT-volume break candle EOD 5m", "family": "volatility_expansion", "entry": "fut_vol_break", "confirm": "fut_vol", "stop": "candle", "target": "eod", "tf": "5m", "side": "both", "max_trades": 2},
        {"name": "Four-bar exhaustion bounce candle 1:2 5m", "family": "trend_exhaustion", "entry": "consecutive_bounce", "confirm": "none", "stop": "candle", "target": "rr2", "tf": "5m", "side": "both", "max_trades": 3},
        {"name": "ATR compression then expand ATR1.5 1:2 15m", "family": "range_compression", "entry": "atr_pct_expand", "confirm": "none", "stop": "atr1.5", "target": "rr2", "tf": "15m", "side": "both", "max_trades": 2},
        {"name": "NIFTYBEES VWAP z reversion ATR1.2 1:2 5m", "family": "vwap_deviation", "entry": "bees_vwap_rev", "confirm": "bees_vol", "stop": "atr1.2", "target": "rr2", "tf": "5m", "side": "both", "max_trades": 3},
        {"name": "VWAP z-score reversion ATR1.2 1:2 15m", "family": "mean_reversion", "entry": "zscore_rev", "confirm": "none", "stop": "atr1.2", "target": "rr2", "tf": "15m", "side": "both", "max_trades": 2},
        {"name": "Late-day VWAP fade ATR1.2 EOD 15m", "family": "intraday_seasonality", "entry": "hour_fade", "confirm": "none", "stop": "atr1.2", "target": "eod", "tf": "15m", "side": "both", "max_trades": 2},
        {"name": "Four-bar exhaustion bounce swing EOD 15m", "family": "trend_exhaustion", "entry": "consecutive_bounce", "confirm": "none", "stop": "swing", "target": "eod", "tf": "15m", "side": "both", "max_trades": 2},
    ]


def slim(r):
    return {
        "name": r["name"],
        "family": r.get("family"),
        "tf": r.get("tf"),
        "entry": r.get("entry"),
        "status": r["status"],
        "unit": r.get("unit"),
        "all_trades": r["all"]["trades"],
        "all_net": r["all"]["net"],
        "all_pf": r["all"]["profit_factor"],
        "all_wr": r["all"]["win_rate"],
        "all_dd": r["all"]["max_dd"],
        "all_avg_day": r["all"]["avg_day"],
        "oos_trades": r["oos"]["trades"],
        "oos_net": r["oos"]["net"],
        "oos_pf": r["oos"]["profit_factor"],
        "oos_avg_day": r["oos"]["avg_day"],
        "oos_dd": r["oos"]["max_dd"],
        "walk_med_pf": r.get("walk", {}).get("median_test_pf"),
        "walk_collapse": r.get("walk", {}).get("collapsed"),
        "executable_at_10k": r.get("executable_at_10k"),
        "daily_green_pct": (r.get("daily") or {}).get("pct_green_days"),
        "daily_worst": (r.get("daily") or {}).get("worst_day"),
        "daily_median": None,
    }


def board_row(rank, r, track):
    d = r.get("daily") or {}
    return {
        "rank": rank,
        "track": track,
        "strategy": r["name"],
        "family": r.get("family"),
        "timeframe": r.get("tf"),
        "total_trades": r["all"]["trades"],
        "win_rate": r["all"]["win_rate"],
        "profit_factor": r["all"]["profit_factor"],
        "gross_profit": r["all"]["gross"],
        "total_charges": r["all"]["costs"],
        "net_profit": r["all"]["net"],
        "average_daily_net": r["all"]["avg_day"],
        "median_daily_net": d.get("avg_day_all_sessions"),
        "max_drawdown": r["all"]["max_dd"],
        "oos_net": r["oos"]["net"],
        "oos_pf": r["oos"]["profit_factor"],
        "oos_trades": r["oos"]["trades"],
        "capital_required": r.get("capital_required") or ("index not tradable" if track == "A" else "see row"),
        "validation_status": r["status"],
        "unit": r.get("unit"),
        "green_day_pct": d.get("pct_green_days"),
        "red_day_pct": d.get("pct_red_days"),
        "worst_day": d.get("worst_day"),
        "max_losing_streak": d.get("max_consecutive_red_days"),
        "target_250_ok": d.get("target_250_ok"),
    }


def option_session_days(series) -> list[str]:
    days = set()
    for book in series.values():
        if book.get("kind") in ("CE", "PE"):
            days.update(b["date"] for b in book["bars"])
    return sorted(days)


def pack_option_prints(spot_trades, days, series, name, family, tf, entry, mode="premium"):
    filled, skipped = replay_trades(spot_trades, series, mode=mode)
    # Treat skipped-capital as no fill, not a fake zero.
    trades = [{**f, "gross": f["gross"], "costs": f["costs"], "net": f["net"], "date": f["date"]} for f in filled]
    train_d, val_d, oos_d = split_days(days)
    rec = {
        "name": name + f" [{mode} option prints]",
        "family": family,
        "tf": tf,
        "entry": entry,
        "unit": "actual_option_rs",
        "pnl_is_rupees": True,
        "pnl_is_synthetic": False,
        "mode": mode,
        "train": independent_metrics(filter_trades(trades, train_d), sorted(train_d)),
        "val": independent_metrics(filter_trades(trades, val_d), sorted(val_d)),
        "oos": independent_metrics(filter_trades(trades, oos_d), sorted(oos_d)),
        "all": independent_metrics(trades, days),
        "daily": daily_book(trades, days) if trades else daily_book([], days),
        "n_spot_signals": len(spot_trades),
        "n_filled": len(filled),
        "n_skipped": len(skipped),
        "skip_reasons": _count([s.get("skip") for s in skipped]),
        "capital_needed_med": _med([f["capital_needed"] for f in filled]) if filled else None,
        "prem_med": _med([f["prem"] for f in filled]) if filled else None,
        "executable_at_10k": bool(filled) and all(f["capital_needed"] <= 10_000 for f in filled) and (independent_metrics(trades, days)["max_dd"] > -5000 if trades else False),
        "walk": {"median_test_pf": 0, "collapsed": True, "fold_count": 0, "note": "listed-option window too short for 4-fold WFO"},
    }
    rec["status"] = status_option_prints(rec["train"], rec["val"], rec["oos"], rec["skip_reasons"].get("premium_exceeds_10k", 0))
    rec["capital_required"] = rec["capital_needed_med"]
    if filled:
        rec["walk"] = {
            "median_test_pf": 0,
            "collapsed": True,
            "fold_count": 0,
            "note": "Dec-only listed contracts; WFO not powered.",
        }
        # light 2-fold if enough days
        opt_days = sorted({t["date"] for t in trades})
        if len(opt_days) >= 8:
            rec["walk"] = wfo_from_trades(trades, opt_days)
    return rec, filled, skipped


def wfo_from_trades(trades, days):
    rows = []
    for train_d, test_d in folds(days, 3):
        tr = independent_metrics(filter_trades(trades, train_d), sorted(train_d))
        te = independent_metrics(filter_trades(trades, test_d), sorted(test_d))
        rows.append({"train_net": tr["net"], "test_net": te["net"], "test_pf": te["profit_factor"], "test_trades": te["trades"]})
    pfs = [r["test_pf"] for r in rows if r["test_trades"] >= 3]
    return {
        "folds": rows,
        "median_test_pf": round(sorted(pfs)[len(pfs) // 2], 2) if pfs else 0,
        "folds_pf_gt_1": sum(1 for r in rows if r["test_pf"] > 1 and r["test_trades"] >= 3),
        "fold_count": len(rows),
        "collapsed": any(r["test_net"] <= 0 and r["test_trades"] >= 3 for r in rows),
    }


def _count(xs):
    out = {}
    for x in xs:
        out[x] = out.get(x, 0) + 1
    return out


def _med(xs):
    if not xs:
        return None
    s = sorted(xs)
    return round(s[len(s) // 2], 2)


def load_published_synthetic():
    if not CYCLE1.exists():
        return []
    orig = json.loads(CYCLE1.read_text())
    return orig.get("published", {}).get("leaderboard") or orig.get("leaderboard") or []


def run():
    t0 = time.time()
    books = load_books(Path("/tmp/nifty-ohlcv.json"))
    series = load_option_books()
    quality = json.loads(QUALITY.read_text()) if QUALITY.exists() else {}

    fut = series.get(FUT_KEY, {}).get("bars") or []
    bees = series.get(BEES_KEY, {}).get("bars") or []
    if fut:
        attach_volume(books["5m"], fut, "fut_vol", "fut_vol_med")
    if bees:
        attach_volume(books["5m"], bees, "bees_vol", "bees_vol_med", z_field="bees_z")

    days_by = {tf: sorted({b["date"] for b in bars}) for tf, bars in books.items()}
    cov = coverage_report(series)

    print("track A originals (index points)", flush=True)
    track_a = []
    a_trades = {}
    for h in CANDIDATES:
        rec, trades = pack_points(books[h["tf"]], h, days_by[h["tf"]], cycle1_stops, "original_cycle1_points")
        track_a.append(rec)
        a_trades[h["entry"]] = trades
        print(f"  {h['name']}: {rec['status']} pts {rec['all']['net']} oos {rec['oos']['net']} n {rec['all']['trades']}", flush=True)

    print("track A new families", flush=True)
    new_a = []
    for h in new_hyps():
        rec, trades = pack_points(books[h["tf"]], h, days_by[h["tf"]], ORIGINAL_STOPS, "new_family_points")
        new_a.append(rec)
        a_trades[h["name"]] = trades
        print(f"  {h['name']}: {rec['status']} pts {rec['all']['net']} oos {rec['oos']['net']} n {rec['all']['trades']}", flush=True)

    print("track B synthetic (current engine, not prints)", flush=True)
    track_b = []
    b_trades = {}
    for h in CANDIDATES:
        hh = dict(h)
        hh["pnl_mode"] = "option"
        trades = _run(books[h["tf"]], hh, cycle1_stops)
        train_d, val_d, oos_d = split_days(days_by[h["tf"]])
        rec = {
            "name": h["name"],
            "family": h["family"],
            "tf": h["tf"],
            "entry": h["entry"],
            "unit": "synthetic_option_rs",
            "pnl_is_rupees": True,
            "pnl_is_synthetic": True,
            "train": independent_metrics(filter_trades(trades, train_d), sorted(train_d)),
            "val": independent_metrics(filter_trades(trades, val_d), sorted(val_d)),
            "oos": independent_metrics(filter_trades(trades, oos_d), sorted(oos_d)),
            "all": independent_metrics(trades, days_by[h["tf"]]),
            "walk": wfo(books[h["tf"]], hh, days_by[h["tf"]], cycle1_stops),
            "daily": daily_book(trades, days_by[h["tf"]]),
            "executable_at_10k": independent_metrics(trades, days_by[h["tf"]])["max_dd"] > -5000,
        }
        rec["status"] = status_of(rec["train"], rec["val"], rec["oos"])
        rec["capital_required"] = "modelled ATM premium × 65 (floor ₹80); not listed prints"
        track_b.append(rec)
        b_trades[h["entry"]] = trades
        print(f"  {h['name']}: {rec['status']} syn {rec['all']['net']} oos {rec['oos']['net']}", flush=True)

    print("track C listed option prints", flush=True)
    # Only 5m signals overlap the listed weekly window well.
    opt_days = option_session_days(series)
    track_c = []
    skip_summary = {}
    for h in CANDIDATES:
        if h["tf"] != "5m":
            # Replay 15m/30m signals too; option series is 5-minute so time-sync uses hm match.
            pass
        hh = dict(h)
        hh["pnl_mode"] = "points"
        spot = _run(books[h["tf"]], hh, cycle1_stops)
        spot = [t for t in spot if t["date"] >= "2026-12-02"]
        rec, filled, skipped = pack_option_prints(
            spot, opt_days, series, h["name"], h["family"], h["tf"], h["entry"], mode="premium"
        )
        rec2, filled2, skipped2 = pack_option_prints(
            spot, opt_days, series, h["name"], h["family"], h["tf"], h["entry"], mode="time_sync"
        )
        track_c.append(rec)
        track_c.append(rec2)
        skip_summary[h["entry"]] = {"premium": rec["skip_reasons"], "time_sync": rec2["skip_reasons"], "spot_in_window": len(spot)}
        print(
            f"  {h['name']} prem fills {rec['n_filled']} skip {rec['n_skipped']} net {rec['all']['net']} "
            f"sync fills {rec2['n_filled']} net {rec2['all']['net']}",
            flush=True,
        )

    # New 5m families on prints
    for h in new_hyps():
        if h["tf"] != "5m":
            continue
        hh = dict(h)
        hh["pnl_mode"] = "points"
        spot = [t for t in _run(books[h["tf"]], hh, ORIGINAL_STOPS) if t["date"] >= "2026-12-02"]
        rec, _, _ = pack_option_prints(spot, opt_days, series, h["name"], h["family"], h["tf"], h["entry"], mode="premium")
        track_c.append(rec)
        print(f"  NEW {h['name']} fills {rec['n_filled']} net {rec['all']['net']} {rec['status']}", flush=True)

    # Compare original published synthetic vs Track A points (same fills, different unit)
    comparisons = []
    published = {h["name"]: None for h in CANDIDATES}
    # last-cycle leaderboard names
    for h, rec_a, rec_b in zip(CANDIDATES, track_a, track_b):
        comparisons.append({
            "name": h["name"],
            "track_a_points_all_net": rec_a["all"]["net"],
            "track_a_points_oos_net": rec_a["oos"]["net"],
            "track_a_status": rec_a["status"],
            "track_b_synthetic_all_net": rec_b["all"]["net"],
            "track_b_synthetic_oos_net": rec_b["oos"]["net"],
            "track_b_status": rec_b["status"],
            "same_fill_count": rec_a["all"]["trades"] == rec_b["all"]["trades"],
            "note": "Track A and B share the spot path under cycle-1 stops; units differ. Track C uses listed prints on Dec overlap only.",
        })

    def rank_pool(pool, track):
        def key(r):
            bonus = 10_000 if r["status"] == "PROMISING" else 0
            return bonus + r["oos"]["avg_day"] * 2 + r["oos"]["profit_factor"] * 40 + r["oos"]["max_dd"] / 20
        ordered = sorted(pool, key=key, reverse=True)
        return [board_row(i + 1, r, track) for i, r in enumerate(ordered[:10])]

    # Capital: actual premiums
    capital = {
        "budget_rs": 10_000,
        "nifty_lot": 65,
        "fut_span_estimate": "₹1.5–2L — not executable at ₹10,000",
        "index_points_not_cash": True,
        "synthetic_atm_floor": 80 * 65,
        "listed_option_lot_cost_med": {k: v.get("lot_cost_med") for k, v in cov.items() if v.get("kind") in ("CE", "PE")},
        "bars_fitting_10k": {k: v.get("pct_bars_fitting_10k") for k, v in cov.items() if v.get("kind") in ("CE", "PE")},
        "conclusion": (
            "Weekly ATM CE 25300 median print × 65 is above ₹10,000 on this tape. "
            "Cheaper PE prints sometimes fit. Do not shrink stops or add leverage to force a fill. "
            "If a candidate needs more than ₹10,000 of premium, it is not feasible."
        ),
    }

    pool_a = track_a + new_a
    board_a = rank_pool(pool_a, "A")
    board_b = rank_pool(track_b, "B")
    board_c = rank_pool(track_c, "C")

    paper = []
    # Paper requires documented simulated execution on listed prints AND executable_at_10k.
    # We still refuse PAPER-TRADING because there is no paper-desk blotter — only this replay.
    hv = 0
    promising_a = sum(1 for r in pool_a if r["status"] == "PROMISING")
    promising_b = sum(1 for r in track_b if r["status"] == "PROMISING")
    promising_c = sum(1 for r in track_c if r["status"] == "PROMISING")

    feasibility_250 = {
        "target": 250,
        "met_on_track_a": False,
        "met_on_track_b": any((r.get("daily") or {}).get("target_250_ok") for r in track_b),
        "met_on_track_c": any(
            (r.get("daily") or {}).get("target_250_ok") and r["status"] == "PROMISING" for r in track_c
        ),
        "note": (
            "₹250/day uses all sessions including flats. Track B 250 hits are modelled rupees, not listed prints. "
            "Track C 250 would have to survive actual premiums and 10k capital. Do not claim daily income."
        ),
    }

    option_limits = {
        "synthetic_model": {
            "delta": 0.50,
            "lot": 65,
            "premium": "max(80, min(10000/65-1, 0.45% spot, 80+0.8*ATR))",
            "spread": "0.10% of premium (model)",
            "slippage": "1 tick ₹0.05 × 2 × 65 (model)",
            "not_historical_option_prices": True,
        },
        "angel_getCandleData": {
            "fields": "[timestamp, open, high, low, close, volume]",
            "bid_ask": False,
            "oi": False,
            "iv": False,
            "greeks": False,
            "expired_contracts": "not in current scrip master; history for delisted weeklies was not fetched",
        },
        "what_was_fetched": cov,
        "niftybees": cov.get(BEES_KEY) or {"note": "5m equity volume exists; used as volume overlay only"},
        "never_fabricated": True,
    }

    report = {
        "cycle": "nifty-50-phase3-1",
        "ran_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "seconds": round(time.time() - t0, 1),
        "last_cycle_json_not_modified": True,
        "last_phase2_json_not_modified": True,
        "live_trading": False,
        "data_quality": {
            "fetch_script": "nifty-discovery/fetch-nifty.js (Angel getCandleData, token 99926000, droplet JWT)",
            "option_fetch": "nifty-discovery/fetch-nifty-options.js",
            "api": "https://apiconnect.angelone.in/rest/secure/angelbroking/historical/v1/getCandleData",
            "update_frequency": "one-shot, not a scheduled job",
            "why_1m_starts_mid_session": quality.get("why_1m_starts_mid_session"),
            "volume_index": "always 0 — never used as volume confirmation",
            "volume_fut": "NIFTY25JAN27FUT 5m has volume on every bar from 2026-11-02",
            "volume_bees": "NIFTYBEES-EQ 5m has volume from 2026-09-24",
            "silent_fill": False,
            "resample_check": quality.get("resample_check"),
            "holiday_in_file": "2027-01-01 (dropped by parse_bars)",
            "sunday_session": "2026-11-08 has a short 14:20 start on 5m/15m/30m — anomalous, not filled",
            "timeframes": quality.get("timeframes"),
        },
        "option_pricing_limitations": option_limits,
        "capital": capital,
        "comparisons_original_vs_points": comparisons,
        "track_a_spot_index_points": [slim(r) | {"daily": r["daily"], "oos": r["oos"], "all": r["all"], "walk": r["walk"], "status": r["status"]} for r in pool_a],
        "track_b_synthetic_option_rs": [slim(r) | {"daily": r["daily"], "oos": r["oos"], "all": r["all"], "walk": r["walk"], "status": r["status"]} for r in track_b],
        "track_c_listed_option_rs": [slim(r) | {"daily": r.get("daily"), "oos": r["oos"], "all": r["all"], "n_filled": r.get("n_filled"), "n_skipped": r.get("n_skipped"), "skip_reasons": r.get("skip_reasons"), "prem_med": r.get("prem_med"), "capital_needed_med": r.get("capital_needed_med"), "mode": r.get("mode"), "status": r["status"]} for r in track_c],
        "leaderboard_track_a": board_a,
        "leaderboard_track_b": board_b,
        "leaderboard_track_c": board_c,
        "skip_summary": skip_summary,
        "historically_validated": hv,
        "promising": {"A": promising_a, "B": promising_b, "C": promising_c},
        "paper_trading": paper,
        "paper_trading_count": 0,
        "live_validated": 0,
        "feasibility_250": feasibility_250,
        "recommended_paper": [],
        "recommended_paper_reason": (
            "No candidate has a paper-desk blotter. Track C is a research replay on listed prints, not a paper-trading record. "
            "ATM CE 1-lot often exceeds ₹10,000 on actual premiums."
        ),
    }
    OUT.write_text(json.dumps(report, indent=2))
    print(json.dumps({
        "seconds": report["seconds"],
        "promising": report["promising"],
        "hv": hv,
        "paper": 0,
        "board_a": [(b["rank"], b["strategy"], b["validation_status"], b["net_profit"], b["oos_pf"]) for b in board_a[:5]],
        "board_b": [(b["rank"], b["strategy"], b["validation_status"], b["net_profit"], b["oos_pf"]) for b in board_b[:5]],
        "board_c": [(b["rank"], b["strategy"], b["validation_status"], b["net_profit"], b["n_filled"] if False else b["total_trades"]) for b in board_c[:5]],
        "capital_med": capital["listed_option_lot_cost_med"],
        "feasibility_250": feasibility_250,
    }, indent=2, default=str), flush=True)
    return report


if __name__ == "__main__":
    run()
