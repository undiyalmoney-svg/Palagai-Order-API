"""Session indicators for Nifty 50 index bars. Index volume from Angel is 0 — VWAP is equal-weight typical price."""

from __future__ import annotations

from datetime import datetime
from typing import Any

import numpy as np

HOLIDAYS = {"2027-01-01"}


def _ema(x: np.ndarray, n: int) -> np.ndarray:
    out = np.full_like(x, np.nan, dtype=float)
    if len(x) < n:
        return out
    k = 2.0 / (n + 1)
    out[n - 1] = np.mean(x[:n])
    for i in range(n, len(x)):
        out[i] = x[i] * k + out[i - 1] * (1 - k)
    return out


def _rma(x: np.ndarray, n: int) -> np.ndarray:
    out = np.full_like(x, np.nan, dtype=float)
    if len(x) < n:
        return out
    out[n - 1] = np.mean(x[:n])
    for i in range(n, len(x)):
        out[i] = (out[i - 1] * (n - 1) + x[i]) / n
    return out


def _rsi(c: np.ndarray, n: int = 14) -> np.ndarray:
    d = np.diff(c, prepend=c[0])
    up = np.where(d > 0, d, 0.0)
    dn = np.where(d < 0, -d, 0.0)
    au, ad = _rma(up, n), _rma(dn, n)
    rs = np.divide(au, ad, out=np.zeros_like(au), where=ad > 0)
    return 100.0 - 100.0 / (1.0 + rs)


def _atr(h, l, c, n=14):
    prev = np.roll(c, 1)
    prev[0] = c[0]
    tr = np.maximum(h - l, np.maximum(np.abs(h - prev), np.abs(l - prev)))
    return _rma(tr, n), tr


def _adx(h, l, c, n=14):
    up = h - np.roll(h, 1)
    dn = np.roll(l, 1) - l
    up[0] = dn[0] = 0
    plus_dm = np.where((up > dn) & (up > 0), up, 0.0)
    minus_dm = np.where((dn > up) & (dn > 0), dn, 0.0)
    atr, _ = _atr(h, l, c, n)
    plus_di = 100 * np.divide(_rma(plus_dm, n), atr, out=np.zeros_like(atr), where=atr > 0)
    minus_di = 100 * np.divide(_rma(minus_dm, n), atr, out=np.zeros_like(atr), where=atr > 0)
    dx = 100 * np.abs(plus_di - minus_di) / np.clip(plus_di + minus_di, 1e-9, None)
    return _rma(dx, n), plus_di, minus_di


def _macd(c, f=12, s=26, sig=9):
    macd = _ema(c, f) - _ema(c, s)
    signal = _ema(np.nan_to_num(macd, nan=0.0), sig)
    return macd, signal, macd - signal


def _stoch(h, l, c, n=14, d=3):
    hh = np.array([np.max(h[max(0, i - n + 1) : i + 1]) for i in range(len(c))], dtype=float)
    ll = np.array([np.min(l[max(0, i - n + 1) : i + 1]) for i in range(len(c))], dtype=float)
    k = 100 * np.divide(c - ll, hh - ll, out=np.zeros_like(c), where=(hh - ll) > 0)
    ds = np.convolve(k, np.ones(d) / d, mode="full")[: len(k)]
    return k, ds


def _swing(h, l, left=3):
    sh = np.full(len(h), np.nan)
    sl = np.full(len(l), np.nan)
    last_h, last_l = h[0], l[0]
    for i in range(left, len(h) - left):
        if h[i] == np.max(h[i - left : i + left + 1]):
            last_h = h[i]
        if l[i] == np.min(l[i - left : i + left + 1]):
            last_l = l[i]
        sh[i] = last_h
        sl[i] = last_l
    sh[:left] = last_h
    sl[:left] = last_l
    sh[-left:] = last_h
    sl[-left:] = last_l
    return sh, sl


def parse_bars(rows: list) -> list[dict[str, Any]]:
    bars = []
    for row in rows:
        iso = str(row[0])
        if iso.startswith("2027-01-01"):
            continue
        dt = datetime.fromisoformat(iso)
        hm = dt.hour * 60 + dt.minute
        if hm < 9 * 60 + 15 or hm > 15 * 60 + 30:
            continue
        o, h, l, c = float(row[1]), float(row[2]), float(row[3]), float(row[4])
        if not (o > 0 and h > 0 and l > 0 and c > 0):
            continue
        bars.append(
            {
                "iso": iso,
                "t": dt,
                "date": dt.date().isoformat(),
                "weekday": dt.strftime("%a"),
                "hm": hm,
                "o": o,
                "h": h,
                "l": l,
                "c": c,
                "v": float(row[5] or 0),
            }
        )
    return bars


