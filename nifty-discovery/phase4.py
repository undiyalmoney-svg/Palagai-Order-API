#!/usr/bin/env python3
"""Phase 4: listed CE/PE next-bar validation of the seven preserved candidates.

Does not rewrite last-cycle.json / last-verify.json / last-audit.json / last-phase2.json / last-phase3.json.
Never live-trades. Never fabricates option prints.
"""

from __future__ import annotations

import json
import time
from pathlib import Path

import engine as eng
from audit import ORIGINAL_STOPS
from cycle import filter_trades, load_books, split_days, status_of
from engine import backtest
from option_exec import load_option_books
from option_phase4 import EXEC_MODELS, option_quality, replay_all, skip_counts
from phase2 import daily_book, wfo
from verify import independent_metrics

ROOT = Path(__file__).resolve().parent
OUT = ROOT / "last-phase4.json"
PRIOR = ("last-cycle.json", "last-verify.json", "last-audit.json", "last-phase2.json", "last-phase3.json")

STRATS = [
    {
        "name": "Marubozu 0.75 expand candle 1:2 after 09:45 5m",
        "family": "candle",
        "entry": "marubozu",
        "confirm": "expand",
        "stop": "candle",
        "target": "rr2",
        "tf": "5m",
        "side": "both",
        "max_trades": 3,
        "max_day_loss": -400,
        "body_pct": 0.75,
        "entry_after_hm": 9 * 60 + 45,
    },
    {
        "name": "EMA 9/21 ATR1.2 EOD 15m",
        "family": "trend",
        "entry": "ema9_21",
        "confirm": "ema21",
        "stop": "atr1.2",
        "target": "eod",
        "tf": "15m",
        "side": "both",
        "max_trades": 3,
        "max_day_loss": -400,
    },
    {
        "name": "Marubozu OR 1:3 5m",
        "family": "candle",
        "entry": "marubozu",
        "confirm": "expand",
        "stop": "or_opp",
        "target": "rr3",
        "tf": "5m",
        "side": "both",
        "max_trades": 3,
        "max_day_loss": -400,
    },
    {
        "name": "First 15 retest candle 1:2 15m",
        "family": "breakout",
        "entry": "first15",
        "confirm": "none",
        "stop": "candle",
        "target": "rr2",
        "tf": "15m",
        "side": "both",
        "max_trades": 2,
        "max_day_loss": -400,
        "first15_mode": "retest",
    },
    {
        "name": "Multi-Candle 2 expand swing EOD 30m",
        "family": "breakout",
        "entry": "range_break",
        "confirm": "expand",
        "stop": "swing",
        "target": "eod",
        "tf": "30m",
        "side": "both",
        "max_trades": 2,
        "max_day_loss": -400,
        "lookback": 2,
    },
    {
        "name": "FVG OR 1:3 5m",
        "family": "smc",
        "entry": "fvg",
        "confirm": "expand",
        "stop": "or_opp",
        "target": "rr3",
        "tf": "5m",
        "side": "both",
        "max_trades": 3,
        "max_day_loss": -400,
    },
    {
        "name": "ATR + PA EOD 15m",
        "family": "combo",
        "entry": "atr_pa",
        "confirm": "ema21",
        "stop": "atr1.2",
        "target": "eod",
        "tf": "15m",
        "side": "both",
        "max_trades": 3,
        "max_day_loss": -400,
    },
]


def _run(bars, hyp, stop_fn=ORIGINAL_STOPS):
    eng.stops_targets = stop_fn
    try:
        return backtest(bars, hyp)
    finally:
        eng.stops_targets = ORIGINAL_STOPS


def status_c(train, val, oos, exec_nets: dict, n_filled: int) -> str:
    """Track C: listed prints, estimated fills. Never HV on this window. Never paper from P&L alone."""
    if n_filled < 12 or oos["trades"] < 8 or oos["net"] <= 0 or oos["profit_factor"] < 1.05:
        return "FAILED"
    if train["net"] <= 0:
        return "FAILED"
    if oos["win_rate"] > 75 or oos["profit_factor"] > 6:
        return "FAILED"
    if any(v <= 0 for v in exec_nets.values()):
        return "FAILED"
    return "PROMISING"


