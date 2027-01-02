""">=100 unique Nifty 50 intraday fingerprints. Fingerprint = family|entry|confirm|stop|target|tf|side."""

from __future__ import annotations

ENTRIES = [
    ("orb15", "breakout", "Opening range 15m break"),
    ("orb30", "breakout", "Opening range 30m break"),
    ("pdh", "breakout", "Previous day high break"),
    ("pdl", "breakout", "Previous day low break"),
    ("first15", "breakout", "First 15-minute break"),
    ("consol_break", "breakout", "Consolidation breakout"),
    ("range_exp", "breakout", "Range-expansion breakout"),
    ("squeeze_break", "breakout", "Bollinger squeeze breakout"),
    ("inside_break", "breakout", "Inside bar breakout"),
    ("range_break", "breakout", "Multi-candle resistance/support break"),
    ("failed_break", "breakout", "Failed breakout reversal"),
    ("ema9_21", "trend", "EMA 9/21 crossover"),
    ("ema20_50", "trend", "EMA 20/50 crossover"),
    ("vwap_trend", "trend", "VWAP trend following"),
    ("supertrend", "trend", "Supertrend flip"),
    ("hh_hl", "trend", "Higher high higher low"),
    ("lh_ll", "trend", "Lower high lower low"),
    ("pullback", "trend", "Trend pullback to EMA21"),
    ("ma_retest", "trend", "EMA20 retest"),
    ("adx_trend", "trend", "ADX trend strength"),
    ("macd", "trend", "MACD histogram flip"),
    ("rsi_os", "reversal", "RSI oversold reversal"),
    ("rsi_ob", "reversal", "RSI overbought reversal"),
    ("bb_rev", "reversal", "Bollinger band reversal"),
    ("double_top", "reversal", "Double top"),
    ("double_bot", "reversal", "Double bottom"),
    ("support_rej", "reversal", "PDL support rejection"),
    ("resist_rej", "reversal", "PDH resistance rejection"),
    ("vwap_mr", "reversal", "VWAP mean reversion"),
    ("engulf", "candle", "Engulfing"),
    ("hammer", "candle", "Hammer"),
    ("shooting", "candle", "Shooting star"),
    ("inv_hammer", "candle", "Inverted hammer"),
    ("hanging", "candle", "Hanging man"),
    ("morning", "candle", "Morning star"),
    ("evening", "candle", "Evening star"),
    ("outside", "candle", "Outside bar"),
    ("soldiers", "candle", "Three white soldiers"),
    ("crows", "candle", "Three black crows"),
    ("doji", "candle", "Doji reversal"),
    ("pin", "candle", "Pin bar"),
    ("marubozu", "candle", "Marubozu"),
    ("liq_sweep", "smc", "Liquidity sweep"),
    ("stop_hunt", "smc", "Stop hunt reversal"),
    ("bos", "smc", "Break of structure"),
    ("choch", "smc", "Change of character"),
    ("ob_retest", "smc", "Order block retest"),
    ("fvg", "smc", "Fair value gap"),
    ("eq_high_sweep", "smc", "Equal high liquidity sweep"),
    ("eq_low_sweep", "smc", "Equal low liquidity sweep"),
    ("pd_liq_sweep", "smc", "Previous day liquidity sweep"),
    ("failed_bos", "smc", "Failed structure breakout"),
    ("rsi_vwap", "combo", "RSI + VWAP"),
    ("rsi_ema", "combo", "RSI + EMA"),
    ("macd_ema", "combo", "MACD + EMA"),
    ("st_rsi", "combo", "Supertrend + RSI"),
    ("bb_rsi", "combo", "Bollinger + RSI"),
    ("adx_ema", "combo", "ADX + EMA"),
    ("vwap_exp", "combo", "VWAP + range expansion"),
    ("atr_pa", "combo", "ATR + price action"),
    ("stoch_rsi", "combo", "Stochastic + RSI"),
    ("ema_vol_candle", "combo", "EMA + expansion + candle flip"),
    ("vwap_engulf_exp", "combo", "VWAP pullback + engulfing + expansion"),
    ("pdl_rsi_ema", "combo", "PDL sweep + RSI + EMA"),
    ("ema_inside_atr", "combo", "EMA trend + inside bar + ATR stop"),
]

STOPS = ["atr1.2", "atr1.5", "atr2", "swing", "candle", "or_opp"]
TARGETS = ["rr1", "rr1.25", "rr1.5", "rr2", "rr3", "eod"]
CONFIRMS = ["none", "ema21", "rsi50", "adx20", "vwap", "expand"]
TFS = ["1m", "3m", "5m", "10m", "15m", "30m"]


def fingerprint(h: dict) -> str:
    return "|".join(
        [
            h["family"],
            h["entry"],
            h.get("confirm") or "none",
            h["stop"],
            h["target"],
            h["tf"],
            h.get("side") or "both",
        ]
    )


def generate() -> list[dict]:
    out = []
    seen = set()
    # Primary: every unique entry on 5m and 15m with rotating risk/exit — 130 rows.
    for i, (entry, family, name) in enumerate(ENTRIES):
        for j, tf in enumerate(("5m", "15m")):
            stop = STOPS[(i + j) % len(STOPS)]
            target = TARGETS[(i * 2 + j) % len(TARGETS)]
            confirm = CONFIRMS[(i + 2 * j) % len(CONFIRMS)]
            side = "both"
            if entry in ("pdl", "rsi_os", "double_bot", "hammer", "morning", "eq_low_sweep"):
                side = "long"
            if entry in ("pdh", "rsi_ob", "double_top", "shooting", "evening", "eq_high_sweep"):
                side = "short"
            h = {
                "name": f"{name} / {tf} / {stop} / {target}",
                "family": family,
                "entry": entry,
                "confirm": confirm,
                "stop": stop,
                "target": target,
                "tf": tf,
                "side": side,
                "max_trades": 2 if family == "breakout" else 3,
                "max_day_loss": -400,
            }
            fp = fingerprint(h)
            if fp in seen:
                continue
            seen.add(fp)
            h["id"] = fp
            out.append(h)
    # Extra coverage on remaining timeframes for entries that are not ORB clones.
    extra_entries = [e for e in ENTRIES if e[0] not in ("orb15", "first15", "orb30")]
    for k, tf in enumerate(("1m", "3m", "10m", "30m")):
        for i, (entry, family, name) in enumerate(extra_entries[:12]):
            stop = STOPS[(i + k + 1) % len(STOPS)]
            target = TARGETS[(i + k + 2) % len(TARGETS)]
            confirm = CONFIRMS[(i + k) % len(CONFIRMS)]
            h = {
                "name": f"{name} / {tf} / {stop} / {target}",
                "family": family,
                "entry": entry,
                "confirm": confirm,
                "stop": stop,
                "target": target,
                "tf": tf,
                "side": "both",
                "max_trades": 2,
                "max_day_loss": -400,
            }
            fp = fingerprint(h)
            if fp in seen:
                continue
            seen.add(fp)
            h["id"] = fp
            out.append(h)
    return out
