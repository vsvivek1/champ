# NIFTY26N0924550PE, 09:54 BOUNCE — what the veto actually cost — 09/11/2026

## The four signals on this option today
| time | setup | ltp | stop | target | R:R | verdict | eff | bias |
|---|---|---|---|---|---|---|---|---|
| 09:54:00 | BOUNCE | 5.60 | 4.80 | 7.25 | 2.06R | **BLOCKED** | 0.9% | up |
| 09:54:18 | SPEEDGREEN | 6.25 | 4.80 | 7.25 | 0.69R | TAKE | 4.1% | flat |
| 10:04:00 | HOLDLOW | 5.85 | 5.15 | 7.25 | 2.00R | TAKE | 6.8% | flat |
| 10:05:05 | BOUNCE | 6.00 | 5.35 | 7.25 | 1.92R | TAKE | 13.1% | down |

Note: the 8.1% you read off the panel was a later refresh. At the moment of the block the efficiency was **0.9%** — the worst reading of the day.

## What the option actually did (1-min candles from Kite)
```
09:53  o 4.90  h 5.65  l 4.85  c 5.60
09:54  o 5.60  h 6.70  l 5.55  c 6.70
09:55  o 6.70  h 7.90  l 6.45  c 6.90   <-- target 7.25 hit here
...
10:11  o 4.90  h 5.50  l 4.75  c 5.40   <-- stop 4.80 first touched here, 17 min later
```
- Target 7.25 was hit at **09:55**, one minute after the signal.
- Stop 4.80 was never threatened until 10:11, long after the partial would have been booked.

**So yes — the chop gate blocked a winner. You are right about that.**

## But the gate did not block the trade. It blocked the price.
18 seconds later SPEEDGREEN fired on the SAME symbol, SAME stop 4.80, SAME target 7.25, and said TAKE at 6.25.
That entry also hit 7.25 at 09:55.

So what the veto actually cost was:
- **0.65 points of premium** = ₹48.75 per lot of 75.
- R:R fell from **2.06 to 0.69** — that is the part that matters, because it changes how much you are allowed to size.

It did not cost you the trade. It cost you the good fill and the good R.

## Why BOUNCE was refused and SPEEDGREEN was not
In `chartApp.js`:
```js
const WAIVED_BY_KIND = {
    speedgreen: ['chop', 'wrongway', 'steep', 'redcandle', 'dead', 'thin', 'lunch', 'late', 'open', 'impulse'],
    holdlow:    ['chop', 'wrongway', 'steep', 'redcandle', 'dead', 'thin', 'lunch', 'late', 'open', 'impulse'],
};
```
`bounce` is not in that list, so it waives nothing.

The reasoning was that speedgreen and holdlow carry their own evidence (2x its own pace with a green minute; three red candles then a 3-minute hold), while a bounce off a level is weaker evidence on its own.
Today that reasoning produced a worse outcome than having no gate at all on this symbol: the weaker-R entry was allowed and the stronger-R entry was refused.

## Also worth seeing: it was blocked by TWO gates, not one
```
BLOCKED: Index not chopping (30-min efficiency >= 10%, or out of the range) | PE needs the index biased down
```
Bias was **up** at 09:54 and the PE still paid, because the down-leg started in that exact minute.
Lowering `minEff` alone would NOT have let this trade through. The `wrongway` gate would still have refused it.

## What I would change — and what I would not
**Do not** drop `minEff`. At 0.9% efficiency the gate was reading the tape correctly; the problem is not the number.

**Do not** add `bounce` to `WAIVED_BY_KIND` as it stands — that waives chop for every bounce, including the weak ones in a rotting range, which is exactly the 28/10 failure.

**Do** make the waiver earn itself. The honest difference between today's 09:54 bounce and the six losing PE buys on 28/10 is the stop: today's stop was 0.80 wide under a 1-tick wick, giving 2.06R. A bounce with that structure cannot bleed you in chop, because chop takes it out fast and cheap.

Suggested shape: let `bounce` waive `chop` and `wrongway` only when its R:R is at or above a floor (2R), so the waiver is tied to a tight stop rather than to the setup's name.

## Before changing anything
Run the replay both ways over the same days and compare totals:
```
node mockAutoRun.js            # current rules
```
28/10/2026 is the day that must not get worse. One vetoed winner is not a reason to open the gate; a better full-set number is.
