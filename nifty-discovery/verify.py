#!/usr/bin/env python3
"""Verify, optimize and regime-test the 7 PROMISING cells. Paper only."""

from __future__ import annotations

import json
import sqlite3
import time
from collections import defaultdict
from pathlib import Path

from cycle import DATA, DB, filter_trades, load_books, split_days, status_of
from engine import backtest, metrics
from hypotheses import fingerprint

ROOT = Path(__file__).resolve().parent
OUT = ROOT / "last-verify.json"
CYCLE1 = ROOT / "last-cycle.json"

CANDIDATES = [
    {
        "name": "EMA 9/21, ATR 1.2, EOD, 15m",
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
        "name": "Marubozu, OR stop, 1:3, 5m",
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
        "name": "Fair Value Gap, OR stop, 1:3, 5m",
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
        "name": "ATR + Price Action, EOD, 15m",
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
    {
        "name": "Multi-Candle Break, EOD, 30m",
        "family": "breakout",
        "entry": "range_break",
        "confirm": "adx20",
        "stop": "candle",
        "target": "eod",
        "tf": "30m",
        "side": "both",
        "max_trades": 2,
        "max_day_loss": -400,
        "lookback": 8,
    },
    {
        "name": "Three Black Crows, ATR 2, 1:3, 5m",
        "family": "candle",
        "entry": "crows",
        "confirm": "rsi50",
        "stop": "atr2",
        "target": "rr3",
        "tf": "5m",
        "side": "both",
        "max_trades": 3,
        "max_day_loss": -400,
    },
    {
        "name": "First 15-Minute Break, 1:2, 15m",
        "family": "breakout",
        "entry": "first15",
        "confirm": "none",
        "stop": "or_opp",
        "target": "rr2",
        "tf": "15m",
        "side": "both",
        "max_trades": 2,
        "max_day_loss": -400,
    },
]


def _id(h: dict) -> str:
    h = dict(h)
    h.setdefault("confirm", "none")
    return fingerprint(h)


for _h in CANDIDATES:
    _h["id"] = _id(_h)


def independent_metrics(trades, days):
    """Recompute from fills. Must match engine.metrics except extra fields."""
    n_days = max(1, len(days))
    if not trades:
        return {
            "trades": 0, "wins": 0, "losses": 0, "win_rate": 0, "gross": 0, "costs": 0, "net": 0,
            "avg_trade": 0, "avg_day": 0, "avg_day_traded": 0, "profit_factor": 0, "max_dd": 0,
            "expectancy": 0, "max_lose_streak": 0, "days": n_days, "days_traded": 0, "green_days": 0,
        }
    nets = [t["net"] for t in trades]
    wins = [n for n in nets if n > 0]
    losses = [n for n in nets if n <= 0]
    by = {}
    for t in trades:
        by[t["date"]] = by.get(t["date"], 0) + t["net"]
    eq = peak = dd = streak = max_st = 0.0
    for n in nets:
        eq += n
        peak = max(peak, eq)
        dd = min(dd, eq - peak)
        if n <= 0:
            streak += 1
            max_st = max(max_st, streak)
        else:
            streak = 0
    gp, gl = sum(wins), abs(sum(losses))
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
        "avg_day_traded": round(sum(nets) / max(1, len(by)), 2),
        "profit_factor": round(gp / gl, 2) if gl > 0 else (9.99 if gp > 0 else 0),
        "max_dd": round(dd, 2),
        "expectancy": round(sum(nets) / len(trades), 2),
        "max_lose_streak": int(max_st),
        "days": n_days,
        "days_traded": len(by),
        "green_days": sum(1 for v in by.values() if v > 0),
    }


def check_trade_math(trades) -> list[str]:
    errors = []
    for i, t in enumerate(trades):
        if abs(round(t["gross"] - t["costs"] - t["net"], 2)) > 0.05:
            errors.append(f"row {i} net!=gross-costs {t}")
        if t["costs"] <= 0:
            errors.append(f"row {i} zero costs")
        if t["entry"] <= 0 or t["exit"] <= 0:
            errors.append(f"row {i} non-positive px")
        if t.get("stop") is not None:
            if t["side"] == "buy" and t["stop"] >= t["entry"]:
                errors.append(f"row {i} inverted buy stop")
            if t["side"] == "sell" and t["stop"] <= t["entry"]:
                errors.append(f"row {i} inverted sell stop")
    return errors[:12]


