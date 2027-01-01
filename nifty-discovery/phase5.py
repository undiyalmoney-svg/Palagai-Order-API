#!/usr/bin/env python3
"""Phase 5: root-cause of Phase 4 listed-print failures + new families.

Does not rewrite last-cycle / last-verify / last-audit / last-phase2 / last-phase3 / last-phase4.
Never live-trades. Never paper-promotes. Never fabricates option prints.
"""

from __future__ import annotations

import json
import time
from datetime import date
from pathlib import Path

from cycle import load_books
from option_exec import attach_volume, load_option_books
from option_phase4 import ATM_MAX_DIST, expiry_date, option_quality, replay_signal
from phase4 import STRATS, _run, option_days, pack_c, pack_track, rank_pool
from verify import attach_htf

ROOT = Path(__file__).resolve().parent
OUT = ROOT / "last-phase5.json"
PRIOR = (
    "last-cycle.json",
    "last-verify.json",
    "last-audit.json",
    "last-phase2.json",
    "last-phase3.json",
    "last-phase4.json",
)
FUT_KEY = "NIFTY25JAN27FUT"

NEW_FAMILIES = [
    {
        "name": "VWAP 4-bar reclaim/reject ATR1.2 1:2 5m",
        "family": "vwap_reclaim_reject",
        "entry": "vwap_reclaim",
        "confirm": "none",
        "stop": "atr1.2",
        "target": "rr2",
        "tf": "5m",
        "side": "both",
        "max_trades": 3,
        "max_day_loss": -400,
    },
    {
        "name": "PDH/PDL sweep then VWAP displace candle 1:2 15m",
        "family": "pdhl_liquidity_sweep",
        "entry": "pd_sweep_displace",
        "confirm": "none",
        "stop": "candle",
        "target": "rr2",
        "tf": "15m",
        "side": "both",
        "max_trades": 2,
        "max_day_loss": -400,
    },
    {
        "name": "EMA 9/21/50 stack pullback ATR1.5 EOD 5m",
        "family": "trend_pullback_continuation",
        "entry": "ema_stack_pb",
        "confirm": "none",
        "stop": "atr1.5",
        "target": "eod",
        "tf": "5m",
        "side": "both",
        "max_trades": 2,
        "max_day_loss": -400,
    },
    {
        "name": "Opening gap hold expansion candle EOD 15m",
        "family": "opening_gap_continuation",
        "entry": "gap_hold",
        "confirm": "none",
        "stop": "candle",
        "target": "eod",
        "tf": "15m",
        "side": "both",
        "max_trades": 2,
        "max_day_loss": -400,
    },
    {
        "name": "Open ±1.5 ATR mean-reversion ATR1.2 1:2 5m",
        "family": "extreme_move_mean_reversion",
        "entry": "open_atr_fade",
        "confirm": "none",
        "stop": "atr1.2",
        "target": "rr2",
        "tf": "5m",
        "side": "both",
        "max_trades": 3,
        "max_day_loss": -400,
    },
    {
        "name": "12-bar failed break/breakdown candle 1:2 5m",
        "family": "failed_break_breakdown",
        "entry": "range_fail",
        "confirm": "none",
        "stop": "candle",
        "target": "rr2",
        "tf": "5m",
        "side": "both",
        "max_trades": 2,
        "max_day_loss": -400,
    },
    {
        "name": "BB-width NR then expand ATR1.5 1:2 15m",
        "family": "vol_contraction_expansion",
        "entry": "bbw_nr_expand",
        "confirm": "none",
        "stop": "atr1.5",
        "target": "rr2",
        "tf": "15m",
        "side": "both",
        "max_trades": 2,
        "max_day_loss": -400,
    },
    {
        "name": "15m trend + 5m VWAP/EMA pullback ATR1.2 EOD 5m",
        "family": "multi_timeframe_alignment",
        "entry": "mtf_align",
        "confirm": "none",
        "stop": "atr1.2",
        "target": "eod",
        "tf": "5m",
        "side": "both",
        "max_trades": 2,
        "max_day_loss": -400,
    },
    {
        "name": "FUT volume + FUT candle confirm expansion EOD 5m",
        "family": "futures_volume_price",
        "entry": "fut_price_vol",
        "confirm": "fut_vol",
        "stop": "candle",
        "target": "eod",
        "tf": "5m",
        "side": "both",
        "max_trades": 2,
        "max_day_loss": -400,
    },
    {
        "name": "OR30 wick reject candle 1:2 15m",
        "family": "support_resistance_rejection",
        "entry": "pivot_rej",
        "confirm": "none",
        "stop": "candle",
        "target": "rr2",
        "tf": "15m",
        "side": "both",
        "max_trades": 2,
        "max_day_loss": -400,
    },
    {
        "name": "4-bar expansion climax reverse ATR1.2 1:2 5m",
        "family": "momentum_exhaustion_reversal",
        "entry": "climax_reverse",
        "confirm": "none",
        "stop": "atr1.2",
        "target": "rr2",
        "tf": "5m",
        "side": "both",
        "max_trades": 2,
        "max_day_loss": -400,
    },
    {
        "name": "ADX regime switch stack-pb vs open-fade ATR1.5 EOD 15m",
        "family": "market_regime_selection",
        "entry": "regime_switch",
        "confirm": "none",
        "stop": "atr1.5",
        "target": "eod",
        "tf": "15m",
        "side": "both",
        "max_trades": 2,
        "max_day_loss": -400,
    },
]


