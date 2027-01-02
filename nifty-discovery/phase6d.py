#!/usr/bin/env python3
"""Phase 6D: three vehicles, none promoted.

1. New cheap-premium spec at ₹10,000 (1-step OTM and OTM-walk). Not ATM.
2. ATM listed replay at ₹30,000 and ₹40,000. ATM rules unchanged.
3. ₹10,000 cash-stock book on cached Angel NSE hist (impulse 5m + gap-up 1d).

Does not rewrite Phase 1–6C. Does not invent bid/ask. Never live-trades.
Does not buy expired-weekly data. 1-second tape is not archived.
"""

from __future__ import annotations

import hashlib
import json
import time
from datetime import datetime, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

from cycle import filter_trades, split_days
from engine import SQUARE_OFF
from option_exec import load_option_books
from option_phase4 import EXEC_MODELS, SL_PCT, TP_PCT, entry_fill, exit_fill, next_bar
from phase4 import slim_opt, status_c
from phase6b import STEP, pick_exact
from phase6c import ANGEL_BROKERAGE_PER_ORDER, angel_options_rt_parts
from verify import independent_metrics

ROOT = Path(__file__).resolve().parent
FEAS6B = ROOT / "phase6b-capital-feasibility.json"
CHEAP = ROOT / "phase6d-cheap-premium.json"
RAISED = ROOT / "phase6d-raised-capital.json"
CASH = ROOT / "phase6d-cash-book.json"
MD = ROOT / "phase6d-research-summary.md"
NSE_5M = Path("/tmp/nse-5m.json")
NSE_1D = Path("/tmp/nse-1d.json")
IST = ZoneInfo("Asia/Kolkata")
HOLIDAYS = {"2027-01-01"}
LOT = 65
OTM_WALK_MAX = 5
RAISED_BANDS = (30_000, 40_000)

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
)


def file_hash(name: str) -> str:
    return hashlib.sha256((ROOT / name).read_bytes()).hexdigest()[:12]


def modelled_slip(prem: float, qty: int) -> float:
    return 0.05 * 1 * qty * 2 + 0.001 * prem * qty


def replay_on_book(trade: dict, book: dict | None, model: str, capital_cap: float):
    """Listed next-bar path on a pre-picked book. Not an exchange fill."""
    if book is None:
        return {"skip": "UNTESTABLE_no_listed_contract"}
    entry_bar = next_bar(book, trade["iso"], trade["date"])
    if not entry_bar or entry_bar["v"] <= 0:
        return {"skip": "UNTESTABLE_no_next_bar", "contract": book.get("name")}
    buy_prem = entry_fill(entry_bar, model)
    lot = int(book.get("lot") or LOT)
    capital_needed = buy_prem * lot
    if capital_needed > capital_cap:
        return {
            "skip": f"capital_exceeds_{int(capital_cap)}",
            "contract": book["name"],
            "prem": round(buy_prem, 2),
            "lot": lot,
            "capital_needed": round(capital_needed, 2),
        }
    session = [b for b in book["bars"] if b["date"] == trade["date"] and b["iso"] > entry_bar["iso"]]
    stop_px = buy_prem * (1 - SL_PCT)
    tgt_px = buy_prem * (1 + TP_PCT)
    exit_bar = why = None
    ambiguous = False
    for b in session:
        hit_stop = b["l"] <= stop_px
        hit_tgt = b["h"] >= tgt_px
        if hit_stop and hit_tgt:
            exit_bar, why, ambiguous = b, "stop_same_bar", True
            break
        if hit_stop:
            exit_bar, why = b, "stop"
            break
        if hit_tgt:
            exit_bar, why = b, "target"
            break
        if b["hm"] >= SQUARE_OFF:
            exit_bar, why = b, "square_off"
            break
    if exit_bar is None:
        if not session:
            return {"skip": "UNTESTABLE_no_path", "contract": book["name"]}
        exit_bar, why = session[-1], "eod"
    sell_prem = exit_fill(exit_bar, model, why, stop_px, tgt_px)
    parts = angel_options_rt_parts(buy_prem, sell_prem, lot)
    slip = modelled_slip(buy_prem, lot) if model == "next_close" else 0.0
    gross = (sell_prem - buy_prem) * lot
    net = gross - parts["total"] - slip
    return {
        "skip": None,
        "contract": book["name"],
        "kind": book.get("kind"),
        "strike": book.get("strike"),
        "expiry": book.get("expiry"),
        "lot": lot,
        "date": trade["date"],
        "side": trade["side"],
        "signal_iso": trade["iso"],
        "entry_iso": entry_bar["iso"],
        "exit_iso": exit_bar["iso"],
        "why": why,
        "ambiguous_stop_and_target": ambiguous,
        "prem": round(buy_prem, 2),
        "exit_prem": round(sell_prem, 2),
        "capital_needed": round(capital_needed, 2),
        "gross": round(gross, 2),
        "costs": round(parts["total"] + slip, 2),
        "charges_parts": parts,
        "slip_rs": round(slip, 2),
        "net": round(net, 2),
        "model": model,
        "unit": "listed_option_estimated_rs",
        "execution_is_exchange_fill": False,
        "bid_ask": False,
        "charges_source": "Angel published NSE equity-options schedule, not a contract note",
        "volume": entry_bar["v"],
    }


