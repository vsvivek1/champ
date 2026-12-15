# Moving entry AND stop to hourly candles — what has to change

## The one real contradiction

**Hourly entry + 5% max stop do not fit together.**

An hourly thesis on a ₹18 option needs room. Inside one hour today, NIFTY26D0126250CE
travelled 16.15 → 20.50. That is a **27% range in a single hourly candle**. A stop 5% under
entry sits well inside that noise. You would be stopped out while the hourly read is still
perfectly valid, over and over.

Pick one:

| Option | Stop | Size | Trades/day |
|---|---|---|---|
| A — real hourly | the hourly level, 7–20% wide | small (riskPct cuts it to ~a third) | 1–3 |
| B — hourly read, minute timing | flat 5% | large | 3–6 |

B is not an hourly system. It is today's system with an hourly filter on top. That is fine,
but then the stop stays minute-based and this whole conversation is only about **entry**.

## What hourly entry fixes

This is the honest upside, and it is big. Today:

- 21 trades, median hold **21 seconds**
- gross **−₹609**, charges **−₹4,207**, net **−₹4,816**

Hourly signals come maybe 3–5 times a session. At 3 trades the charge bill is about **₹600**
instead of ₹4,207. **The charge problem is an over-trading problem, and hourly entry is a
direct fix for it.** That alone is worth more than any stop change.

## Five settings that will fight an hourly entry

**1. Time stop — this kills it outright.**
`timeStop1Sec 60` sells half if not +1% after 1 minute. `timeStop2Sec 120` sells everything
if not green at 2 minutes. An hourly setup needs 15–60 minutes to resolve. As it stands,
every hourly trade dies at the 2-minute mark. Today 4 trades exited this way for −₹3,983.
Must go off, or move to 15–30 minutes.

**2. `bookTargetPct 4` — throws away the whole point.**
Books at +4%. The hourly range today was 27%. If you are waiting for an hourly level you
cannot hand back the move for 4%. Today's 4 `book_target` exits made +₹15,843 — they were
the day's only profit — but they were minute-scalps, which is a different trade.

**3. Expiry.** NIFTY26D01 expires tomorrow. Holding an option for an hour on expiry-eve
bleeds theta hard. Hourly holds want a later expiry; near-expiry wants minute scalps. Right
now you are pairing an hourly plan with the most decay-heavy contract on the board.

**4. No signal before 10:15.** Session opens 09:15, so the first completed hourly candle
arrives at 10:15. You get roughly **6 hourly candles a day**, and about 5 decision points.
Also: 12:00–13:15 is already a no-trade window, which removes one more.

**5. The autopilot gates are all minute-shaped.** Today's top blockers were
"Moving ≥5% in 2m or 10m" (36 blocks), "last 1m candle under 2.5x its own median body",
"last 3 green candles ran under 15%". These are 1-minute concepts. On an hourly system they
will either block every entry or mean nothing. Each needs an hourly equivalent or an
explicit waive.

## What already fits

- `maxTradesPerDay 6` and `minGapMin 3` — hourly naturally gives fewer. No change needed.
- `maxLots 4` in autoTrade — this is the cap today's manual 154-lot clicks ignored.
- The lockout ladder — mostly irrelevant, hourly signals are far apart anyway.
- `minTouches 2`, `minRR 2` — these transfer cleanly to hourly levels, and get **better**:
  an hourly level with 2 touches is a real level, a 1-minute one often is not.

## What I would want defined before coding

1. **Hour boundary.** Kite's hourly candles run from the open: 09:15–10:15, 10:15–11:15,
   and so on. Not 10:00–11:00. Confirm you mean those.
2. **The entry trigger itself.** "Based on hourly candles" can mean break of the last hourly
   high, hold above the hourly open, a bounce off the hourly low, an inside-bar break.
   Which one?
3. **Hourly on the option, or hourly on NIFTY?** The levels that matter are usually the
   index's. The option is the instrument, not the structure. Today's regime data was all
   index-based (eff, bias, box hi/lo) and it was right — index drifting down all afternoon
   while CE calls were being bought.
4. **Option A or B** from the table at the top.
