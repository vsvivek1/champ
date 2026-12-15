# Coil before a breakout vs chop that bleeds — 09/11/2026

Measured on 21 NIFTY days, 1-min index closes (09/10/2026 - 09/11/2026), from Kite.
All numbers are INDEX POINTS with a flat 18-pt stop / 40-pt target / 20-min hold.
That is not how the app actually trades (premium, 3-candle-low stops, partials), so
read these as a RANKING between settings, not as rupees.

## 1. The 24650 trade was not lost to the chop gate

It was lost to a bug in the lunch gate.

```
12:04 - volume 0% of opening (134030 vs 170191970), need >=60%
```

`secCandles` holds 5-SECOND buckets, not 1-minute candles. The gate read
`candles[candles.length-1].volume` (5 seconds of volume) and divided it by
`candles[0].volume`. And the first bucket is built with `secVolBase` at 0, so its
`volume` is the WHOLE DAY'S cumulative volume at the moment we subscribed.

The gate was dividing 5 seconds by a day. 0.08%. It could never pass. Every minute
of 12:00-13:15 and everything after 15:10 was hard-blocked every single day.

- `SETUP BOUNCE NIFTY26N0924650PE @ 7.1 - stop 5.25, partial 9.9, 1.51R` - refused by it.
- `blockLunch: false` was also ignored by this gate entirely, so the switch was dead.

Fixed: both windows now use `volFlow()` - the last completed minute against the median
of the previous 20 minutes of the same strike. Too few bars = no opinion, not a block.
`blockLunch: true` now means a hard clock block that volume cannot buy out of.
Verified live at 12:06: lunch is off the blocker list, only `redcandle` remained.

## 2. The coil theory does not hold

"Before a good breakout it will look like this only" - measured, it does not.
1,983 chop-vetoed minutes, outcome = biggest one-way run in the next 20 min:

| the vetoed tape looked like | minutes | a 50-pt run followed | median best run |
|---|---|---|---|
| narrow box (<=39 pts) AND contracting | 295 | 7.5% | 27 pts |
| all vetoed minutes | 1983 | 20.8% | 30 pts |
| wide box (>39 pts), not contracting | 571 | 28.7% | 36 pts |

The tight contracting coil is the WORST follow-through, not the best. Box width,
contraction, and position inside the box all give weak or backwards gradients:

| where price sat in the box | minutes | win | avg |
|---|---|---|---|
| mid-box or behind (press < 0.6) | 254 | 44.1% | +2.36 pts |
| pressing the bias edge (press >= 0.8) | 685 | 47.3% | +3.17 pts |

A 0.8-pt difference. Nothing to build a rule on.

## 3. What IS broken: escapeFrac 0.25

This is the real finding. Chop minutes that the breakout override RELEASED, bias side,
one trade at a time (no overlapping samples):

| escapeFrac | releases / 21 days | win | avg pts | total pts | pts given up before entry |
|---|---|---|---|---|---|
| 0.00 | 110 | 40.0% | +0.28 | +31 | 4.9 |
| 0.05 | 98 | 38.8% | +0.44 | +43 | 6.6 |
| **0.10** | **82** | **39.0%** | **+0.55** | **+45** | **8.2** |
| 0.15 | 65 | 40.0% | +0.27 | +17 | 9.3 |
| 0.20 | 53 | 34.0% | -2.35 | -125 | 10.6 |
| **0.25 (live now)** | **42** | **28.6%** | **-4.15** | **-174** | **11.3** |

At the live setting the override is a LOSING rule: 42 trades, 28.6% win, -174 pts.
0.35 and 0.50 are 15 and 2 trades - noise, ignore them.

Why: the margin scales with the box. On the box in the veto (24937.75-25044.75,
107 pts wide) 25% is 26.75 pts. Long needs 25071.5, short needs below 24911. By then
the move is spent - 11.3 pts of it given up on average before the entry even fires.

## 4. The answer to "how do I block early entry but not the coil"

The mechanism is already right: **price must have LEFT the box.** That is what blocks
early entry, and it should stay. The threshold is what is wrong.

Drop `escapeFrac` from 0.25 to 0.10:

```
# in noTrade.json
"escapeFrac": 0.10
```