def folds(days: list[str], n: int = 4) -> list[tuple[set[str], set[str]]]:
    if len(days) < n + 2:
        n = max(2, min(3, len(days) // 3 or 2))
    size = max(1, len(days) // n)
    chunks = [days[i * size : (i + 1) * size if i < n - 1 else len(days)] for i in range(n)]
    out = []
    for k in range(1, len(chunks)):
        train = [d for ch in chunks[:k] for d in ch]
        test = chunks[k]
        if train and test:
            out.append((set(train), set(test)))
    return out


def walk_forward(bars, hyp, days):
    rows = []
    for train_d, test_d in folds(days):
        trades = backtest(bars, hyp)
        tr = independent_metrics(filter_trades(trades, train_d), sorted(train_d))
        te = independent_metrics(filter_trades(trades, test_d), sorted(test_d))
        rows.append({"train_net": tr["net"], "test_net": te["net"], "test_pf": te["profit_factor"], "test_trades": te["trades"], "test_avg_day": te["avg_day"], "test_dd": te["max_dd"]})
    pfs = [r["test_pf"] for r in rows if r["test_trades"] >= 4]
    nets = [r["test_net"] for r in rows]
    return {
        "folds": rows,
        "median_test_pf": round(sorted(pfs)[len(pfs) // 2], 2) if pfs else 0,
        "folds_pf_gt_1": sum(1 for r in rows if r["test_pf"] > 1 and r["test_trades"] >= 4),
        "fold_count": len(rows),
        "test_net_sum": round(sum(nets), 2),
    }


def day_features(bars) -> dict[str, dict]:
    by = defaultdict(list)
    for b in bars:
        by[b["date"]].append(b)
    rows = {}
    ranges = []
    for d, xs in by.items():
        o, c = xs[0]["o"], xs[-1]["c"]
        hi = max(x["h"] for x in xs)
        lo = min(x["l"] for x in xs)
        ranges.append(hi - lo)
        gap = xs[0].get("gap_pct") or 0
        ret = (c - o) / o * 100 if o else 0
        atrs = [x["atr"] for x in xs if x.get("atr")]
        rows[d] = {
            "ret": ret,
            "gap": gap,
            "rng": hi - lo,
            "atr": sum(atrs) / len(atrs) if atrs else 0,
            "expiry": xs[0]["weekday"] == "Thu",
            "weekday": xs[0]["weekday"],
        }
    med = sorted(ranges)[len(ranges) // 2] if ranges else 1
    for d, r in rows.items():
        if r["ret"] > 0.25:
            r["trend"] = "bull"
        elif r["ret"] < -0.25:
            r["trend"] = "bear"
        else:
            r["trend"] = "side"
        r["vol"] = "high" if r["rng"] >= 1.2 * med else "low"
        r["gap_side"] = "up" if r["gap"] >= 0.3 else ("down" if r["gap"] <= -0.3 else "flat")
        r["expiry_lab"] = "expiry" if r["expiry"] else "non_expiry"
    return rows


def regime_report(trades, feats) -> dict:
    buckets = defaultdict(list)
    for t in trades:
        f = feats.get(t["date"])
        if not f:
            continue
        buckets["trend:" + f["trend"]].append(t)
        buckets["vol:" + f["vol"]].append(t)
        buckets["gap:" + f["gap_side"]].append(t)
        buckets["session:" + f["expiry_lab"]].append(t)
    out = {}
    for k, ts in sorted(buckets.items()):
        days = sorted({t["date"] for t in ts})
        m = independent_metrics(ts, days)
        out[k] = {"trades": m["trades"], "net": m["net"], "pf": m["profit_factor"], "win_rate": m["win_rate"], "avg_trade": m["avg_trade"]}
    return out


def autopsy(trades) -> dict:
    losses = [t for t in trades if t["net"] <= 0]
    wins = [t for t in trades if t["net"] > 0]
    why = defaultdict(int)
    against = 0
    for t in losses:
        why[t["why"]] += 1
        if t["side"] == "buy" and t.get("ema_up") is False:
            against += 1
        if t["side"] == "sell" and t.get("ema_up") is True:
            against += 1
    return {
        "n_loss": len(losses),
        "n_win": len(wins),
        "exit_why": dict(why),
        "against_ema": against,
        "same_bar_stop": why.get("stop_same_bar", 0),
        "avg_loss": round(sum(t["net"] for t in losses) / len(losses), 2) if losses else 0,
        "avg_win": round(sum(t["net"] for t in wins) / len(wins), 2) if wins else 0,
    }


def evaluate(bars, hyp, days):
    train_d, val_d, oos_d = split_days(days)
    trades = backtest(bars, hyp)
    rec = {
        "id": _id(hyp),
        "name": hyp["name"],
        "family": hyp["family"],
        "tf": hyp["tf"],
        "entry": hyp["entry"],
        "confirm": hyp.get("confirm"),
        "stop": hyp.get("stop"),
        "target": hyp.get("target"),
        "params": {k: hyp[k] for k in hyp if k not in ("name", "family")},
        "sample": {"from": days[0], "to": days[-1], "sessions": len(days)},
        "train": independent_metrics(filter_trades(trades, train_d), sorted(train_d)),
        "val": independent_metrics(filter_trades(trades, val_d), sorted(val_d)),
        "oos": independent_metrics(filter_trades(trades, oos_d), sorted(oos_d)),
        "all": independent_metrics(trades, days),
        "math_errors": check_trade_math(trades),
        "walk": walk_forward(bars, hyp, days),
        "regimes": regime_report(trades, day_features(bars)),
        "autopsy": autopsy(trades),
        "trade_sample": trades[:6] + (trades[-4:] if len(trades) > 10 else []),
        "n_trades_all": len(trades),
    }
    rec["status"] = status_of(rec["train"], rec["val"], rec["oos"])
    rec["executable_at_10k"] = rec["all"]["max_dd"] > -5000 and rec["oos"]["max_dd"] > -5000
    rec["engine_metrics_match"] = rec["all"]["net"] == metrics(trades, days)["net"]
    return rec, trades


def stability_pick(rows: list[dict]) -> dict | None:
    """Prefer walk-forward median PF and neighborhood agreement, not max historical net."""
    scored = []
    for r in rows:
        oos, walk, allt = r["oos"], r["walk"], r["all"]
        if oos["trades"] < 8 or oos["net"] <= 0 or oos["profit_factor"] < 1.0:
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
            + allt["max_dd"] / 40
            - abs(oos["avg_day"] - r["train"]["avg_day"]) * 0.05
        )
        scored.append((score, r))
    if not scored:
        return None
    scored.sort(key=lambda x: x[0], reverse=True)
    return scored[0][1]


def grid_ema(books):
    bars, days = books["15m"], sorted({b["date"] for b in books["15m"]})
    pairs = [(5, 13), (8, 21), (9, 21), (10, 20), (12, 26), (20, 50)]
    atrs = [0.8, 1.0, 1.2, 1.5, 1.8, 2.0]
    tgts = ["eod", "rr2"]
    rows = []
    for fast, slow in pairs:
        for am in atrs:
            for tgt in tgts:
                h = {
                    "name": f"EMA {fast}/{slow} ATR{am} {tgt} 15m",
                    "family": "trend",
                    "entry": "ema_cross",
                    "confirm": "none",
                    "stop": f"atr{am}",
                    "target": tgt,
                    "tf": "15m",
                    "side": "both",
                    "max_trades": 3,
                    "max_day_loss": -400,
                    "ema_fast": fast,
                    "ema_slow": slow,
                    "atr_mult": am,
                }
                rec, _ = evaluate(bars, h, days)
                rec["grid"] = "ema"
                rows.append(rec)
    return rows


def grid_marubozu(books):
    bars, days = books["5m"], sorted({b["date"] for b in books["5m"]})
    rows = []
    for body in (0.7, 0.85, 0.95):
        for confirm in ("none", "expand", "ema21"):
            for stop in ("or_opp", "atr1.2", "atr2"):
                for tgt in ("rr2", "rr3", "eod"):
                    h = {
                        "name": f"Marubozu body{body} {confirm} {stop} {tgt} 5m",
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
                    rec, _ = evaluate(bars, h, days)
                    rec["grid"] = "marubozu"
                    rows.append(rec)
    return rows


def grid_fvg(books):
    bars, days = books["5m"], sorted({b["date"] for b in books["5m"]})
    rows = []
    for gap in (0.0, 0.3, 0.6):
        for mode in ("immediate", "retest"):
            for confirm in ("none", "expand", "vwap", "ema21"):
                for stop in ("or_opp", "atr1.2", "candle"):
                    for tgt in ("rr2", "rr3"):
                        h = {
                            "name": f"FVG {mode} gap{gap} {confirm} {stop} {tgt} 5m",
                            "family": "smc",
                            "entry": "fvg",
                            "confirm": confirm,
                            "stop": stop,
                            "target": tgt,
                            "tf": "5m",
                            "side": "both",
                            "max_trades": 3,
                            "max_day_loss": -400,
                            "fvg_min_atr": gap,
                            "fvg_mode": mode,
                        }
                        rec, _ = evaluate(bars, h, days)
                        rec["grid"] = "fvg"
                        rows.append(rec)
    return rows


def grid_atr_pa(books):
    bars, days = books["15m"], sorted({b["date"] for b in books["15m"]})
    rows = []
    for field in ("atr", "atr7", "atr21"):
        for rm in (1.2, 1.5, 2.0):
            for bp in (0.5, 0.6, 0.75):
                for stop in ("atr1.2", "atr1.5", "candle"):
                    for tgt in ("eod", "rr2"):
                        h = {
                            "name": f"ATR-PA {field} x{rm} body{bp} {stop} {tgt} 15m",
                            "family": "combo",
                            "entry": "atr_pa",
                            "confirm": "ema21",
                            "stop": stop,
                            "target": tgt,
                            "tf": "15m",
                            "side": "both",
                            "max_trades": 3,
                            "max_day_loss": -400,
                            "atr_field": field,
                            "pa_range": rm,
                            "pa_body": bp,
                        }
                        rec, _ = evaluate(bars, h, days)
                        rec["grid"] = "atr_pa"
                        rows.append(rec)
    return rows


def grid_range_break(books):
    bars, days = books["30m"], sorted({b["date"] for b in books["30m"]})
    rows = []
    for lb in (2, 3, 4, 8):
        for confirm in ("none", "adx20", "expand"):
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
                    rec, _ = evaluate(bars, h, days)
                    rec["grid"] = "range_break"
                    rows.append(rec)
    return rows


def grid_crows(books):
    bars, days = books["5m"], sorted({b["date"] for b in books["5m"]})
    rows = []
    for body in (0.0, 0.4, 0.6):
        for confirm in ("none", "rsi50", "ema21"):
            for stop in ("atr1.2", "atr2", "candle"):
                for tgt in ("rr2", "rr3", "eod"):
                    h = {
                        "name": f"Crows body{body} {confirm} {stop} {tgt} 5m",
                        "family": "candle",
                        "entry": "crows",
                        "confirm": confirm,
                        "stop": stop,
                        "target": tgt,
                        "tf": "5m",
                        "side": "both",
                        "max_trades": 3,
                        "max_day_loss": -400,
                        "crow_body": body,
                    }
                    rec, _ = evaluate(bars, h, days)
                    rec["grid"] = "crows"
                    rows.append(rec)
    return rows


def grid_first15(books):
    bars, days = books["15m"], sorted({b["date"] for b in books["15m"]})
    rows = []
    for mode in ("break", "retest"):
        for confirm in ("none", "expand", "ema21"):
            for stop in ("or_opp", "atr1.2", "candle"):
                for tgt in ("rr1.5", "rr2", "rr3", "eod"):
                    h = {
                        "name": f"First15 {mode} {confirm} {stop} {tgt} 15m",
                        "family": "breakout",
                        "entry": "first15",
                        "confirm": confirm,
                        "stop": stop,
                        "target": tgt,
                        "tf": "15m",
                        "side": "both",
                        "max_trades": 2,
                        "max_day_loss": -400,
                        "first15_mode": mode,
                    }
                    rec, _ = evaluate(bars, h, days)
                    rec["grid"] = "first15"
                    rows.append(rec)
    return rows


def attach_htf(low, high):
    idx = defaultdict(list)
    for b in high:
        idx[b["date"]].append(b)
    jmap = {}
    for d, xs in idx.items():
        xs = sorted(xs, key=lambda x: x["hm"])
        jmap[d] = xs
    for b in low:
        xs = jmap.get(b["date"]) or []
        last = None
        for x in xs:
            if x["hm"] <= b["hm"]:
                last = x
            else:
                break
        if last and last.get("ema9") is not None and last.get("ema21") is not None:
            b["htf_up"] = last["ema9"] > last["ema21"]
        else:
            b["htf_up"] = None


def new_hypotheses():
    return [
        {"name": "OR30 fade to VWAP / 15m / atr1.2 / rr2", "family": "reversal", "entry": "or_fade", "confirm": "none", "stop": "atr1.2", "target": "rr2", "tf": "15m", "side": "both", "max_trades": 2, "max_day_loss": -400},
        {"name": "NR7 contraction break / 5m / atr1.5 / rr2", "family": "breakout", "entry": "nr7_break", "confirm": "none", "stop": "atr1.5", "target": "rr2", "tf": "5m", "side": "both", "max_trades": 2, "max_day_loss": -400},
        {"name": "RSI exhaustion / 5m / candle / rr2", "family": "reversal", "entry": "rsi_exh", "confirm": "none", "stop": "candle", "target": "rr2", "tf": "5m", "side": "both", "max_trades": 3, "max_day_loss": -400},
        {"name": "PDH/PDL failed break / 15m / atr1.2 / rr2", "family": "smc", "entry": "pdh_fail", "confirm": "none", "stop": "atr1.2", "target": "rr2", "tf": "15m", "side": "both", "max_trades": 2, "max_day_loss": -400},
        {"name": "VWAP 1.2 ATR stretch fade / 5m / atr1.2 / rr2", "family": "reversal", "entry": "vwap_stretch", "confirm": "none", "stop": "atr1.2", "target": "rr2", "tf": "5m", "side": "both", "max_trades": 3, "max_day_loss": -400},
        {"name": "Opening drive fail / 15m / atr1.5 / rr2", "family": "reversal", "entry": "open_drive_fail", "confirm": "none", "stop": "atr1.5", "target": "rr2", "tf": "15m", "side": "both", "max_trades": 2, "max_day_loss": -400},
        {"name": "15m trend 5m pullback / 5m / atr1.2 / eod", "family": "trend", "entry": "htf_pullback", "confirm": "none", "stop": "atr1.2", "target": "eod", "tf": "5m", "side": "both", "max_trades": 3, "max_day_loss": -400},
        {"name": "BB fail-to-follow / 15m / candle / rr2", "family": "reversal", "entry": "bb_fail_follow", "confirm": "none", "stop": "candle", "target": "rr2", "tf": "15m", "side": "both", "max_trades": 2, "max_day_loss": -400},
        {"name": "Second range expansion / 5m / atr1.5 / rr2", "family": "combo", "entry": "second_expand", "confirm": "ema21", "stop": "atr1.5", "target": "rr2", "tf": "5m", "side": "both", "max_trades": 2, "max_day_loss": -400},
        {"name": "VWAP stretch fade / 15m / atr1.2 / eod", "family": "reversal", "entry": "vwap_stretch", "confirm": "none", "stop": "atr1.2", "target": "eod", "tf": "15m", "side": "both", "max_trades": 2, "max_day_loss": -400},
    ]


def slim(r: dict) -> dict:
    return {
        "id": r["id"],
        "name": r["name"],
        "family": r["family"],
        "tf": r["tf"],
        "status": r["status"],
        "executable_at_10k": r.get("executable_at_10k"),
        "trades": r["all"]["trades"],
        "win_rate": r["all"]["win_rate"],
        "profit_factor": r["all"]["profit_factor"],
        "gross": r["all"]["gross"],
        "costs": r["all"]["costs"],
        "net": r["all"]["net"],
        "avg_day": r["all"]["avg_day"],
        "max_dd": r["all"]["max_dd"],
        "max_lose_streak": r["all"]["max_lose_streak"],
        "oos_pf": r["oos"]["profit_factor"],
        "oos_avg_day": r["oos"]["avg_day"],
        "oos_trades": r["oos"]["trades"],
        "oos_net": r["oos"]["net"],
        "oos_dd": r["oos"]["max_dd"],
        "walk_median_pf": r["walk"]["median_test_pf"],
        "walk_folds_gt1": r["walk"]["folds_pf_gt_1"],
    }


def leaderboard_row(rank, r):
    a, o = r["all"], r["oos"]
    return {
        "rank": rank,
        "name": r["name"],
        "family": r["family"],
        "tf": r["tf"],
        "trades": a["trades"],
        "win_rate": a["win_rate"],
        "profit_factor": a["profit_factor"],
        "gross": a["gross"],
        "costs": a["costs"],
        "net": a["net"],
        "avg_day": a["avg_day"],
        "max_dd": a["max_dd"],
        "max_lose_streak": a["max_lose_streak"],
        "oos_pf": o["profit_factor"],
        "status": r["status"],
        "executable_at_10k": r.get("executable_at_10k"),
        "source": r.get("source", "verify"),
    }


def cycle1_json_audit() -> dict:
    if not CYCLE1.exists():
        return {"ok": False, "reason": "missing last-cycle.json"}
    raw = json.loads(CYCLE1.read_text())
    issues = []
    for row in raw.get("leaderboard") or []:
        if row.get("status") == "PROMISING" and row.get("max_dd", 0) <= -5000:
            issues.append(f"{row['name']}: OOS DD {row['max_dd']} marked executable in cycle 1")
    best = raw.get("best") or {}
    for split in ("oos", "all", "train", "val"):
        m = best.get(split)
        if not m:
            continue
        if abs(round(m["gross"] - m["costs"] - m["net"], 2)) > 0.05:
            issues.append(f"best.{split} net identity fail {m['gross']}-{m['costs']}!={m['net']}")
    return {
        "ok": not issues,
        "issues": issues,
        "cycle1_promising": raw.get("promising"),
        "cycle1_validated": raw.get("historically_validated"),
        "note": "Cycle 1 silently capped every stop at 1.5×ATR, so named ATR 2.0 was 1.5. Verification uses the named distance and skips if risk > 4×ATR.",
    }


def run():
    t0 = time.time()
    print("loading books", flush=True)
    books = load_books(DATA)
    attach_htf(books["5m"], books["15m"])
    days_by_tf = {tf: sorted({b["date"] for b in bars}) for tf, bars in books.items()}
    json_audit = cycle1_json_audit()
    print("audit originals", flush=True)
    originals = []
    for h in CANDIDATES:
        rec, trades = evaluate(books[h["tf"]], h, days_by_tf[h["tf"]])
        rec["source"] = "original"
        rec["sample_note"] = (
            f"{len(trades)} fills on {rec['sample']['sessions']} sessions "
            f"({rec['sample']['from']} → {rec['sample']['to']}). "
            "200–300 trades not available on this Angel window; not manufactured."
        )
        originals.append(rec)
        print(f"  {h['name']}: all {rec['all']['trades']} oos {rec['oos']['trades']} {rec['status']} errors {len(rec['math_errors'])}", flush=True)

    print("grids", flush=True)
    grids = {
        "ema": grid_ema(books),
        "marubozu": grid_marubozu(books),
        "fvg": grid_fvg(books),
        "atr_pa": grid_atr_pa(books),
        "range_break": grid_range_break(books),
        "crows": grid_crows(books),
        "first15": grid_first15(books),
    }
    optimized = []
    orig_by_entry = {r["entry"]: r for r in originals}
    grid_entry = {
        "ema": "ema9_21",
        "marubozu": "marubozu",
        "fvg": "fvg",
        "atr_pa": "atr_pa",
        "range_break": "range_break",
        "crows": "crows",
        "first15": "first15",
    }
    for key, rows in grids.items():
        pick = stability_pick(rows)
        orig = orig_by_entry[grid_entry[key]]
        if pick:
            pick = dict(pick)
            pick["source"] = "optimized"
            pick["vs_original"] = {
                "original": orig["name"],
                "oos_pf_orig": orig["oos"]["profit_factor"],
                "oos_pf_opt": pick["oos"]["profit_factor"],
                "oos_avg_day_orig": orig["oos"]["avg_day"],
                "oos_avg_day_opt": pick["oos"]["avg_day"],
                "all_dd_orig": orig["all"]["max_dd"],
                "all_dd_opt": pick["all"]["max_dd"],
                "kept_because": "walk-forward median PF and train-green, not max historical net",
            }
            # Keep original unless OOS PF and OOS net both improve and DD not worse by >20%.
            better = (
                pick["oos"]["profit_factor"] >= orig["oos"]["profit_factor"]
                and pick["oos"]["net"] >= orig["oos"]["net"]
                and pick["all"]["max_dd"] >= orig["all"]["max_dd"] * 1.2
            )
            pick["retained"] = bool(better)
            if not better:
                pick["status"] = pick["status"] if pick["status"] != "HISTORICALLY VALIDATED" else "PROMISING"
            optimized.append(pick)
        print(f"  {key}: {len(rows)} cells, pick={(pick or {}).get('name')}", flush=True)

    print("new families", flush=True)
    fresh = []
    orig_entries = {h["entry"] for h in CANDIDATES}
    for h in new_hypotheses():
        if h["entry"] in orig_entries:
            continue
        rec, _ = evaluate(books[h["tf"]], h, days_by_tf[h["tf"]])
        rec["source"] = "new_family"
        fresh.append(rec)
        print(f"  {h['name']}: {rec['status']} oos_day {rec['oos']['avg_day']} trades {rec['all']['trades']}", flush=True)

    pool = originals + [r for r in optimized if r.get("retained")] + fresh
    # Rank by OOS net profitability then walk PF then DD.
    def rank_key(r):
        bonus = 50_000 if r["status"] == "HISTORICALLY VALIDATED" else (10_000 if r["status"] == "PROMISING" else 0)
        return (
            bonus
            + r["oos"]["avg_day"] * 2
            + r["walk"]["median_test_pf"] * 40
            + r["oos"]["max_dd"] / 20
        )

    pool.sort(key=rank_key, reverse=True)
    board = [leaderboard_row(i + 1, r) for i, r in enumerate(pool[:10])]

    validated = [r for r in pool if r["status"] == "HISTORICALLY VALIDATED"]
    promising = [r for r in pool if r["status"] == "PROMISING"]
    failed = [r for r in pool if r["status"] == "FAILED"]
    paper = []
    for r in promising:
        if r["executable_at_10k"] and r["oos"]["profit_factor"] >= 1.2 and r["oos"]["trades"] >= 12 and r["walk"]["folds_pf_gt_1"] >= 2:
            x = dict(r)
            x["status"] = "PAPER-TRADING"
            paper.append(x)
    if paper:
        for r in paper:
            r["status"] = "PAPER-TRADING"

    best3 = []
    for r in pool:
        if r["status"] in ("HISTORICALLY VALIDATED", "PAPER-TRADING", "PROMISING") and r["oos"]["net"] > 0:
            best3.append(r)
        if len(best3) == 3:
            break

    rejected = []
    for r in originals:
        if r not in best3:
            rejected.append({
                "name": r["name"],
                "status": r["status"],
                "reason": (
                    f"OOS {r['oos']['trades']} trades, PF {r['oos']['profit_factor']}, "
                    f"avg day ₹{r['oos']['avg_day']}, DD {r['all']['max_dd']}, "
                    f"walk median PF {r['walk']['median_test_pf']}. "
                    + ("Drawdown exceeds a ₹10k book. " if not r["executable_at_10k"] else "")
                    + ("Sample far below 200 fills. " if r["all"]["trades"] < 200 else "")
                    + ("Not historically validated." if r["status"] != "HISTORICALLY VALIDATED" else "")
                ),
            })

    grid_counts = {k: len(v) for k, v in grids.items()}
    report = {
        "cycle": "nifty-50-verify-1",
        "ran_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "seconds": round(time.time() - t0, 1),
        "target_avg_day_rs": 250,
        "capital_rs": 10_000,
        "vehicle": "1-lot modelled Nifty ATM option (delta 0.50). Not listed premiums. Never live.",
        "json_audit": json_audit,
        "sample_limits": {
            "1m_sessions": len(days_by_tf["1m"]),
            "5m_sessions": len(days_by_tf["5m"]),
            "15m_sessions": len(days_by_tf["15m"]),
            "30m_sessions": len(days_by_tf["30m"]),
            "note": "Angel windows are 1m 21d, 5m 67d, 15m/30m 137d. 200–300 trades per cell is not feasible here; actual fill counts are reported.",
        },
        "calculation_fixes": [
            "Named ATR 2.0 stops are 2.0×ATR. Cycle 1 silently pulled every stop to 1.5×ATR.",
            "OR / swing / candle stops farther than 4×ATR are skipped, not shrunk.",
            "executable_at_10k is false when all-sample or OOS drawdown ≤ −₹5,000.",
            "avg_day still includes no-trade days. avg_day_traded is also stored.",
        ],
        "grid_cells_tested": grid_counts,
        "grid_cells_total": sum(grid_counts.values()),
        "originals": [ {**slim(r), "math_errors": r["math_errors"], "engine_metrics_match": r["engine_metrics_match"], "sample_note": r["sample_note"], "autopsy": r["autopsy"], "regimes": r["regimes"], "walk": r["walk"], "trade_sample": r["trade_sample"], "oos": r["oos"], "train": r["train"], "val": r["val"], "all": r["all"]} for r in originals],
        "optimized": [ {**slim(r), "vs_original": r.get("vs_original"), "retained": r.get("retained"), "walk": r["walk"], "oos": r["oos"], "all": r["all"]} for r in optimized],
        "new_families": [slim(r) | {"oos": r["oos"], "all": r["all"], "walk": r["walk"], "autopsy": r["autopsy"]} for r in fresh],
        "leaderboard": board,
        "historically_validated": len(validated),
        "promising": len(promising),
        "failed_in_pool": len(failed),
        "paper_trading": [slim(r) for r in paper],
        "best3": [ {**slim(r), "regimes": r.get("regimes"), "autopsy": r.get("autopsy"), "walk": r["walk"]} for r in best3],
        "rejected": rejected,
        "target_met": False,
        "limitations": [
            "Option P&L is modelled from index points, not listed option prints.",
            "Index volume is 0; expand confirmation is range expansion.",
            "Never live-validated. Never a guaranteed live profit.",
        ],
    }
    # Target met only if a validated or paper cell has all-sample avg_day >= 250 AND executable.
    for r in validated + paper:
        if r["all"]["avg_day"] >= 250 and r["executable_at_10k"]:
            report["target_met"] = True
    OUT.write_text(json.dumps(report, indent=2))
    con = sqlite3.connect(DB)
    con.execute(
        """CREATE TABLE IF NOT EXISTS verify_runs (
        cycle TEXT, ran_at TEXT, payload TEXT)"""
    )
    con.execute("INSERT INTO verify_runs VALUES (?,?,?)", (report["cycle"], report["ran_at"], json.dumps({"leaderboard": board, "best3": report["best3"]})))
    con.commit()
    con.close()
    print(json.dumps({
        "seconds": report["seconds"],
        "grids": report["grid_cells_total"],
        "historically_validated": report["historically_validated"],
        "promising": report["promising"],
        "paper_trading": len(report["paper_trading"]),
        "leaderboard": board[:7],
        "target_met": report["target_met"],
    }, indent=2))
    return report


if __name__ == "__main__":
    run()
