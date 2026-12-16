# The x:16 hourly entry test, 11/12/2026

Only the options traded today, 1-minute candles from Kite through `/api/candles`.

## The rule as given

- A new hourly candle opens at 09:15, 10:15, 11:15, 12:15, 13:15, 14:15, 15:15.
- Buy at x:16, one minute into the new hourly candle, at that minute's open price.
- The stop is the hourly candle's open, that is the open of the x:15 minute.
- Hold to the end of that hourly candle. Count the best profit reached from the entry.
- A setup where the x:16 price is at or under the hour's open is not a long at all, so it is skipped.

5 symbols x 7 hours = 35 setups. 20 were real longs. 15 skipped because the first minute was red.

## The answer: how many 10%, 20%, 30%

| How the stop is read | 10%+ | 20%+ | 30%+ | 40%+ | 50%+ | stopped |
|---|---|---|---|---|---|---|
| Stop on any wick under the hour open (strict) | 0 | 0 | 0 | 0 | 0 | 20 of 20 |
| Same, but the spike in the stop minute counted | 0 | 0 | 0 | 0 | 0 | 20 of 20 |
| Stop only when a 1m candle CLOSES under the hour open | 7 | 3 | 0 | 0 | 0 | 18 of 20 |
| No stop at all, best in the hour | 13 | 8 | 5 | 4 | 3 | - |

Out of 20 longs, so 10%+ on the close-stop version is 7 of 20, 35%.

## Why the strict version gives nothing

17 of the 20 longs were stopped inside the x:16 minute itself. A one-minute option candle swings 2 to 6%, and the entry sits only 0 to 5% above the hour's open, so the wick comes back and touches it before anything moves. Example, NIFTY26D1526200CE at 14:15: the hour opens 55.2, the 14:16 minute opens 57.8 and in that same minute drops to 53.2. Entry and stop in the same candle.

## Every setup

`best%` is the best profit reached from the entry. "close stop" is the minute whose close went under the hour open.

