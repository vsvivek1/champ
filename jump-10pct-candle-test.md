# The 10% jump candle, 11/12/2026

Third rule tested on the same five options I traded today, 1-minute Kite candles.

## The rule

- A candle that covers the LAST candle's close plus 10%, that is high >= last close x 1.10.
- Buy at that level, as if a stop-buy order was resting there, so the fill is last close +10%.
- The stop is that same candle's low.
- Then sell after a fixed number of minutes, or at the stop.
- One position at a time per symbol. The next signal is only taken after the trade is out.

90 candles today covered last close +10%, but most sit on top of each other inside the same run. Taking one position at a time leaves 20 to 59 real trades, depending on how long the hold is.

## How many 10%, 20%, 30%

Best reached from the entry, before the stop.

| hold | trades | 10%+ | 20%+ | 30%+ | 40%+ | 50%+ | green | stopped | average | median | average R | added up |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 5 min | 59 | 30 | 14 | 6 | 1 | 0 | 22 | 20 | 1.6% | -4.7% | 0.17 | 95% |
| 15 min | 43 | 26 | 15 | 12 | 8 | 7 | 18 | 22 | 5.8% | -7.2% | 0.60 | 251% |
| 30 min | 32 | 21 | 12 | 10 | 9 | 8 | 12 | 17 | 11.0% | -7.3% | 1.01 | 352% |
| to the close | 20 | 13 | 9 | 7 | 6 | 6 | 4 | 16 | 13.8% | -8.7% | 1.25 | 275% |

## Against the other two rules

| rule | trades | 10%+ | 20%+ | 30%+ | average R |
|---|---|---|---|---|---|
| x:16 hourly entry, stop = hour open | 20 | 0 | 0 | 0 | - |
| dip and reclaim, first one, stop = dip low | 29 | 11 | 9 | 7 | 3.94 |
| dip and reclaim, second one | 18 | 7 | 5 | 2 | -0.18 |
| 10% jump candle, sell after 30 min | 32 | 21 | 12 | 10 | 1.01 |

The 10% jump candle gives the most trades. But it is time-dependent in the same way the dip and reclaim was:

| 30 minute hold, split by time | trades | green | average | added up | average R |
|---|---|---|---|---|---|
| all day | 32 | 12 | 11.0% | 352% | 1.01 |
| before 12:00 | 19 | 5 | 0.9% | 17% | -0.03 |
| 12:00 onward | 13 | 7 | 25.7% | 335% | 2.54 |

So the morning jumps paid nothing and the afternoon jumps paid everything. On this one day no rule tested had an edge of its own; the index moved after 12:00 and every rule that was long then made money.

## The catch

- The median is still negative, -7.3% on the 30 minute hold. More trades lose than win: 12 green out of 32.
- The money comes from the long holds on the few that run. The stop is about 9 to 10% wide every time, so one 50% runner pays for five stops.
- The early signals bled. 19 trades before 12:00 gave 17% in total, 5 green out of 19. The 13 trades from 12:00 gave 335%.
- Four of the five symbols are the same NIFTY expiry, so the same move is counted three or four times.
- This rule buys exactly what the run-up warning in champ tells me not to buy. Today the jump paid; that warning exists for the days it does not.

## Every trade, 30 minute hold

