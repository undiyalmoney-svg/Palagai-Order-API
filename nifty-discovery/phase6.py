#!/usr/bin/env python3
"""Phase 6: option-data audit + new MTF / FUT / structure / vol-regime families.

Does not rewrite last-cycle / last-verify / last-audit / last-phase2 / last-phase3 / last-phase4 / last-phase5.
Never live-trades. Never paper-promotes. Never fabricates option prints. Never spends money on data.
"""

from __future__ import annotations

import hashlib
import json
import time
from collections import defaultdict
from pathlib import Path

from cycle import load_books
from option_exec import attach_volume, load_option_books
from option_phase4 import ATM_MAX_DIST, option_quality
from phase4 import _run, option_days, pack_c, pack_track
from verify import attach_htf

ROOT = Path(__file__).resolve().parent
PRIOR = (
    "last-cycle.json",
    "last-verify.json",
    "last-audit.json",
    "last-phase2.json",
    "last-phase3.json",
    "last-phase4.json",
    "last-phase5.json",
)
FUT_KEY = "NIFTY25JAN27FUT"
AUDIT = ROOT / "phase6-data-audit.json"
RESULTS = ROOT / "phase6-strategy-results.json"
OOS = ROOT / "phase6-oos-validation.json"
SUMMARY = ROOT / "phase6-research-summary.md"

# Expected Nifty Tuesday weeklies overlapping the 5m index tape. Prices are not invented.
EXPECTED_WEEKLIES = [
    "01DEC2026", "08DEC2026", "15DEC2026", "22DEC2026", "29DEC2026",
    "05JAN2027", "12JAN2027", "19JAN2027", "25JAN2027",
]

NEW_FAMILIES = [
    {
        "name": "MTF hold: 15m trend + 5m 6-bar break ATR1.2 EOD 5m",
        "family": "mtf_trend_pullback",
        "entry": "mtf_hold_break",
        "confirm": "none",
        "stop": "atr1.2",
        "target": "eod",
        "tf": "5m",
        "side": "both",
        "max_trades": 2,
        "max_day_loss": -400,
        "priority": "mtf",
    },
    {
        "name": "MTF VWAP fail against 15m trend candle 1:2 5m",
        "family": "mtf_trend_pullback",
        "entry": "mtf_vwap_fail",
        "confirm": "none",
        "stop": "candle",
        "target": "rr2",
        "tf": "5m",
        "side": "both",
        "max_trades": 2,
        "max_day_loss": -400,
        "priority": "mtf",
    },
    {
        "name": "MTF dual EMA21 pullback ATR1.5 EOD 5m",
        "family": "mtf_trend_pullback",
        "entry": "mtf_dual_ema_pb",
        "confirm": "none",
        "stop": "atr1.5",
        "target": "eod",
        "tf": "5m",
        "side": "both",
        "max_trades": 2,
        "max_day_loss": -400,
        "priority": "mtf",
    },
    {
        "name": "FUT dry-up fade of index expansion ATR1.2 1:2 5m",
        "family": "futures_volume_price",
        "entry": "fut_dry_fade",
        "confirm": "none",
        "stop": "atr1.2",
        "target": "rr2",
        "tf": "5m",
        "side": "both",
        "max_trades": 3,
        "max_day_loss": -400,
        "priority": "fut",
    },
    {
        "name": "FUT 2.5x impulse first 90m candle EOD 5m",
        "family": "futures_volume_price",
        "entry": "fut_impulse",
        "confirm": "fut_vol",
        "stop": "candle",
        "target": "eod",
        "tf": "5m",
        "side": "both",
        "max_trades": 2,
        "max_day_loss": -400,
        "priority": "fut",
    },
    {
        "name": "FUT VWAP cross with volume ATR1.2 EOD 5m",
        "family": "futures_volume_price",
        "entry": "fut_vwap_cross",
        "confirm": "none",
        "stop": "atr1.2",
        "target": "eod",
        "tf": "5m",
        "side": "both",
        "max_trades": 2,
        "max_day_loss": -400,
        "priority": "fut",
    },
    {
        "name": "Session midpoint wick reject candle 1:2 15m",
        "family": "market_structure",
        "entry": "session_mid_rej",
        "confirm": "none",
        "stop": "candle",
        "target": "rr2",
        "tf": "15m",
        "side": "both",
        "max_trades": 2,
        "max_day_loss": -400,
        "priority": "structure",
    },
    {
        "name": "Session sweep then 3-bar BOS candle 1:2 5m",
        "family": "market_structure",
        "entry": "sweep_bos",
        "confirm": "none",
        "stop": "candle",
        "target": "rr2",
        "tf": "5m",
        "side": "both",
        "max_trades": 2,
        "max_day_loss": -400,
        "priority": "structure",
    },
    {
        "name": "ATR7/21 expansion trend ATR1.5 EOD 15m",
        "family": "volatility_regime",
        "entry": "atr_ratio_trend",
        "confirm": "none",
        "stop": "atr1.5",
        "target": "eod",
        "tf": "15m",
        "side": "both",
        "max_trades": 2,
        "max_day_loss": -400,
        "priority": "vol_regime",
    },
    {
        "name": "ATR7/21 compression fade VWAP ATR1.2 1:2 5m",
        "family": "volatility_regime",
        "entry": "atr_ratio_chop",
        "confirm": "none",
        "stop": "atr1.2",
        "target": "rr2",
        "tf": "5m",
        "side": "both",
        "max_trades": 3,
        "max_day_loss": -400,
        "priority": "vol_regime",
    },
    {
        "name": "Expansion stall reverse candle 1:2 5m",
        "family": "volatility_regime",
        "entry": "expand_stall",
        "confirm": "none",
        "stop": "candle",
        "target": "rr2",
        "tf": "5m",
        "side": "both",
        "max_trades": 2,
        "max_day_loss": -400,
        "priority": "vol_regime",
    },
]


