# Every SELL warning that is possible while you hold a position

Date: 11/12/2026. "Warning" = a box / beep / phone push that says SELL or THINK, it does not fire an order.
Everything listed is possible with the data champ already has (1m and 5s candles, ticks, volume, OI, depth,
VWAP, MA20, R/S levels, the trail ladder, your fill, MFE/MAE, day P&L, spot).

Built = it already exists today.

## A. Against your own numbers

| # | Warning | Fires when | Built |
|---|---|---|---|
| A1 | CLOSED UNDER YOUR BUY | a 1m candle closes below your fill | yes |
| A2 | CLOSED UNDER THE STOP | a 1m candle closes below the stop line | yes |
| A3 | STOP IS NEAR | LTP comes within 1 candle of the stop (median 1m range) | no |
| A4 | GIVING IT BACK | you were +20% and are now under +8% — half the best gone | no |
| A5 | BACK UNDER BREAK-EVEN | profit falls under the charges line, a winner turning into a loser | no |
| A6 | TARGET REJECTED | came within 2% of the target, then fell 5% from there | no |
| A7 | NOT WORKING | 60 s in and not +1%, or 120 s in and not green | yes (it acts: half / full exit) |

## B. The steam going out

| # | Warning | Fires when | Built |
|---|---|---|---|
| B1 | NO NEW HIGH | no new high for 3 minutes after a run | no |
| B2 | LOWER HIGHS | 3 bars in a row each with a lower high | part (`higherHighs` exists, not warned on) |
| B3 | SPEED COLLAPSE | speed was over 1.5x at entry, now under 0.6x | no |
| B4 | SELLERS BIGGER | last 10 candles: average red body bigger than average green body | no |
| B5 | IMPULSE DOWN | one red candle over 1.5x the median range | no |
| B6 | LOST THE MEAN | a close under VWAP / MA20 / MEAN after being above | no |

## C. Structure

| # | Warning | Fires when | Built |
|---|---|---|---|
| C1 | STRUCTURE BROKEN | close under the 3-candle low (the stop basis itself) | part (used for the stop, warned only on A2) |
| C2 | LOST THE OPENING RANGE | close under ORL after holding above it | no |
| C3 | LEVEL LOST | close under an R/S level that had been holding | no |
| C4 | SPOT LOST YDAY LOW | spot breaks the brk↓ level while you hold a CE | part (BREAKDOWN alert exists, not tied to the position) |

## D. The book — can you even get out

| # | Warning | Fires when | Built |
|---|---|---|---|
| D1 | VOLUME GONE | last bar under half its own 20-bar median | no (the gate exists for entries only) |
| D2 | LONG UNWINDING | price down and OI down together | part (commentary says it, no warning) |
| D3 | SPREAD WIDENING | spread over 1.8x its normal — the exit will cost you | no |
| D4 | BID THINNING | the resting buy side drops away under your size | no |

## E. Market side

| # | Warning | Fires when | Built |
|---|---|---|---|
| E1 | SPOT TURNED | you hold a CE and spot makes 3 lower lows (PE: higher highs) | no |
| E2 | CHOP | the regime flips to chop while you hold | part (entry gate only) |
| E3 | IV CRUSH | IV falling while the premium stands still | no |

## F. Clock and money

| # | Warning | Fires when | Built |
|---|---|---|---|
| F1 | DEAD HOLD | held over N minutes with no new high and no progress | no |
| F2 | LAST 20 MINUTES | 15:10 on, decay and spread both go against a long | no |
| F3 | TAKE A BREAK | day loss past your limit | yes |
| F4 | EXPIRY DAY AFTERNOON | expiry day after 14:00 — premium falls fastest here | no |

## What I would turn on first (5)

1. **A4 GIVING IT BACK** — the one that actually costs money on a green trade.
2. **B1 NO NEW HIGH (3 min)** — the earliest honest sign, before price falls.
3. **A5 BACK UNDER BREAK-EVEN** — stops a winner becoming a loser.
4. **B6 LOST THE MEAN** — one clean line, no guesswork.
5. **D3 SPREAD WIDENING** — warns before the exit itself becomes the loss.

Each would come as the same warning box that A1 / A2 already use (`raiseAlert`), with a beep and a phone
push, and a one-line reason. No order is sent by any of them.
