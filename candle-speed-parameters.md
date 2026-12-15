# Slow candles and fast candles: the actual parameters

11/12/2026. Two parts: what champ already measures, and what today's own candles say.

## 1. What champ already uses

| name | what it measures | the number | where |
|---|---|---|---|
| `calcSpeed()` | average range of the last 3 five-second candles, divided by the average range of the 20 before them | a ratio | chartApp.js:3798 |
| `speedThreshold` | above this ratio the strike counts as fast moving | 1.2 | noTrade.json |
| `momentumSpeed` + `momentumBars` | fast AND each of the last 3 one-minute bars making a higher high = momentum | 1.5x, 3 bars | noTrade.json |
| `minSpeed` | below this ratio the chart is dead, the page greys the buy buttons | 0.6 | noTrade.json |
| `slowMovePct`, `slowShortMin`, `slowLongMin` | the slow mover lock: the premium must have moved 5% or more over the last 2 minutes OR the last 10 minutes, either way, or there is nothing to trade | 5%, 2 min, 10 min | noTrade.json |
| `minEff`, `regimeWin` | chop on the index: net move divided by the sum of all the moves, over 30 minutes. Under 10% is chop | 10%, 30 min | noTrade.json |
| `steepMult`, `steepMinPct`, `steepWin` | too steep to buy: a 1m body bigger than 2.5x the median body of the last 30 bars, and at least 5% | 2.5x, 5%, 30 bars | noTrade.json |
| `runupBars`, `runupPct` | 3 green candles in a row spanning 15% low to high = the move already happened | 3 bars, 15% | noTrade.json |

So champ has two different ideas of speed. `calcSpeed` is relative, the strike against its own recent pace, so the bar moves with the day. The slow mover lock is absolute, 5% in 2 or 10 minutes, crawl is crawl on any day.

## 2. What today's candles actually measured

1-minute candles, the five options I traded, 1950 candles. Range means (high - low) as a % of price.

| symbol | median range % | p25 | p75 | p90 | p99 | median volume | median 2m move % | median 10m move % |
|---|---|---|---|---|---|---|---|---|
| NIFTY26D1525200PE | 4.3 | 3.2 | 5.9 | 8.3 | 14.3 | 245180 | 2.7 | 6.0 |
| NIFTY26D1526200CE | 5.5 | 4.1 | 7.6 | 10.8 | 19.4 | 461370 | 3.8 | 8.7 |
| NIFTY26D1526250CE | 5.7 | 4.2 | 7.8 | 10.6 | 18.8 | 206408 | 3.9 | 8.5 |
| NIFTY26D1526350CE | 5.5 | 4.2 | 7.7 | 10.3 | 17.7 | 169390 | 3.8 | 8.3 |
| SENSEX26D1785700CE | 4.0 | 2.8 | 5.5 | 7.9 | 14.1 | 5700 | 2.7 | 6.5 |

All together: median 5.0%, p25 3.6%, p75 7.0%, p90 9.5%, p95 11.8%, p99 16.1%, biggest 55.4%.

### So the honest cut-offs for these strikes

| name | 1-minute range, % of price | how often |
|---|---|---|
| crawling | under 3.5% | 1 in 4 candles |
| normal | 3.5 to 7% | half of them |
| fast | 7 to 9.5% | 1 in 6 |
| violent | over 9.5% | 1 in 10 |

Note how big these are. A median minute moves 5% of the premium. That is why the hour-open stop in the first test was hit inside one minute almost every time: a stop under 3% is inside a single normal candle.

## 3. Does a fast candle pay?

Buy the close of a candle, then look at the next 5 minutes.

| bucket | candles | average best % | median best % | average result after 5 min |
|---|---|---|---|---|
| 1 to 2% | 49 | 5.5 | 2.3 | +1.5 |
| 2 to 4% | 570 | 6.4 | 3.7 | +0.7 |
| 4 to 7% | 816 | 8.1 | 4.8 | +1.0 |
| over 7% | 485 | 9.7 | 7.3 | +1.1 |

The swing grows with the candle, from 5.5% to 9.7% best case. The actual result after 5 minutes does not: it is about +1% in every bucket.

**That is the whole point. A fast candle gives a bigger move, not a better trade.** It pays only if the exit catches the swing. On a 9% swing with a 9% stop under it, the entry rule decides nothing and the exit decides everything.

## 4. What to use

- Slow, do not touch: 1m range under 3.5%, or the slow mover lock already says no 5% in 2 or 10 minutes.
- Normal: 3.5 to 7%. A stop must sit at least one full candle away, so 6% minimum, or the noise takes it out.
- Fast: over 7%. Tradeable but the stop has to be 9 to 10% wide, which is what the tests showed, and the target has to be taken, not held.
- Over 9.5% is the steep and run-up area. Champ warns there on purpose. Today it paid after 12:00 and bled before it.
