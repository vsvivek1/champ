# The dip and reclaim hourly entry, 11/12/2026

Same five options I traded today, 1-minute Kite candles. This is the second rule tested, the first one is in `x16-hourly-entry-test.md`.

## The rule

- The hourly candle opens at 09:15, 10:15, 11:15, 12:15, 13:15, 14:15, 15:15 with open price O.
- First the price must go UNDER O inside that hour.
- Then the first 1-minute candle that CLOSES back above O is the entry.
- The stop is the lowest low of the dip.
- Hold to the end of that hourly candle.

35 hours checked, the setup fired in 29, and in 6 the price never came back above the open.

## How many 10%, 20%, 30%

Best profit reached from the entry, before the stop was hit.

| version | 10%+ | 20%+ | 30%+ | 40%+ | 50%+ | stopped |
|---|---|---|---|---|---|---|
| In at the reclaim candle close, stop = the dip low | 11 | 9 | 7 | 5 | 5 | 20 of 29 |
| In at O itself on the way up, stop = the dip low | 15 | 12 | 8 | 7 | 6 | 20 of 29 |
| In at the reclaim close, stop = a 1m close under O | 8 | 7 | 4 | 4 | 4 | 23 of 29 |
| In at the reclaim close, no stop | 19 | 15 | 11 | 9 | 7 | - |

## Against the x:16 rule

| | setups | 10%+ | 20%+ | 30%+ |
|---|---|---|---|---|
| x:16 entry, stop = hour open (wick) | 20 | 0 | 0 | 0 |
| x:16 entry, stop = a close under the hour open | 20 | 7 | 3 | 0 |
| dip and reclaim, stop = the dip low | 29 | 11 | 9 | 7 |

The dip and reclaim is much better. The reason is simple: the stop sits under a low the market actually made, not on the open price that the next wick touches anyway.

## But the money came from one hour

Taken honestly, the stop hit at the dip low and otherwise sold at the hour end:

| | trades | green | average | median | average R | added up |
|---|---|---|---|---|---|---|
| every hour | 29 | 7 | 13.9% | -5.8% | 3.94 | 404% |
| without the 12:15 hour | 25 | 3 | -5.2% | -6.3% | -0.50 | -131% |

The 12:15 hour was ONE index move, counted four times because I held three NIFTY calls and one SENSEX call. Take that hour out and the rule loses money: 3 green out of 25, average -5.2% a trade. Only 7 of 29 trades were green even with it.

So the rule does not win often. It wins when the index makes one real move, and the dip low keeps the loss small on all the other tries. Average stop width was 9.5%.

## Every setup

