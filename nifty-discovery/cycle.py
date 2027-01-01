#!/usr/bin/env python3
"""Independent Nifty 50 discovery cycle. Paper only. Never live-trades."""

from __future__ import annotations

import json
import sqlite3
import sys
import time
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))

from engine import backtest, metrics  # noqa: E402
from hypotheses import generate  # noqa: E402
from indicators import enrich, parse_bars  # noqa: E402

DATA = Path("/tmp/nifty-ohlcv.json")
DB = Path("/tmp/nifty-discovery.sqlite")
OUT = ROOT / "last-cycle.json"
TF_KEY = {
    "1m": "nifty-1m",
    "3m": "nifty-3m",
    "5m": "nifty-5m",
    "10m": "nifty-10m",
    "15m": "nifty-15m",
    "30m": "nifty-30m",
}


def split_days(days: list[str]) -> tuple[set[str], set[str], set[str]]:
    n = len(days)
    a = max(1, int(n * 0.6))
    b = max(a + 1, int(n * 0.8))
    return set(days[:a]), set(days[a:b]), set(days[b:])


def filter_trades(trades, dates: set[str]):
    return [t for t in trades if t["date"] in dates]


def status_of(train, val, oos) -> str:
    if oos["trades"] < 12 or oos["net"] <= 0 or oos["profit_factor"] < 1.05:
        return "FAILED"
    if train["net"] <= 0 or val["net"] <= 0:
        return "FAILED"
    if oos["win_rate"] > 75 or oos["profit_factor"] > 6:
        return "FAILED"
    if oos["avg_day"] >= 50 and 1.2 <= oos["profit_factor"] <= 4 and oos["trades"] >= 20 and oos["max_dd"] > -4000:
        if train["avg_day"] > 0 and val["avg_day"] > 0:
            return "HISTORICALLY VALIDATED"
    return "PROMISING"


def rank_score(r: dict) -> float:
    oos = r["oos"]
    if oos["trades"] < 8:
        return -1e9
    base = (
        oos["avg_day"] * 2
        + oos["profit_factor"] * 40
        + oos["net"] / 100
        + oos["max_dd"] / 20
        - abs(oos["avg_day"] - r["train"]["avg_day"]) * 0.3
    )
    if r["status"] == "HISTORICALLY VALIDATED":
        return base + 50_000
    if r["status"] == "PROMISING":
        return base + 10_000
    return base - 10_000


def load_books(path: Path) -> dict[str, list]:
    raw = json.loads(path.read_text())
    books = {}
    for tf, key in TF_KEY.items():
        rows = raw.get(key) or []
        bars = enrich(parse_bars(rows))
        books[tf] = bars
        days = sorted({b["date"] for b in bars})
        print(f"  {tf}: {len(bars)} bars, {len(days)} sessions, {days[0] if days else '-'} → {days[-1] if days else '-'}", flush=True)
    return books


