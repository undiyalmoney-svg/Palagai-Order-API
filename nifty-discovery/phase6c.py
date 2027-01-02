#!/usr/bin/env python3
"""Phase 6C: capital sensitivity and execution economics on frozen Phase 6B quotes.

Does not rewrite Phase 1–6B outputs. Does not change strategy rules.
Does not invent bid/ask, fills, or missing contracts. Never live-trades.
"""

from __future__ import annotations

import hashlib
import json
import statistics
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent
FEAS6B = ROOT / "phase6b-capital-feasibility.json"
CMP6B = ROOT / "phase6b-strike-comparison.json"
MD6B = ROOT / "phase6b-execution-audit.md"
SENS = ROOT / "phase6c-capital-sensitivity.json"
ECON = ROOT / "phase6c-execution-economics.json"
MD = ROOT / "phase6c-research-summary.md"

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
)

BANDS = (10000, 15000, 20000, 25000, 30000, 35000, 40000)
RUNGS = ("atm", "otm1")  # compared independently; never mixed
LOT = 65

# Angel One published NSE equity-options card, fetched 2027-01-02 from
# https://www.angelone.in/exchange-transaction-charges
# STT 0.15% confirmed by NSE circular NSE/FATAX/73524 (w.e.f. 1 Apr 2026).
# Not a contract note. Intro ₹0-upto-₹500 brokerage is not assumed.
ANGEL_BROKERAGE_PER_ORDER = 20.0
ANGEL_TXN_RATE = 0.000355299  # 0.0355299% of premium, each side
ANGEL_STT_SELL = 0.0015
ANGEL_STAMP_BUY = 0.00003
ANGEL_SEBI_PER_CRORE = 10.0
ANGEL_IPFT_RATE = 1e-9  # 0.0000001% of premium, each side
ANGEL_GST = 0.18


def file_hash(name: str) -> str:
    return hashlib.sha256((ROOT / name).read_bytes()).hexdigest()[:12]


def angel_options_rt_parts(buy_premium: float, sell_premium: float, qty: int):
    """Published Angel schedule on a round-trip. Not a billed contract note."""
    buy_val = buy_premium * qty
    sell_val = sell_premium * qty
    turnover = buy_val + sell_val
    brokerage = ANGEL_BROKERAGE_PER_ORDER * 2
    stt = ANGEL_STT_SELL * sell_val
    txn = ANGEL_TXN_RATE * turnover
    sebi = ANGEL_SEBI_PER_CRORE * turnover / 1e7
    stamp = ANGEL_STAMP_BUY * buy_val
    ipft = ANGEL_IPFT_RATE * turnover
    gst = ANGEL_GST * (brokerage + txn + sebi + ipft)
    total = brokerage + stt + txn + sebi + stamp + ipft + gst
    return {
        "brokerage": round(brokerage, 4),
        "stt": round(stt, 4),
        "exchange_txn": round(txn, 4),
        "sebi": round(sebi, 4),
        "stamp": round(stamp, 4),
        "ipft": round(ipft, 4),
        "gst": round(gst, 4),
        "total": round(total, 4),
        "source": "Angel One published NSE equity-options schedule, not a contract note",
        "gst_base": "brokerage + exchange txn + SEBI + IPFT (Angel page)",
        "intro_discount_assumed": False,
    }


def pctile(xs, p):
    if not xs:
        return None
    ys = sorted(xs)
    if len(ys) == 1:
        return round(ys[0], 2)
    k = (len(ys) - 1) * p / 100
    lo = int(k)
    hi = min(lo + 1, len(ys) - 1)
    frac = k - lo
    return round(ys[lo] * (1 - frac) + ys[hi] * frac, 2)


def med(xs):
    return round(statistics.median(xs), 2) if xs else None


def quote_bucket(rows, rung):
    eligible = []
    mapped = []
    unmapped = []
    for rec in rows:
        q = rec["quotes"][rung]
        eligible.append(rec)
        if q.get("tape"):
            mapped.append((rec, q))
        else:
            unmapped.append(q.get("reason") or "unknown")
    return eligible, mapped, unmapped