def enrich(bars: list[dict[str, Any]]) -> list[dict[str, Any]]:
    if len(bars) < 60:
        return bars
    o = np.array([b["o"] for b in bars], dtype=float)
    h = np.array([b["h"] for b in bars], dtype=float)
    l = np.array([b["l"] for b in bars], dtype=float)
    c = np.array([b["c"] for b in bars], dtype=float)
    ema9, ema21, ema20, ema50 = _ema(c, 9), _ema(c, 21), _ema(c, 20), _ema(c, 50)
    ema5, ema8, ema10 = _ema(c, 5), _ema(c, 8), _ema(c, 10)
    ema12, ema13, ema26 = _ema(c, 12), _ema(c, 13), _ema(c, 26)
    rsi = _rsi(c, 14)
    atr, tr = _atr(h, l, c, 14)
    atr7, _ = _atr(h, l, c, 7)
    atr21, _ = _atr(h, l, c, 21)
    adx, pdi, mdi = _adx(h, l, c, 14)
    macd, macds, macdh = _macd(c)
    mid = _ema(c, 20)
    bb_std = np.array([np.std(c[max(0, i - 19) : i + 1]) if i >= 19 else np.nan for i in range(len(c))])
    bb_up, bb_lo = mid + 2 * bb_std, mid - 2 * bb_std
    bb_w = (bb_up - bb_lo) / np.clip(mid, 1e-9, None)
    stoch_k, stoch_d = _stoch(h, l, c)
    sh, sl = _swing(h, l, 3)

    # Supertrend (ATR*3)
    st = np.full(len(c), np.nan)
    st_dir = np.ones(len(c))
    for i in range(1, len(c)):
        if not np.isfinite(atr[i]):
            continue
        hl2 = (h[i] + l[i]) / 2
        upper = hl2 + 3 * atr[i]
        lower = hl2 - 3 * atr[i]
        if i == 1 or not np.isfinite(st[i - 1]):
            st[i] = lower
            st_dir[i] = 1
            continue
        prev = st[i - 1]
        d = st_dir[i - 1]
        if d > 0:
            st[i] = max(lower, prev) if c[i - 1] > prev else lower
            st_dir[i] = 1 if c[i] >= st[i] else -1
            if st_dir[i] < 0:
                st[i] = upper
        else:
            st[i] = min(upper, prev) if c[i - 1] < prev else upper
            st_dir[i] = -1 if c[i] <= st[i] else 1
            if st_dir[i] > 0:
                st[i] = lower

    # session VWAP (equal weight), OR, PDH/PDL
    vwap = np.full(len(c), np.nan)
    or15h = np.full(len(c), np.nan)
    or15l = np.full(len(c), np.nan)
    or30h = np.full(len(c), np.nan)
    or30l = np.full(len(c), np.nan)
    pdh = np.full(len(c), np.nan)
    pdl = np.full(len(c), np.nan)
    pdc = np.full(len(c), np.nan)
    ses_h = np.full(len(c), np.nan)
    ses_l = np.full(len(c), np.nan)
    z_vwap = np.full(len(c), np.nan)
    by_date: dict[str, list[int]] = {}
    for i, b in enumerate(bars):
        by_date.setdefault(b["date"], []).append(i)
    dates = sorted(by_date)
    prev_hi = prev_lo = prev_cl = np.nan
    for d in dates:
        idxs = by_date[d]
        typ = []
        hi = lo = None
        or15_hi = or15_lo = or30_hi = or30_lo = None
        for j, i in enumerate(idxs):
            hm = bars[i]["hm"]
            hi = bars[i]["h"] if hi is None else max(hi, bars[i]["h"])
            lo = bars[i]["l"] if lo is None else min(lo, bars[i]["l"])
            ses_h[i], ses_l[i] = hi, lo
            tp = (bars[i]["h"] + bars[i]["l"] + bars[i]["c"]) / 3
            typ.append(tp)
            vwap[i] = float(np.mean(typ))
            diffs = [bars[idxs[k]]["c"] - vwap[idxs[k]] for k in range(j + 1)]
            if len(diffs) >= 6:
                sd = float(np.std(diffs))
                z_vwap[i] = diffs[-1] / sd if sd > 1e-9 else 0.0
            if hm < 9 * 60 + 30:
                or15_hi = bars[i]["h"] if or15_hi is None else max(or15_hi, bars[i]["h"])
                or15_lo = bars[i]["l"] if or15_lo is None else min(or15_lo, bars[i]["l"])
            if hm < 9 * 60 + 45:
                or30_hi = bars[i]["h"] if or30_hi is None else max(or30_hi, bars[i]["h"])
                or30_lo = bars[i]["l"] if or30_lo is None else min(or30_lo, bars[i]["l"])
            or15h[i], or15l[i] = or15_hi if or15_hi else np.nan, or15_lo if or15_lo else np.nan
            or30h[i], or30l[i] = or30_hi if or30_hi else np.nan, or30_lo if or30_lo else np.nan
            pdh[i], pdl[i], pdc[i] = prev_hi, prev_lo, prev_cl
        prev_hi, prev_lo, prev_cl = hi, lo, bars[idxs[-1]]["c"]

    body = np.abs(c - o)
    rng = h - l
    day_open = np.full(len(c), np.nan)
    for idxs in by_date.values():
        o0 = bars[idxs[0]]["o"]
        for i in idxs:
            day_open[i] = o0
    for i, b in enumerate(bars):
        b.update(
            {
                "i": i,
                "ema5": float(ema5[i]) if np.isfinite(ema5[i]) else None,
                "ema8": float(ema8[i]) if np.isfinite(ema8[i]) else None,
                "ema9": float(ema9[i]) if np.isfinite(ema9[i]) else None,
                "ema10": float(ema10[i]) if np.isfinite(ema10[i]) else None,
                "ema12": float(ema12[i]) if np.isfinite(ema12[i]) else None,
                "ema13": float(ema13[i]) if np.isfinite(ema13[i]) else None,
                "ema20": float(ema20[i]) if np.isfinite(ema20[i]) else None,
                "ema21": float(ema21[i]) if np.isfinite(ema21[i]) else None,
                "ema26": float(ema26[i]) if np.isfinite(ema26[i]) else None,
                "ema50": float(ema50[i]) if np.isfinite(ema50[i]) else None,
                "rsi": float(rsi[i]) if np.isfinite(rsi[i]) else None,
                "atr": float(atr[i]) if np.isfinite(atr[i]) else None,
                "atr7": float(atr7[i]) if np.isfinite(atr7[i]) else None,
                "atr21": float(atr21[i]) if np.isfinite(atr21[i]) else None,
                "tr": float(tr[i]),
                "adx": float(adx[i]) if np.isfinite(adx[i]) else None,
                "pdi": float(pdi[i]) if np.isfinite(pdi[i]) else None,
                "mdi": float(mdi[i]) if np.isfinite(mdi[i]) else None,
                "macd": float(macd[i]) if np.isfinite(macd[i]) else None,
                "macds": float(macds[i]) if np.isfinite(macds[i]) else None,
                "macdh": float(macdh[i]) if np.isfinite(macdh[i]) else None,
                "bb_mid": float(mid[i]) if np.isfinite(mid[i]) else None,
                "bb_up": float(bb_up[i]) if np.isfinite(bb_up[i]) else None,
                "bb_lo": float(bb_lo[i]) if np.isfinite(bb_lo[i]) else None,
                "bb_w": float(bb_w[i]) if np.isfinite(bb_w[i]) else None,
                "stoch_k": float(stoch_k[i]),
                "stoch_d": float(stoch_d[i]),
                "swing_h": float(sh[i]) if np.isfinite(sh[i]) else b["h"],
                "swing_l": float(sl[i]) if np.isfinite(sl[i]) else b["l"],
                "st": float(st[i]) if np.isfinite(st[i]) else None,
                "st_dir": int(st_dir[i]),
                "vwap": float(vwap[i]) if np.isfinite(vwap[i]) else None,
                "or15_h": float(or15h[i]) if np.isfinite(or15h[i]) else None,
                "or15_l": float(or15l[i]) if np.isfinite(or15l[i]) else None,
                "or30_h": float(or30h[i]) if np.isfinite(or30h[i]) else None,
                "or30_l": float(or30l[i]) if np.isfinite(or30l[i]) else None,
                "pdh": float(pdh[i]) if np.isfinite(pdh[i]) else None,
                "pdl": float(pdl[i]) if np.isfinite(pdl[i]) else None,
                "pdc": float(pdc[i]) if np.isfinite(pdc[i]) else None,
                "day_open": float(day_open[i]) if np.isfinite(day_open[i]) else b["o"],
                "gap_pct": (
                    float((day_open[i] - pdc[i]) / pdc[i] * 100)
                    if np.isfinite(day_open[i]) and np.isfinite(pdc[i]) and pdc[i]
                    else None
                ),
                "ses_h": float(ses_h[i]) if np.isfinite(ses_h[i]) else b["h"],
                "ses_l": float(ses_l[i]) if np.isfinite(ses_l[i]) else b["l"],
                "z_vwap": float(z_vwap[i]) if np.isfinite(z_vwap[i]) else None,
                "body": float(body[i]),
                "range": float(rng[i]),
                "bull": c[i] > o[i],
                "bear": c[i] < o[i],
            }
        )
    return bars
