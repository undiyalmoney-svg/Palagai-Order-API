# Nifty 50 Phase 6B — capital feasibility and execution audit

Cycle: `nifty-50-phase6b-1`.

**PAPER-TRADING CANDIDATES: NONE.**

**LIVE TRADING: DISABLED.**

Phase 1–6 files were not rewritten. Strategy rules were not changed.

Books: Angel listed 100-point CE/PE grid 24800–26200 for 05/12/19/25 JAN 2027, plus earlier 25100–25300 prints. Entry is the next 5-minute close after the index signal. Not an exchange fill. No bid/ask.

One-step = 100 index points (the collected grid). 50-point strikes were not fetched and were not invented.

Lot = 65 from the current scrip master. Capital cap = ₹10,000, one lot, no fractional lots, no leverage, no compounding.

Charges are **ESTIMATED** (Zerodha NSE F&O card: ₹40 RT brokerage, STT 0.15% sell premium, exchange 0.03553%, GST 18% on brokerage+txn+SEBI, SEBI ₹10/crore, stamp 0.003% buy, modelled 1-tick+0.10% slip). Not a verified Angel fee card. Flat-exit friction is a cost floor, not a trade P&L.

Track B synthetic rupees are not used here.

## Tape vs capital (Phase 4 seven + parked MTF hold-break, pooled)

- Index signals: 604.
- ATM tape present: 245 (40.6%).
- ATM one-lot ≤ ₹10,000: 13 (2.2% of signals, 5.3% of tape).
- ATM tape but over ₹10,000: 232.
- ATM median premium / capital / est. flat friction: 422.2 / 27443.0 / 146.21.
- 1-step OTM affordable: 33 of 228 tape (326.33 median prem).
- 1-step ITM affordable: 2 of 223 tape (431.05 median prem).

Tape coverage and affordability are separate. A print can exist and still be untradeable at ₹10,000.

## By strategy

| Spec | Signals | ATM tape | ATM ≤10k | OTM tape | OTM ≤10k | ITM tape | ITM ≤10k |
|---|---:|---:|---:|---:|---:|---:|---:|
| Marubozu 0.75 expand candle 1:2 after 09:45 5m | 92 | 48 | 3 | 42 | 5 | 45 | 0 |
| EMA 9/21 ATR1.2 EOD 15m | 88 | 32 | 2 | 30 | 5 | 30 | 1 |
| Marubozu OR 1:3 5m | 28 | 16 | 0 | 15 | 2 | 14 | 0 |
| First 15 retest candle 1:2 15m | 130 | 34 | 2 | 33 | 7 | 31 | 0 |
| Multi-Candle 2 expand swing EOD 30m | 55 | 16 | 2 | 13 | 2 | 16 | 1 |
| FVG OR 1:3 5m | 29 | 18 | 0 | 17 | 0 | 16 | 0 |
| ATR + PA EOD 15m | 74 | 21 | 1 | 18 | 4 | 21 | 0 |
| MTF hold: 15m trend + 5m 6-bar break ATR1.2 EOD 5m | 108 | 60 | 3 | 60 | 8 | 50 | 0 |

## Execution notes

- Same-bar stop/target order is not claimed; this audit quotes entry capital only.
- Bid/ask is unavailable, so adverse spread is not measured.
- December weeklies remain delisted.
- ITM 1-lot is usually more expensive than ATM; OTM is cheaper but is a different contract, not the original ATM rule.
- Even where OTM fits ₹10,000, that is not a validated edge and is not a paper-trading candidate.

**PAPER-TRADING CANDIDATES: NONE.**

**LIVE TRADING: DISABLED.**
