# When is the steam going out of a trade you are holding

Date: 11/12/2026. Reading only. Nothing here changes an order path.

## 1. What champ already checks for you

| Signal | What it means | Where it lives |
|---|---|---|
| A 1m candle CLOSES under your buy price or under the stop | the minute ended on the wrong side of your own level — the first honest sign | `checkCloseBelow` (chartApp.js:2296) → warning box + 5 min break |
| 60 s in and the trade is not +1% | the move did not start | `maybeTimeStop` → half out |
| 120 s in and the price is not over your fill | it is not going | `maybeTimeStop` → full exit |
| The trail ladder stops moving up | no new level has been cleared, so no new ground is being made | `maybeTrail` (chartApp.js:8106) |
| Last 3 bars stop making higher highs | the buyers stopped paying up | `higherHighs` (chartApp.js:744) |
| Speed falls under 1 | the last 3 five-second candles are smaller than the previous 20 | `calcSpeed`, `minSpeed` 0.6 |
| Price back under VWAP / MA20 / MEAN | the average holder is back in front of you | the lines on the option chart |
| Volume fading, OI coming off while price falls | long unwinding — holders are leaving | OI bars + the commentary line |
| Wide spread, dead chart | you can get in but not out | `blockDead`, `flowPct`, `spreadMult` |

## 2. The three things to read on the chart yourself

1. **No new high for 3 minutes.** The simplest one. A move that is alive keeps printing a new high every
   minute or two. Three flat minutes after a run = the push is over.
2. **The green bodies get smaller than the red ones.** With the new `% in candle` numbers this is direct:
   +7.4, +9.2 on the way up, then +1.3, -1.6, -5.4. Buyers paying less, sellers hitting harder.
3. **A close under the MEAN / VWAP line.** Not a touch, a close. Above it the trade is still the market's
   idea; below it you are alone in it.

## 3. The honest limit

All of this is a reading, not a prediction. On 11/12/2026's own candles the median 1-minute option candle
had a 5% range, so a single red candle means nothing — one candle of noise. The signal is the PATTERN:
smaller green bodies, no new high, and a close back under your level, together, in that order.

## 4. Could be built next (not built yet)

A **STEAM** badge on the open-position row, recomputed every tick:

- minutes since the last new high (0-1 fresh, 2 fading, 3+ gone)
- speed now vs speed in the first minute of the trade
- average green body vs average red body over the last 10 candles
- distance from VWAP / MEAN, in that option's own candle sizes

Shown as `STEAM: strong / fading / gone` with the reason spelled out. Display only, no auto exit —
the exits that already exist (time stop, trail, break warning) stay the only things that act.