def run(limit: int | None = None) -> dict:
    t0 = time.time()
    hyps = generate()
    if limit:
        hyps = hyps[:limit]
    print(f"hypotheses {len(hyps)} unique fingerprints", flush=True)
    books = load_books(DATA)
    days_by_tf = {tf: sorted({b["date"] for b in bars}) for tf, bars in books.items()}
    results = []
    for n, h in enumerate(hyps, 1):
        bars = books[h["tf"]]
        days = days_by_tf[h["tf"]]
        train_d, val_d, oos_d = split_days(days)
        trades = backtest(bars, h)
        rec = {
            "id": h["id"],
            "name": h["name"],
            "family": h["family"],
            "tf": h["tf"],
            "entry": h["entry"],
            "confirm": h["confirm"],
            "stop": h["stop"],
            "target": h["target"],
            "side": h["side"],
            "sample": {"from": days[0], "to": days[-1], "sessions": len(days)},
            "train": metrics(filter_trades(trades, train_d), sorted(train_d)),
            "val": metrics(filter_trades(trades, val_d), sorted(val_d)),
            "oos": metrics(filter_trades(trades, oos_d), sorted(oos_d)),
            "all": metrics(trades, days),
        }
        rec["status"] = status_of(rec["train"], rec["val"], rec["oos"])
        rec["score"] = round(rank_score(rec), 2)
        rec["executable_at_10k"] = True
        rec["vehicle"] = "modelled 1-lot Nifty ATM option, delta 0.50, lot 65"
        rec["not_live_validated"] = True
        results.append(rec)
        if n % 20 == 0 or n == len(hyps):
            print(f"  tested {n}/{len(hyps)}", flush=True)

    results.sort(key=lambda r: r["score"], reverse=True)
    counts = defaultdict(int)
    for r in results:
        counts[r["status"]] += 1
        counts["family:" + r["family"]] += 1

    top = results[:10]
    best = next((r for r in results if r["oos"]["avg_day"] > 0), results[0] if results else None)
    report = {
        "cycle": "nifty-50-intraday-1",
        "ran_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "seconds": round(time.time() - t0, 1),
        "generated": len(hyps),
        "tested": len(results),
        "failed": counts["FAILED"],
        "promising": counts["PROMISING"],
        "historically_validated": counts["HISTORICALLY VALIDATED"],
        "paper_trading": 0,
        "live_validated": 0,
        "target_avg_day_rs": 250,
        "capital_rs": 10_000,
        "vehicle": "1-lot modelled Nifty ATM option (delta 0.50). Nifty futures 1 lot is not executable at ₹10,000 (margin). Index volume is 0 so volume rules use range expansion.",
        "limitations": [
            "Option P&L is modelled from index points, not listed option prints.",
            "Angel 1m history starts mid-session 2026-12-02 (8000-bar cap).",
            "2027-01-01 holiday bars dropped.",
            "Same-bar stop and target fills the stop (conservative).",
            "Never live-validated. Never a guaranteed live profit.",
        ],
        "unexplored": [
            "Listed option chain premiums / Greeks",
            "Nifty futures with real SPAN margin",
            "Bayesian / walk-forward parameter search on PROMISING cells",
            "Expiry-day vs non-expiry split on a longer 1m archive",
        ],
        "family_counts": {k.split(":", 1)[1]: counts[k] for k in counts if k.startswith("family:")},
        "leaderboard": [
            {
                "rank": i + 1,
                "name": r["name"],
                "family": r["family"],
                "tf": r["tf"],
                "win_rate": r["oos"]["win_rate"],
                "profit_factor": r["oos"]["profit_factor"],
                "avg_day": r["oos"]["avg_day"],
                "max_dd": r["oos"]["max_dd"],
                "trades": r["oos"]["trades"],
                "status": r["status"],
                "all_avg_day": r["all"]["avg_day"],
                "all_net": r["all"]["net"],
                "costs": r["all"]["costs"],
            }
            for i, r in enumerate(top)
        ],
        "best": best,
        "rejected_sample": [
            {"name": r["name"], "family": r["family"], "tf": r["tf"], "oos_avg_day": r["oos"]["avg_day"], "oos_net": r["oos"]["net"], "status": r["status"]}
            for r in results
            if r["status"] == "FAILED"
        ][:15],
        "all": [
            {
                "id": r["id"],
                "name": r["name"],
                "family": r["family"],
                "tf": r["tf"],
                "status": r["status"],
                "score": r["score"],
                "oos": r["oos"],
                "train": {"net": r["train"]["net"], "avg_day": r["train"]["avg_day"], "trades": r["train"]["trades"]},
                "val": {"net": r["val"]["net"], "avg_day": r["val"]["avg_day"], "trades": r["val"]["trades"]},
            }
            for r in results
        ],
    }
    OUT.write_text(json.dumps(report, indent=2))
    _write_db(results)
    print(json.dumps({k: report[k] for k in ("tested", "failed", "promising", "historically_validated", "seconds", "leaderboard")}, indent=2))
    return report


def _write_db(results):
    DB.parent.mkdir(parents=True, exist_ok=True)
    con = sqlite3.connect(DB)
    con.execute(
        """CREATE TABLE IF NOT EXISTS strategies (
        id TEXT PRIMARY KEY, name TEXT, family TEXT, tf TEXT, status TEXT,
        oos_avg_day REAL, oos_net REAL, oos_pf REAL, oos_trades INTEGER, payload TEXT)"""
    )
    con.execute("DELETE FROM strategies")
    for r in results:
        con.execute(
            "INSERT INTO strategies VALUES (?,?,?,?,?,?,?,?,?,?)",
            (
                r["id"],
                r["name"],
                r["family"],
                r["tf"],
                r["status"],
                r["oos"]["avg_day"],
                r["oos"]["net"],
                r["oos"]["profit_factor"],
                r["oos"]["trades"],
                json.dumps(r),
            ),
        )
    con.commit()
    con.close()


if __name__ == "__main__":
    lim = None
    if "--limit" in sys.argv:
        lim = int(sys.argv[sys.argv.index("--limit") + 1])
    run(limit=lim)
