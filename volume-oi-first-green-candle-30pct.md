# Volume and OI on the candle that starts a +30% move — 02/12/2026

Same method and same data as `volume-oi-first-green-candle.md` (23 option symbols the app
touched today, 1-minute candles with volume and OI from Kite, first green candle after a red
or flat one). Only the threshold changed: **+30%** instead of +10%, and the window is 10
minutes instead of 5, because a 30% move needs room.

## How rare it is

| test | starters found | share of all first-green candles |
|---|---|---|
| backward (from the previous close, what the chart shows later) | 99 | 4.7% of 2,123 |
| forward (from the candle's close, what you could buy) | 77 | 3.6% of 2,123 |

## The answer: volume is BELOW normal, and OI build is the only real mark

### Medians, forward test (77 starters vs 2,046 others)

| field | starter of a +30% move | every other first-green candle | ratio |
|---|---|---|---|
| volume | 54,340 | 66,225 | **0.82** |
| volume vs previous candle | **0.76x** | 0.88x | 0.86 |
| volume vs own 20-min median | **0.82x** | 0.90x | 0.91 |
| **OI change, prior 5 min** | **+1.31%** | +0.40% | **3.27** |
| OI change, absolute | +10,840 | +4,960 | 2.19 |
| green body | +4.28% | +2.39% | 1.79 |
| candle range | +6.65% | +5.47% | 1.22 |

- **64%** of the +30% starters had volume **under** their own 20-minute median.
- **83%** had **less** volume than the red candle they followed.
- **71%** had OI rising over the prior 5 minutes.

This is the +10% finding, only sharper: the candle that starts the big move is a **quiet**
candle. The volume shows up later, when the move is being paid for.

## A volume spike rules it out completely

Hit rate for "ran +30% in the next 10 min", base rate 3.6%:

| volume vs own 20-min median | hit rate |
|---|---|
| >= 3x | **0 / 29 = 0.0%** |
| >= 2x | **0 / 108 = 0.0%** |
| >= 1.5x | 1 / 202 = 0.5% |
| 1x - 1.5x | 27 / 548 = 4.9% |
| 0.6x - 1x | 33 / 796 = 4.1% |
| < 0.6x | 16 / 440 = 3.6% |

| volume vs previous candle | hit rate |
|---|---|
| >= 3x | **0 / 50 = 0.0%** |
| >= 2x | 2 / 121 = 1.7% |
| >= 1.5x | 2 / 169 = 1.2% |
| 1x - 1.5x | 9 / 514 = 1.8% |
| **0.6x - 1x** | **45 / 829 = 5.4%** |
| < 0.6x | 19 / 440 = 4.3% |

**Not one** of the 108 candles with 2x+ its median volume, and not one of the 50 with 3x+ the
previous candle, went on to a +30% move. At the +10% threshold a volume spike was mildly
negative. At +30% it is a clean disqualifier on this day's data.

## OI: this is the one that carries something

| OI change, prior 5 min | hit rate |
|---|---|
| >= +3% | 18 / 390 = 4.6% |
| **+1.5% to +3%** | **19 / 309 = 6.1%** |
| +0.5% to +1.5% | 14 / 328 = 4.3% |
| 0 to +0.5% | 4 / 236 = 1.7% |
| -1% to 0 | 7 / 349 = 2.0% |
| < -1% (OI falling) | 15 / 511 = 2.9% |

A steady OI build of **+1.5% to +3% over 5 minutes** is worth 6.1% against a 3.6% base —
about **1.7x the base rate**. Flat OI (0 to +0.5%) is the worst cell at 1.7%. This flips the
+10% result, where OI *falling* scored best. At +30% it is fresh positions going on, not
covering.

## Green body still helps, in a band

| green body | hit rate |
|---|---|
| >= 6% | 9 / 255 = 3.5% |
| **4% - 6%** | **32 / 375 = 8.5%** |
| 2.5% - 4% | 24 / 424 = 5.7% |
| 1.5% - 2.5% | 4 / 404 = 1.0% |
| 0.5% - 1.5% | 7 / 496 = 1.4% |
| < 0.5% | 1 / 169 = 0.6% |

4-6% is the band. **Over 6% drops back to the base rate** — by then the candle has spent the
move. Same shape as the +10% table, one band lower.

## The part that matters more than any of the above

These 77 starters are **not 77 independent events**. They cluster into about eight minutes of
the day, with whole strike chains lighting up together:

| minute | strikes that started a +30% move |
|---|---|
| 10:41 | 13 |
| 10:36 | 9 |
| 13:33 | 9 |
| 14:52 | 8 |
| 11:42 | 7 |
| 14:29 | 7 |
| 15:02 | 6 |
| 10:05 | 5 |

So this is really **8 index moves**, not 77 option setups. The option's own volume and OI are
not what started anything — the index moved and every strike on that side repriced. That is
why the option's volume looks ordinary: there was nothing special happening in that option.

**74 of the 77 were SENSEX. Only 3 were NIFTY**, and all three were the same 10:41 minute:

| sym | time | base | move | body% | vol | volX | v/prev | dOI 5m |
|---|---|---|---|---|---|---|---|---|
| NIFTY24800PE | 10:41 | 16.35 | +37.3% | 0.93% | 54,340 | 1.37x | 1.51x | +15,990 (+0.51%) |
| NIFTY24850PE | 10:41 | 19.45 | +37.3% | 2.10% | 17,225 | 0.52x | 0.67x | +13,845 (+1.70%) |
| NIFTY24900PE | 10:41 | 23.15 | +37.4% | 1.09% | 24,310 | 0.49x | 0.83x | -4,355 (-0.19%) |

NIFTY26400CE — the symbol from this morning — had **no +30% starter today at all**.

## What to do with it

1. **Do not build a volume gate that wants high volume.** On both thresholds it is at best
   neutral and at +30% it is negative. If you want a volume rule, it should be *reject the
   spike*: skip the entry when the candle is >= 2x its 20-minute median. 108 candles today,
   0 of them led to +30%.
2. **An OI-build filter is worth testing:** +1.5% to +3% over the prior 5 minutes. 1.7x the
   base rate is thin but it is the only input here pointing the right way.
3. **Watch the index, not the option.** Eight minutes produced every +30% move today. A gate
   reading the option's own tape will keep missing them, because the option's tape is quiet
   at exactly that moment.
4. **PE side, SENSEX, morning.** 74/77 SENSEX and the biggest cluster at 10:36-10:41 on the
   PE chain. One day is not a rule, but it is where the +30% moves were.

## Caveats

- **One day, 02/12/2026.** 2,123 candles, but only ~8 independent index moves behind the 77
  hits. The real sample is 8, not 77. Every percentage above should be read with that in mind.
- The 0/108 and 0/50 cells are the strongest numbers here and the least likely to be luck,
  because they are a *lack* of events across a large denominator.
- Kite 1-minute OI is a coarse snapshot; 5 minutes is the shortest honest window.
- Script: `an30.py` in the scratchpad.