- Entry INSIDE the box stays blocked. Nothing early gets through.
- Releases double: 42 -> 82 over 21 days.
- Win rate 28.6% -> 39.0%, total -174 pts -> +45 pts.
- On a 107-pt box the clear needed drops from 26.75 pts to 10.7 pts.

Be honest about the size of it: +0.55 pts average is thin, and 82 trades over 21 days
is a small sample. This is "stop losing money on the override", not "found an edge".

Do NOT lower `minEff` instead. Entering inside the box on the bias side averaged
+3.51 pts vs +1.20 for waiting, which looks like an argument for it - but those 1,386
samples overlap heavily (every minute of the same coil is counted again) and the
measurement is index points, which is exactly where theta and two spread crossings do
NOT appear. The chop gate's premise is about those costs. The override threshold is a
clean fix; minEff is not.

## Files

- `chartApp.js` - lunch/late gate rewritten on `volFlow()`. Backup `chartApp.js.bak-lunchvol-*`.
- `noTrade.json` - `escapeFrac` NOT changed yet, waiting on your word.
- Study scripts in the scratchpad: `coilstudy.js`, `waitvsnow.js`, `edgepress.js`, `escapefrac.js`.

## Next

- Say go and I set `escapeFrac` to 0.10 (no restart needed, the file is read fresh).
- Watch the 12:00-13:15 window today now that lunch is honest.

---

# 2R floor — 09/11/2026

Instruction: take a trade only if reward:risk is 2 or more, measured **to the first level**.

`pickResistance()` already returns the NEAREST resistance above entry inside the
`levelGapPct`-`levelMaxPct` band, so `rr = (first level - entry) / (entry - stop)`
was already measured to the first level. Only the threshold and two holes needed work.

## Changed

| file | setting | was | now |
|---|---|---|---|
| `setupAlerts.json` | `minRR` | 1.5 | 2 |
| `autoTrade.json` | `minRR` | 1.5 | 2 |
| `oiSignals.json` | `minRR` | 1.5 | 2 |
| `chartApp.js` | `OI_DEFAULTS.minRR` | 1.5 | 2 |
| `autoPilot.js` | `DEFAULTS.minRR` | 1.5 | 2 |

## Two holes that would have made the 2R rule decorative

1. `chartApp.js`: `const thin = !waive && (rr == null || rr < cfg.minRR);`
   speedgreen and holdlow are waived kinds, so they skipped the R check completely
   — a measured 0.4R speedgreen still read TAKE. Now:
   `const thin = rr == null ? !waive : (rr < cfg.minRR);`
   The waiver covers only the UNMEASURABLE case (no resistance in the band, which is
   normal for a movement setup). A measured R under the floor blocks any kind.

2. `autoPilot.js`: the R check sat inside `if (levelKinds.includes(row.kind))`, so only
   bounce and break were checked. Now any row that carries an `rr` is checked.
   `minTouches` stays levelKinds-only — a touch count means nothing without a level.

## What this costs — read this before leaving it on

From `setupLog.json` (447 rows, 37 of them TAKE):

| R:R of the TAKE rows | count |
|---|---|
| no level above (rr null) | 1 |
| 0 - 1 | 7 |
| 1 - 1.5 | 2 |
| 1.5 - 2 | 11 |
| 2 - 3 | 13 |
| 3+ | 3 |

**TAKE rows drop from 37 to 16 — 43% survive.** The 1.5-2 band alone is 11 rows.

Per kind:

| kind | TAKE rows | reach 2R | no level |
|---|---|---|---|
| bounce | 14 | 9 | 0 |
| break | 11 | 6 | 0 |
| speedgreen | 10 | **0** | 1 |
| holdlow | 2 | 1 | 0 |

**speedgreen is effectively switched off.** Not one of its 9 measured rows reached 2R —
it fires on speed, and by the time an option is moving 2x its own pace the nearest
resistance is already close. If you want speedgreen alive, it needs its own lower floor,
not the global one.

Also: today's winner would have been refused. `NIFTY26N0924650PE` entry 4.80, stop 4.35,
first level 5.10 → risk 0.45, reward 0.30 = **0.67R**. It paid +Rs 263 gross / +Rs 66 net
on the runner after the partial.

## Honest limit on the evidence

