# The SL rule — on HOURLY candles

## Your rule

> if entered at a price, the highest of (last **hourly** candle OHLC, if any below the
> entry price) or current **hourly** candle (O, L) acts as SL

## The steps

Buy at **E**.

1. Last **completed hour's** candle: O, H, L, C. Drop any that are not below E.
2. Add the **current hour's** O and L.
3. **Highest** survivor = the SL line. Resting SELL one tick under it.

## What changes against 1-minute

This is the opposite of what I described before. A 1-minute candle is a few paise tall.
An hourly candle on a weekly option is the whole move.

| | Now (3× 1-min lows) | Hourly version |
|---|---|---|
| Where the level comes from | last 3 completed minutes | last completed hour + this hour |
| Typical distance | 2.3% – 11.2% under entry (today) | **7% – 20%+** |
| How often it changes | frozen at entry | once an hour, at best |
| slMaxPct 25% cap | rarely bites | **bites often** |

## Today's numbers, as a real example

NIFTY26D0126250CE, all trades inside the 14:00–15:00 hour. Prices seen in that hour ran
from about **16.15 up to 20.50**.

So for that hour, the current hourly candle's L is around **16.15**.

| Trade | Entry | Hourly-rule stop | Away | Actual stop used | Away |
|---|---|---|---|---|---|
| 14:31:43 | 18.00 | ~16.10 | **10.6%** | 17.15 | 4.7% |
| 14:38:30 | 17.35 | ~16.10 | **7.2%** | 17.40 | −0.3% |
| 14:46:58 | 19.90 | ~16.10 | **19.1%** | 20.20 | −1.5% |

The 14:31:43 trade was 154 lots. It lost **₹9,378** net on a 5% stop. On a 10.6% stop the
same trade loses roughly **₹19,400** — about double.

## The holes, re-answered for hourly

**Hole 1 — nothing below entry.** Mostly goes away. An hourly candle is wide, so something
is almost always below your entry. It can still happen in the first seconds of a new hour:
at 15:00:03 the current hour's O and L are the same tick, and if the whole previous hour sat
above your entry, the pile is empty and there is no stop. Rare, but it needs a fallback.

**Hole 2 — the stop parks.** This gets **worse**, not better. The level only refreshes when
a new hour completes. And because a stop may never move down, a new low inside the hour does
nothing. So in practice the stop is **fixed for the whole hour** — same as today's frozen
level, just much further away.

**New hole 3 — the 25% cap.** An hourly stop 19% under entry is already near `slMaxPct 25`.
On a fast expiry-day bar it goes past it, the cap moves the line, and you are back to an
arithmetic stop rather than a level — the thing the current design argues hardest against.

**New hole 4 — size.** `riskPctOfCapital` caps quantity off the stop distance. Triple the
stop distance and the allowed quantity drops to roughly a third. Today's 154-lot and 173-lot
clicks would have been refused or cut to ~50 lots. That may be the best part of this rule.

## Honest read

A wide structural stop is a real strategy, and it fixes the thing that actually hurt today:
it forces size down and it stops you being shaken out in 7 seconds. Nine trades today were
killed inside 10 seconds for ₹4,362.

But it costs you on the two trades that genuinely failed. Today's maths: gross −₹609,
charges −₹4,207. Wide stops cut the charge bill (fewer, longer trades) and raise the worst
single loss. That is the swap you are making.

## Before I code it, one thing to settle

Hour boundaries. Does "hourly" mean clock hours (09:15–10:15? 10:00–11:00?) or candles off
the session start? NSE opens 09:15, so Kite's hourly candles run 09:15–10:15, 10:15–11:15,
and so on. Today's 14:28 entries would then sit in the **14:15–15:15** candle, with the
last completed one being **13:15–14:15** — not the 13:00–14:00 I used above.
