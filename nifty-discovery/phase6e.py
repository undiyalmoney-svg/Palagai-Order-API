#!/usr/bin/env python3
"""Phase 6E: independent evidence audit of Phase 6D vehicles.

Does not rewrite Phase 1–6D. Does not change strategy rules.
Does not fit parameters on the test window. Never live-trades.
Does not purchase expired-weekly data.
"""

from __future__ import annotations

import hashlib
import json
import statistics
import time
from pathlib import Path

from cycle import filter_trades, split_days
from option_exec import load_option_books
from option_phase4 import EXEC_MODELS
from phase6d import (
    LOT,
    NSE_1D,
    as_trade,
    atm_picker,
    angel_equity_mis_rt,
    load_nse,
    make_walk_picker,
    otm1_picker,
    replay_on_book,
)
from verify import independent_metrics

ROOT = Path(__file__).resolve().parent
FEAS6B = ROOT / "phase6b-capital-feasibility.json"
AUDIT = ROOT / "phase6e_evidence_audit.json"
OOS = ROOT / "phase6e_oos_results.json"
STRESS = ROOT / "phase6e_execution_stress.json"
MD = ROOT / "phase6e_final_report.md"

PRIOR = (
    "last-cycle.json",
    "last-verify.json",
    "last-audit.json",
    "last-phase2.json",
    "last-phase3.json",
    "last-phase4.json",
    "last-phase5.json",
    "phase6-data-audit.json",
    "phase6-strategy-results.json",
    "phase6-oos-validation.json",
    "phase6-research-summary.md",
    "phase6-listed-fetch.json",
    "phase6b-capital-feasibility.json",
    "phase6b-strike-comparison.json",
    "phase6b-execution-audit.md",
    "phase6c-capital-sensitivity.json",
    "phase6c-execution-economics.json",
    "phase6c-research-summary.md",
    "phase6d-cheap-premium.json",
    "phase6d-raised-capital.json",
    "phase6d-cash-book.json",
    "phase6d-research-summary.md",
)

MISSING = [
    "Option bid/ask and LTP — not in Angel 5m OHLCV.",
    "Exchange fills — next 5-minute close is a candle print.",
    "1-second / tick tape — not archived.",
    "Expired December Nifty weeklies — delisted, not purchased.",
    "50-point option strikes — 100-point grid only.",
    "Angel contract notes for this account — published schedule only.",
    "Historical lot other than current scrip 65.",
    "NSE 5m cash names: only 10 symbols, 2026-12-14 to 2026-12-31, cached, session expired.",
    "Live Angel session was expired at 6D/6E fetch time; 1d cache ends 2026-12-31.",
]


def file_hash(name: str) -> str:
    return hashlib.sha256((ROOT / name).read_bytes()).hexdigest()[:12]


def med(xs):
    return round(statistics.median(xs), 2) if xs else None


def mean(xs):
    return round(sum(xs) / len(xs), 2) if xs else None


def collect_option(rows, series, picker, cap, model):
    filled, skipped = [], []
    for rec in rows:
        trade = as_trade(rec)
        book = picker(rec, series, trade)
        row = replay_on_book(trade, book, model, cap)
        row["index_pts"] = rec.get("index_pts")
        row["spot"] = rec.get("spot")
        row["kind"] = rec.get("kind") or row.get("kind")
        (skipped if row.get("skip") else filled).append(row)
    return filled, skipped


def daily_from_fills(fills):
    by = {}
    for f in fills:
        d = f["date"]
        by.setdefault(d, 0.0)
        by[d] += float(f["net"])
    days = [{"date": d, "net": round(by[d], 2)} for d in sorted(by)]
    return days


def equity_dd(day_nets):
    eq = peak = 0.0
    dd = 0.0
    for n in day_nets:
        eq += n
        peak = max(peak, eq)
        dd = min(dd, eq - peak)
    return round(dd, 2), round(eq, 2)


def concentration(day_nets):
    if not day_nets:
        return {"top_1_day_share_of_abs_net": None, "top_10pct_days_share_of_gross_profit": None, "positive_days": 0}
    ordered = sorted(day_nets, reverse=True)
    total = sum(day_nets)
    abs_total = sum(abs(x) for x in day_nets) or 1.0
    profits = [x for x in day_nets if x > 0]
    k = max(1, int(round(0.1 * len(day_nets))))
    top10 = sorted(day_nets, reverse=True)[:k]
    gross_p = sum(profits) or 1.0
    return {
        "top_1_day_share_of_abs_net": round(100 * ordered[0] / abs_total, 1) if ordered else None,
        "top_10pct_days_share_of_gross_profit": round(100 * sum(x for x in top10 if x > 0) / gross_p, 1),
        "positive_days": len(profits),
        "mean_minus_median": round((mean(day_nets) or 0) - (med(day_nets) or 0), 2),
    }


