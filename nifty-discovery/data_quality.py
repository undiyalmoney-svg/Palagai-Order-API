#!/usr/bin/env python3
"""Tape quality audit for /tmp/nifty-ohlcv.json. Does not fill gaps. Does not write last-cycle.json."""

from __future__ import annotations

import json
from collections import defaultdict
from datetime import datetime, timedelta
from pathlib import Path

DATA = Path("/tmp/nifty-ohlcv.json")
OUT = Path(__file__).resolve().parent / "last-data-quality.json"

SESSION_OPEN = 9 * 60 + 15
SESSION_CLOSE = 15 * 60 + 30
HOLIDAYS = {"2027-01-01"}

STEP = {
    "nifty-1m": 1,
    "nifty-3m": 3,
    "nifty-5m": 5,
    "nifty-10m": 10,
    "nifty-15m": 15,
    "nifty-30m": 30,
}

EXPECTED_BARS = {
    "nifty-1m": 375,   # 09:15 .. 15:29
    "nifty-3m": 125,
    "nifty-5m": 75,
    "nifty-10m": 38,    # 09:15 .. 15:25
    "nifty-15m": 25,
    "nifty-30m": 13,    # 09:15 .. 15:15
}


def parse(iso: str) -> datetime:
    return datetime.fromisoformat(iso)


def hm(dt: datetime) -> int:
    return dt.hour * 60 + dt.minute


