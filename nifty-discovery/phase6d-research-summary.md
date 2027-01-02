# Nifty 50 / cash Phase 6D — three vehicles, none promoted

Cycle: `nifty-50-phase6d-1`.

**PAPER-TRADING CANDIDATES: NONE.**

**LIVE TRADING: DISABLED.**

Phase 1–6C files were not rewritten. Existing ATM strategy rules were not changed. OTM results are not ATM results. Bid/ask and 1-second tape were not invented. Expired December weeklies were not purchased.

Eligible / mapped / affordable stay separate. Next 5-minute close is not an exchange fill. A green backtest is not a paper sleeve.

## Track 1 — new cheap-premium spec at ₹10,000 (not ATM)

- 1-step OTM next_close: eligible 604, filled 33, status FAILED, net -3426.2, PF 0.91, OOS net -3426.2, avg/day -25.57.
- OTM-walk (100-pt grid, up to 5 steps) next_close: eligible 604, filled 103, status FAILED, net 8235.09, PF 1.1, OOS net 8235.09. Walk is a new spec. A green next_close on n=103 with no train/val tape is not validation.
- This is a different contract from ATM. It is not a substitute for ATM strategy results.

## Track 2 — ATM listed replay at raised capital (rules unchanged)

- ATM ₹30,000: filled 153 of 604, status FAILED, net 22077.63, PF 1.12, OOS net 40289.83, DD -28386.8.
- ATM ₹40,000: filled 194 of 604, status FAILED, net 33902.5, PF 1.15, OOS net 52276.92, DD -30041.44.
- ATM ₹40,000 next_close avg/day 253.0 is not a sleeve: adverse-bar net -73064.2, conservative net 12315.1, DD -30041.44. Listed prints sit late in the window, so most fills land in OOS. Failed because all three execution models are not green.
- 359 eligible ATM signals still have no listed contract at any capital.

## Track 3 — ₹10,000 cash stocks (cached Angel hist, session was expired so not refreshed)

- Strong-impulse (≥2.4×) buyer-entry / opposite-open on 5m (10 names, 2026-12-14 → 2026-12-31, cached Angel 5m (not refreshed; session expired)): 52 fills, 7 of 13 days green, avg ₹-15.15/day, net ₹-196.92, days ≥₹250: 0. 1-second tape: not archived.
- Sell the day's biggest ≥0.3% gap-up, 1% stop, else close, on 1d (28 names, 2024-01-02 → 2026-12-31, cached Angel 1d (not refreshed; session expired)): 703 fills, 352 of 703 days green, avg ₹27.9/day, net ₹19610.6, days ≥₹250: 113, min day ₹-354.2.
- Equity charges are Angel's published intraday card (₹20 or 0.1% min ₹5 per order), not a contract note.

**PAPER-TRADING CANDIDATES: NONE.**

**LIVE TRADING: DISABLED.**