def reason_counts(unmapped):
    out = {}
    for r in unmapped:
        out[r] = out.get(r, 0) + 1
    return out


def band_row(eligible_n, mapped, band):
    aff = [q for _, q in mapped if q["capital_needed"] <= band]
    over = [q for _, q in mapped if q["capital_needed"] > band]
    caps = [q["capital_needed"] for q in aff]
    prems = [q["prem"] for q in aff]
    return {
        "capital_rs": band,
        "eligible_signals": eligible_n,
        "mapped_signals": len(mapped),
        "affordable_signals": len(aff),
        "mapped_over_band": len(over),
        "unmapped_signals": eligible_n - len(mapped),
        "affordable_pct_of_eligible": round(100 * len(aff) / max(1, eligible_n), 1),
        "affordable_pct_of_mapped": round(100 * len(aff) / max(1, len(mapped)), 1),
        "mapped_pct_of_eligible": round(100 * len(mapped) / max(1, eligible_n), 1),
        "median_affordable_prem": med(prems),
        "median_affordable_capital": med(caps),
    }


def capital_dist(mapped):
    caps = [q["capital_needed"] for _, q in mapped]
    prems = [q["prem"] for _, q in mapped]
    return {
        "n": len(mapped),
        "min": round(min(caps), 2) if caps else None,
        "p10": pctile(caps, 10),
        "p25": pctile(caps, 25),
        "p50": pctile(caps, 50),
        "p75": pctile(caps, 75),
        "p90": pctile(caps, 90),
        "max": round(max(caps), 2) if caps else None,
        "median_prem": med(prems),
        "median_capital": med(caps),
        "count_le_10000": sum(1 for c in caps if c <= 10000),
        "count_le_40000": sum(1 for c in caps if c <= 40000),
        "count_gt_40000": sum(1 for c in caps if c > 40000),
    }


def newly_affordable_examples(mapped, prev_band, band, n=5):
    rows = []
    for rec, q in mapped:
        cap = q["capital_needed"]
        if prev_band < cap <= band:
            rows.append({
                "date": rec["date"],
                "side": rec["side"],
                "kind": rec["kind"],
                "spot": rec["spot"],
                "contract": q.get("contract"),
                "prem": q.get("prem"),
                "capital_needed": cap,
                "rung": q.get("moneyness"),
            })
        if len(rows) >= n:
            break
    return rows


def rung_sensitivity(rows, rung):
    eligible, mapped, unmapped = quote_bucket(rows, rung)
    bands = []
    prev = 0
    for band in BANDS:
        rec = band_row(len(eligible), mapped, band)
        rec["new_affordable_vs_previous_band"] = rec["affordable_signals"] - (
            bands[-1]["affordable_signals"] if bands else 0
        )
        rec["examples_newly_affordable"] = newly_affordable_examples(mapped, prev, band)
        bands.append(rec)
        prev = band
    return {
        "rung": rung,
        "otm_substituted_into_atm": False,
        "eligible_signals": len(eligible),
        "mapped_signals": len(mapped),
        "unmapped_signals": len(unmapped),
        "unmapped_reasons": reason_counts(unmapped),
        "capital_distribution_mapped": capital_dist(mapped),
        "bands": bands,
    }


def slice_by_strategy(feas):
    quotes = feas["signal_quotes"]
    out = []
    i = 0
    for rec in feas["by_strategy"]:
        n = rec["signals"]
        chunk = quotes[i:i + n]
        i += n
        out.append((rec["name"], rec["entry"], rec["tf"], chunk))
    if i != len(quotes):
        raise SystemExit(f"strategy slice mismatch: {i} vs {len(quotes)}")
    return out


