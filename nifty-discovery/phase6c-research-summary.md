# Nifty 50 Phase 6C — execution economics

Cycle: `nifty-50-phase6c-1`.

**PAPER-TRADING CANDIDATES: NONE.**

**LIVE TRADING: DISABLED.**

Phase 1–6B files were not rewritten. Strategy rules were not changed. Phase 6B quotes are immutable inputs. ATM and 1-step OTM are counted in separate columns and are never mixed.

Eligible = index signal fired. Mapped = listed contract + next 5-minute close with volume > 0. Affordable = mapped and 1-lot premium × lot ≤ the capital band. Raising capital does not create missing tape.

Lot = 65 from the current scrip master (not proven historical lot on every date). One-step = 100 points. Bid/ask and 50-point strikes were not invented. Track B synthetic rupees are not used.

## Capital sensitivity (pooled, ATM vs OTM independent)

| Band | ATM eligible | ATM mapped | ATM affordable | OTM eligible | OTM mapped | OTM affordable |
|---|---:|---:|---:|---:|---:|---:|
| ₹10,000 | 604 | 245 | 13 | 604 | 228 | 33 |
| ₹15,000 | 604 | 245 | 39 | 604 | 228 | 63 |
| ₹20,000 | 604 | 245 | 87 | 604 | 228 | 111 |
| ₹25,000 | 604 | 245 | 115 | 604 | 228 | 124 |
| ₹30,000 | 604 | 245 | 153 | 604 | 228 | 174 |
| ₹35,000 | 604 | 245 | 193 | 604 | 228 | 185 |
| ₹40,000 | 604 | 245 | 194 | 604 | 228 | 185 |

- ATM mapped capital: min 6194.5 / p50 27443.0 / p90 50245.65 / max 53430.0. Still over ₹40,000: 51.
- OTM mapped capital: min 4225.0 / p50 21211.12 / p90 44811.65 / max 50872.25. Still over ₹40,000: 43.
- Unmapped ATM: 359 of 604 (no listed contract: 359).
- Unmapped OTM: 376 of 604 (no listed contract: 376).

OTM affordable counts are not ATM results. OTM is a different contract.

## By strategy at ₹10,000 and ₹40,000 (ATM only)

| Spec | Eligible | Mapped | ATM ≤10k | ATM ≤40k |
|---|---:|---:|---:|---:|
| Marubozu 0.75 expand candle 1:2 after 09:45 5m | 92 | 48 | 3 | 42 |
| EMA 9/21 ATR1.2 EOD 15m | 88 | 32 | 2 | 26 |
| Marubozu OR 1:3 5m | 28 | 16 | 0 | 14 |
| First 15 retest candle 1:2 15m | 130 | 34 | 2 | 27 |
| Multi-Candle 2 expand swing EOD 30m | 55 | 16 | 2 | 12 |
| FVG OR 1:3 5m | 29 | 18 | 0 | 12 |
| ATR + PA EOD 15m | 74 | 21 | 1 | 17 |
| MTF hold: 15m trend + 5m 6-bar break ATR1.2 EOD 5m | 108 | 60 | 3 | 44 |

## Angel One charges (published schedule, not a contract note)

- Source: https://www.angelone.in/exchange-transaction-charges (fetched 2027-01-02).
- Brokerage after intro: ₹20 per executed order (₹40 round-trip). First-30-days ₹0-upto-₹500 is not assumed.
- Statutory (same for any NSE broker): STT 0.15% of sell premium (NSE/FATAX/73524 from 1 Apr 2026); NSE txn 0.0355299% of premium each side; stamp 0.003% buy; SEBI ₹10/crore; IPFT 0.0000001% each side; GST 18% on brokerage + txn + SEBI + IPFT.
- Median ATM flat-exit Angel RT charges vs Phase 6B estimate: 112.26 vs 112.26 (delta -0.0).
- Median OTM same: 97.49 vs 97.49 (delta -0.0).
- The two cards match on ₹20/order brokerage and on STT 0.15%. The Phase 6B label “Zerodha estimated” was the same discount-brokerage shape. Tiny remainder is txn rounding (0.03553% vs 0.0355299%) and GST on IPFT.
- Not verified: an actual Angel contract note for this account, slippage, spread, call-and-trade ₹20, or the intro brokerage waiver.
- Modelled 1-tick + 0.10% slip stays a model. Bid/ask was not present, so spread is not measured.

## Next-5-minute-close limitations

- The quote is the next 5-minute close after the index signal, not an exchange fill.
- Path between the signal bar and the next close is unobserved; 5 minutes can gap through the intended premium.
- No bid, no ask, no LTP stream, no order-book depth — adverse selection and spread are not measured.
- Bar volume > 0 is not proof that one lot was available at that close.
- Same-bar stop versus target order is not claimed; this file does not replay option P&L.
- December weeklies are delisted, so eligible signals before listed January books stay unmapped regardless of capital.
- Collected grid is 100 points; 50-point strikes were not fetched and were not invented.
- Lot 65 is the current scrip-master lot, not a proven historical lot on every signal date.
- Raising the capital band cannot map a missing contract.
- OTM quotes are a different contract from the ATM rule and are not ATM strategy results.

None of this is option performance. Index points and synthetic rupees are not fills.

**PAPER-TRADING CANDIDATES: NONE.**

**LIVE TRADING: DISABLED.**
