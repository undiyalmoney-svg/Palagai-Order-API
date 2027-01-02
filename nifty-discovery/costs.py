"""Zerodha NSE F&O charges. Port of market-recorder/research/costs.py. Slippage is not in here."""

NIFTY_LOT = 65
BROKERAGE_OPT_RT = 40.0


def gst(brokerage, txn, sebi):
    return 0.18 * (brokerage + txn + sebi)


def futures_round_trip(entry_price, exit_price, qty, side=1):
    buy_val = (entry_price if side == 1 else exit_price) * qty
    sell_val = (exit_price if side == 1 else entry_price) * qty
    turnover = buy_val + sell_val
    brokerage = min(20.0, 0.0003 * buy_val) + min(20.0, 0.0003 * sell_val)
    stt = 0.0005 * sell_val
    txn = 0.0000183 * turnover
    sebi = 10.0 * turnover / 1e7
    stamp = 0.00002 * buy_val
    ipft = 0.01 * turnover / 1e7
    return brokerage + stt + txn + sebi + stamp + ipft + gst(brokerage, txn, sebi)


def options_round_trip_parts(buy_premium, sell_premium, qty):
    """Estimated Zerodha NSE option charges. Not a verified Angel fee card."""
    buy_val = buy_premium * qty
    sell_val = sell_premium * qty
    turnover = buy_val + sell_val
    brokerage = BROKERAGE_OPT_RT
    stt = 0.0015 * sell_val
    txn = 0.0003553 * turnover
    sebi = 10.0 * turnover / 1e7
    stamp = 0.00003 * buy_val
    ipft = 0.01 * turnover / 1e7
    gst_amt = gst(brokerage, txn, sebi)
    total = brokerage + stt + txn + sebi + stamp + ipft + gst_amt
    return {
        "brokerage": brokerage,
        "stt": stt,
        "exchange_txn": txn,
        "sebi": sebi,
        "stamp": stamp,
        "ipft": ipft,
        "gst": gst_amt,
        "total": total,
        "source": "estimated Zerodha NSE F&O schedule, not a verified Angel fee card",
    }


def options_round_trip(buy_premium, sell_premium, qty):
    return options_round_trip_parts(buy_premium, sell_premium, qty)["total"]


def option_slippage_rs(premium, qty, ticks=1, spread_pct=0.001):
    """1 tick (0.05) each side plus 0.10% of premium value as spread. Model, not a live quote."""
    tick = 0.05 * ticks * qty * 2
    spread = spread_pct * premium * qty
    return tick + spread
