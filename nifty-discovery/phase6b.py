#!/usr/bin/env python3
"""Phase 6B: one-lot capital feasibility vs tape coverage on listed CE/PE books.

Does not rewrite Phase 1–6 outputs. Does not change strategy rules.
Never live-trades. Never fabricates bid/ask or missing contracts.
"""

from __future__ import annotations

import hashlib
import json
import statistics
import time
from datetime import date
from pathlib import Path

from costs import NIFTY_LOT, option_slippage_rs, options_round_trip_parts
from cycle import load_books
from engine import CAPITAL
from option_exec import attach_volume, load_option_books
from option_phase4 import ATM_MAX_DIST, expiry_date, next_bar, pick_listed
from phase4 import STRATS, _run
from phase6 import FUT_KEY, NEW_FAMILIES, attach_htf_ctx

ROOT = Path(__file__).resolve().parent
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
)
FEAS = ROOT / "phase6b-capital-feasibility.json"
CMP = ROOT / "phase6b-strike-comparison.json"
MD = ROOT / "phase6b-execution-audit.md"

# Collected Angel books are a 100-point strike grid. 50-point prints were not fetched.
STEP = 100
SPECS = list(STRATS) + [h for h in NEW_FAMILIES if h["entry"] == "mtf_hold_break"]


def file_hash(name: str) -> str:
    return hashlib.sha256((ROOT / name).read_bytes()).hexdigest()[:12]


def pick_exact(series, kind, strike, signal_iso, signal_date):
    """Exact strike, nearest unexpired listed expiry that already had a bar. No lookahead."""
    sig_d = date.fromisoformat(signal_date)
    eligible = []
    for book in series.values():
        if book.get("kind") != kind or book.get("strike") != strike or not book["bars"]:
            continue
        if book["bars"][0]["iso"] > signal_iso:
            continue
        exp = expiry_date(book.get("expiry"))
        if exp is None or exp < sig_d:
            continue
        eligible.append((exp, book["name"], book))
    if not eligible:
        return None
    eligible.sort()
    return eligible[0][-1]


def quote_entry(book, trade):
    """Tape quote at next 5m bar. Not an exchange fill. No bid/ask."""
    if book is None:
        return {"tape": False, "reason": "no_listed_contract"}
    bar = next_bar(book, trade["iso"], trade["date"])
    if not bar:
        return {
            "tape": False,
            "reason": "no_next_bar",
            "contract": book["name"],
            "strike": book["strike"],
            "expiry": book.get("expiry"),
            "lot": int(book.get("lot") or NIFTY_LOT),
        }
    if bar["v"] <= 0:
        return {
            "tape": False,
            "reason": "next_bar_volume_0",
            "contract": book["name"],
            "strike": book["strike"],
            "expiry": book.get("expiry"),
            "lot": int(book.get("lot") or NIFTY_LOT),
            "entry_iso": bar["iso"],
        }
    prem = float(bar["c"])
    lot = int(book.get("lot") or NIFTY_LOT)
    capital = prem * lot
    # Estimated RT if sold at the same premium — a cost floor, not a P&L.
    parts = options_round_trip_parts(prem, prem, lot)
    slip = option_slippage_rs(prem, lot)
    return {
        "tape": True,
        "reason": None,
        "contract": book["name"],
        "strike": book["strike"],
        "expiry": book.get("expiry"),
        "lot": lot,
        "entry_iso": bar["iso"],
        "signal_iso": trade["iso"],
        "prem": round(prem, 2),
        "capital_needed": round(capital, 2),
        "affordable_10k": capital <= CAPITAL,
        "shortfall": round(max(0.0, capital - CAPITAL), 2),
        "est_rt_charges_flat": round(parts["total"], 2),
        "est_slip_model": round(slip, 2),
        "est_total_friction_flat": round(parts["total"] + slip, 2),
        "charges_parts": {k: round(v, 4) if isinstance(v, float) else v for k, v in parts.items()},
        "charges_label": "ESTIMATED Zerodha NSE F&O, not a verified Angel card",
        "bid_ask": False,
        "execution_is_exchange_fill": False,
        "volume": bar["v"],
    }