| symbol | hour | entry x:16 | stop = hour open | stop width % | best% strict | best% close-stop | close-stop at | best% no stop | hour end % |
|---|---|---|---|---|---|---|---|---|---|
| NIFTY26D1525200PE | 09:15 | 36.5 | 21.55 | 41.0 | 5.5 | 5.5 | 09:32 | 5.5 | -49.9 |
| NIFTY26D1525200PE | 10:15 | 19.95 | 18.25 | 8.5 | 3.0 | 3.0 | 10:19 | 16.5 | -0.8 |
| NIFTY26D1525200PE | 11:15 | 19.9 | 19.75 | 0.8 | 3.3 | 3.3 | 11:17 | 3.3 | -27.4 |
| NIFTY26D1525200PE | 12:15 | 14.45 | 14.4 | 0.3 | 0.0 | 0.0 | 12:16 | 0.0 | -45.0 |
| NIFTY26D1525200PE (skip, first minute red) | 13:15 | 7.9 | 7.9 | 0.0 | 0.0 | 4.4 | 13:29 | 11.4 | -14.6 |
| NIFTY26D1525200PE (skip, first minute red) | 14:15 | 6.65 | 6.75 | -1.5 | 0.0 | 0.8 | 14:16 | 17.3 | -3.8 |
| NIFTY26D1525200PE (skip, first minute red) | 15:15 | 6.35 | 6.4 | -0.8 | 0.0 | 3.1 | 15:16 | 9.4 | -0.8 |
| NIFTY26D1526200CE | 09:15 | 17.5 | 16.3 | 6.9 | 0.0 | 21.7 | 09:24 | 56.9 | 19.1 |
| NIFTY26D1526200CE (skip, first minute red) | 10:15 | 20 | 20.85 | -4.3 | 0.0 | 0.7 | 10:16 | 9.3 | -28.0 |
| NIFTY26D1526200CE | 11:15 | 14.55 | 14.4 | 1.0 | 0.0 | 29.2 | - | 29.2 | 18.2 |
| NIFTY26D1526200CE (skip, first minute red) | 12:15 | 17 | 17.2 | -1.2 | 0.0 | 189.7 | - | 189.7 | 151.5 |
| NIFTY26D1526200CE | 13:15 | 42.85 | 42.75 | 0.2 | 0.0 | 0.4 | 13:16 | 49.4 | 28.8 |
| NIFTY26D1526200CE | 14:15 | 57.8 | 55.2 | 4.5 | 0.0 | 3.4 | 14:16 | 3.4 | -24.0 |
| NIFTY26D1526200CE | 15:15 | 45.9 | 43.9 | 4.4 | 0.0 | 14.9 | 15:39 | 14.9 | -4.4 |
| NIFTY26D1526250CE (skip, first minute red) | 09:15 | 14.15 | 15 | -6.0 | 0.0 | 2.8 | 09:16 | 53.7 | 14.1 |
| NIFTY26D1526250CE (skip, first minute red) | 10:15 | 15.55 | 16.15 | -3.9 | 0.0 | 0.6 | 10:16 | 9.3 | -27.7 |
| NIFTY26D1526250CE | 11:15 | 11.35 | 11.2 | 1.3 | 0.0 | 27.3 | - | 27.3 | 15.4 |
| NIFTY26D1526250CE (skip, first minute red) | 12:15 | 13 | 13.1 | -0.8 | 0.0 | 196.9 | - | 196.9 | 152.7 |
| NIFTY26D1526250CE | 13:15 | 32.95 | 32.7 | 0.8 | 0.0 | 0.8 | 13:16 | 54.5 | 32.5 |
| NIFTY26D1526250CE | 14:15 | 45.75 | 43.45 | 5.0 | 0.0 | 3.3 | 14:16 | 3.3 | -25.4 |
| NIFTY26D1526250CE | 15:15 | 35.7 | 34 | 4.8 | 0.0 | 15.0 | 15:39 | 15.0 | -6.0 |
| NIFTY26D1526350CE (skip, first minute red) | 09:15 | 9.35 | 9.75 | -4.3 | 0.0 | 1.6 | 09:16 | 43.3 | 4.8 |
| NIFTY26D1526350CE (skip, first minute red) | 10:15 | 9.6 | 9.8 | -2.1 | 0.0 | 0.5 | 10:16 | 7.8 | -25.0 |
| NIFTY26D1526350CE | 11:15 | 7.25 | 7.2 | 0.7 | 0.0 | 1.4 | 11:16 | 22.8 | 11.0 |
| NIFTY26D1526350CE (skip, first minute red) | 12:15 | 8.05 | 8.05 | 0.0 | 0.0 | 187.6 | - | 187.6 | 138.5 |
| NIFTY26D1526350CE | 13:15 | 19.35 | 19.2 | 0.8 | 0.0 | 0.0 | 13:16 | 59.7 | 36.4 |
| NIFTY26D1526350CE | 14:15 | 27.7 | 26.4 | 4.7 | 0.0 | 3.6 | 14:16 | 3.6 | -28.9 |
| NIFTY26D1526350CE | 15:15 | 20.7 | 19.7 | 4.8 | 0.0 | 15.9 | 15:35 | 15.9 | -12.6 |
| SENSEX26D1785700CE (skip, first minute red) | 09:15 | 103.35 | 154 | -49.0 | 0.0 | 8.1 | 09:16 | 51.7 | 22.8 |
| SENSEX26D1785700CE (skip, first minute red) | 10:15 | 121.2 | 127.95 | -5.6 | 0.0 | 0.6 | 10:16 | 9.7 | -24.1 |
| SENSEX26D1785700CE (skip, first minute red) | 11:15 | 92.7 | 93.05 | -0.4 | 0.0 | 0.5 | 11:16 | 25.2 | 16.7 |
| SENSEX26D1785700CE (skip, first minute red) | 12:15 | 108 | 108.2 | -0.2 | 0.0 | 130.2 | - | 130.2 | 110.9 |
| SENSEX26D1785700CE | 13:15 | 232 | 227.7 | 1.9 | 0.0 | 0.2 | 13:16 | 38.8 | 26.5 |
| SENSEX26D1785700CE | 14:15 | 304.8 | 293.5 | 3.7 | 0.0 | 2.7 | 14:16 | 2.7 | -19.5 |
| SENSEX26D1785700CE | 15:15 | 253.65 | 245.35 | 3.3 | 0.0 | 11.2 | 15:44 | 11.2 | -5.7 |

## What it says

- The hour's open as a stop is too tight for a one-minute-late entry. The idea is not wrong, the stop is inside the noise.
- The runway was there: with no stop, 13 of 20 hours gave 10%+ and 5 gave 30%+. The move existed, the stop just sat in the wrong place.
- Waiting for a 1-minute CLOSE under the hour open instead of a touch turns 0 winners into 7 at 10%+ and 3 at 20%+.
- 15 of 35 slots were red in the first minute, so on half the slots there is nothing to buy under this rule.
- Only one day of data, five symbols, and four of them are the same NIFTY expiry, so these 20 setups are not independent.