def attach_htf_ctx(low, high):
    attach_htf(low, high)
    by = defaultdict(list)
    for b in high:
        by[b["date"]].append(b)
    for b in low:
        xs = sorted(by.get(b["date"]) or [], key=lambda x: x["hm"])
        last = None
        for x in xs:
            if x["hm"] <= b["hm"]:
                last = x
            else:
                break
        if last:
            b["htf_ema21"] = last.get("ema21")
            b["htf_adx"] = last.get("adx")
            b["htf_atr"] = last.get("atr")
            b["htf_ema_tag"] = bool(last.get("ema21") and last["l"] <= last["ema21"] <= last["h"])
        else:
            b["htf_ema21"] = b["htf_adx"] = b["htf_atr"] = None
            b["htf_ema_tag"] = False


def file_hash(name: str) -> str:
    return hashlib.sha256((ROOT / name).read_bytes()).hexdigest()[:12]


def coverage_by_date(index_bars, series):
    idx_days = {}
    for b in index_bars:
        idx_days.setdefault(b["date"], []).append(b)
    books = [b for b in series.values() if b.get("kind") in ("CE", "PE")]
    rows = []
    atm_ce = atm_pe = 0
    for d, bars in sorted(idx_days.items()):
        spot = bars[-1]["c"]
        contracts = []
        for book in books:
            day_bars = [x for x in book["bars"] if x["date"] == d]
            if not day_bars:
                continue
            dist = abs(book["strike"] - spot) if book.get("strike") else None
            contracts.append({
                "name": book["name"],
                "expiry": book.get("expiry"),
                "strike": book.get("strike"),
                "kind": book.get("kind"),
                "bars": len(day_bars),
                "volume_gt_0": sum(1 for x in day_bars if x["v"] > 0),
                "first": day_bars[0]["iso"],
                "last": day_bars[-1]["iso"],
                "dist_to_spot_close": dist,
                "atm_within_100": bool(dist is not None and dist <= ATM_MAX_DIST),
            })
        ce_ok = any(c["kind"] == "CE" and c["atm_within_100"] for c in contracts)
        pe_ok = any(c["kind"] == "PE" and c["atm_within_100"] for c in contracts)
        if ce_ok:
            atm_ce += 1
        if pe_ok:
            atm_pe += 1
        rows.append({
            "date": d,
            "index_bars": len(bars),
            "spot_close": round(spot, 2),
            "spot_high": round(max(x["h"] for x in bars), 2),
            "spot_low": round(min(x["l"] for x in bars), 2),
            "listed_contracts_that_day": contracts,
            "n_listed": len(contracts),
            "atm_ce_within_100": ce_ok,
            "atm_pe_within_100": pe_ok,
            "track_c_possible": ce_ok or pe_ok,
        })
    return {
        "index_sessions": len(rows),
        "sessions_with_atm_ce": atm_ce,
        "sessions_with_atm_pe": atm_pe,
        "sessions_track_c_possible": sum(1 for r in rows if r["track_c_possible"]),
        "by_date": rows,
    }