def nearby_strikes(kind: str, atm_strike: int):
    if kind == "CE":
        return {"atm": atm_strike, "otm1": atm_strike + STEP, "itm1": atm_strike - STEP}
    return {"atm": atm_strike, "otm1": atm_strike - STEP, "itm1": atm_strike + STEP}


def map_signal(trade, series):
    kind = "CE" if trade["side"] == "buy" else "PE"
    spot = trade["entry"]
    atm_book = pick_listed(series, kind, spot, trade["iso"], trade["date"])
    if atm_book:
        atm_k = int(atm_book["strike"])
        atm_source = "listed_nearest_within_100"
    else:
        atm_k = int(round(spot / STEP) * STEP)
        atm_source = "theoretical_round_100_unlisted"
    rungs = nearby_strikes(kind, atm_k)
    quotes = {}
    for label, strike in rungs.items():
        book = pick_exact(series, kind, strike, trade["iso"], trade["date"])
        quotes[label] = quote_entry(book, trade)
        quotes[label]["wanted_strike"] = strike
        quotes[label]["moneyness"] = label
    return {
        "date": trade["date"],
        "side": trade["side"],
        "kind": kind,
        "spot": spot,
        "signal_iso": trade["iso"],
        "index_exit": trade.get("exit"),
        "index_pts": trade.get("net"),
        "atm_strike": atm_k,
        "atm_source": atm_source,
        "quotes": quotes,
    }


def tally(quotes_list, key):
    rows = [q["quotes"][key] for q in quotes_list]
    tape = [r for r in rows if r.get("tape")]
    aff = [r for r in tape if r.get("affordable_10k")]
    prems = [r["prem"] for r in tape]
    caps = [r["capital_needed"] for r in tape]
    fric = [r["est_total_friction_flat"] for r in tape]
    reasons = {}
    for r in rows:
        k = "tape_ok" if r.get("tape") else (r.get("reason") or "unknown")
        if r.get("tape") and not r.get("affordable_10k"):
            k = "tape_but_over_10k"
        reasons[k] = reasons.get(k, 0) + 1
    def med(xs):
        return round(statistics.median(xs), 2) if xs else None
    return {
        "signals": len(rows),
        "tape_ok": len(tape),
        "tape_pct": round(100 * len(tape) / max(1, len(rows)), 1),
        "affordable_10k": len(aff),
        "affordable_pct_of_signals": round(100 * len(aff) / max(1, len(rows)), 1),
        "affordable_pct_of_tape": round(100 * len(aff) / max(1, len(tape)), 1),
        "over_10k_with_tape": reasons.get("tape_but_over_10k", 0),
        "median_prem": med(prems),
        "median_capital": med(caps),
        "median_est_friction_flat": med(fric),
        "reasons": reasons,
    }