def slim_opt(filled):
    out = []
    for f in filled[:8]:
        out.append({
            "date": f["date"], "contract": f["contract"], "side": f["side"],
            "signal_iso": f["signal_iso"], "entry_iso": f["entry_iso"], "exit_iso": f["exit_iso"],
            "prem": f["prem"], "exit_prem": f["exit_prem"], "net": f["net"], "why": f["why"],
            "ambiguous": f["ambiguous_stop_and_target"], "capital_needed": f["capital_needed"],
        })
    return out


def pack_track(bars, hyp, days, pnl_mode):
    h = dict(hyp)
    h["pnl_mode"] = pnl_mode
    trades = _run(bars, h)
    train_d, val_d, oos_d = split_days(days)
    rec = {
        "name": h["name"],
        "family": h["family"],
        "tf": h["tf"],
        "entry": h["entry"],
        "params": {k: h[k] for k in h if k not in ("name",)},
        "unit": "index_points" if pnl_mode == "points" else "synthetic_option_rs",
        "train": independent_metrics(filter_trades(trades, train_d), sorted(train_d)),
        "val": independent_metrics(filter_trades(trades, val_d), sorted(val_d)),
        "oos": independent_metrics(filter_trades(trades, oos_d), sorted(oos_d)),
        "all": independent_metrics(trades, days),
        "walk": wfo(bars, h, days, ORIGINAL_STOPS),
        "daily": daily_book(trades, days),
        "n_trades": len(trades),
    }
    if pnl_mode == "points":
        rec["status"] = "PROMISING" if rec["oos"]["net"] > 0 and rec["oos"]["trades"] >= 12 and rec["train"]["net"] > 0 and rec["val"]["net"] > 0 else "FAILED"
        rec["executable_at_10k"] = False
        rec["pnl_is_rupees"] = False
    else:
        rec["status"] = status_of(rec["train"], rec["val"], rec["oos"])
        rec["executable_at_10k"] = rec["all"]["max_dd"] > -5000
        rec["pnl_is_rupees"] = True
        rec["pnl_is_synthetic"] = True
    return rec, trades


def option_days(series):
    days = set()
    for book in series.values():
        if book.get("kind") in ("CE", "PE"):
            days.update(b["date"] for b in book["bars"])
    return sorted(days)


def pack_c(spot_trades, days, series, hyp):
    models = {}
    primary = None
    for model in EXEC_MODELS:
        filled, skipped = replay_all(spot_trades, series, model, exit_mode="premium")
        trades = filled
        train_d, val_d, oos_d = split_days(days)
        rec = {
            "model": model,
            "n_signals": len(spot_trades),
            "n_filled": len(filled),
            "n_skipped": len(skipped),
            "skip_reasons": skip_counts(skipped),
            "train": independent_metrics(filter_trades(trades, train_d), sorted(train_d)),
            "val": independent_metrics(filter_trades(trades, val_d), sorted(val_d)),
            "oos": independent_metrics(filter_trades(trades, oos_d), sorted(oos_d)),
            "all": independent_metrics(trades, days),
            "daily": daily_book(trades, days),
            "prem_med": _med([f["prem"] for f in filled]),
            "capital_med": _med([f["capital_needed"] for f in filled]),
            "ambiguous": sum(1 for f in filled if f.get("ambiguous_stop_and_target")),
            "sample_fills": slim_opt(filled),
            "charges_source": "estimated Zerodha NSE F&O schedule, not a verified Angel fee card",
            "execution_is_exchange_fill": False,
        }
        models[model] = rec
        if model == "next_close":
            primary = rec
            primary_filled = filled
    ts_filled, ts_skipped = replay_all(spot_trades, series, "next_close", exit_mode="time_sync")
    ts = {
        "n_filled": len(ts_filled),
        "n_skipped": len(ts_skipped),
        "skip_reasons": skip_counts(ts_skipped),
        "all": independent_metrics(ts_filled, days),
        "oos": independent_metrics(filter_trades(ts_filled, split_days(days)[2]), sorted(split_days(days)[2])),
    }
    exec_nets = {m: models[m]["all"]["net"] for m in EXEC_MODELS}
    status = status_c(primary["train"], primary["val"], primary["oos"], exec_nets, primary["n_filled"])
    return {
        "name": hyp["name"],
        "family": hyp["family"],
        "tf": hyp["tf"],
        "entry": hyp["entry"],
        "unit": "listed_option_estimated_rs",
        "pnl_is_rupees": True,
        "pnl_is_synthetic": False,
        "bid_ask": False,
        "tick_data": False,
        "front_week_dec_expiries": "delisted / not in scrip master — UNTESTABLE",
        "status": status,
        "primary_model": "next_close + premium 30/60",
        "next_close": primary,
        "execution_sensitivity": {m: {"net": models[m]["all"]["net"], "pf": models[m]["all"]["profit_factor"], "fills": models[m]["n_filled"], "oos_net": models[m]["oos"]["net"], "dd": models[m]["all"]["max_dd"]} for m in EXEC_MODELS},
        "time_sync_next_close": ts,
        "executable_at_10k": bool(primary_filled) and all(f["capital_needed"] <= 10_000 for f in primary_filled) and primary["all"]["max_dd"] > -5000,
        "limitations": [
            "Entry is the next 5-minute option bar after the index signal. Not an exchange fill.",
            "No bid/ask. Adverse model uses next bar high in / low out.",
            "Same-bar stop and target → stop first and labelled ambiguous.",
            "ATM must be within 100 index points of a listed surviving contract that already had a bar.",
            "December front-week expiries are gone. Surviving books are 05JAN/12JAN/25JAN 2027 around 25100–25300.",
            "Charges are estimated, not a verified Angel card.",
        ],
    }, models