def vendors():
    return {
        "recommendation": (
            "Do not buy data from this agent run. If a retained expired weekly chain is purchased later, "
            "prefer a full-strike 1-minute OHLCV+OI archive over a rolling ATM-moneyness API."
        ),
        "not_purchased": True,
        "not_fabricated": True,
        "sources": [
            {
                "name": "OptionsData.shop",
                "url": "https://optionsdata.shop/guides/nifty-expired-options-data-download",
                "fit": "closest match for Track C",
                "claims_verified_on": "2027-01-02 page fetch",
                "what": "Expired Nifty weekly+monthly, every traded strike of nearest expiries, 1m OHLCV+OI JAN 2020–JAN 2027; 1s JAN 2023–DEC 2026. Parquet/CSV you keep.",
                "missing": "No Greeks, no bid/ask, not tick prints, not exchange-authorised live feed.",
                "cost": "paid download; not purchased this run",
            },
            {
                "name": "IndianBroker.shop",
                "url": "https://indianbroker.shop/",
                "fit": "same archive family as OptionsData.shop",
                "what": "NSE/BSE/MCX expired chains, 1m Parquet, OI on most option files.",
                "missing": "Greeks; bid/ask only as a 2026 Nifty add-on on request.",
                "cost": "paid; not purchased this run",
            },
            {
                "name": "MoneyTicks",
                "url": "https://moneyticks.com/data/nifty-options",
                "fit": "browse-first, bulk export",
                "what": "Nifty expiries from 2021-08-02, 1m OHLCV+OI, CSV/API. Claims 280 expiries.",
                "missing": "Bid/ask not advertised. Bulk is a paid unlock (site quotes ₹999+GST).",
                "cost": "browse free; bulk paid; not purchased this run",
            },
            {
                "name": "DhanHQ rollingoption API",
                "url": "https://dhanhq.co/docs/v2/expired-options-data/",
                "fit": "broker-account alternative, not a fixed-strike chain",
                "what": "POST /charts/rollingoption. Nifty securityId 13. ATM±10 near-week, 1/5/15m, OHLC+IV+OI+spot, ~5 years.",
                "missing": "Strike rolls with moneyness inside the session — Dhan support says it is NOT a fixed-strike tape. Needs Data API subscription. Not used this run (no Dhan token).",
                "cost": "Dhan Data API subscription; not used this run",
            },
            {
                "name": "Angel SmartAPI getCandleData",
                "url": "current research source",
                "fit": "listed contracts only",
                "what": "5m OHLCV for tokens still in the scrip master.",
                "missing": "Delisted Dec weeklies gone. No OI, IV, bid/ask, ticks. 8000-bar cap on 1m.",
            },
            {
                "name": "NSE contract-wise historical",
                "fit": "official EOD only",
                "what": "End-of-day price/volume by contract.",
                "missing": "No 5-minute bars. Unusable for Track C execution.",
            },
            {
                "name": "Stolo",
                "url": "https://stolo.in/solutions/nse-spots-futures-options-historical-data/",
                "fit": "commercial claim of preserved expired chains",
                "what": "Vendor page claims minute-level expired contracts through settlement.",
                "missing": "Not independently loaded. Not purchased.",
            },
        ],
        "rejected_for_track_c": [
            "Synthetic delta model (Track B) — not listed prints.",
            "Angel-only surviving 25100–25300 — 96%+ of Phase 4/5 signals UNTESTABLE.",
            "Dhan rolling ATM as if it were a fixed contract — moneyness rolls; cannot map one lot of 25300 PE all day.",
        ],
    }