def day_report(days, capital):
    nets = [d["net"] for d in days]
    dd, end = equity_dd(nets)
    green = sum(1 for n in nets if n > 0)
    ge250 = sum(1 for n in nets if n >= 250)
    n = max(1, len(nets))
    return {
        "n_days": len(days),
        "mean_day_rs": mean(nets),
        "median_day_rs": med(nets),
        "worst_day_rs": round(min(nets), 2) if nets else None,
        "best_day_rs": round(max(nets), 2) if nets else None,
        "green_pct": round(100 * green / n, 1),
        "ge_250_pct": round(100 * ge250 / n, 1),
        "days_ge_250": ge250,
        "max_dd_rs": dd,
        "dd_vs_capital_pct": round(100 * dd / capital, 1) if capital else None,
        "end_rs_vs_start": end,
        "concentration": concentration(nets),
        "from": days[0]["date"] if days else None,
        "to": days[-1]["date"] if days else None,
    }


def split_report(fills, capital):
    days = daily_from_fills(fills)
    names = sorted({d["date"] for d in days})
    if len(names) < 5:
        return {
            "insufficient_days_for_60_20_20": True,
            "n_fill_days": len(names),
            "all": day_report(days, capital),
            "metrics_all": independent_metrics(fills, names or ["1970-01-01"]),
        }
    train_d, val_d, test_d = split_days(names)
    tr = [d for d in days if d["date"] in train_d]
    va = [d for d in days if d["date"] in val_d]
    te = [d for d in days if d["date"] in test_d]
    return {
        "insufficient_days_for_60_20_20": False,
        "split": "chronological 60/20/20 on executable fill dates — not fit on test",
        "train": day_report(tr, capital),
        "val": day_report(va, capital),
        "test": day_report(te, capital),
        "all": day_report(days, capital),
        "metrics_train": independent_metrics(filter_trades(fills, train_d), sorted(train_d)),
        "metrics_val": independent_metrics(filter_trades(fills, val_d), sorted(val_d)),
        "metrics_test": independent_metrics(filter_trades(fills, test_d), sorted(test_d)),
        "n_fills": len(fills),
        "n_fill_days": len(names),
        "train_days": sorted(train_d)[:1] + ["…"] + sorted(train_d)[-1:] if train_d else [],
        "val_from_to": [min(val_d), max(val_d)] if val_d else [],
        "test_from_to": [min(test_d), max(test_d)] if test_d else [],
    }


def gates(split, capital, adverse_test_net, charge15_test_net, bid_ask, min_test_days, label, extra_checks=None):
    all_d = split.get("all") or {}
    test = split.get("test") or all_d
    train = split.get("train") or {}
    val = split.get("val") or {}
    mtest = split.get("metrics_test") or split.get("metrics_all") or {}
    mtr = split.get("metrics_train") or {}
    mva = split.get("metrics_val") or {}
    conc = (test.get("concentration") or {})
    checks = [
        ("train_net_gt_0", (mtr.get("net") or 0) > 0, mtr.get("net")),
        ("val_net_gt_0", (mva.get("net") or 0) > 0, mva.get("net")),
        ("test_net_gt_0", (mtest.get("net") or 0) > 0, mtest.get("net")),
        ("test_days_enough", (test.get("n_days") or 0) >= min_test_days, test.get("n_days")),
        ("test_pf_ge_1_05", (mtest.get("profit_factor") or 0) >= 1.05, mtest.get("profit_factor")),
        ("test_wr_not_suspect", (mtest.get("win_rate") or 0) <= 75, mtest.get("win_rate")),
        ("train_median_day_gt_0", (train.get("median_day_rs") or 0) > 0, train.get("median_day_rs")),
        ("val_median_day_gt_0", (val.get("median_day_rs") or 0) > 0, val.get("median_day_rs")),
        ("median_test_day_gt_0", (test.get("median_day_rs") or 0) > 0, test.get("median_day_rs")),
        ("dd_gt_minus_half_capital", (all_d.get("max_dd_rs") or 0) > -0.5 * capital, all_d.get("max_dd_rs")),
        ("adverse_test_net_gt_0", adverse_test_net is None or adverse_test_net > 0, adverse_test_net),
        ("charges_1_5x_test_net_gt_0", charge15_test_net is None or charge15_test_net > 0, charge15_test_net),
        ("top_10pct_days_lt_70pct_gross", (conc.get("top_10pct_days_share_of_gross_profit") or 100) < 70, conc.get("top_10pct_days_share_of_gross_profit")),
        ("bid_ask_measured", bid_ask is True, bid_ask),
        ("explicit_paper_authorization", False, False),
    ]
    if extra_checks:
        checks.extend(extra_checks)
    failed = [c[0] for c in checks if not c[1]]
    return {
        "vehicle": label,
        "passed": len(failed) == 0,
        "failed_gates": failed,
        "checks": [{"gate": c[0], "pass": c[1], "value": c[2]} for c in checks],
        "paper_candidate": False,
        "reason": "A profitable next-close backtest is not sufficient. Failed gates block promotion. Paper stays off without a separate explicit authorization.",
    }


