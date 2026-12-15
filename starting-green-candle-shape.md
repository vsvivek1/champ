# Does the starting green candle have a particular feature? — 02/12/2026

Same data as the two volume/OI notes: 23 option symbols the app touched today, 1-minute
candles from Kite, 2,123 "first green candle after a red or flat one". Forward test only —
measured from the candle's **close**, the first price you could have paid, over the next
10 minutes, leg dead the moment a candle closes under the starter's low.

Base rates: **26.8%** went on to +10%, **3.7%** went on to +30%.

## Yes. One feature stands out, and it is the shape, not the size

### The single strongest: no lower wick

The candle **opens at or within a hair of its own low**. It never dips first.

| lower wick as share of range | +10% hit | +30% hit |
|---|---|---|
| **< 5%** | 34.2% (1.28x) | **7.1% (1.93x)** |
| 5% - 15% | 24.3% (0.90x) | 2.4% (0.65x) |
| 15% - 30% | 23.8% (0.88x) | 3.1% (0.84x) |
| 30% - 50% | 24.8% (0.92x) | 2.0% (0.53x) |
| >= 50% | 26.5% (0.98x) | 2.2% (0.59x) |

Median lower wick: **0.051 of range** for a +30% starter, **0.196** for every other first
green candle. Nearly 4x tighter. This is the clearest single number in the whole study.

### Second: the body fills the candle

| body as share of range | +10% hit | +30% hit |
|---|---|---|
| >= 80% | 37.1% (1.37x) | 4.4% (1.18x) |
| **60% - 80%** | 29.0% (1.07x) | **7.9% (2.13x)** |
| 40% - 60% | 28.2% (1.04x) | 2.6% (0.69x) |
| 20% - 40% | 19.2% (0.71x) | 1.3% (0.36x) |
| < 20% | 23.3% (0.86x) | 1.5% (0.41x) |

Median body-of-range: **0.657** for +30% starters vs **0.500** for the rest.

### Third: the body is 2.5% - 6% of price, not bigger

| green body (% of open) | +10% hit | +30% hit |
|---|---|---|
| >= 6% | — | 3.5% (0.95x) |
| 4% - 6% | 29.0% | **8.5% (2.30x)** |
| 2.5% - 4% | 20.6% | 5.7% (1.54x) |
| 1.5% - 2.5% | 11.1% | 1.0% (0.27x) |
| < 1.5% | ~12% | ~1.0% |

Over 6% and it falls back to the base rate — the move is already spent inside the candle.

## Just as useful: what the candle is NOT

| feature | share of +30% starters | share of the rest | lift |
|---|---|---|---|
| closed above the previous candle's high | **15%** | 30% | **0.51** |
| swept the previous candle's low | 30% | 37% | 0.81 |
| opened below the previous close | 4% | 5% | 0.73 |
| closed above the previous candle's open | 39% | 46% | 0.86 |

**It is not an engulfing candle and not a breakout candle.** It sits inside the previous
candle's high. Only 15% of the +30% starters took out the prior high, against 30% of
ordinary first-green candles.

And it is not an expansion candle:

| range vs 20-min median range | +30% hit |
|---|---|
| >= 2x | 3.5% (0.94x) |
| **1.5x - 2x** | **0.6% (0.15x)** |
| 1x - 1.5x | 4.0% (1.07x) |
| 0.6x - 1x | 4.9% (1.33x) |
| < 0.6x | 0.8% (0.22x) |

Median range: **0.96x** its own 20-minute median. A completely ordinary-sized candle.

### Where it sits on the chart

| close vs the 20-min high | +30% hit |
|---|---|
| more than 15% below | 1.8% (0.49x) |
| **8% - 15% below** | **6.7% (1.79x)** |
| 4% - 8% below | 5.1% (1.38x) |
| 1% - 4% below | 1.5% (0.41x) |
| **within 1% of the high** | **0 / 151 = 0.0%** |

| close vs the 20-min low | +30% hit |
|---|---|
| more than 8% above | 4.7% (1.27x) |
| 4% - 8% above | 3.6% (0.95x) |
| **within 2% of the low** | **0 / 240 = 0.0%** |

Mid-range. Not at the 20-minute high, not at the 20-minute low. **Zero** of the 151 candles
that closed within 1% of the 20-minute high, and zero of the 240 that closed within 2% of the
20-minute low, went on to +30%.

## The portrait

> An **ordinary-sized green candle that opens at its low and closes near its high** — all
> body, no lower wick — sitting **mid-range**, 4-15% under the last 20 minutes' high,
> **without** breaking the previous candle's high, **without** a range expansion, and
> **without** a volume spike. Body 2.5-6%.

A quiet marubozu. Everything that looks exciting on a chart — the engulfing bar, the range
expansion, the volume spike, the break of the 20-minute high — scores **at or below** the
base rate, and several of those cells are flat zero.

## Stacking them (read the caveat under this)

| filter set | +10% | +30% |
|---|---|---|
| everything | 26.8% (2123) | 3.7% (2123) |
| A. no lower wick <5% | 34.2% (535) | 7.1% (535) |
| B. body >=60% of range | 32.1% (826) | 6.5% (826) |
| G. body 2.5-6% | 34.1% (800) | 7.0% (800) |
| A+B | 37.2% (363) | 8.8% (363) |
| A+B+C (range <1.5x) | 37.9% (269) | 11.9% (269) |
| A+B+C+D (volume <1.5x) | 38.5% (252) | 12.7% (252) |
| A+B+C+D+E (no break of prev high) | 47.8% (113) | 20.4% (113) |
| A+B+C+D+E+G | **55.8% (86)** | **23.3% (86)** |
| A+B+C+D+E+F+G (+ 4-15% under 20-min high) | 52.1% (48) | **37.5% (48)** |

## Caveats — and they matter more than the table above

- **This is one day.** Six stacked filters on 2,123 candles from a single session is
  overfitting, and the bottom rows of that table should not be trusted. The 20 hits in the
  A-G set come from roughly five minutes of the day (13:57, 10:36, 13:33, 09:49, 13:29) —
  so about **five independent events**, not 20.
- **Trust the single features, not the stack.** "No lower wick", "body fills the range",
  "body 2.5-6%", "did not break the prior high", "no range or volume expansion" each point
  the same way at **both** +10% and +30%. That consistency across two thresholds is the only
  real evidence here.
- **Red-candle streak is noise.** It looked strong (3 reds before = 2.76x at +30%) but it is
  non-monotonic — 2 reds scores 0.44x, 5 reds scores 0.37x. Ignore it.
- Gap at the open was flat zero in both groups. Options on a 1-minute chart do not gap.
- The whole +30% population is ~8 index moves repriced across the strike chain, 74 of 77 on
  SENSEX. The option's own candle is a read on the index, not on the option.
- Next step if you want this to be real: run the same script over 20-30 sessions. Scripts are
  `shape.py` and `combo.py` in the scratchpad.