def _med(xs):
    if not xs:
        return None
    s = sorted(xs)
    return round(s[len(s) // 2], 2)


def board_row(rank, r, track):
    src = r.get("next_close") or r
    allm = src.get("all") or r.get("all")
    oos = src.get("oos") or r.get("oos")
    d = src.get("daily") or r.get("daily") or {}
    return {
        "rank": rank,
        "track": track,
        "strategy": r["name"],
        "family": r.get("family"),
        "timeframe": r.get("tf"),
        "total_trades": allm["trades"],
        "win_rate": allm["win_rate"],
        "profit_factor": allm["profit_factor"],
        "gross_profit": allm["gross"],
        "total_charges": allm["costs"],
        "net_profit": allm["net"],
        "average_daily_net": allm["avg_day"],
        "max_drawdown": allm["max_dd"],
        "oos_net": oos["net"],
        "oos_pf": oos["profit_factor"],
        "oos_trades": oos["trades"],
        "validation_status": r["status"],
        "unit": r.get("unit"),
        "green_day_pct": d.get("pct_green_days"),
        "red_day_pct": d.get("pct_red_days"),
        "worst_day": d.get("worst_day"),
        "target_250_ok": d.get("target_250_ok"),
        "fills": src.get("n_filled"),
        "skipped": src.get("n_skipped"),
    }


def rank_pool(pool, track):
    def key(r):
        src = r.get("next_close") or r
        oos = src.get("oos") or r.get("oos")
        bonus = 10_000 if r["status"] == "PROMISING" else 0
        return bonus + oos["avg_day"] * 2 + oos["profit_factor"] * 40 + oos["max_dd"] / 20
    ordered = sorted(pool, key=key, reverse=True)
    return [board_row(i + 1, r, track) for i, r in enumerate(ordered[:10])]


def run():
    t0 = time.time()
    for name in PRIOR:
        p = ROOT / name
        if not p.exists():
            raise SystemExit(f"missing preserved file {name}")
    books = load_books(Path("/tmp/nifty-ohlcv.json"))
    series = load_option_books()
    for book in series.values():
        book.setdefault("lot", 65)
    days_by = {tf: sorted({b["date"] for b in bars}) for tf, bars in books.items()}
    opt_days = option_days(series)
    quality = option_quality(series)

    print("track A/B/C for 7 preserved specs", flush=True)
    track_a, track_b, track_c = [], [], []
    coverage = []
    for h in STRATS:
        ha = dict(h)
        rec_a, _ = pack_track(books[h["tf"]], ha, days_by[h["tf"]], "points")
        rec_b, _ = pack_track(books[h["tf"]], ha, days_by[h["tf"]], "option")
        hs = dict(h)
        hs["pnl_mode"] = "points"
        hs["max_day_loss"] = -1e9
        spot = _run(books[h["tf"]], hs)
        rec_c, _models = pack_c(spot, opt_days, series, h)
        track_a.append(rec_a)
        track_b.append(rec_b)
        track_c.append(rec_c)
        cov = rec_c["next_close"]
        coverage.append({
            "name": h["name"],
            "index_signals": cov["n_signals"],
            "executable_next_close": cov["n_filled"],
            "skipped": cov["n_skipped"],
            "skip_reasons": cov["skip_reasons"],
            "untestable_pct": round(100 * cov["n_skipped"] / max(1, cov["n_signals"]), 1),
        })
        print(
            f"  {h['name']}: A {rec_a['status']} {rec_a['all']['net']} | "
            f"B {rec_b['status']} {rec_b['all']['net']} | "
            f"C {rec_c['status']} fills {cov['n_filled']}/{cov['n_signals']} net {cov['all']['net']}",
            flush=True,
        )

    promising_c = sum(1 for r in track_c if r["status"] == "PROMISING")
    paper = []
    feasibility_250 = {
        "target": 250,
        "supported_by_listed_prints": False,
        "note": (
            "₹250/day is not supported by Track C. Surviving listed ATM coverage is late-December 25100–25300 only. "
            "Do not claim daily income."
        ),
    }

    report = {
        "cycle": "nifty-50-phase4-1",
        "ran_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "seconds": round(time.time() - t0, 1),
        "live_trading": False,
        "preserved": list(PRIOR),
        "data_coverage": {
            "index": "Angel 99926000 /tmp/nifty-ohlcv.json",
            "options": "listed NFO 5m still in scrip master (05JAN/12JAN/25JAN 2027, strikes 25100–25300 plus 25JAN 25300)",
            "option_quality": quality,
            "front_week_dec": "08/15/22/29 DEC 2026 weeklies are delisted — signals that needed those books are UNTESTABLE",
            "angel_session_for_wider_strikes": "expired during Phase 4 fetch; 25600–26200 weeklies were not retrieved. Not fabricated.",
            "atm_rule": "UNTESTABLE unless a surviving contract with |strike-spot|<=100 already had a bar at signal time",
            "lot": "65 from current scrip master on these contracts. Not a dated historical lot tape.",
            "silent_fill": False,
            "bid_ask": False,
            "iv": False,
            "oi": False,
        },
        "charges": {
            "label": "ESTIMATED",
            "brokerage_rt": 40,
            "stt": "0.15% of sell premium",
            "exchange_txn": "0.03553% of turnover",
            "gst": "18% on brokerage+txn+SEBI",
            "sebi": "₹10/crore",
            "stamp": "0.003% buy premium",
            "ipft": "₹0.01/crore",
            "next_close_slip": "1 tick + 0.10% premium (model)",
            "conservative_slip": "entry/exit ±2 ticks ±0.30%",
            "not_verified_angel_card": True,
        },
        "execution_models": {
            "next_close": "buy/sell next 5m close after the signal",
            "adverse": "buy next 5m high, sell later 5m low",
            "conservative": "next close ±2 ticks ±0.30%",
            "stop_and_target_same_bar": "stop first, labelled ambiguous",
            "not_exchange_fills": True,
        },
        "coverage_by_strategy": coverage,
        "track_a_spot_index_points": track_a,
        "track_b_synthetic_option_rs": track_b,
        "track_c_listed_option_estimated_rs": track_c,
        "leaderboard_track_a": rank_pool(track_a, "A"),
        "leaderboard_track_b": rank_pool(track_b, "B"),
        "leaderboard_track_c": rank_pool(track_c, "C"),
        "historically_validated": 0,
        "promising": {
            "A": sum(1 for r in track_a if r["status"] == "PROMISING"),
            "B": sum(1 for r in track_b if r["status"] == "PROMISING"),
            "C": promising_c,
        },
        "paper_trading": paper,
        "paper_trading_count": 0,
        "live_validated": 0,
        "feasibility_250": feasibility_250,
        "recommended_paper": [],
        "recommended_paper_reason": "PAPER-TRADING CANDIDATES: NONE. No paper-desk blotter. Track C fills are estimated next-bar prints without bid/ask. Sample is a surviving-listed late-December ATM window.",
        "sample_size_limitation": "Track C OOS is a slice of ~22 listed sessions. Fewer than 12 fills or 8 OOS trades is FAILED, not validated.",
    }
    OUT.write_text(json.dumps(report, indent=2, default=str))
    print(json.dumps({
        "seconds": report["seconds"],
        "promising": report["promising"],
        "coverage": coverage,
        "board_c": [(b["rank"], b["strategy"], b["validation_status"], b["net_profit"], b["fills"]) for b in report["leaderboard_track_c"]],
        "paper": 0,
        "hv": 0,
    }, indent=2, default=str), flush=True)
    return report


if __name__ == "__main__":
    run()