def audit_key(key: str, rows: list) -> dict:
    step = STEP[key]
    stamps = []
    dups = 0
    seen = set()
    bad_ohlc = 0
    tz_ok = 0
    tz_bad = 0
    vol_pos = 0
    by_day = defaultdict(list)
    for row in rows:
        iso = str(row[0])
        dt = parse(iso)
        if iso in seen:
            dups += 1
        seen.add(iso)
        if iso.endswith("+05:30"):
            tz_ok += 1
        else:
            tz_bad += 1
        o, h, l, c, v = float(row[1]), float(row[2]), float(row[3]), float(row[4]), float(row[5] or 0)
        if not (h >= max(o, c, l) and l <= min(o, c, h) and o > 0 and c > 0):
            bad_ohlc += 1
        if v > 0:
            vol_pos += 1
        stamps.append(dt)
        by_day[dt.date().isoformat()].append((dt, o, h, l, c, v, iso))

    missing_in_session = 0
    incomplete_days = []
    holiday_days = []
    first_hm_odd = []
    last_hm_odd = []
    for d, bars in sorted(by_day.items()):
        bars.sort(key=lambda x: x[0])
        if d in HOLIDAYS:
            holiday_days.append({"date": d, "bars": len(bars)})
            continue
        first, last = bars[0][0], bars[-1][0]
        if hm(first) != SESSION_OPEN:
            first_hm_odd.append({"date": d, "first": bars[0][6], "hm": hm(first)})
        expect_last = SESSION_CLOSE if key != "nifty-30m" else 15 * 60 + 15
        if key == "nifty-10m":
            expect_last = 15 * 60 + 25
        if key == "nifty-1m":
            expect_last = 15 * 60 + 29
        if hm(last) != expect_last and hm(last) != SESSION_CLOSE:
            last_hm_odd.append({"date": d, "last": bars[-1][6], "hm": hm(last)})
        # count gaps inside session, do not fill
        for a, b in zip(bars, bars[1:]):
            delta = int((b[0] - a[0]).total_seconds() // 60)
            if delta > step:
                missing_in_session += (delta // step) - 1
        exp = EXPECTED_BARS[key]
        if len(bars) < exp * 0.9:
            incomplete_days.append({"date": d, "bars": len(bars), "expected": exp})

    return {
        "raw_candles": len(rows),
        "first": rows[0][0] if rows else None,
        "last": rows[-1][0] if rows else None,
        "sessions": len(by_day),
        "duplicates": dups,
        "tz_plus0530": tz_ok,
        "tz_other": tz_bad,
        "bad_ohlc": bad_ohlc,
        "volume_gt_0": vol_pos,
        "volume_eq_0": len(rows) - vol_pos,
        "missing_bars_inside_sessions": missing_in_session,
        "holiday_sessions_in_file": holiday_days,
        "sessions_not_starting_0915": first_hm_odd[:8],
        "n_sessions_not_starting_0915": len(first_hm_odd),
        "sessions_odd_last_bar": last_hm_odd[:8],
        "n_sessions_odd_last": len(last_hm_odd),
        "incomplete_sessions": incomplete_days[:12],
        "n_incomplete": len(incomplete_days),
    }


def resample_ohlc(bars_1m, minutes: int):
    """Build higher TF from 1m without filling gaps. Bucket by session minute."""
    buckets = defaultdict(list)
    for dt, o, h, l, c, v, iso in bars_1m:
        minute = hm(dt)
        # NSE buckets start 09:15
        off = minute - SESSION_OPEN
        if off < 0:
            continue
        bucket = SESSION_OPEN + (off // minutes) * minutes
        key = (dt.date().isoformat(), bucket)
        buckets[key].append((dt, o, h, l, c))
    out = {}
    for key, xs in buckets.items():
        xs.sort()
        o, h, l, c = xs[0][1], max(x[2] for x in xs), min(x[3] for x in xs), xs[-1][4]
        out[key] = (o, h, l, c, len(xs))
    return out


def compare_resample(raw: dict) -> dict:
    """Where 1m overlaps 5m/15m, compare native bars vs 1m resample. No fill."""
    one = raw.get("nifty-1m") or []
    parsed = []
    for row in one:
        dt = parse(row[0])
        parsed.append((dt, float(row[1]), float(row[2]), float(row[3]), float(row[4]), float(row[5] or 0), row[0]))
    out = {}
    for tf, minutes in (("nifty-5m", 5), ("nifty-15m", 15), ("nifty-30m", 30)):
        built = resample_ohlc(parsed, minutes)
        native = {}
        for row in raw.get(tf) or []:
            dt = parse(row[0])
            native[(dt.date().isoformat(), hm(dt))] = (float(row[1]), float(row[2]), float(row[3]), float(row[4]))
        overlap = 0
        match = 0
        mismatch = []
        incomplete_1m = 0
        for key, nat in native.items():
            if key not in built:
                continue
            overlap += 1
            o, h, l, c, n = built[key]
            if n < minutes * 0.6:
                incomplete_1m += 1
            if abs(o - nat[0]) < 0.05 and abs(h - nat[1]) < 0.05 and abs(l - nat[2]) < 0.05 and abs(c - nat[3]) < 0.05:
                match += 1
            elif len(mismatch) < 6:
                mismatch.append({"key": f"{key[0]} {key[1]//60:02d}:{key[1]%60:02d}", "native": nat, "from_1m": (o, h, l, c), "1m_bars": n})
        out[tf] = {
            "overlap_bars": overlap,
            "ohlc_match": match,
            "match_pct": round(100 * match / overlap, 2) if overlap else None,
            "incomplete_1m_buckets": incomplete_1m,
            "mismatch_sample": mismatch,
            "note": "1m series starts 2026-12-02 13:00 so overlap is only the last ~21 sessions.",
        }
    return out


def main():
    raw = json.loads(DATA.read_text())
    tfs = {k: audit_key(k, v) for k, v in raw.items()}
    report = {
        "cycle": "nifty-50-data-quality-1",
        "file": str(DATA),
        "fetch_script": "/tmp/fetch-nifty.js (Angel getCandleData on droplet /var/www/Palagai-Order-API). Not previously committed in git.",
        "api": "https://apiconnect.angelone.in/rest/secure/angelbroking/historical/v1/getCandleData",
        "token": "99926000",
        "exchange": "NSE",
        "requested_in_fetch_script": {
            "nifty-1m": "ONE_MINUTE from 2026-12-01 09:15",
            "nifty-3m": "THREE_MINUTE from 2026-10-01 09:15",
            "nifty-5m": "FIVE_MINUTE from 2026-07-01 09:15",
            "nifty-10m": "TEN_MINUTE from 2026-04-01 09:15",
            "nifty-15m": "FIFTEEN_MINUTE from 2026-01-02 09:15",
            "nifty-30m": "THIRTY_MINUTE from 2025-07-01 09:15",
        },
        "why_1m_starts_mid_session": (
            "Fetch asked for 2026-12-01 09:15 but Angel returned 8000 bars ending 2027-01-01 15:29. "
            "8000 one-minute bars ≈ 21.3 sessions × 375, so the window is truncated at the API cap and starts 2026-12-02 13:00."
        ),
        "update_frequency": "UNKNOWN — one-shot fetch to /tmp, not a scheduled job in this repo.",
        "timezone": "timestamps are ISO with +05:30 (IST). parse_bars keeps 09:15–15:30 IST.",
        "volume": "Index volume is 0 on every bar. Do not treat as genuine volume.",
        "silent_fill": False,
        "timeframes": tfs,
        "resample_check": compare_resample(raw),
        "option_data_in_this_file": False,
    }
    OUT.write_text(json.dumps(report, indent=2))
    print(json.dumps({k: report[k] for k in ("fetch_script", "why_1m_starts_mid_session", "volume", "resample_check")}, indent=2))
    for k, v in tfs.items():
        print(
            f"{k}: n={v['raw_candles']} dups={v['duplicates']} bad_ohlc={v['bad_ohlc']} "
            f"missing={v['missing_bars_inside_sessions']} incomplete={v['n_incomplete']} "
            f"not_0915={v['n_sessions_not_starting_0915']} vol>0={v['volume_gt_0']}",
            flush=True,
        )
    return report


if __name__ == "__main__":
    main()