| symbol | hour | open | in at | entry | dip low | stop width % | best % | stop hit | best % no stop | hour end % |
|---|---|---|---|---|---|---|---|---|---|---|
| NIFTY26D1525200PE | 09:15 | 21.55 | 09:16 | 34.75 | 20.05 | 42.3 | 10.8 | 09:41 | 10.8 | -47.3 |
| NIFTY26D1525200PE | 10:15 | 18.25 | 10:16 | 19.95 | 18.05 | 9.5 | 3.0 | 10:19 | 16.5 | -0.8 |
| NIFTY26D1525200PE | 11:15 | 19.75 | 11:16 | 20.3 | 18.75 | 7.6 | 1.2 | 11:18 | 1.2 | -28.8 |
| NIFTY26D1525200PE | 12:15 | 14.4 | never came back above the open | | | | | | | |
| NIFTY26D1525200PE | 13:15 | 7.9 | 13:33 | 8 | 7.65 | 4.4 | 0.6 | 13:38 | 10.0 | -15.6 |
| NIFTY26D1525200PE | 14:15 | 6.75 | 14:17 | 6.9 | 6.5 | 5.8 | 13.0 | 14:46 | 13.0 | -7.2 |
| NIFTY26D1525200PE | 15:15 | 6.4 | 15:22 | 6.55 | 6 | 8.4 | 1.5 | 15:37 | 6.1 | -3.8 |
| NIFTY26D1526200CE | 09:15 | 16.3 | 09:16 | 17.2 | 14.4 | 16.3 | 59.6 | - | 59.6 | 21.2 |
| NIFTY26D1526200CE | 10:15 | 20.85 | 10:20 | 21.35 | 18.9 | 11.5 | 2.3 | 10:23 | 2.3 | -32.6 |
| NIFTY26D1526200CE | 11:15 | 14.4 | 11:16 | 14.5 | 14.35 | 1.0 | 1.7 | 11:17 | 29.7 | 18.6 |
| NIFTY26D1526200CE | 12:15 | 17.2 | 12:16 | 17.35 | 16.5 | 4.9 | 183.9 | - | 183.9 | 146.4 |
| NIFTY26D1526200CE | 13:15 | 42.75 | 13:21 | 42.95 | 40.3 | 6.2 | 6.5 | 13:33 | 49.0 | 28.5 |
| NIFTY26D1526200CE | 14:15 | 55.2 | never came back above the open | | | | | | | |
| NIFTY26D1526200CE | 15:15 | 43.9 | 15:40 | 44.5 | 43.55 | 2.1 | 1.7 | 15:44 | 1.9 | -1.3 |
| NIFTY26D1526250CE | 09:15 | 15 | 09:18 | 16.3 | 10.5 | 35.6 | 33.4 | - | 33.4 | -0.9 |
| NIFTY26D1526250CE | 10:15 | 16.15 | 10:20 | 16.4 | 14.7 | 10.4 | 3.7 | 10:23 | 3.7 | -31.4 |
| NIFTY26D1526250CE | 11:15 | 11.2 | 11:18 | 11.75 | 11.1 | 5.5 | 23.0 | - | 23.0 | 11.5 |
| NIFTY26D1526250CE | 12:15 | 13.1 | 12:16 | 13.3 | 12.6 | 5.3 | 190.2 | - | 190.2 | 147.0 |
| NIFTY26D1526250CE | 13:15 | 32.7 | 13:21 | 33.15 | 31.05 | 6.3 | 1.8 | 13:29 | 53.5 | 31.7 |
| NIFTY26D1526250CE | 14:15 | 43.45 | never came back above the open | | | | | | | |
| NIFTY26D1526250CE | 15:15 | 34 | 15:17 | 37.7 | 33.9 | 10.1 | 8.9 | 15:39 | 8.9 | -11.0 |
| NIFTY26D1526350CE | 09:15 | 9.75 | 09:18 | 10.25 | 7.7 | 24.9 | 30.7 | - | 30.7 | -4.4 |
| NIFTY26D1526350CE | 10:15 | 9.8 | 10:19 | 9.85 | 9.15 | 7.1 | 5.1 | 10:23 | 5.1 | -26.9 |
| NIFTY26D1526350CE | 11:15 | 7.2 | 11:18 | 7.3 | 7.1 | 2.7 | 8.2 | 11:34 | 21.9 | 10.3 |
| NIFTY26D1526350CE | 12:15 | 8.05 | 12:16 | 8.15 | 7.85 | 3.7 | 184.0 | - | 184.0 | 135.6 |
| NIFTY26D1526350CE | 13:15 | 19.2 | 13:21 | 19.25 | 17.95 | 6.8 | 7.0 | 13:33 | 60.5 | 37.1 |
| NIFTY26D1526350CE | 14:15 | 26.4 | never came back above the open | | | | | | | |
| NIFTY26D1526350CE | 15:15 | 19.7 | 15:17 | 21.95 | 19.55 | 10.9 | 9.3 | 15:35 | 9.3 | -17.5 |
| SENSEX26D1785700CE | 09:15 | 154 | never came back above the open | | | | | | | |
| SENSEX26D1785700CE | 10:15 | 127.95 | 10:20 | 129.95 | 116 | 10.7 | 2.3 | 10:24 | 2.3 | -29.2 |
| SENSEX26D1785700CE | 11:15 | 93.05 | 11:17 | 94.25 | 91.05 | 3.4 | 23.2 | - | 23.2 | 14.7 |
| SENSEX26D1785700CE | 12:15 | 108.2 | 12:16 | 110.45 | 106.8 | 3.3 | 125.1 | - | 125.1 | 106.2 |
| SENSEX26D1785700CE | 13:15 | 227.7 | 13:18 | 228.2 | 222.65 | 2.4 | 9.6 | 13:48 | 41.1 | 28.6 |
| SENSEX26D1785700CE | 14:15 | 293.5 | never came back above the open | | | | | | | |
| SENSEX26D1785700CE | 15:15 | 245.35 | 15:17 | 263 | 245 | 6.8 | 7.2 | 15:44 | 7.2 | -9.0 |

## What to do with it

- Keep the dip and reclaim shape, drop the plain x:16 entry.
- Hour end is a bad exit. The 13:15 hour showed 49 to 60% at best and only 28 to 37% at the hour end. A trail or a partial would keep more.
- One day, five symbols, four of them the same NIFTY expiry. These 29 trades are not 29 independent tests. Run the same script over 20 days before trusting it.

## Waiting for the SECOND reclaim (11/12/2026)

Same hours. The price dips under the open and reclaims it; that first reclaim is skipped. It must dip under the open again and reclaim again, and THAT second reclaim is the entry. The stop is the low of the second dip.

Counted two ways. Strict means the dip has to be in an earlier minute than the reclaim minute. Loose means one minute may wick under the open and still close above it.

| counting | which reclaim | setups | 10%+ | 20%+ | 30%+ | 40%+ | 50%+ | stopped | green | average | average R | added up |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| strict | #1 | 29 | 11 | 9 | 7 | 5 | 5 | 20 | 7 | 13.9% | 3.94 | 404% |
| strict | #2 | 18 | 7 | 5 | 2 | 1 | 1 | 14 | 4 | 2.5% | -0.18 | 44% |
| strict | #3 | 12 | 5 | 3 | 2 | 0 | 0 | 9 | 2 | -4.4% | -0.36 | -53% |
| loose | #1 | 34 | 13 | 9 | 7 | 5 | 5 | 25 | 7 | 12.2% | 3.27 | 415% |
| loose | #2 | 19 | 5 | 4 | 1 | 1 | 1 | 17 | 2 | 3.0% | 0.43 | 58% |
| loose | #3 | 15 | 8 | 5 | 3 | 1 | 1 | 10 | 4 | 0.3% | 0.20 | 4% |

## It is worse, not better

- The first reclaim: 29 setups, 11 of them ran 10%+, 7 ran 30%+, average +13.9% a trade, average R 3.94.
- The second reclaim: 18 setups, 7 ran 10%+, 2 ran 30%+, average +2.5% a trade, average R -0.18.
- The third is worse again: average -4.4%.
- Waiting cuts the number of trades almost in half and loses the big ones. Only one of the four big 12:15 moves ever gave a second dip under the open, so the rule sits out the move that paid for the day.
- The shape of it: a second trip under the hour open says the move is not going, and a second reclaim is a weaker signal, not a confirmed one.

So no, do not wait for the second re-entry. If anything the first reclaim is the one worth taking, and the real problem is still the exit, not the entry.