def nearest_any(series, kind, spot, signal_iso, signal_date):
    """Diagnostic only: nearest surviving listed CE/PE, ignoring the 100-pt ATM gate."""
    sig_d = date.fromisoformat(signal_date)
    best = None
    for book in series.values():
        if book.get("kind") != kind or not book.get("strike") or not book["bars"]:
            continue
        if book["bars"][0]["iso"] > signal_iso:
            continue
        exp = expiry_date(book.get("expiry"))
        if exp is None or exp < sig_d:
            continue
        dist = abs(book["strike"] - spot)
        row = (exp, dist, book["strike"], book["name"])
        if best is None or row < best:
            best = row
    if best is None:
        return None
    return {"expiry": str(best[0]), "dist": best[1], "strike": best[2], "name": best[3], "atm_ok": best[1] <= ATM_MAX_DIST}


def classify(index_trade, opt_row, near):
    idx_win = index_trade["net"] > 0
    skip = opt_row.get("skip")
    if skip == "UNTESTABLE_no_listed_atm":
        if near is None:
            return "insufficient_contract_history"
        if near["dist"] > ATM_MAX_DIST:
            return "strike_outside_100pt_atm"
        return "insufficient_contract_history"
    if skip == "capital_exceeds_10k":
        return "capital_1lot_over_10k"
    if skip:
        return skip
    opt_win = opt_row["net"] > 0
    gross_win = opt_row["gross"] > 0
    if idx_win and opt_win:
        return "index_and_listed_option_both_profitable"
    if idx_win and (not opt_win) and gross_win:
        return "index_won_costs_flipped_option"
    if idx_win and not gross_win:
        return "premium_did_not_follow_index"
    if (not idx_win) and opt_win:
        return "listed_option_won_index_lost"
    return "index_and_listed_option_both_lost"


def rca_one(h, bars, series):
    hs = dict(h)
    hs["pnl_mode"] = "points"
    hs["max_day_loss"] = -1e9
    spot = _run(bars, hs)
    causes = {}
    idx_wins = sum(1 for t in spot if t["net"] > 0)
    mapped = 0
    premium_follow = 0
    premium_against = 0
    costs_flip = 0
    examples = []
    for t in spot:
        kind = "CE" if t["side"] == "buy" else "PE"
        near = nearest_any(series, kind, t["entry"], t.get("iso") or "", t["date"])
        opt = replay_signal(t, series, "next_close")
        cause = classify(t, opt, near)
        causes[cause] = causes.get(cause, 0) + 1
        if not opt.get("skip"):
            mapped += 1
            signed_idx = t["net"]
            signed_opt = opt["gross"]
            if (signed_idx > 0 and signed_opt > 0) or (signed_idx < 0 and signed_opt < 0):
                premium_follow += 1
            else:
                premium_against += 1
            if opt["gross"] > 0 and opt["net"] <= 0:
                costs_flip += 1
        if len(examples) < 4 and cause in (
            "premium_did_not_follow_index",
            "index_and_listed_option_both_lost",
            "index_and_listed_option_both_profitable",
            "capital_1lot_over_10k",
            "strike_outside_100pt_atm",
        ):
            examples.append({
                "date": t["date"],
                "side": t["side"],
                "index_pts": t["net"],
                "spot": t["entry"],
                "cause": cause,
                "contract": opt.get("contract") or (near or {}).get("name"),
                "opt_gross": opt.get("gross"),
                "opt_net": opt.get("net"),
                "opt_skip": opt.get("skip"),
                "nearest_dist": None if near is None else near["dist"],
            })
    n = max(1, len(spot))
    confirmed = []
    hypotheses = []
    untestable = sum(causes.get(k, 0) for k in ("insufficient_contract_history", "strike_outside_100pt_atm", "UNTESTABLE_no_next_bar", "UNTESTABLE_no_path", "UNTESTABLE_no_signal_iso"))
    if untestable / n >= 0.8:
        confirmed.append("Most signals have no surviving listed ATM within 100 points at signal time.")
    if causes.get("capital_1lot_over_10k"):
        confirmed.append("Some mapped ATM 1-lots exceed ₹10,000 and were skipped.")
    if mapped and premium_against >= premium_follow:
        confirmed.append("On mapped fills, listed premium often does not follow the signed index move (premium 30/60 path, not index SL/TP).")
    if mapped and premium_against < premium_follow and mapped < 8:
        hypotheses.append("Mapped fills are too few to claim premium tracks the index.")
    if causes.get("index_won_costs_flipped_option"):
        hypotheses.append("Estimated charges/slippage flipped a minority of gross-green option fills.")
    if not mapped:
        confirmed.append("Zero executable listed fills. Failure is data coverage, not a measured option-edge miss.")
    if idx_wins / n >= 0.45:
        hypotheses.append("Index-point win rate is not the dominant failure. Mapping/coverage is.")
    return {
        "name": h["name"],
        "family": h["family"],
        "tf": h["tf"],
        "index_signals": len(spot),
        "index_point_wins": idx_wins,
        "index_point_win_pct": round(100 * idx_wins / n, 1),
        "index_point_net": round(sum(t["net"] for t in spot), 2),
        "mapped_listed_fills": mapped,
        "premium_followed_index_sign": premium_follow,
        "premium_against_index_sign": premium_against,
        "gross_green_net_red": costs_flip,
        "causes": causes,
        "confirmed": confirmed,
        "hypotheses": hypotheses,
        "examples": examples,
        "expiry_selection": (
            "Surviving books are 05JAN/12JAN/25JAN 2027 only. December weeklies are delisted. "
            "Expiry choice is constrained by what Angel still serves, not by a research rule."
        ),
    }