def slim_track(r):
    src = r.get("next_close") or r
    allm = src.get("all") or r["all"]
    return {
        "name": r["name"],
        "family": r.get("family"),
        "entry": r.get("entry"),
        "tf": r.get("tf"),
        "status": r["status"],
        "unit": r.get("unit"),
        "trades": allm["trades"],
        "net": allm["net"],
        "pf": allm["profit_factor"],
        "wr": allm["win_rate"],
        "dd": allm["max_dd"],
        "avg_day": allm["avg_day"],
        "gross": allm["gross"],
        "costs": allm["costs"],
        "fills": src.get("n_filled"),
        "skipped": src.get("n_skipped"),
        "skip_reasons": src.get("skip_reasons"),
        "exec_sensitivity": r.get("execution_sensitivity"),
    }


def oos_row(r, track):
    src = r.get("next_close") or r
    return {
        "track": track,
        "name": r["name"],
        "family": r.get("family"),
        "entry": r.get("entry"),
        "status": r["status"],
        "unit": r.get("unit"),
        "train": src.get("train") or r["train"],
        "val": src.get("val") or r["val"],
        "oos": src.get("oos") or r["oos"],
        "walk": r.get("walk"),
        "n_filled": src.get("n_filled"),
        "n_signals": src.get("n_signals"),
        "exec_sensitivity": r.get("execution_sensitivity"),
        "sample_size_ok": (src.get("oos") or r["oos"])["trades"] >= 12,
    }


