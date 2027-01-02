# Phase 6E — independent evidence audit

Cycle: `nifty-50-phase6e-1`.

**PAPER-TRADING CANDIDATES: NONE.**

**LIVE TRADING: DISABLED.**

Phase 1–6D files were not rewritten. Strategy rules were not changed. Parameters were not fit on the test window. Split is chronological 60/20/20 on executable fill dates. ATM and OTM stay in separate vehicles. Expired weeklies were not purchased.

A profitable next-close path is not a paper sleeve. Promotion needs train, validation and test all green, median daily P&L > 0, adverse and 1.5× charges still green on test, drawdown inside half of capital, profit not concentrated in the top 10% of days, measured bid/ask, and a separate explicit paper authorization.

## Vehicles

| Vehicle | Eligible | Filled | Mean day | Median day | Worst day | Max DD | Green % | ≥₹250 % | Test net | Status |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| cheap_otm1_10k | 604 | 33 | -571.03 | -1313.07 | -16660.94 | -19242.6 | 33.3 | 33.3 | 15537.73 | FAILED |
| cheap_otm_walk_10k | 604 | 103 | 484.42 | -44.49 | -10567.42 | -15989.43 | 47.1 | 47.1 | 10034.08 | FAILED |
| atm_30000 | 604 | 153 | 689.93 | -2022.39 | -17973.85 | -33276.83 | 40.6 | 40.6 | 15016.98 | FAILED |
| atm_40000 | 604 | 194 | 968.64 | -1159.45 | -18061.01 | -28156.56 | 45.7 | 45.7 | 15016.98 | FAILED |
| cash_gap_up_10k | 703 | 703 | 27.9 | 3.02 | -354.2 | -4443.69 | 50.1 | 16.1 | 10289.72 | FAILED |

## Chronological fill-date split (60/20/20)

| Vehicle | Slice | Days | Mean | Median | Worst | Green % | ≥₹250 % |
|---|---|---:|---:|---:|---:|---:|---:|
| cheap_otm1_10k | train | 3 | -5026.09 | -2581.66 | -16660.94 | 33.3 | 33.3 |
| cheap_otm1_10k | val | 1 | -3885.66 | -3885.66 | -3885.66 | 0.0 | 0.0 |
| cheap_otm1_10k | test | 2 | 7768.86 | 7768.86 | -44.49 | 50.0 | 50.0 |
| cheap_otm_walk_10k | train | 10 | -46.79 | -1948.85 | -10567.42 | 40.0 | 40.0 |
| cheap_otm_walk_10k | val | 3 | -443.68 | 3455.8 | -8951.18 | 66.7 | 66.7 |
| cheap_otm_walk_10k | test | 4 | 2508.52 | 248.58 | -3885.66 | 50.0 | 50.0 |
| atm_30000 | train | 19 | 226.64 | -1840.83 | -14451.37 | 36.8 | 36.8 |
| atm_30000 | val | 6 | 459.09 | -4496.48 | -17973.85 | 33.3 | 33.3 |
| atm_30000 | test | 7 | 2145.28 | 698.68 | -6920.46 | 57.1 | 57.1 |
| atm_40000 | train | 21 | -21.32 | -1159.45 | -18061.01 | 42.9 | 42.9 |
| atm_40000 | val | 7 | 2761.9 | -2203.96 | -17973.85 | 42.9 | 42.9 |
| atm_40000 | test | 7 | 2145.28 | 698.68 | -6920.46 | 57.1 | 57.1 |
| cash_gap_up_10k | train | 421 | 13.63 | -3.64 | -194.94 | 48.7 | 10.0 |
| cash_gap_up_10k | val | 141 | 25.4 | 3.95 | -265.89 | 51.1 | 17.0 |
| cash_gap_up_10k | test | 141 | 72.98 | 45.88 | -354.2 | 53.2 | 33.3 |

## Why nothing promotes

- cheap_otm1_10k: failed train_net_gt_0, val_net_gt_0, test_days_enough, train_median_day_gt_0, val_median_day_gt_0, dd_gt_minus_half_capital, top_10pct_days_lt_70pct_gross, bid_ask_measured, explicit_paper_authorization.
- cheap_otm_walk_10k: failed train_net_gt_0, val_net_gt_0, test_days_enough, train_median_day_gt_0, dd_gt_minus_half_capital, adverse_test_net_gt_0, top_10pct_days_lt_70pct_gross, bid_ask_measured, explicit_paper_authorization.
- atm_30000: failed test_days_enough, train_median_day_gt_0, val_median_day_gt_0, dd_gt_minus_half_capital, adverse_test_net_gt_0, bid_ask_measured, explicit_paper_authorization.
- atm_40000: failed train_net_gt_0, test_days_enough, train_median_day_gt_0, val_median_day_gt_0, dd_gt_minus_half_capital, adverse_test_net_gt_0, bid_ask_measured, explicit_paper_authorization.
- cash_gap_up_10k: failed train_median_day_gt_0, bid_ask_measured, explicit_paper_authorization, intraday_stop_path_observed.

Mean vs median: ATM ₹40k mean day ₹969 vs median −₹1,159. OTM-walk mean ₹484 vs median −₹44. Gap-up mean ₹28 vs median ₹3. Exceptional days pull the mean. That is not a typical day.

## Missing data

- Option bid/ask and LTP — not in Angel 5m OHLCV.
- Exchange fills — next 5-minute close is a candle print.
- 1-second / tick tape — not archived.
- Expired December Nifty weeklies — delisted, not purchased.
- 50-point option strikes — 100-point grid only.
- Angel contract notes for this account — published schedule only.
- Historical lot other than current scrip 65.
- NSE 5m cash names: only 10 symbols, 2026-12-14 to 2026-12-31, cached, session expired.
- Live Angel session was expired at 6D/6E fetch time; 1d cache ends 2026-12-31.

## Actual vs estimated vs assumed

- Actual: frozen Phase 6B listed 5m OHLCV; cached Angel NSE 1d equities 2024-01-02 to 2026-12-31.
- Estimated: Angel published F&O and equity-intraday schedules (not contract notes); modelled option slip.
- Assumed: next 5-minute close / daily open is tradable; gap-up stop uses the day’s high (path inside the day is unobserved on 1d bars).

**PAPER-TRADING CANDIDATES: NONE.**

**LIVE TRADING: DISABLED.**