def data_gaps(series, books):
    cepe = [b for b in series.values() if b.get("kind") in ("CE", "PE")]
    fut = series.get(FUT_KEY)
    strikes = sorted({b["strike"] for b in cepe if b.get("strike")})
    expiries = sorted({b.get("expiry") for b in cepe})
    idx_5 = {b["date"] for b in books.get("5m") or []}
    opt_days = set()
    for b in cepe:
        opt_days.update(x["date"] for x in b["bars"])
    return {
        "have": {
            "index_ohlc": {tf: {"bars": len(rows), "sessions": len({b["date"] for b in rows})} for tf, rows in books.items()},
            "listed_ce_pe": [b["name"] for b in cepe],
            "strikes": strikes,
            "expiries": expiries,
            "fut_volume": bool(fut and any(x["v"] > 0 for x in fut["bars"])),
            "option_volume_on_surviving": True,
            "lot_current_scrip": 65,
        },
        "missing_not_fabricated": {
            "bid_ask": "Angel getCandleData does not return bid/ask.",
            "open_interest": "Not in the candle payload.",
            "iv_greeks": "Not in the candle payload.",
            "tick_tape": "Not fetched.",
            "dec_weeklies": "08/15/22/29 DEC 2026 delisted from scrip master.",
            "strikes_25600_to_26200": "Fetch failed on expired Angel TOTP during Phase 4. Not invented.",
            "historical_lot_changes": "Only current scrip lot=65 is known.",
            "expiry_day_full_chain": "No complete chain on expiry sessions.",
        },
        "index_sessions_5m": len(idx_5),
        "listed_option_sessions": len(opt_days),
        "index_sessions_without_any_listed_option_day": sorted(idx_5 - opt_days)[:12],
        "required_for_reliable_track_c": [
            "Full ATM chain each session, including expired weeklies or a vendor that keeps them",
            "Strikes within 100 pts of that day's spot (early Dec needed ~25800–26100)",
            "Bid/ask or tick data before claiming fills",
            "Dated lot size if NSE changed it",
            "OI only as a filter, never as a fill",
        ],
    }


def slim_disc(r):
    src = r.get("next_close") or r
    allm = src.get("all") or r["all"]
    oos = src.get("oos") or r["oos"]
    return {
        "name": r["name"],
        "family": r.get("family"),
        "tf": r.get("tf"),
        "entry": r.get("entry"),
        "status": r["status"],
        "unit": r.get("unit"),
        "trades": allm["trades"],
        "net": allm["net"],
        "pf": allm["profit_factor"],
        "wr": allm["win_rate"],
        "dd": allm["max_dd"],
        "avg_day": allm["avg_day"],
        "oos_trades": oos["trades"],
        "oos_net": oos["net"],
        "oos_pf": oos["profit_factor"],
        "fills": src.get("n_filled"),
        "skipped": src.get("n_skipped"),
        "skip_reasons": src.get("skip_reasons"),
    }


