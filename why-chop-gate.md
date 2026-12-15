# Why the chop gate vetoed you — 09/11/2026

Your reading: efficiency 8.1%, net -32.9 pts for 407.3 pts walked, box 24879.95-24972.95, price inside the box.

## The number
`efficiency = |last close - first close| / sum(|close_i - close_i-1|)` over the last 30 one-minute closes.
This is the Kaufman Efficiency Ratio. 100% is a straight line. 0% is walking all day and ending where you started.

You walked 407.3 points and kept 32.9 of them. 8 points of progress for every 100 points of movement.

## Why a long option cares, and a future would not
Look at which side each thing sits on:
- What PAYS you is net displacement — delta times the move.
- What CHARGES you is time (theta) and the bid-ask you cross on entry and exit.
- Distance walked pays you nothing at all.

So efficiency is literally the ratio of the thing that pays to the thing you sit through.
Low efficiency = the premium bleeds while the index gives your delta nothing to work with.

## Why the line is at 10%
A pure coin-flip random walk over n bars has expected efficiency around 1/sqrt(n).
Over 30 bars that is about 18%. So ~18% is what NO EDGE looks like.
8.1% is less than half of that. The index was not drifting — it was actively pulling back on itself (mean reverting).
10% is set deliberately below the random-walk line so the gate only fires on clear mean reversion, not on a quiet drift.

## The day it was written for: 28/10/2026
- SENSEX travelled 922 points and closed 7 points from its open.
- Spot walked 7,846 points of path to go nowhere.
- The ATM straddle went 910 -> 621. Down 32% in a day. That is what you pay to sit in it.
- Worst cluster: six PE buys between 11:20 and 12:41 for -Rs 5,904 — every one of them placed inside a +604 point index RALLY.

## Why the breakout override did not save you
A coil is low efficiency BY CONSTRUCTION, so the gate alone was wrong, and the override exists for that.
It sets aside the last 5 minutes as "the break" and takes the high/low of the other 25 minutes as the box.
A break counts only if price clears the box edge by `escapeFrac` (0.25) of the box's own width.

Your box was 24879.95-24972.95 = 93 points wide. 25% of that is 23.25. So the override needed:
- up break: above 24996.20
- down break: below 24856.70

Price was INSIDE the box. Nothing had broken yet. The override is evidence-based, not a waiver — a fake break inside a rotting range never leaves the box.

## The honest caveat — where this rule is mis-aimed
This rule assumes you are making a DIRECTIONAL bet that needs follow-through.
A small fixed-target scalp that harvests pops does NOT need net displacement and can actually prefer a choppy tape.
If the trade you lost was that kind of scalp, the gate was aimed at the wrong style, not at a bad trade.

Also note your net was NEGATIVE (-32.9). The index drifted DOWN over those 30 minutes.
If you were buying a CE, the `wrongway` bias gate would most likely have refused it too, for a separate and better reason.

## One losing veto is not evidence
A filter that blocks chop will always block some winners. The question is the full set, not this one trade.
Run `node mockAutoRun.js` with `minEff` at 10 vs 0 over the same days and compare the totals before changing it.

## The levers, in noTrade.json
| key | now | what it does |
|---|---|---|
| `blockChop` | true | set false to switch the gate off completely |
| `minEff` | 10 | the % line. Lower = fewer vetoes. Below ~5 it stops meaning anything |
| `regimeWin` | 30 | minutes in the window. Shortening does NOT fix a coil — tested, 10 min read 17.6% on a real break |
| `breakWin` | 5 | minutes set aside as the candidate break |
| `escapeFrac` | 0.25 | how far clear of the box edge counts as out. 0.15 would have needed only 24986.90 |

If you want it looser without going blind, drop `escapeFrac` to 0.15 first. That keeps the chop block but lets a smaller break through, which is the case you actually hit today.
Note the gate is already SOFT when index speed is over 1.2x — a fast tape overrides it.