def write_md(feas, cmp):
    lines = [
        "# Nifty 50 Phase 6B — capital feasibility and execution audit",
        "",
        "Cycle: `nifty-50-phase6b-1`.",
        "",
        "**PAPER-TRADING CANDIDATES: NONE.**",
        "",
        "**LIVE TRADING: DISABLED.**",
        "",
        "Phase 1–6 files were not rewritten. Strategy rules were not changed.",
        "",
        "Books: Angel listed 100-point CE/PE grid 24800–26200 for 05/12/19/25 JAN 2027, plus earlier 25100–25300 prints. Entry is the next 5-minute close after the index signal. Not an exchange fill. No bid/ask.",
        "",
        "One-step = 100 index points (the collected grid). 50-point strikes were not fetched and were not invented.",
        "",
        "Lot = 65 from the current scrip master. Capital cap = ₹10,000, one lot, no fractional lots, no leverage, no compounding.",
        "",
        "Charges are **ESTIMATED** (Zerodha NSE F&O card: ₹40 RT brokerage, STT 0.15% sell premium, exchange 0.03553%, GST 18% on brokerage+txn+SEBI, SEBI ₹10/crore, stamp 0.003% buy, modelled 1-tick+0.10% slip). Not a verified Angel fee card. Flat-exit friction is a cost floor, not a trade P&L.",
        "",
        "Track B synthetic rupees are not used here.",
        "",
        "## Tape vs capital (Phase 4 seven + parked MTF hold-break, pooled)",
        "",
    ]
    pool = feas["pooled"]
    lines += [
        f"- Index signals: {pool['signals']}.",
        f"- ATM tape present: {pool['atm']['tape_ok']} ({pool['atm']['tape_pct']}%).",
        f"- ATM one-lot ≤ ₹10,000: {pool['atm']['affordable_10k']} ({pool['atm']['affordable_pct_of_signals']}% of signals, {pool['atm']['affordable_pct_of_tape']}% of tape).",
        f"- ATM tape but over ₹10,000: {pool['atm']['over_10k_with_tape']}.",
        f"- ATM median premium / capital / est. flat friction: {pool['atm']['median_prem']} / {pool['atm']['median_capital']} / {pool['atm']['median_est_friction_flat']}.",
        f"- 1-step OTM affordable: {pool['otm1']['affordable_10k']} of {pool['otm1']['tape_ok']} tape ({pool['otm1']['median_prem']} median prem).",
        f"- 1-step ITM affordable: {pool['itm1']['affordable_10k']} of {pool['itm1']['tape_ok']} tape ({pool['itm1']['median_prem']} median prem).",
        "",
        "Tape coverage and affordability are separate. A print can exist and still be untradeable at ₹10,000.",
        "",
        "## By strategy",
        "",
        "| Spec | Signals | ATM tape | ATM ≤10k | OTM tape | OTM ≤10k | ITM tape | ITM ≤10k |",
        "|---|---:|---:|---:|---:|---:|---:|---:|",
    ]
    for row in cmp["by_strategy"]:
        a, o, i = row["atm"], row["otm1"], row["itm1"]
        lines.append(
            f"| {row['name']} | {row['signals']} | {a['tape_ok']} | {a['affordable_10k']} | {o['tape_ok']} | {o['affordable_10k']} | {i['tape_ok']} | {i['affordable_10k']} |"
        )
    lines += [
        "",
        "## Execution notes",
        "",
        "- Same-bar stop/target order is not claimed; this audit quotes entry capital only.",
        "- Bid/ask is unavailable, so adverse spread is not measured.",
        "- December weeklies remain delisted.",
        "- ITM 1-lot is usually more expensive than ATM; OTM is cheaper but is a different contract, not the original ATM rule.",
        "- Even where OTM fits ₹10,000, that is not a validated edge and is not a paper-trading candidate.",
        "",
        "**PAPER-TRADING CANDIDATES: NONE.**",
        "",
        "**LIVE TRADING: DISABLED.**",
        "",
    ]
    MD.write_text("\n".join(lines))