def run():
    t0 = time.time()
    for name in PRIOR:
        if not (ROOT / name).exists():
            raise SystemExit(f"missing preserved file {name}")
    books = load_books(Path("/tmp/nifty-ohlcv.json"))
    series = load_option_books()
    for book in series.values():
        book.setdefault("lot", 65)
    fut = series.get(FUT_KEY)
    if fut:
        attach_volume(books["5m"], fut["bars"], "fut_vol", "fut_vol_med")
    attach_htf(books["5m"], books["15m"])
    days_by = {tf: sorted({b["date"] for b in rows}) for tf, rows in books.items()}
    opt_d = option_days(series)

    print("root cause of Phase 4 seven specs", flush=True)
    rca = []
    for h in STRATS:
        row = rca_one(h, books[h["tf"]], series)
        rca.append(row)
        print(f"  {h['name']}: signals {row['index_signals']} idx-win {row['index_point_win_pct']}% mapped {row['mapped_listed_fills']} causes {row['causes']}", flush=True)

    gaps = data_gaps(series, books)

    print("new families Track A/B then listed C", flush=True)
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
            f"  {h['name']}: A {rec_a['status']} {rec_a['all']['net']} n={rec_a['all']['trades']} | "
            f"B {rec_b['status']} {rec_b['all']['net']} | "
            f"C {rec_c['status']} fills {rec_c['next_close']['n_filled']}/{rec_c['next_close']['n_signals']}",
            flush=True,
        )

    failed_a = [slim_disc(r) for r in track_a if r["status"] == "FAILED"]
    promising_a = [slim_disc(r) for r in track_a if r["status"] == "PROMISING"]
    failed_c = [slim_disc(r) for r in track_c]
    promising_c = [r for r in track_c if r["status"] == "PROMISING"]

    next_phase = [
        "Do not paper-trade. Do not live-trade.",
        "Do not re-optimise Marubozu / ORB / the Phase 4 seven.",
        "Acquire a retained Nifty option chain (expired weeklies + 100-pt ATM each session) from a vendor that keeps delisted contracts, or wait until Angel session can fetch surviving far strikes without inventing prices.",
        "Keep discovering on index points and FUT volume. Treat listed CE/PE as a later execution layer, never as the signal.",
        "If a Track A family stays PROMISING with ≥12 OOS index-point trades, park it until Track C coverage exists. Do not promote on synthetic rupees.",
    ]
    if promising_a:
        next_phase.append(
            "Parked Track A families: " + ", ".join(r["name"] for r in promising_a) + "."
        )

    report = {
        "cycle": "nifty-50-phase5-1",
        "ran_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "seconds": round(time.time() - t0, 1),
        "live_trading": False,
        "paper_trading": [],
        "paper_trading_count": 0,
        "historically_validated": 0,
        "live_validated": 0,
        "preserved": list(PRIOR),
        "root_cause": rca,
        "data_gaps": gaps,
        "option_quality": option_quality(series),
        "new_families": [
            {"family": h["family"], "entry": h["entry"], "name": h["name"], "tf": h["tf"], "note": "Distinct detector, not a Marubozu/ORB param tweak."}
            for h in NEW_FAMILIES
        ],
        "track_a_spot_index_points": track_a,
        "track_b_synthetic_option_rs": track_b,
        "track_c_listed_option_estimated_rs": track_c,
        "leaderboard_track_a": rank_pool(track_a, "A"),
        "leaderboard_track_b": rank_pool(track_b, "B"),
        "leaderboard_track_c": rank_pool(track_c, "C"),
        "failed_experiments_index_points": failed_a,
        "promising_experiments_index_points": promising_a,
        "listed_option_results": failed_c,
        "promising": {
            "A": len(promising_a),
            "B": sum(1 for r in track_b if r["status"] == "PROMISING"),
            "C": len(promising_c),
        },
        "feasibility_250": {
            "target": 250,
            "supported": False,
            "note": "Not forced. Not supported by listed prints. Index-point PROMISING is not rupee income.",
        },
        "recommended_next_phase": next_phase,
        "recommended_paper_reason": "PAPER-TRADING CANDIDATES: NONE.",
        "charges": "ESTIMATED Zerodha NSE F&O card, not a verified Angel schedule.",
        "execution_is_exchange_fill": False,
    }
    OUT.write_text(json.dumps(report, indent=2, default=str))
    print(json.dumps({
        "seconds": report["seconds"],
        "promising": report["promising"],
        "paper": 0,
        "hv": 0,
        "rca_top_causes": [{k: v["causes"] for k, v in [(r["name"], r)] for k in (r["name"],)} for r in rca],
        "new_a": [(r["name"], r["status"], r["all"]["net"], r["all"]["trades"], r["oos"]["trades"]) for r in track_a],
        "new_c": [(r["name"], r["status"], r["next_close"]["n_filled"], r["next_close"]["all"]["net"]) for r in track_c],
    }, indent=2, default=str), flush=True)
    return report


if __name__ == "__main__":
    run()