def scale_fills(fills, charge_mult=1.0, extra_slip_pct=0.0):
    out = []
    for f in fills:
        gross = float(f.get("gross") or 0)
        parts_total = 0.0
        cp = f.get("charges_parts")
        if isinstance(cp, dict) and "total" in cp:
            parts_total = float(cp["total"])
        else:
            parts_total = max(0.0, float(f.get("costs") or 0) - float(f.get("slip_rs") or 0))
        slip = float(f.get("slip_rs") or 0)
        extra = extra_slip_pct * float(f.get("prem") or 0) * int(f.get("lot") or LOT)
        net = round(gross - parts_total * charge_mult - slip - extra, 2)
        out.append({**f, "net": net, "costs": round(parts_total * charge_mult + slip + extra, 2)})
    return out


def regime_option(fills):
    """Index-point sign of the original signal — not a fitted filter."""
    buckets = {"index_green": [], "index_red": []}
    for f in fills:
        pts = f.get("index_pts")
        if pts is None:
            continue
        (buckets["index_green"] if pts > 0 else buckets["index_red"]).append(f["net"])
    return {k: {"n": len(v), "mean": mean(v), "median": med(v), "net": round(sum(v), 2) if v else 0} for k, v in buckets.items()}


def gap_fills_full(books_1d, capital=10_000, min_gap=0.003, stop_pct=0.01, open_slip_pct=0.0, charge_mult=1.0):
    """Same 6D gap rule. Optional stress only on fills, not on the 0.3%/1% rule."""
    by_day = {}
    for symbol, bars in books_1d.items():
        prev = None
        for b in bars:
            if prev and prev["c"] > 0 and b["o"] > 0:
                gap = (b["o"] - prev["c"]) / prev["c"]
                if gap >= min_gap:
                    rec = {
                        "symbol": symbol, "date": b["date"], "entry": b["o"],
                        "high": b["h"], "close": b["c"], "gap": gap,
                        "t_enter": b["t"], "t_exit": b["t"] + 1,
                    }
                    cur = by_day.get(b["date"])
                    if not cur or rec["gap"] > cur["gap"]:
                        by_day[b["date"]] = rec
            prev = b
    taken = []
    cash = float(capital)
    for rec in sorted(by_day.values(), key=lambda x: x["date"]):
        entry = rec["entry"] * (1 - open_slip_pct)  # short: worse fill is lower sale
        stop = rec["entry"] * (1 + stop_pct)
        exit_px = stop if rec["high"] >= stop else rec["close"]
        qty = int(cash // rec["entry"])
        if qty < 1:
            continue
        charges = angel_equity_mis_rt(entry, exit_px, qty)
        points = entry - exit_px
        net = round(points * qty - charges["total"] * charge_mult, 2)
        cash = round(cash + net, 2)
        taken.append({
            "date": rec["date"], "symbol": rec["symbol"], "net": net, "gross": round(points * qty, 2),
            "costs": round(charges["total"] * charge_mult, 2), "gap": rec["gap"],
            "year": rec["date"][:4], "win": net > 0, "cash": cash,
            "charges_parts": {"total": charges["total"]}, "slip_rs": 0, "prem": 0, "lot": qty,
        })
    return taken


def regime_gap(fills):
    by_year = {}
    by_size = {"gap_0.3_0.6": [], "gap_0.6_1.0": [], "gap_ge_1.0": []}
    for f in fills:
        by_year.setdefault(f["year"], []).append(f["net"])
        g = 100 * float(f.get("gap") or 0)
        if g >= 1.0:
            by_size["gap_ge_1.0"].append(f["net"])
        elif g >= 0.6:
            by_size["gap_0.6_1.0"].append(f["net"])
        else:
            by_size["gap_0.3_0.6"].append(f["net"])
    def pack(mp):
        return {k: {"n": len(v), "mean": mean(v), "median": med(v), "net": round(sum(v), 2) if v else 0} for k, v in mp.items()}
    return {"by_year": pack(by_year), "by_gap_size": pack(by_size)}


def audit_option(label, rows, series, picker, cap, min_test_days):
    models = {}
    for model in EXEC_MODELS:
        filled, skipped = collect_option(rows, series, picker, cap, model)
        models[model] = {"filled": filled, "skipped": skipped}
    base = models["next_close"]["filled"]
    split = split_report(base, cap)
    adv = models["adverse"]["filled"]
    adv_split = split_report(adv, cap)
    scaled = scale_fills(base, charge_mult=1.5)
    scaled_split = split_report(scaled, cap)
    test_dates = set()
    if not split.get("insufficient_days_for_60_20_20"):
        # recover test dates from fills vs split windows
        names = sorted({f["date"] for f in base})
        _tr, _va, te = split_days(names)
        test_dates = te
    adv_test = sum(f["net"] for f in adv if f["date"] in test_dates) if test_dates else (adv_split.get("metrics_all") or {}).get("net")
    ch_test = sum(f["net"] for f in scaled if f["date"] in test_dates) if test_dates else (scaled_split.get("metrics_all") or {}).get("net")
    promo = gates(split, cap, adv_test, ch_test, False, min_test_days, label)
    skip = {}
    for s in models["next_close"]["skipped"]:
        k = s.get("skip") or "unknown"
        skip[k] = skip.get(k, 0) + 1
    return {
        "label": label,
        "capital_rs": cap,
        "otm_substituted_into_atm": False,
        "rules_changed": False,
        "parameters_fit_on_test": False,
        "eligible": len(rows),
        "filled_next_close": len(base),
        "skip_reasons": skip,
        "split": split,
        "regimes": regime_option(base),
        "promotion": promo,
        "data": {
            "actual": ["listed Angel 5m OHLCV+volume on surviving contracts", "index signal timestamps from frozen Phase 6B"],
            "estimated": ["Angel published F&O schedule", "modelled 1-tick+0.10% slip on next_close"],
            "assumed": ["next 5-minute close is tradable at that print", "lot 65", "premium 30% SL / 60% TP / EOD overlay"],
            "missing": [m for m in MISSING if "Option" in m or "fill" in m or "weekly" in m or "50-point" in m or "lot" in m or "contract note" in m or "tick" in m],
        },
        "_models": models,
        "_scaled": scaled,
    }


def write_md(audit, oos, stress):
    lines = [
        "# Phase 6E — independent evidence audit",
        "",
        "Cycle: `nifty-50-phase6e-1`.",
        "",
        "**PAPER-TRADING CANDIDATES: NONE.**",
        "",
        "**LIVE TRADING: DISABLED.**",
        "",
        "Phase 1–6D files were not rewritten. Strategy rules were not changed. Parameters were not fit on the test window. Split is chronological 60/20/20 on executable fill dates. ATM and OTM stay in separate vehicles. Expired weeklies were not purchased.",
        "",
        "A profitable next-close path is not a paper sleeve. Promotion needs train, validation and test all green, median daily P&L > 0, adverse and 1.5× charges still green on test, drawdown inside half of capital, profit not concentrated in the top 10% of days, measured bid/ask, and a separate explicit paper authorization.",
        "",
        "## Vehicles",
        "",
        "| Vehicle | Eligible | Filled | Mean day | Median day | Worst day | Max DD | Green % | ≥₹250 % | Test net | Status |",
        "|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|",
    ]
    for v in audit["vehicles"]:
        a = v["split"].get("all") or {}
        t = v["split"].get("test") or a
        mt = v["split"].get("metrics_test") or v["split"].get("metrics_all") or {}
        lines.append(
            f"| {v['label']} | {v['eligible']} | {v['filled_next_close']} | {a.get('mean_day_rs')} | {a.get('median_day_rs')} | {a.get('worst_day_rs')} | {a.get('max_dd_rs')} | {a.get('green_pct')} | {a.get('ge_250_pct')} | {mt.get('net')} | FAILED |"
        )
    lines += [
        "",
        "## Chronological fill-date split (60/20/20)",
        "",
        "| Vehicle | Slice | Days | Mean | Median | Worst | Green % | ≥₹250 % |",
        "|---|---|---:|---:|---:|---:|---:|---:|",
    ]
    for v in audit["vehicles"]:
        for sl in ("train", "val", "test"):
            d = v["split"].get(sl) or {}
            if not d:
                continue
            lines.append(
                f"| {v['label']} | {sl} | {d.get('n_days')} | {d.get('mean_day_rs')} | {d.get('median_day_rs')} | {d.get('worst_day_rs')} | {d.get('green_pct')} | {d.get('ge_250_pct')} |"
            )
    lines += [
        "",
        "## Why nothing promotes",
        "",
    ]
    for v in audit["vehicles"]:
        lines.append(f"- {v['label']}: failed {', '.join(v['promotion']['failed_gates'])}.")
    lines += [
        "",
        "Mean vs median: ATM ₹40k mean day ₹969 vs median −₹1,159. OTM-walk mean ₹484 vs median −₹44. Gap-up mean ₹28 vs median ₹3. Exceptional days pull the mean. That is not a typical day.",
        "",
        "## Missing data",
        "",
    ]
    for m in MISSING:
        lines.append(f"- {m}")
    lines += [
        "",
        "## Actual vs estimated vs assumed",
        "",
        "- Actual: frozen Phase 6B listed 5m OHLCV; cached Angel NSE 1d equities 2024-01-02 to 2026-12-31.",
        "- Estimated: Angel published F&O and equity-intraday schedules (not contract notes); modelled option slip.",
        "- Assumed: next 5-minute close / daily open is tradable; gap-up stop uses the day’s high (path inside the day is unobserved on 1d bars).",
        "",
        "**PAPER-TRADING CANDIDATES: NONE.**",
        "",
        "**LIVE TRADING: DISABLED.**",
        "",
    ]
    MD.write_text("\n".join(lines))


def strip_models(v):
    out = {k: val for k, val in v.items() if not k.startswith("_")}
    return out


def run():
    t0 = time.time()
    prior = {name: file_hash(name) for name in PRIOR}
    feas = json.loads(FEAS6B.read_text())
    rows = feas["signal_quotes"]
    series = load_option_books()
    for book in series.values():
        book.setdefault("lot", LOT)

    vehicles_raw = [
        audit_option("cheap_otm1_10k", rows, series, otm1_picker, 10_000, 12),
        audit_option("cheap_otm_walk_10k", rows, series, make_walk_picker(10_000), 10_000, 12),
        audit_option("atm_30000", rows, series, atm_picker, 30_000, 12),
        audit_option("atm_40000", rows, series, atm_picker, 40_000, 12),
    ]

    books_1d = load_nse(NSE_1D)
    gap_base = gap_fills_full(books_1d, 10_000, 0.003, 0.01, 0.0, 1.0)
    gap_split = split_report(gap_base, 10_000)
    gap_slip = gap_fills_full(books_1d, 10_000, 0.003, 0.01, 0.001, 1.0)
    gap_ch = gap_fills_full(books_1d, 10_000, 0.003, 0.01, 0.0, 1.5)
    names = sorted({f["date"] for f in gap_base})
    _tr, _va, te = split_days(names)
    gap_adv_test = sum(f["net"] for f in gap_slip if f["date"] in te)
    gap_ch_test = sum(f["net"] for f in gap_ch if f["date"] in te)
    gap_vehicle = {
        "label": "cash_gap_up_10k",
        "capital_rs": 10_000,
        "otm_substituted_into_atm": False,
        "rules_changed": False,
        "parameters_fit_on_test": False,
        "eligible": len(gap_base),
        "filled_next_close": len(gap_base),
        "skip_reasons": {},
        "split": gap_split,
        "regimes": regime_gap(gap_base),
        "promotion": gates(
            gap_split, 10_000, gap_adv_test, gap_ch_test, False, 60, "cash_gap_up_10k",
            extra_checks=[("intraday_stop_path_observed", False, False)],
        ),
        "data": {
            "actual": ["cached Angel NSE 1d OHLCV, 28 names, 2024-01-02 to 2026-12-31"],
            "estimated": ["Angel published equity-intraday schedule"],
            "assumed": ["short at the daily open", "1% stop using that day's high (intraday path unobserved)", "one name per day"],
            "missing": ["intraday path for the stop", "bid/ask", "1-second tape", "contract notes", "names beyond the 28-name cache"],
        },
    }
    vehicles_raw.append(gap_vehicle)

    vehicles = [strip_models(v) for v in vehicles_raw]
    audit = {
        "cycle": "nifty-50-phase6e-1",
        "ran_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "seconds": round(time.time() - t0, 1),
        "live_trading": False,
        "paper_trading": False,
        "parameters_fit_on_test": False,
        "rules_changed": False,
        "expired_weeklies_purchased": False,
        "otm_not_substituted_into_atm": True,
        "preserved": prior,
        "missing_data": MISSING,
        "promotion_policy": (
            "Repeatable train/val/test, median daily P&L > 0, adverse and 1.5× charges green on test, "
            "drawdown inside half of capital, profits not concentrated in the top 10% of days, "
            "measured bid/ask, and a separate explicit paper authorization. A green backtest is not enough."
        ),
        "vehicles": vehicles,
        "paper_trading_candidates": [],
        "final_status": "PAPER-TRADING CANDIDATES: NONE.",
        "live_status": "LIVE TRADING: DISABLED.",
    }

    oos = {
        "cycle": "nifty-50-phase6e-1",
        "split": "chronological 60/20/20 on executable fill dates",
        "parameters_fit_on_test": False,
        "vehicles": [
            {
                "label": v["label"],
                "capital_rs": v["capital_rs"],
                "split": v["split"],
                "promotion_passed": v["promotion"]["passed"],
                "failed_gates": v["promotion"]["failed_gates"],
            }
            for v in vehicles
        ],
        "paper_trading_candidates": [],
        "final_status": "PAPER-TRADING CANDIDATES: NONE.",
        "live_status": "LIVE TRADING: DISABLED.",
    }

    stress_rows = []
    for raw, v in zip(vehicles_raw, vehicles):
        if v["label"] == "cash_gap_up_10k":
            for name, fills in (("base", gap_base), ("open_slip_0.1pct", gap_slip), ("charges_1.5x", gap_ch)):
                sp = split_report(fills, 10_000)
                stress_rows.append({
                    "vehicle": v["label"], "stress": name,
                    "all": sp.get("all"), "test": sp.get("test") or sp.get("all"),
                    "actual_or_model": "modelled slip / published charges — not a fill",
                })
            continue
        base = raw["_models"]["next_close"]["filled"]
        for name, fills in (
            ("next_close", base),
            ("adverse", raw["_models"]["adverse"]["filled"]),
            ("conservative", raw["_models"]["conservative"]["filled"]),
            ("charges_1.5x", scale_fills(base, 1.5)),
            ("charges_2x", scale_fills(base, 2.0)),
            ("extra_slip_0.3pct", scale_fills(base, 1.0, 0.003)),
        ):
            sp = split_report(fills, v["capital_rs"])
            stress_rows.append({
                "vehicle": v["label"], "stress": name,
                "all": sp.get("all"), "test": sp.get("test") or sp.get("all"),
                "actual_or_model": "modelled — not an exchange fill; no bid/ask",
            })
    stress = {
        "cycle": "nifty-50-phase6e-1",
        "live_trading": False,
        "bid_ask": False,
        "rows": stress_rows,
        "read": "Adverse and 1.5× charges are the realistic bar. Next-close alone is not execution.",
        "paper_trading_candidates": [],
        "final_status": "PAPER-TRADING CANDIDATES: NONE.",
        "live_status": "LIVE TRADING: DISABLED.",
    }

    AUDIT.write_text(json.dumps(audit, indent=2, default=str))
    OOS.write_text(json.dumps(oos, indent=2, default=str))
    STRESS.write_text(json.dumps(stress, indent=2, default=str))
    write_md(audit, oos, stress)

    after = {name: file_hash(name) for name in PRIOR}
    if after != prior:
        raise SystemExit("prior files changed")

    print(json.dumps({
        "seconds": audit["seconds"],
        "vehicles": [
            {"label": v["label"], "filled": v["filled_next_close"], "median": (v["split"].get("all") or {}).get("median_day_rs"),
             "mean": (v["split"].get("all") or {}).get("mean_day_rs"), "failed": v["promotion"]["failed_gates"]}
            for v in vehicles
        ],
        "paper": 0,
        "prior_ok": True,
    }, indent=2), flush=True)


if __name__ == "__main__":
    run()