Only 15 closed trades in `tradeLog.json` could be joined to a setup row carrying an R
(setupLog is newer than most of the trade history):

| band | trades | win | total |
|---|---|---|---|
| rr < 1.5 | 11 | 64% | +Rs 635 |
| rr 1.5-2 | 2 | 100% | +Rs 559 |
| rr >= 2 | 2 | 100% | +Rs 75 |

Two trades above 2R. That proves nothing either way. The 2R floor is your instruction
applied correctly, not a setting the data has endorsed. Give it a week of setupLog rows
and the same join will actually be able to answer it.

## Next

- Decide on speedgreen: leave it dead, or give it its own floor (say 1.2R).
- `escapeFrac` 0.10 still waiting on your word (section 4 above).

---

# The 13:14 24650PE — what actually blocked it

NIFTY26N0924650PE went **4.00 (13:14 close) → 8.25 (13:18 high), +106% in four minutes.**
The index broke down 24905.90 → 24860.80 over the same bars.

Three setups fired into it. Each was stopped by a different thing:

| time | kind | ltp | R | verdict | stopped by |
|---|---|---|---|---|---|
| 13:12:38 | bounce | 3.70 | none | BLOCKED | chop (eff 8.4%, inside the box) |
| 13:13:13 | speedgreen | 4.15 | 1.0 | **THIN** | **the 2R floor set today** |
| 13:15:00 | break | 4.15 | 0.12 | BLOCKED | chop (eff 1.1%, inside the box) |

## At 13:14 the chop gate was right

Minute by minute, the box and what each `escapeFrac` would have done:

| time | index | 30m eff | box (25m) | width | clear needed 0.25 / 0.10 | 0.25 | 0.10 |
|---|---|---|---|---|---|---|---|
| 13:13 | 24920.80 | 9.3% | 24901.80-24962.40 | 60.6 | 15.2 / 6.1 | — | — |
| 13:14 | 24905.90 | 1.1% | 24903.05-24962.40 | 59.4 | 14.8 / 5.9 | — | — |
| 13:15 | 24891.85 | 5.9% | 24903.05-24962.40 | 59.4 | 14.8 / 5.9 | — | **DOWN** |
| 13:16 | 24871.40 | 16.9% | 24903.05-24962.40 | 59.4 | 14.8 / 5.9 | **DOWN** | DOWN |
| 13:17 | 24860.80 | 17.3% | 24903.05-24962.40 | 59.4 | 14.8 / 5.9 | DOWN | DOWN |

At 13:14 the index was 24905.90 against a box low of 24903.05 — **2.85 points INSIDE the
box.** The breakdown had not happened yet. No honest setting releases there. That is the
"early entry" you said must stay blocked, and it stayed blocked correctly.

The breakdown is the 13:15 bar. That is where the argument is.

## What each change would have bought on this one trade

24650PE 1-min: 13:15 o4.15 h5.05 c4.85 | 13:16 o4.85 h6.90 c5.65 | 13:17 h7.40 | 13:18 h8.25

| setting | entry | time | gain to the 8.25 high |
|---|---|---|---|
| speedgreen at 1.0R (yesterday's rules) | 4.15 | 13:13 | +99% |
| `escapeFrac` 0.10 | 4.85 | 13:15 | +70% |
| `escapeFrac` 0.25 (live now) | 5.65 | 13:16 | +46% |
| what actually happened | — | — | 0 |

One minute of release time is worth 0.80 of premium here — 16% of the entry.

## The conflict I have to put to you

The setup built to catch exactly this move is speedgreen. It waives chop on purpose,
because "the option is already moving 2x its own pace" is direct evidence that beats a
30-minute average. At 13:13 it fired at 4.15 and was the best entry of the three.

The 2R floor you set at 12:20 is what refused it. Not chop. And it is not a one-off:
of 10 speedgreen TAKEs in the log, **none** reached 2R. A speed setup measures its R
against whatever resistance is nearest, and by the time an option is running 2x, that
resistance is close — a low R is structural to the setup, not a sign of a bad trade.

So the two instructions pull against each other on this exact trade.

## Next

- `escapeFrac` 0.25 -> 0.10 (section 4 and the table above both point the same way).
- Decide speedgreen: keep the global 2R and it stays dead, or give it its own floor.