def run():
    t0 = time.time()
    prior = {}
    for name in PRIOR:
        p = ROOT / name
        if not p.exists():
            raise SystemExit(f"missing preserved file {name}")
        prior[name] = file_hash(name)

    books = load_books(Path("/tmp/nifty-ohlcv.json"))
    series = load_option_books()
    for book in series.values():
        book.setdefault("lot", 65)
    fut = series.get(FUT_KEY)
    if fut:
        attach_volume(books["5m"], fut["bars"], "fut_vol", "fut_vol_med")
    attach_htf_ctx(books["5m"], books["15m"])

    by_strat = []
    all_maps = []
    for h in SPECS:
        hs = dict(h)
        hs["pnl_mode"] = "points"
        hs["max_day_loss"] = -1e9
        trades = _run(books[h["tf"]], hs)
        mapped = [map_signal(t, series) for t in trades]
        all_maps.extend(mapped)
        rec = {
            "name": h["name"],
            "entry": h["entry"],
            "tf": h["tf"],
            "rules_changed": False,
            "signals": len(mapped),
            "atm": tally(mapped, "atm"),
            "otm1": tally(mapped, "otm1"),
            "itm1": tally(mapped, "itm1"),
            "examples_over_10k": [
                {
                    "date": m["date"],
                    "side": m["side"],
                    "spot": m["spot"],
                    "contract": m["quotes"]["atm"].get("contract"),
                    "prem": m["quotes"]["atm"].get("prem"),
                    "capital": m["quotes"]["atm"].get("capital_needed"),
                }
                for m in mapped
                if m["quotes"]["atm"].get("tape") and not m["quotes"]["atm"].get("affordable_10k")
            ][:8],
            "examples_affordable_atm": [
                {
                    "date": m["date"],
                    "side": m["side"],
                    "spot": m["spot"],
                    "contract": m["quotes"]["atm"].get("contract"),
                    "prem": m["quotes"]["atm"].get("prem"),
                    "capital": m["quotes"]["atm"].get("capital_needed"),
                    "est_friction": m["quotes"]["atm"].get("est_total_friction_flat"),
                }
                for m in mapped
                if m["quotes"]["atm"].get("affordable_10k")
            ][:8],
        }
        by_strat.append(rec)
        print(
            f"  {h['entry']}: n={len(mapped)} atm_tape={rec['atm']['tape_ok']} "
            f"atm_10k={rec['atm']['affordable_10k']} otm_10k={rec['otm1']['affordable_10k']} "
            f"itm_10k={rec['itm1']['affordable_10k']}",
            flush=True,
        )

    pooled = {
        "signals": len(all_maps),
        "atm": tally(all_maps, "atm"),
        "otm1": tally(all_maps, "otm1"),
        "itm1": tally(all_maps, "itm1"),
    }

    feas = {
        "cycle": "nifty-50-phase6b-1",
        "ran_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "seconds": round(time.time() - t0, 1),
        "live_trading": False,
        "paper_trading": False,
        "preserved": prior,
        "capital_rs": CAPITAL,
        "lot": 65,
        "step_pts": STEP,
        "atm_max_dist": ATM_MAX_DIST,
        "bid_ask": False,
        "synthetic_not_used": True,
        "charges": "ESTIMATED",
        "pooled": pooled,
        "by_strategy": by_strat,
        "paper_trading_candidates": [],
        "final_status": "PAPER-TRADING CANDIDATES: NONE.",
        "live_status": "LIVE TRADING: DISABLED.",
    }
    # signals dump kept separate from summary to stay readable
    feas["signal_quotes"] = all_maps
    FEAS.write_text(json.dumps(feas, indent=2, default=str))

    cmp = {
        "cycle": "nifty-50-phase6b-1",
        "live_trading": False,
        "one_step_definition": "100 index points on the collected listed grid. CE OTM = ATM+100, CE ITM = ATM-100; PE reversed.",
        "not_invented_50pt": True,
        "pooled": pooled,
        "by_strategy": [
            {
                "name": r["name"],
                "entry": r["entry"],
                "signals": r["signals"],
                "atm": r["atm"],
                "otm1": r["otm1"],
                "itm1": r["itm1"],
            }
            for r in by_strat
        ],
        "read": {
            "otm_cheaper_than_atm": pooled["otm1"]["median_capital"] is not None
            and pooled["atm"]["median_capital"] is not None
            and pooled["otm1"]["median_capital"] < pooled["atm"]["median_capital"],
            "itm_more_expensive_than_atm": pooled["itm1"]["median_capital"] is not None
            and pooled["atm"]["median_capital"] is not None
            and pooled["itm1"]["median_capital"] > pooled["atm"]["median_capital"],
            "otm_is_not_the_original_rule": True,
        },
        "final_status": "PAPER-TRADING CANDIDATES: NONE.",
        "live_status": "LIVE TRADING: DISABLED.",
    }
    CMP.write_text(json.dumps(cmp, indent=2, default=str))
    write_md(feas, cmp)

    after = {name: file_hash(name) for name in PRIOR}
    if after != prior:
        raise SystemExit(f"prior files changed: {prior} vs {after}")

    print(json.dumps({
        "seconds": feas["seconds"],
        "signals": pooled["signals"],
        "atm_tape": pooled["atm"]["tape_ok"],
        "atm_10k": pooled["atm"]["affordable_10k"],
        "otm_10k": pooled["otm1"]["affordable_10k"],
        "itm_10k": pooled["itm1"]["affordable_10k"],
        "paper": 0,
        "prior_ok": True,
    }, indent=2), flush=True)
    return feas


if __name__ == "__main__":
    run()