| symbol | at | entry | stop | stop width % | best % | result % | stopped at |
|---|---|---|---|---|---|---|---|
| NIFTY26D1525200PE | 09:43 | 21.01 | 19 | 9.6 | 0.4 | -9.6 | 09:47 |
| NIFTY26D1525200PE | 09:51 | 18.98 | 17.25 | 9.1 | 6.5 | -9.1 | 09:54 |
| NIFTY26D1525200PE | 10:14 | 18.15 | 16.4 | 9.6 | 18.5 | 17.6 | - |
| NIFTY26D1525200PE | 11:10 | 18.04 | 16.4 | 9.1 | 13.9 | -9.1 | 11:22 |
| NIFTY26D1526200CE | 09:18 | 18.98 | 17.4 | 8.3 | 12.3 | -8.3 | 09:23 |
| NIFTY26D1526200CE | 09:25 | 17.93 | 16.1 | 10.2 | 53.1 | 47.2 | - |
| NIFTY26D1526200CE | 10:06 | 24.91 | 22.65 | 9.1 | 2.3 | -9.1 | 10:10 |
| NIFTY26D1526200CE | 10:57 | 16.28 | 15 | 7.9 | 10.6 | -7.9 | 11:11 |
| NIFTY26D1526200CE | 12:18 | 20.13 | 18 | 10.6 | 88.5 | 84.6 | - |
| NIFTY26D1526200CE | 12:56 | 43.34 | 39.45 | 9.0 | 13.6 | -9.0 | 13:02 |
| NIFTY26D1526200CE | 13:58 | 43.12 | 39.4 | 8.6 | 48.4 | 8.3 | - |
| NIFTY26D1526250CE | 09:18 | 15.35 | 14 | 8.8 | 11.8 | -8.8 | 09:23 |
| NIFTY26D1526250CE | 09:25 | 14.41 | 12.85 | 10.8 | 50.9 | 42.3 | - |
| NIFTY26D1526250CE | 10:06 | 19.47 | 17.6 | 9.6 | 1.4 | -9.6 | 10:10 |
| NIFTY26D1526250CE | 10:57 | 12.82 | 11.65 | 9.1 | 9.2 | -9.1 | 11:11 |
| NIFTY26D1526250CE | 12:18 | 15.29 | 13.8 | 9.7 | 90.0 | 90.0 | - |
| NIFTY26D1526250CE | 12:56 | 33.5 | 30.35 | 9.4 | 15.2 | -2.2 | - |
| NIFTY26D1526250CE | 13:58 | 33.11 | 30.2 | 8.8 | 53.7 | 9.8 | - |
| NIFTY26D1526350CE | 09:18 | 10.12 | 9.25 | 8.6 | 9.2 | -8.6 | 09:19 |
| NIFTY26D1526350CE | 09:26 | 9.9 | 8.95 | 9.6 | 35.4 | 23.7 | - |
| NIFTY26D1526350CE | 10:06 | 11.72 | 10.6 | 9.5 | 1.2 | -9.5 | 10:10 |
| NIFTY26D1526350CE | 10:57 | 8.14 | 7.55 | 7.2 | 5.7 | -7.2 | 11:00 |
| NIFTY26D1526350CE | 12:18 | 9.41 | 8.4 | 10.7 | 80.8 | 80.8 | - |
| NIFTY26D1526350CE | 12:56 | 19.36 | 17.6 | 9.1 | 19.6 | -2.4 | - |
| NIFTY26D1526350CE | 13:56 | 17.33 | 15.75 | 9.1 | 78.4 | 31.3 | - |
| NIFTY26D1526350CE | 14:39 | 21.29 | 19.15 | 10.0 | 21.7 | -10.0 | 15:01 |
| SENSEX26D1785700CE | 09:18 | 118.97 | 110.25 | 7.3 | 7.5 | -7.3 | 09:19 |
| SENSEX26D1785700CE | 09:30 | 130.35 | 115 | 11.8 | 20.3 | 7.3 | - |
| SENSEX26D1785700CE | 10:57 | 110.66 | 101.9 | 7.9 | 3.6 | -7.9 | 11:10 |
| SENSEX26D1785700CE | 12:18 | 125.9 | 113.2 | 10.1 | 65.3 | 64.2 | - |
| SENSEX26D1785700CE | 12:56 | 236.23 | 214.4 | 9.2 | 5.2 | -1.7 | - |
| SENSEX26D1785700CE | 14:03 | 270.6 | 246.2 | 9.0 | 19.0 | -9.0 | 14:29 |