def otm_strike(kind: str, atm: int, steps: int) -> int:
    delta = STEP * steps
    return atm + delta if kind == "CE" else atm - delta


def pick_otm_walk(series, kind, atm, trade, capital_cap, max_steps=OTM_WALK_MAX):
    """Walk 100-pt OTM until 1-lot fits. Not ATM. Does not invent missing strikes."""
    for step in range(1, max_steps + 1):
        strike = otm_strike(kind, atm, step)
        book = pick_exact(series, kind, strike, trade["iso"], trade["date"])
        if book is None:
            continue
        bar = next_bar(book, trade["iso"], trade["date"])
        if not bar or bar["v"] <= 0:
            continue
        cap = float(bar["c"]) * int(book.get("lot") or LOT)
        if cap <= capital_cap:
            return book, step, cap
    return None, None, None


def as_trade(rec: dict) -> dict:
    return {"iso": rec["signal_iso"], "date": rec["date"], "side": rec["side"], "entry": rec["spot"]}


def slice_by_strategy(feas):
    quotes = feas["signal_quotes"]
    out = []
    i = 0
    for rec in feas["by_strategy"]:
        n = rec["signals"]
        out.append((rec["name"], rec["entry"], rec["tf"], rec.get("family") or "", quotes[i:i + n]))
        i += n
    if i != len(quotes):
        raise SystemExit(f"strategy slice mismatch {i} vs {len(quotes)}")
    return out


def dates_of(rows):
    return sorted({r["date"] for r in rows})