def write_summary(audit, results, oos):
    a_prom = [r for r in results["track_a"] if r["status"] == "PROMISING"]
    c_prom = [r for r in results["track_c"] if r["status"] == "PROMISING"]
    lines = [
        "# Nifty 50 Phase 6 — data infrastructure and strategy discovery",
        "",
        "Cycle: `nifty-50-phase6-1`.",
        "",
        "**PAPER-TRADING CANDIDATES: NONE.**",
        "",
        "**LIVE TRADING: DISABLED.**",
        "",
        "Prior cycle JSON files were not rewritten.",
        "",
        "## Data audit",
        "",
        f"- Index 5m sessions: {audit['coverage']['index_sessions']}.",
        f"- Sessions with any listed ATM CE within 100 pts of that day's close: {audit['coverage']['sessions_with_atm_ce']}.",
        f"- Sessions with any listed ATM PE within 100 pts: {audit['coverage']['sessions_with_atm_pe']}.",
        f"- Sessions where Track C mapping is even possible: {audit['coverage']['sessions_track_c_possible']}.",
        "- Surviving CE/PE books: 05JAN 25100/25200/25300, 12JAN 25300, 25JAN 25300. FUT 25JAN has real volume.",
        "- Expected Tuesday weeklies on this tape that Angel no longer serves: 01/08/15/22/29 DEC 2026 (and 19 JAN 2027 not in the scrip dump used here).",
        "- Angel getCandleData has no OI, IV, bid/ask, or ticks. Missing option bars were not filled.",
        "",
        "## Retained expired-chain sources (not purchased)",
        "",
        "If a chain is bought later, the best Track C fit among pages fetched this run is **OptionsData.shop**: full-strike 1-minute OHLCV+OI for expired Nifty weeklies/monthlies, JAN 2020–JAN 2027, catalog verified 2027-01-02. No bid/ask, no Greeks.",
        "",
        "Dhan `rollingoption` is a broker alternative with IV+OI, but the strike **rolls with moneyness inside the session**, so it is not a fixed listed contract tape. Angel remains listed-only.",
        "",
        "This run did not spend money and did not invent missing prints.",
        "",
        "## Strategy discovery",
        "",
        "Primary inputs: Nifty index OHLC and Nifty FUT volume. Track A = index points. Track B = synthetic ATM rupees (not cash). Track C = listed next-bar estimated rupees.",
        "",
        "ORB, Marubozu, and the Phase 4 seven were not re-optimised.",
        "",
        "### Track A (index points)",
        "",
    ]
    for r in results["track_a"]:
        lines.append(
            f"- {r['name']}: {r['status']} n={r['trades']} net={r['net']} PF={r['pf']} WR={r['wr']} OOS see phase6-oos-validation.json"
        )
    lines += [
        "",
        "### Track B (synthetic rupees — not trading P&L)",
        "",
        "Do not read Track B as executable profit at ₹10,000.",
        "",
    ]
    for r in results["track_b"]:
        lines.append(f"- {r['name']}: {r['status']} n={r['trades']} net={r['net']} PF={r['pf']}")
    lines += [
        "",
        "### Track C (listed prints, estimated fills)",
        "",
    ]
    for r in results["track_c"]:
        lines.append(
            f"- {r['name']}: {r['status']} fills={r.get('fills')} skipped={r.get('skipped')} net={r['net']}"
        )
    lines += [
        "",
        "## Promising vs failed",
        "",
        f"Track A PROMISING (park only, not paper): {len(a_prom)}.",
        f"Track C PROMISING: {len(c_prom)}.",
        "",
    ]
    if a_prom:
        for r in a_prom:
            lines.append(f"- Parked index-only: {r['name']} ({r['net']} pts, {r['trades']} trades). Not rupees. Not paper.")
    else:
        lines.append("- No Track A family cleared the chronological OOS gate.")
    lines += [
        "",
        "## Next research phase",
        "",
        "1. Acquire a retained expired weekly chain (OptionsData.shop or equivalent full-strike 1m OHLCV+OI) if the user approves spend. Do not use Dhan rolling ATM as a fixed contract.",
        "2. Keep discovering on index + FUT volume.",
        "3. Do not re-optimise ORB / Marubozu / Phase 4.",
        "4. Do not force ₹250/day.",
        "",
        "**PAPER-TRADING CANDIDATES: NONE.**",
        "",
    ]
    SUMMARY.write_text("\n".join(lines))