def friction_on_mapped(mapped):
    angel_totals = []
    phase6b_totals = []
    diffs = []
    slip = []
    for _, q in mapped:
        parts = angel_options_rt_parts(q["prem"], q["prem"], int(q.get("lot") or LOT))
        angel_totals.append(parts["total"])
        old = q.get("est_rt_charges_flat")
        if old is not None:
            phase6b_totals.append(old)
            diffs.append(parts["total"] - old)
        if q.get("est_slip_model") is not None:
            slip.append(q["est_slip_model"])
    return {
        "n": len(mapped),
        "median_angel_rt_charges_flat": med(angel_totals),
        "median_phase6b_estimated_rt_charges_flat": med(phase6b_totals),
        "median_angel_minus_phase6b": med(diffs),
        "median_modelled_slip": med(slip),
        "modelled_slip_is_not_a_quote": True,
        "flat_exit_is_not_pnl": True,
        "worked_example_median": (
            angel_options_rt_parts(
                statistics.median(q["prem"] for _, q in mapped),
                statistics.median(q["prem"] for _, q in mapped),
                LOT,
            )
            if mapped else None
        ),
    }


def write_md(sens, econ):
    atm = sens["atm"]
    otm = sens["otm1"]
    lines = [
        "# Nifty 50 Phase 6C — execution economics",
        "",
        "Cycle: `nifty-50-phase6c-1`.",
        "",
        "**PAPER-TRADING CANDIDATES: NONE.**",
        "",
        "**LIVE TRADING: DISABLED.**",
        "",
        "Phase 1–6B files were not rewritten. Strategy rules were not changed. Phase 6B quotes are immutable inputs. ATM and 1-step OTM are counted in separate columns and are never mixed.",
        "",
        "Eligible = index signal fired. Mapped = listed contract + next 5-minute close with volume > 0. Affordable = mapped and 1-lot premium × lot ≤ the capital band. Raising capital does not create missing tape.",
        "",
        "Lot = 65 from the current scrip master (not proven historical lot on every date). One-step = 100 points. Bid/ask and 50-point strikes were not invented. Track B synthetic rupees are not used.",
        "",
        "## Capital sensitivity (pooled, ATM vs OTM independent)",
        "",
        "| Band | ATM eligible | ATM mapped | ATM affordable | OTM eligible | OTM mapped | OTM affordable |",
        "|---|---:|---:|---:|---:|---:|---:|",
    ]
    for a, o in zip(atm["bands"], otm["bands"]):
        lines.append(
            f"| ₹{a['capital_rs']:,} | {a['eligible_signals']} | {a['mapped_signals']} | {a['affordable_signals']} "
            f"| {o['eligible_signals']} | {o['mapped_signals']} | {o['affordable_signals']} |"
        )
    ad, od = atm["capital_distribution_mapped"], otm["capital_distribution_mapped"]
    lines += [
        "",
        f"- ATM mapped capital: min {ad['min']} / p50 {ad['p50']} / p90 {ad['p90']} / max {ad['max']}. Still over ₹40,000: {ad['count_gt_40000']}.",
        f"- OTM mapped capital: min {od['min']} / p50 {od['p50']} / p90 {od['p90']} / max {od['max']}. Still over ₹40,000: {od['count_gt_40000']}.",
        f"- Unmapped ATM: {atm['unmapped_signals']} of {atm['eligible_signals']} "
        f"(no listed contract: {atm['unmapped_reasons'].get('no_listed_contract', 0)}).",
        f"- Unmapped OTM: {otm['unmapped_signals']} of {otm['eligible_signals']} "
        f"(no listed contract: {otm['unmapped_reasons'].get('no_listed_contract', 0)}).",
        "",
        "OTM affordable counts are not ATM results. OTM is a different contract.",
        "",
        "## By strategy at ₹10,000 and ₹40,000 (ATM only)",
        "",
        "| Spec | Eligible | Mapped | ATM ≤10k | ATM ≤40k |",
        "|---|---:|---:|---:|---:|",
    ]
    for row in sens["by_strategy"]:
        a10 = next(b for b in row["atm"]["bands"] if b["capital_rs"] == 10000)
        a40 = next(b for b in row["atm"]["bands"] if b["capital_rs"] == 40000)
        lines.append(
            f"| {row['name']} | {row['atm']['eligible_signals']} | {row['atm']['mapped_signals']} "
            f"| {a10['affordable_signals']} | {a40['affordable_signals']} |"
        )
    ch = econ["charges"]
    lim = econ["next_5m_close_limitations"]
    lines += [
        "",
        "## Angel One charges (published schedule, not a contract note)",
        "",
        f"- Source: {ch['angel_source']}.",
        f"- Brokerage after intro: ₹{ANGEL_BROKERAGE_PER_ORDER:.0f} per executed order (₹{ANGEL_BROKERAGE_PER_ORDER * 2:.0f} round-trip). First-30-days ₹0-upto-₹500 is not assumed.",
        "- Statutory (same for any NSE broker): STT 0.15% of sell premium (NSE/FATAX/73524 from 1 Apr 2026); NSE txn 0.0355299% of premium each side; stamp 0.003% buy; SEBI ₹10/crore; IPFT 0.0000001% each side; GST 18% on brokerage + txn + SEBI + IPFT.",
        f"- Median ATM flat-exit Angel RT charges vs Phase 6B estimate: {ch['atm']['median_angel_rt_charges_flat']} vs {ch['atm']['median_phase6b_estimated_rt_charges_flat']} (delta {ch['atm']['median_angel_minus_phase6b']}).",
        f"- Median OTM same: {ch['otm1']['median_angel_rt_charges_flat']} vs {ch['otm1']['median_phase6b_estimated_rt_charges_flat']} (delta {ch['otm1']['median_angel_minus_phase6b']}).",
        "- The two cards match on ₹20/order brokerage and on STT 0.15%. The Phase 6B label “Zerodha estimated” was the same discount-brokerage shape. Tiny remainder is txn rounding (0.03553% vs 0.0355299%) and GST on IPFT.",
        "- Not verified: an actual Angel contract note for this account, slippage, spread, call-and-trade ₹20, or the intro brokerage waiver.",
        "- Modelled 1-tick + 0.10% slip stays a model. Bid/ask was not present, so spread is not measured.",
        "",
        "## Next-5-minute-close limitations",
        "",
    ]
    for item in lim:
        lines.append(f"- {item}")
    lines += [
        "",
        "None of this is option performance. Index points and synthetic rupees are not fills.",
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

    feas = json.loads(FEAS6B.read_text())
    if feas.get("paper_trading") or feas.get("live_trading"):
        raise SystemExit("Phase 6B unexpectedly enabled paper/live")

    quotes = feas["signal_quotes"]
    atm = rung_sensitivity(quotes, "atm")
    otm = rung_sensitivity(quotes, "otm1")

    by_strat = []
    for name, entry, tf, chunk in slice_by_strategy(feas):
        by_strat.append({
            "name": name,
            "entry": entry,
            "tf": tf,
            "rules_changed": False,
            "atm": rung_sensitivity(chunk, "atm"),
            "otm1": rung_sensitivity(chunk, "otm1"),
        })

    sens = {
        "cycle": "nifty-50-phase6c-1",
        "ran_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "seconds": round(time.time() - t0, 1),
        "live_trading": False,
        "paper_trading": False,
        "input": "phase6b-capital-feasibility.json signal_quotes (immutable)",
        "phase6b_hash": prior["phase6b-capital-feasibility.json"],
        "preserved": prior,
        "lot": LOT,
        "bands_rs": list(BANDS),
        "definitions": {
            "eligible_signals": "Index strategy fired. Independent of option tape and capital.",
            "mapped_signals": "Listed CE/PE book exists and next 5-minute close has volume > 0. Not an exchange fill.",
            "affordable_signals": "Mapped and premium × lot ≤ capital band. One lot, no fractional lots, no leverage.",
        },
        "otm_not_substituted_into_atm": True,
        "synthetic_not_used": True,
        "bid_ask": False,
        "atm": atm,
        "otm1": otm,
        "by_strategy": by_strat,
        "paper_trading_candidates": [],
        "final_status": "PAPER-TRADING CANDIDATES: NONE.",
        "live_status": "LIVE TRADING: DISABLED.",
    }
    SENS.write_text(json.dumps(sens, indent=2, default=str))

    _, atm_mapped, _ = quote_bucket(quotes, "atm")
    _, otm_mapped, _ = quote_bucket(quotes, "otm1")
    econ = {
        "cycle": "nifty-50-phase6c-1",
        "live_trading": False,
        "paper_trading": False,
        "charges": {
            "angel_source": "https://www.angelone.in/exchange-transaction-charges (fetched 2027-01-02)",
            "stt_source": "NSE circular NSE/FATAX/73524, STT on option sale 0.15% w.e.f. 1 Apr 2026",
            "contract_note_verified": False,
            "brokerage_per_executed_order_rs": ANGEL_BROKERAGE_PER_ORDER,
            "intro_discount_assumed": False,
            "call_and_trade_rs": 20,
            "call_and_trade_applied": False,
            "atm": friction_on_mapped(atm_mapped),
            "otm1": friction_on_mapped(otm_mapped),
            "phase6b_label_was": "ESTIMATED Zerodha NSE F&O, not a verified Angel card",
            "read": (
                "Angel published F&O brokerage is ₹20 per executed order, same ₹40 round-trip "
                "as the Phase 6B estimate. Statutory rates match the NSE card. Remaining gap is "
                "txn rounding and GST on IPFT. This is still not a billed contract note, and "
                "spread remains unmeasured."
            ),
        },
        "next_5m_close_limitations": [
            "The quote is the next 5-minute close after the index signal, not an exchange fill.",
            "Path between the signal bar and the next close is unobserved; 5 minutes can gap through the intended premium.",
            "No bid, no ask, no LTP stream, no order-book depth — adverse selection and spread are not measured.",
            "Bar volume > 0 is not proof that one lot was available at that close.",
            "Same-bar stop versus target order is not claimed; this file does not replay option P&L.",
            "December weeklies are delisted, so eligible signals before listed January books stay unmapped regardless of capital.",
            "Collected grid is 100 points; 50-point strikes were not fetched and were not invented.",
            "Lot 65 is the current scrip-master lot, not a proven historical lot on every signal date.",
            "Raising the capital band cannot map a missing contract.",
            "OTM quotes are a different contract from the ATM rule and are not ATM strategy results.",
        ],
        "not_invented": {
            "bid_ask": True,
            "exchange_fills": True,
            "fifty_point_strikes": True,
            "expired_december_weeklies": True,
            "historical_lot_other_than_current_scrip": True,
            "contract_note_amounts": True,
        },
        "paper_trading_candidates": [],
        "final_status": "PAPER-TRADING CANDIDATES: NONE.",
        "live_status": "LIVE TRADING: DISABLED.",
    }
    ECON.write_text(json.dumps(econ, indent=2, default=str))
    write_md(sens, econ)

    after = {name: file_hash(name) for name in PRIOR}
    if after != prior:
        raise SystemExit(f"prior files changed: {prior} vs {after}")

    a10 = next(b for b in atm["bands"] if b["capital_rs"] == 10000)
    a40 = next(b for b in atm["bands"] if b["capital_rs"] == 40000)
    o10 = next(b for b in otm["bands"] if b["capital_rs"] == 10000)
    o40 = next(b for b in otm["bands"] if b["capital_rs"] == 40000)
    print(json.dumps({
        "seconds": round(time.time() - t0, 1),
        "eligible": atm["eligible_signals"],
        "atm_mapped": atm["mapped_signals"],
        "atm_10k": a10["affordable_signals"],
        "atm_40k": a40["affordable_signals"],
        "otm_mapped": otm["mapped_signals"],
        "otm_10k": o10["affordable_signals"],
        "otm_40k": o40["affordable_signals"],
        "paper": 0,
        "prior_ok": True,
    }, indent=2), flush=True)
    return sens, econ


if __name__ == "__main__":
    run()