def pack_fills(eligible, filled, skipped, days, label):
    train_d, val_d, oos_d = split_days(days)
    models = {}
    primary = None
    primary_filled = []
    for model in EXEC_MODELS:
        rows = filled[model]
        rec = {
            "model": model,
            "n_eligible": len(eligible),
            "n_mapped_attempted": len(rows) + len(skipped[model]),
            "n_filled": len(rows),
            "n_skipped": len(skipped[model]),
            "skip_reasons": {},
            "train": independent_metrics(filter_trades(rows, train_d), sorted(train_d)),
            "val": independent_metrics(filter_trades(rows, val_d), sorted(val_d)),
            "oos": independent_metrics(filter_trades(rows, oos_d), sorted(oos_d)),
            "all": independent_metrics(rows, days),
            "sample_fills": slim_opt(rows),
        }
        for s in skipped[model]:
            k = s.get("skip") or "unknown"
            rec["skip_reasons"][k] = rec["skip_reasons"].get(k, 0) + 1
        models[model] = rec
        if model == "next_close":
            primary, primary_filled = rec, rows
    exec_nets = {m: models[m]["all"]["net"] for m in EXEC_MODELS}
    status = status_c(primary["train"], primary["val"], primary["oos"], exec_nets, primary["n_filled"])
    return {
        "name": label,
        "status": status,
        "paper_promoted": False,
        "otm_substituted_into_atm": False,
        "unit": "listed_option_estimated_rs",
        "pnl_is_synthetic": False,
        "execution_is_exchange_fill": False,
        "bid_ask": False,
        "eligible_signals": len(eligible),
        "mapped_and_affordable_next_close": primary["n_filled"],
        "next_close": primary,
        "execution_sensitivity": {
            m: {
                "net": models[m]["all"]["net"],
                "pf": models[m]["all"]["profit_factor"],
                "fills": models[m]["n_filled"],
                "oos_net": models[m]["oos"]["net"],
                "dd": models[m]["all"]["max_dd"],
            }
            for m in EXEC_MODELS
        },
        "charges_source": "Angel published NSE equity-options schedule, not a contract note",
        "final_status_if_alone": "PAPER-TRADING CANDIDATES: NONE.",
    }


def run_vehicle(rows, series, picker, capital_cap, label):
    days = dates_of(rows) or ["1970-01-01"]
    filled = {m: [] for m in EXEC_MODELS}
    skipped = {m: [] for m in EXEC_MODELS}
    for rec in rows:
        trade = as_trade(rec)
        book = picker(rec, series, trade)
        for model in EXEC_MODELS:
            row = replay_on_book(trade, book, model, capital_cap)
            (skipped[model] if row.get("skip") else filled[model]).append(row)
    packed = pack_fills(rows, filled, skipped, days, label)
    packed["capital_cap_rs"] = capital_cap
    return packed


def atm_picker(rec, series, trade):
    q = rec["quotes"]["atm"]
    name = q.get("contract")
    if not q.get("tape") or not name:
        return None
    return series.get(name)


def otm1_picker(rec, series, trade):
    q = rec["quotes"]["otm1"]
    name = q.get("contract")
    if not q.get("tape") or not name:
        return None
    return series.get(name)


def make_walk_picker(capital_cap):
    def picker(rec, series, trade):
        kind = rec["kind"]
        atm = rec["atm_strike"]
        book, _step, _cap = pick_otm_walk(series, kind, atm, trade, capital_cap)
        return book
    return picker


def angel_equity_mis_rt(buy_px: float, sell_px: float, qty: int):
    """Angel published equity-intraday card. Not a contract note."""
    buy_val = buy_px * qty
    sell_val = sell_px * qty
    turnover = buy_val + sell_val

    def brokerage_leg(val):
        return max(5.0, min(20.0, 0.001 * val))

    brokerage = brokerage_leg(buy_val) + brokerage_leg(sell_val)
    stt = 0.00025 * sell_val
    txn = 0.000030699 * turnover
    sebi = 10.0 * turnover / 1e7
    stamp = 0.00003 * buy_val
    ipft = 1e-9 * turnover
    gst = 0.18 * (brokerage + txn + sebi + ipft)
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
        "source": "Angel published NSE equity-intraday schedule, not a contract note",
    }


