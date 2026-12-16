# Volume and OI on the candle that starts a +10% move — 02/12/2026

## What I measured

- Data: 1-minute candles with volume and OI, from `GET /api/candles?tf=1m` (Kite historical),
  for all **23 option symbols the app touched today** — 11 NIFTY 26D08, 12 SENSEX 26D08.
- **"First green candle of a move"** = a green candle (close > open) whose previous candle was
  red or flat. So it is the first green of a leg, not the fifth.
- **"a move of at least +10%"** — measured two ways, because they answer different questions:
  - **Backward (what the chart shows you later):** from the previous candle's close to the
    highest high reached in the next 5 minutes, leg dead the moment a candle closes back
    below the starter's open.
  - **Forward (what you can actually trade):** from the **close** of that green candle — the
    first price you could have paid — to the highest high in the next 5 minutes.
- Volume compared two ways: against the **previous candle**, and against the symbol's own
  **20-minute median volume** (`volX`), which is what the app already uses for the volume gate.
- OI compared over the **prior 5 minutes**. Kite's 1-minute OI is a coarse snapshot — it does
  not change every minute — so a 1-minute OI delta is mostly zero and useless. 5 minutes is
  the shortest window that carries information.

## Answer: volume and OI do not mark that candle

### Backward test — 1965 first-green candles, 600 ran +10% within 5 min (30.5%)

| field | starter of a +10% move | every other first-green candle | ratio |
|---|---|---|---|
| volume | 71,740 | 62,840 | 1.14 |
| volume vs previous candle | **0.83x** | 0.84x | 0.99 |
| volume vs own 20-min median | **0.99x** | 0.84x | 1.18 |
| OI change, prior 5 min | +0.54% | +0.37% | 1.46 |
| green body | **+4.42%** | +1.72% | **2.57** |
| candle range | +7.07% | +4.59% | 1.54 |

OI rising over the prior 5 minutes: **58%** of starters, **60%** of the rest. No separation.

### Forward test — 2148 candles, 389 added another +10% after the close (18.1% base rate)

| field | went on +10% | did not | ratio |
|---|---|---|---|
| volume | 67,210 | 66,460 | 1.01 |
| volume vs previous candle | 0.83x | 0.89x | 0.93 |
| volume vs own 20-min median | 0.93x | 0.89x | 1.04 |
| OI change, prior 5 min | +0.26% | +0.41% | 0.63 |
| green body | +3.72% | +2.23% | 1.67 |

**The starter candle carries ordinary volume.** Median 0.93x its own 20-minute median, and
**0.83x the candle before it** — slightly *less* volume than the red candle it followed.

## High volume is actively worse

Hit rate for "adds another +10% in 5 min", base rate 18.1%:

| volume vs previous candle | hit rate |
|---|---|
| >= 3x | **8.0%** (4/50) |
| >= 2x | 9.9% (12/121) |
| >= 1.5x | 13.5% (23/170) |
| >= 1x | 16.7% (87/522) |
| 0.6x - 1x | **21.4%** (180/842) |
| < 0.6x | 18.7% (83/443) |

| volume vs own 20-min median | hit rate |
|---|---|
| >= 3x | 16.7% (5/30) |
| >= 2x | **14.3%** (16/112) |
| >= 1.5x | 17.1% (35/205) |
| >= 1x | **20.6%** (114/554) |
| 0.6x - 1x | 19.0% (153/805) |
| < 0.6x | 14.9% (66/442) |

A volume spike on the first green candle is a **worse** entry than an average candle. That
is the one-minute climax: the volume arrives when the move is already being paid for.

## OI gives nothing either

| OI change, prior 5 min | hit rate |
|---|---|
| >= +3% | 20.3% (80/395) |
| +1.5% to +3% | 19.4% (60/309) |
| +0.5% to +1.5% | 13.4% (44/329) |
| 0 to +0.5% | 14.8% (35/236) |
| -1% to 0 | 14.6% (51/350) |
| < -1% (OI falling) | **22.5%** (119/529) |

OI **falling** scores best — short covering — but 22.5% against a base of 18.1% is not a
signal you can size on.

## The only thing that separates: the body of the candle itself

| green body | hit rate (forward) |
|---|---|
| >= 6% | 25.9% (66/255) |
| 4% - 6% | **29.0%** (109/376) |
| 2.5% - 4% | 20.6% (89/431) |
| 1.5% - 2.5% | 11.1% (46/414) |
| 0.5% - 1.5% | 12.0% (60/501) |
| < 0.5% | 11.1% (19/171) |

A 4%+ green body is worth about **29% vs 18%** base. On the backward test a 6%+ body shows
84%, but that is mostly circular — a 6% body is already most of a 10% move.

## NIFTY26400CE, the symbol from this morning

Only one candle today qualified on the strict 5-minute test:

| time | base | open | close | move | mins | volume | volX | vol vs prev | dOI 5m |
|---|---|---|---|---|---|---|---|---|---|
| 14:29 | 18.40 | 18.40 | 18.90 | +17.4% | 4 | 23,400 | **0.78x** | 1.17x | +15,340 (+0.38%) |

Below-median volume. The 15:13 entries you took were not on one of these candles at all.

## What this means for the app

- A **volume gate on the entry candle is not an edge** on this data, and the `>=2x` shape is
  a mild negative. The existing QUICK check (`last minute vs median`) passed both of today's
  26400CE buys at 1.74x and 1.86x — right in the band that scored 14%.
- An **OI gate on the entry candle is noise.** The OI signal the app already has works off a
  5-minute OI *crash* with price up, which is the one cell above that does score — keep that
  one, do not generalise it.
- If anything is worth gating on, it is **body size >= 4%** on the first green candle.

## Caveats, said plainly

- **One day.** 02/12/2026, 23 symbols, 2,148 candles. Expiry-week options swing 10% on noise,
  which is why the base rate is as high as 18%. Do not read this as a rule yet.
- Kite 1-minute OI is a snapshot, not a tick count. 1-minute OI deltas are mostly 0; the
  5-minute window is the honest floor.
- A 10% move on a 15-rupee option is Rs 1.50. Charges and the spread eat a real part of that.
- Scripts kept in the scratchpad: `an3.py` (backward), `an4.py` (forward).
