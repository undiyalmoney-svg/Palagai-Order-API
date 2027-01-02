# Nifty 50 Phase 6 — data infrastructure and strategy discovery

Cycle: `nifty-50-phase6-1`.

**PAPER-TRADING CANDIDATES: NONE.**

**LIVE TRADING: DISABLED.**

Prior cycle JSON files were not rewritten.

## Data audit

- Index 5m sessions: 67.
- Sessions with any listed ATM CE within 100 pts of that day's close: 5.
- Sessions with any listed ATM PE within 100 pts: 5.
- Sessions where Track C mapping is even possible: 5.
- Surviving CE/PE books: 05JAN 25100/25200/25300, 12JAN 25300, 25JAN 25300. FUT 25JAN has real volume.
- Expected Tuesday weeklies on this tape that Angel no longer serves: 01/08/15/22/29 DEC 2026 (and 19 JAN 2027 not in the scrip dump used here).
- Angel getCandleData has no OI, IV, bid/ask, or ticks. Missing option bars were not filled.

## Retained expired-chain sources (not purchased)

If a chain is bought later, the best Track C fit among pages fetched this run is **OptionsData.shop**: full-strike 1-minute OHLCV+OI for expired Nifty weeklies/monthlies, JAN 2020–JAN 2027, catalog verified 2027-01-02. No bid/ask, no Greeks.

Dhan `rollingoption` is a broker alternative with IV+OI, but the strike **rolls with moneyness inside the session**, so it is not a fixed listed contract tape. Angel remains listed-only.

This run did not spend money and did not invent missing prints.

## Strategy discovery

Primary inputs: Nifty index OHLC and Nifty FUT volume. Track A = index points. Track B = synthetic ATM rupees (not cash). Track C = listed next-bar estimated rupees.

ORB, Marubozu, and the Phase 4 seven were not re-optimised.

### Track A (index points)

- MTF hold: 15m trend + 5m 6-bar break ATR1.2 EOD 5m: PROMISING n=108 net=2874.62 PF=2.14 WR=38.89 OOS see phase6-oos-validation.json
- MTF VWAP fail against 15m trend candle 1:2 5m: FAILED n=96 net=953.37 PF=1.45 WR=41.67 OOS see phase6-oos-validation.json
- MTF dual EMA21 pullback ATR1.5 EOD 5m: FAILED n=57 net=436.93 PF=1.26 WR=36.84 OOS see phase6-oos-validation.json
- FUT dry-up fade of index expansion ATR1.2 1:2 5m: FAILED n=1 net=52.99 PF=9.99 WR=100.0 OOS see phase6-oos-validation.json
- FUT 2.5x impulse first 90m candle EOD 5m: FAILED n=14 net=-224.1 PF=0.58 WR=42.86 OOS see phase6-oos-validation.json
- FUT VWAP cross with volume ATR1.2 EOD 5m: FAILED n=43 net=-187.2 PF=0.86 WR=20.93 OOS see phase6-oos-validation.json
- Session midpoint wick reject candle 1:2 15m: FAILED n=54 net=-601.9 PF=0.5 WR=22.22 OOS see phase6-oos-validation.json
- Session sweep then 3-bar BOS candle 1:2 5m: FAILED n=2 net=-23.08 PF=0.47 WR=50.0 OOS see phase6-oos-validation.json
- ATR7/21 expansion trend ATR1.5 EOD 15m: FAILED n=56 net=363.26 PF=1.17 WR=44.64 OOS see phase6-oos-validation.json
- ATR7/21 compression fade VWAP ATR1.2 1:2 5m: FAILED n=36 net=-337.84 PF=0.56 WR=22.22 OOS see phase6-oos-validation.json
- Expansion stall reverse candle 1:2 5m: FAILED n=32 net=-356.61 PF=0.36 WR=21.88 OOS see phase6-oos-validation.json

### Track B (synthetic rupees — not trading P&L)

Do not read Track B as executable profit at ₹10,000.

- MTF hold: 15m trend + 5m 6-bar break ATR1.2 EOD 5m: FAILED n=67 net=28235.51 PF=1.44
- MTF VWAP fail against 15m trend candle 1:2 5m: FAILED n=72 net=26936.0 PF=1.52
- MTF dual EMA21 pullback ATR1.5 EOD 5m: FAILED n=43 net=3549.58 PF=1.07
- FUT dry-up fade of index expansion ATR1.2 1:2 5m: FAILED n=1 net=1643.65 PF=9.99
- FUT 2.5x impulse first 90m candle EOD 5m: FAILED n=12 net=-6457.12 PF=0.59
- FUT VWAP cross with volume ATR1.2 EOD 5m: FAILED n=31 net=-10505.81 PF=0.7
- Session midpoint wick reject candle 1:2 15m: FAILED n=46 net=-21047.25 PF=0.42
- Session sweep then 3-bar BOS candle 1:2 5m: FAILED n=2 net=-903.43 PF=0.39
- ATR7/21 expansion trend ATR1.5 EOD 15m: FAILED n=51 net=9629.71 PF=1.15
- ATR7/21 compression fade VWAP ATR1.2 1:2 5m: FAILED n=26 net=-7358.08 PF=0.61
- Expansion stall reverse candle 1:2 5m: FAILED n=29 net=-12108.77 PF=0.33

### Track C (listed prints, estimated fills)

- MTF hold: 15m trend + 5m 6-bar break ATR1.2 EOD 5m: FAILED fills=3 skipped=105 net=3899.25
- MTF VWAP fail against 15m trend candle 1:2 5m: FAILED fills=2 skipped=94 net=1470.17
- MTF dual EMA21 pullback ATR1.5 EOD 5m: FAILED fills=1 skipped=56 net=-2823.89
- FUT dry-up fade of index expansion ATR1.2 1:2 5m: FAILED fills=0 skipped=1 net=0
- FUT 2.5x impulse first 90m candle EOD 5m: FAILED fills=0 skipped=14 net=0
- FUT VWAP cross with volume ATR1.2 EOD 5m: FAILED fills=1 skipped=42 net=-2933.13
- Session midpoint wick reject candle 1:2 15m: FAILED fills=0 skipped=54 net=0
- Session sweep then 3-bar BOS candle 1:2 5m: FAILED fills=0 skipped=2 net=0
- ATR7/21 expansion trend ATR1.5 EOD 15m: FAILED fills=0 skipped=56 net=0
- ATR7/21 compression fade VWAP ATR1.2 1:2 5m: FAILED fills=0 skipped=36 net=0
- Expansion stall reverse candle 1:2 5m: FAILED fills=0 skipped=32 net=0

## Promising vs failed

Track A PROMISING (park only, not paper): 1.
Track C PROMISING: 0.

- Parked index-only: MTF hold: 15m trend + 5m 6-bar break ATR1.2 EOD 5m (2874.62 pts, 108 trades). Not rupees. Not paper.

## Next research phase

1. Acquire a retained expired weekly chain (OptionsData.shop or equivalent full-strike 1m OHLCV+OI) if the user approves spend. Do not use Dhan rolling ATM as a fixed contract.
2. Keep discovering on index + FUT volume.
3. Do not re-optimise ORB / Marubozu / Phase 4.
4. Do not force ₹250/day.

**PAPER-TRADING CANDIDATES: NONE.**