def run():
    t0 = time.time()
    prior_hashes = {}
    for name in PRIOR:
        p = ROOT / name
        if not p.exists():
            raise SystemExit(f"missing preserved file {name}")
        prior_hashes[name] = file_hash(name)

    books = load_books(Path("/tmp/nifty-ohlcv.json"))
    series = load_option_books()
    for book in series.values():
        book.setdefault("lot", 65)
    fut = series.get(FUT_KEY)
    if fut:
        attach_volume(books["5m"], fut["bars"], "fut_vol", "fut_vol_med")
    attach_htf_ctx(books["5m"], books["15m"])
    days_by = {tf: sorted({b["date"] for b in rows}) for tf, rows in books.items()}
    opt_d = option_days(series)
    cov = coverage_by_date(books["5m"], series)

    audit = {
        "cycle": "nifty-50-phase6-1",
        "ran_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "live_trading": False,
        "paper_trading": False,
        "preserved": prior_hashes,
        "angel_listed_only": True,
        "silent_fill": False,
        "bid_ask": False,
        "oi": False,
        "iv": False,
        "ticks": False,
        "lot": "65 from current scrip master; not a dated historical lot tape",
        "expected_weeklies_on_tape": EXPECTED_WEEKLIES,
        "surviving_books": [n for n, b in series.items() if b.get("kind") in ("CE", "PE", "FUT", "ETF")],
        "option_quality": option_quality(series),
        "coverage": cov,
        "vendors": vendors(),
        "charges": "ESTIMATED Zerodha NSE F&O card, not a verified Angel schedule",
        "execution_is_exchange_fill": False,
    }
    AUDIT.write_text(json.dumps(audit, indent=2, default=str))
    print(
        f"audit: 5m sessions {cov['index_sessions']} trackC-possible {cov['sessions_track_c_possible']} "
        f"atmCE {cov['sessions_with_atm_ce']} atmPE {cov['sessions_with_atm_pe']}",
        flush=True,
    )

    track_a, track_b, track_c = [], [], []
    for h in NEW_FAMILIES:
        rec_a, _ = pack_track(books[h["tf"]], dict(h), days_by[h["tf"]], "points")
        rec_b, _ = pack_track(books[h["tf"]], dict(h), days_by[h["tf"]], "option")
        hs = dict(h)
        hs["pnl_mode"] = "points"
        hs["max_day_loss"] = -1e9
        spot = _run(books[h["tf"]], hs)
        rec_c, _ = pack_c(spot, opt_d, series, h)
        track_a.append(rec_a)
        track_b.append(rec_b)
        track_c.append(rec_c)
        print(
            f"  {h['entry']}: A {rec_a['status']} {rec_a['all']['net']} n={rec_a['all']['trades']} "
            f"oos={rec_a['oos']['trades']}/{rec_a['oos']['net']} | "
            f"B {rec_b['status']} | C fills {rec_c['next_close']['n_filled']} {rec_c['status']}",
            flush=True,
        )

    results = {
        "cycle": "nifty-50-phase6-1",
        "live_trading": False,
        "paper_trading_count": 0,
        "historically_validated": 0,
        "note": "Track B is synthetic option rupees. Never treat as actual trading profitability.",
        "skipped_reopt": ["ORB", "Marubozu", "Phase 4 seven"],
        "track_a": [slim_track(r) for r in track_a],
        "track_b": [slim_track(r) for r in track_b],
        "track_c": [slim_track(r) for r in track_c],
        "promising": {
            "A": sum(1 for r in track_a if r["status"] == "PROMISING"),
            "B": sum(1 for r in track_b if r["status"] == "PROMISING"),
            "C": sum(1 for r in track_c if r["status"] == "PROMISING"),
        },
        "paper_trading_candidates": [],
        "final_status": "PAPER-TRADING CANDIDATES: NONE.",
    }
    RESULTS.write_text(json.dumps(results, indent=2, default=str))

    oos = {
        "cycle": "nifty-50-phase6-1",
        "split": "chronological 60/20/20 by session date; no shuffle",
        "no_trade_days_included": True,
        "min_oos_trades_for_promising_points": 12,
        "track_a": [oos_row(r, "A") for r in track_a],
        "track_b": [oos_row(r, "B") for r in track_b],
        "track_c": [oos_row(r, "C") for r in track_c],
        "final_status": "PAPER-TRADING CANDIDATES: NONE.",
    }
    OOS.write_text(json.dumps(oos, indent=2, default=str))
    write_summary(audit, results, oos)

    after = {name: file_hash(name) for name in PRIOR}
    if after != prior_hashes:
        raise SystemExit(f"prior files changed: {prior_hashes} vs {after}")

    print(json.dumps({
        "seconds": round(time.time() - t0, 1),
        "track_c_possible_days": cov["sessions_track_c_possible"],
        "promising": results["promising"],
        "paper": 0,
        "prior_ok": True,
        "files": [AUDIT.name, RESULTS.name, OOS.name, SUMMARY.name],
    }, indent=2), flush=True)
    return results


if __name__ == "__main__":
    run()