def parse_nse_rows(rows):
    bars = []
    for row in rows:
        if not row or len(row) < 5:
            continue
        raw_t = row[0]
        if isinstance(raw_t, str):
            t = datetime.fromisoformat(raw_t)
            if t.tzinfo is None:
                t = t.replace(tzinfo=IST)
            t = t.astimezone(IST)
        else:
            ms = int(raw_t)
            if ms < 1e12:
                ms *= 1000
            t = datetime.fromtimestamp(ms / 1000, tz=timezone.utc).astimezone(IST)
        o, h, l, c = float(row[1]), float(row[2]), float(row[3]), float(row[4])
        v = float(row[5]) if len(row) > 5 else 0.0
        if not (o > 0 and h > 0 and l > 0 and c > 0):
            continue
        date_s = t.date().isoformat()
        if date_s in HOLIDAYS:
            continue
        bars.append({
            "t": t.timestamp() * 1000,
            "iso": t.isoformat(),
            "date": date_s,
            "hm": t.hour * 60 + t.minute,
            "o": o, "h": h, "l": l, "c": c, "v": v,
            "range": h - l,
        })
    bars.sort(key=lambda b: b["t"])
    return bars


def median_range(bars, i):
    xs = sorted(b["range"] for b in bars[max(0, i - 20):i] if b["range"] > 0)
    if not xs:
        return 0.0
    return xs[len(xs) // 2]


def tag_bar(bars, i):
    if i < 3 or i >= len(bars):
        return None
    b = bars[i]
    med = median_range(bars, i)
    if not (b["range"] > 0):
        return None
    prior = bars[max(0, i - 12):i]
    if len(prior) < 3:
        return None
    prior_hi = max(x["h"] for x in prior)
    prior_lo = min(x["l"] for x in prior)
    impulse = med > 0 and b["range"] >= med * 1.2
    seller_close = b["c"] < b["o"] and b["h"] - b["c"] >= 0.55 * b["range"]
    buyer_close = b["c"] > b["o"] and b["c"] - b["l"] >= 0.55 * b["range"]
    run = bars[max(0, i - 6):i]
    run_dir = (run[-1]["c"] - run[0]["o"]) if run else 0
    sweep_high = b["h"] > prior_hi and b["c"] < prior_hi and b["c"] <= b["o"]
    blow_buyers = impulse and seller_close and run_dir > 0 and b["range"] >= med * 1.5
    if sweep_high or blow_buyers:
        return {"type": "trap-buyers", "side": "sell"}
    sweep_low = b["l"] < prior_lo and b["c"] > prior_lo and b["c"] >= b["o"]
    blow_sellers = impulse and buyer_close and run_dir < 0 and b["range"] >= med * 1.5
    if sweep_low or blow_sellers:
        return {"type": "trap-sellers", "side": "buy"}
    if impulse and buyer_close:
        return {"type": "buyer-entry", "side": "buy"}
    if impulse and seller_close:
        return {"type": "seller-entry", "side": "sell"}
    return None


def take_opposite_open(bars, signal_i, side):
    start = signal_i + 1
    if start >= len(bars) or not (bars[start]["o"] > 0):
        return None
    entry = bars[start]["o"]
    last_i = min(len(bars) - 1, start + 12)
    for j in range(start + 1, last_i + 1):
        ev = tag_bar(bars, j)
        if ev and ((side == "buy" and (ev["side"] == "sell" or ev["type"] == "trap-buyers")) or (
            side == "sell" and (ev["side"] == "buy" or ev["type"] == "trap-sellers")
        )):
            return {"entry": entry, "exit": bars[j]["o"], "t_enter": bars[start]["t"], "t_exit": bars[j]["t"], "date": bars[j]["date"]}
    return {"entry": entry, "exit": bars[last_i]["c"], "t_enter": bars[start]["t"], "t_exit": bars[last_i]["t"], "date": bars[last_i]["date"]}


def play_impulse_tenk(by_sym, capital=10_000, min_impulse=2.4):
    cands = []
    for symbol, bars in by_sym.items():
        if len(bars) < 16:
            continue
        for i in range(12, len(bars) - 2):
            ev = tag_bar(bars, i)
            if not ev or ev["type"] != "buyer-entry" or ev["side"] != "buy":
                continue
            med = median_range(bars, i)
            if med <= 0 or bars[i]["range"] < med * min_impulse:
                continue
            fill = take_opposite_open(bars, i, "buy")
            if not fill or not (fill["exit"] > 0):
                continue
            cands.append({"symbol": symbol, **fill, "side": "buy"})
    cands.sort(key=lambda x: (x["t_enter"], x["symbol"]))
    return play_book(cands, capital, "buy")


def play_gap_up_tenk(by_sym, capital=10_000, min_gap=0.003, stop_pct=0.01):
    by_day = {}
    for symbol, bars in by_sym.items():
        prev = None
        for b in bars:
            if prev and prev["c"] > 0 and b["o"] > 0:
                gap = (b["o"] - prev["c"]) / prev["c"]
                if gap >= min_gap:
                    rec = {"symbol": symbol, "date": b["date"], "entry": b["o"], "high": b["h"], "close": b["c"], "gap": gap, "t_enter": b["t"], "t_exit": b["t"] + 1}
                    cur = by_day.get(b["date"])
                    if not cur or rec["gap"] > cur["gap"]:
                        by_day[b["date"]] = rec
            prev = b
    cands = []
    for rec in sorted(by_day.values(), key=lambda x: x["date"]):
        stop = rec["entry"] * (1 + stop_pct)
        exit_px = stop if rec["high"] >= stop else rec["close"]
        cands.append({**rec, "exit": exit_px, "side": "sell"})
    return play_book(cands, capital, "sell")


def play_book(cands, capital, side):
    cash = float(capital)
    busy_until = 0.0
    taken = []
    for c in cands:
        if c["t_enter"] < busy_until:
            continue
        qty = int(cash // c["entry"])
        if qty < 1:
            continue
        charges = angel_equity_mis_rt(c["entry"], c["exit"], qty)
        points = (c["exit"] - c["entry"]) if side == "buy" else (c["entry"] - c["exit"])
        net = round(points * qty - charges["total"], 2)
        cash = round(cash + net, 2)
        busy_until = c["t_exit"]
        taken.append({
            "symbol": c["symbol"], "date": c["date"], "side": side,
            "entry": round(c["entry"], 2), "exit": round(c["exit"], 2),
            "qty": qty, "net": net, "charges": charges["total"],
            "gap": round(c["gap"] * 100, 3) if c.get("gap") is not None else None,
            "cash": cash, "win": net > 0,
        })
    by = {}
    for f in taken:
        d = f["date"]
        by.setdefault(d, {"date": d, "netRs": 0.0, "trades": 0, "green": False})
        by[d]["netRs"] = round(by[d]["netRs"] + f["net"], 2)
        by[d]["trades"] += 1
        by[d]["green"] = by[d]["netRs"] > 0
    days = sorted(by.values(), key=lambda r: r["date"])
    net_rs = round(cash - capital, 2)
    green = sum(1 for d in days if d["green"])
    return {
        "capital_rs": capital,
        "end_rs": cash,
        "net_rs": net_rs,
        "trades": len(taken),
        "wins": sum(1 for t in taken if t["win"]),
        "days": len(days),
        "green_days": green,
        "red_days": len(days) - green,
        "green_pct": round(100 * green / max(1, len(days)), 1),
        "avg_day_rs": round(net_rs / max(1, len(days)), 2),
        "days_ge_250": sum(1 for d in days if d["netRs"] >= 250),
        "min_day_rs": min((d["netRs"] for d in days), default=None),
        "max_day_rs": max((d["netRs"] for d in days), default=None),
        "names": sorted({t["symbol"] for t in taken}),
        "one_stock_at_a_time": True,
        "paper_promoted": False,
        "live_trading": False,
        "sample_fills": taken[:12],
        "day_rows": days[:40],
        "charges_source": "Angel published NSE equity-intraday schedule, not a contract note",
        "execution_is_exchange_fill": False,
    }


def load_nse(path: Path):
    if not path.exists():
        return {}
    raw = json.loads(path.read_text())
    series = raw.get("series") if isinstance(raw, dict) and "series" in raw else raw
    out = {}
    for name, blob in series.items():
        rows = blob["candles"] if isinstance(blob, dict) and "candles" in blob else blob
        bars = parse_nse_rows(rows)
        if bars:
            out[name] = bars
    return out


def write_md(cheap, raised, cash):
    c1 = cheap["otm1_10k"]["pooled"]
    cw = cheap["otm_walk_10k"]["pooled"]
    r30 = raised["atm_30000"]["pooled"]
    r40 = raised["atm_40000"]["pooled"]
    imp = cash["impulse_5m"]
    gap = cash["gap_up_1d"]
    lines = [
        "# Nifty 50 / cash Phase 6D — three vehicles, none promoted",
        "",
        "Cycle: `nifty-50-phase6d-1`.",
        "",
        "**PAPER-TRADING CANDIDATES: NONE.**",
        "",
        "**LIVE TRADING: DISABLED.**",
        "",
        "Phase 1–6C files were not rewritten. Existing ATM strategy rules were not changed. OTM results are not ATM results. Bid/ask and 1-second tape were not invented. Expired December weeklies were not purchased.",
        "",
        "Eligible / mapped / affordable stay separate. Next 5-minute close is not an exchange fill. A green backtest is not a paper sleeve.",
        "",
        "## Track 1 — new cheap-premium spec at ₹10,000 (not ATM)",
        "",
        f"- 1-step OTM next_close: eligible {c1['eligible_signals']}, filled {c1['mapped_and_affordable_next_close']}, status {c1['status']}, net {c1['next_close']['all']['net']}, PF {c1['next_close']['all']['profit_factor']}, OOS net {c1['next_close']['oos']['net']}, avg/day {c1['next_close']['all']['avg_day']}.",
        f"- OTM-walk (100-pt grid, up to 5 steps) next_close: eligible {cw['eligible_signals']}, filled {cw['mapped_and_affordable_next_close']}, status {cw['status']}, net {cw['next_close']['all']['net']}, PF {cw['next_close']['all']['profit_factor']}, OOS net {cw['next_close']['oos']['net']}. Walk is a new spec. A green next_close on n={cw['mapped_and_affordable_next_close']} with no train/val tape is not validation.",
        "- This is a different contract from ATM. It is not a substitute for ATM strategy results.",
        "",
        "## Track 2 — ATM listed replay at raised capital (rules unchanged)",
        "",
        f"- ATM ₹30,000: filled {r30['mapped_and_affordable_next_close']} of {r30['eligible_signals']}, status {r30['status']}, net {r30['next_close']['all']['net']}, PF {r30['next_close']['all']['profit_factor']}, OOS net {r30['next_close']['oos']['net']}, DD {r30['next_close']['all']['max_dd']}.",
        f"- ATM ₹40,000: filled {r40['mapped_and_affordable_next_close']} of {r40['eligible_signals']}, status {r40['status']}, net {r40['next_close']['all']['net']}, PF {r40['next_close']['all']['profit_factor']}, OOS net {r40['next_close']['oos']['net']}, DD {r40['next_close']['all']['max_dd']}.",
        f"- ATM ₹40,000 next_close avg/day {r40['next_close']['all']['avg_day']} is not a sleeve: adverse-bar net {r40['execution_sensitivity']['adverse']['net']}, conservative net {r40['execution_sensitivity']['conservative']['net']}, DD {r40['next_close']['all']['max_dd']}. Listed prints sit late in the window, so most fills land in OOS. Failed because all three execution models are not green.",
        "- 359 eligible ATM signals still have no listed contract at any capital.",
        "",
        "## Track 3 — ₹10,000 cash stocks (cached Angel hist, session was expired so not refreshed)",
        "",
        f"- Strong-impulse (≥2.4×) buyer-entry / opposite-open on 5m ({imp.get('window')}): {imp.get('trades')} fills, {imp.get('green_days')} of {imp.get('days')} days green, avg ₹{imp.get('avg_day_rs')}/day, net ₹{imp.get('net_rs')}, days ≥₹250: {imp.get('days_ge_250')}. 1-second tape: not archived.",
        f"- Sell the day's biggest ≥0.3% gap-up, 1% stop, else close, on 1d ({gap.get('window')}): {gap.get('trades')} fills, {gap.get('green_days')} of {gap.get('days')} days green, avg ₹{gap.get('avg_day_rs')}/day, net ₹{gap.get('net_rs')}, days ≥₹250: {gap.get('days_ge_250')}, min day ₹{gap.get('min_day_rs')}.",
        "- Equity charges are Angel's published intraday card (₹20 or 0.1% min ₹5 per order), not a contract note.",
        "",
        "**PAPER-TRADING CANDIDATES: NONE.**",
        "",
        "**LIVE TRADING: DISABLED.**",
        "",
    ]
    MD.write_text("\n".join(lines))


def run():
    t0 = time.time()
    prior = {name: file_hash(name) for name in PRIOR}
    feas = json.loads(FEAS6B.read_text())
    series = load_option_books()
    for book in series.values():
        book.setdefault("lot", LOT)
    slices = slice_by_strategy(feas)
    all_rows = feas["signal_quotes"]

    cheap = {
        "cycle": "nifty-50-phase6d-1",
        "live_trading": False,
        "paper_trading": False,
        "otm_is_not_atm": True,
        "input": "phase6b signal_quotes immutable",
        "otm1_10k": {"pooled": run_vehicle(all_rows, series, otm1_picker, 10_000, "1-step OTM ₹10k (new spec)")},
        "otm_walk_10k": {"pooled": run_vehicle(all_rows, series, make_walk_picker(10_000), 10_000, "OTM-walk ₹10k (new spec)")},
        "by_strategy": [],
        "paper_trading_candidates": [],
        "final_status": "PAPER-TRADING CANDIDATES: NONE.",
        "live_status": "LIVE TRADING: DISABLED.",
    }
    for name, entry, tf, family, chunk in slices:
        cheap["by_strategy"].append({
            "name": name, "entry": entry, "tf": tf,
            "otm1_10k": run_vehicle(chunk, series, otm1_picker, 10_000, name + " OTM1 10k"),
            "otm_walk_10k": run_vehicle(chunk, series, make_walk_picker(10_000), 10_000, name + " walk 10k"),
        })
        print(f"  cheap {entry}: otm1={cheap['by_strategy'][-1]['otm1_10k']['mapped_and_affordable_next_close']} walk={cheap['by_strategy'][-1]['otm_walk_10k']['mapped_and_affordable_next_close']}", flush=True)

    raised = {
        "cycle": "nifty-50-phase6d-1",
        "live_trading": False,
        "paper_trading": False,
        "atm_rules_changed": False,
        "otm_substituted_into_atm": False,
        "atm_30000": {"pooled": run_vehicle(all_rows, series, atm_picker, 30_000, "ATM ₹30k")},
        "atm_40000": {"pooled": run_vehicle(all_rows, series, atm_picker, 40_000, "ATM ₹40k")},
        "by_strategy": [],
        "paper_trading_candidates": [],
        "final_status": "PAPER-TRADING CANDIDATES: NONE.",
        "live_status": "LIVE TRADING: DISABLED.",
    }
    for name, entry, tf, family, chunk in slices:
        raised["by_strategy"].append({
            "name": name, "entry": entry, "tf": tf,
            "atm_30000": run_vehicle(chunk, series, atm_picker, 30_000, name + " ATM 30k"),
            "atm_40000": run_vehicle(chunk, series, atm_picker, 40_000, name + " ATM 40k"),
        })
        print(f"  raised {entry}: 30k={raised['by_strategy'][-1]['atm_30000']['mapped_and_affordable_next_close']} 40k={raised['by_strategy'][-1]['atm_40000']['mapped_and_affordable_next_close']}", flush=True)

    books_5m = load_nse(NSE_5M)
    books_1d = load_nse(NSE_1D)
    imp = play_impulse_tenk(books_5m) if books_5m else {"trades": 0, "note": "no_5m_cache"}
    if books_5m:
        days5 = sorted({b["date"] for bars in books_5m.values() for b in bars})
        imp["window"] = f"{len(books_5m)} names, {days5[0]} → {days5[-1]}, cached Angel 5m (not refreshed; session expired)"
        imp["one_second_tape"] = "not archived"
        imp["status"] = "FAILED"
    gap = play_gap_up_tenk(books_1d) if books_1d else {"trades": 0, "note": "no_1d_cache"}
    if books_1d:
        days1 = sorted({b["date"] for bars in books_1d.values() for b in bars})
        gap["window"] = f"{len(books_1d)} names, {days1[0]} → {days1[-1]}, cached Angel 1d (not refreshed; session expired)"
        gap["status"] = "FAILED"
        # Daily gap is a calculation on hist, not a validated sleeve. Never paper from this alone.
        if gap["avg_day_rs"] >= 250 and gap["green_pct"] >= 80 and gap["days"] >= 200:
            gap["status"] = "PROMISING"
        else:
            gap["status"] = "FAILED"
    if imp.get("avg_day_rs", 0) >= 250 and imp.get("green_pct", 0) >= 80 and imp.get("days", 0) >= 20:
        imp["status"] = "PROMISING"
    cash = {
        "cycle": "nifty-50-phase6d-1",
        "live_trading": False,
        "paper_trading": False,
        "angel_session_refreshed": False,
        "one_second_tape": "not archived — UNTESTABLE",
        "expired_weeklies_purchased": False,
        "impulse_5m": imp,
        "gap_up_1d": gap,
        "paper_trading_candidates": [],
        "final_status": "PAPER-TRADING CANDIDATES: NONE.",
        "live_status": "LIVE TRADING: DISABLED.",
    }

    cheap["seconds"] = raised["seconds"] = cash["seconds"] = round(time.time() - t0, 1)
    cheap["preserved"] = raised["preserved"] = cash["preserved"] = prior
    CHEAP.write_text(json.dumps(cheap, indent=2, default=str))
    RAISED.write_text(json.dumps(raised, indent=2, default=str))
    CASH.write_text(json.dumps(cash, indent=2, default=str))
    write_md(cheap, raised, cash)

    after = {name: file_hash(name) for name in PRIOR}
    if after != prior:
        raise SystemExit("prior files changed")

    print(json.dumps({
        "seconds": cheap["seconds"],
        "otm1_10k_fills": cheap["otm1_10k"]["pooled"]["mapped_and_affordable_next_close"],
        "otm1_10k_status": cheap["otm1_10k"]["pooled"]["status"],
        "walk_10k_fills": cheap["otm_walk_10k"]["pooled"]["mapped_and_affordable_next_close"],
        "walk_10k_status": cheap["otm_walk_10k"]["pooled"]["status"],
        "atm_30k_fills": raised["atm_30000"]["pooled"]["mapped_and_affordable_next_close"],
        "atm_30k_status": raised["atm_30000"]["pooled"]["status"],
        "atm_40k_fills": raised["atm_40000"]["pooled"]["mapped_and_affordable_next_close"],
        "atm_40k_status": raised["atm_40000"]["pooled"]["status"],
        "impulse_avg_day": imp.get("avg_day_rs"),
        "gap_avg_day": gap.get("avg_day_rs"),
        "paper": 0,
        "prior_ok": True,
    }, indent=2), flush=True)
    return cheap, raised, cash


if __name__ == "__main__":
    run()
