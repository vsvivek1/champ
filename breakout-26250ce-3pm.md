# NIFTY26D0126250CE — the 3 pm breakout. Clues, and the early-entry problem

Minute data pulled from Kite for 30/11/2026. The option went **21.35 → 39.65** between
15:08 and 15:34. That is **+86%**.

## The tape

```
time   open  high   low  close      vol    NIFTY
14:48  20.4 21.55 20.15 20.15   480090  25941.05   <- range high 21.55
...            (chop 17.65 - 21.55 for 20 minutes)
15:00  20.3  20.3 17.75 17.75   823810  25936.55   <- the flush, -12.5% in one minute
15:01 17.75 19.55 17.65  19.3   453830  25946.85   <- low 17.65, never seen again
15:02  19.3 19.35  18.5  18.9   317590     25945
15:03  18.9    20  18.9  19.3   221000     25947
15:04  19.3  20.2  18.8    20   262795  25950.95
15:05    20 20.15  19.4  19.4   240370     25946
15:06  19.4  19.9 19.35  19.8   165555  25949.45
15:07  19.8 20.95 19.75  20.7   361595   25956.4
15:08  20.7 22.05  20.4 21.35  1089725   25962.2   <- 3x volume, breaks 21.55, CLOSES BELOW
15:09 21.35  23.5    21  23.5  1034605   25971.1   <- first close above 21.55
15:10  23.5  23.5  21.8    23  1057355  25975.85
15:13 22.15 22.15 20.55 21.35   583830   25969.2   <- the retest wick, back under 21.55
15:20  22.8  23.9  22.6 23.65   661765        -
15:25  27.9    35  26.8    30  1509560        -
15:31 34.85 41.75 34.85  40.1  1125410        -
```

## The five clues, in the order they appeared

**1. The flush that got bought back (15:00–15:01).**
20.30 → 17.75 in one minute on **823,810** units, roughly 3x the preceding baseline. Then it
never traded at 17.65 again. A big-volume down candle that is fully recovered inside 7 minutes
is the last shakeout, not the start of a decline. This is the earliest clue and the hardest
one to act on, because it looks exactly like a breakdown while it is happening.

**2. Seven minutes of higher lows (15:01–15:07).**
17.65 → 18.50 → 18.90 → 19.40 → 19.35 → 19.75. Not one of those lows broke the one before it
by more than a tick. The option was refusing to go back down. This is the clue you can
actually count, in real time, with no indicator.

**3. The index turned, for the first time all afternoon.**
NIFTY closes: 25936 → 25946 → 25947 → 25950 → 25949 → 25956 → 25962 → 25971 → 25976 → 25977.
Ten minutes of higher closes. Every CE you bought today before this was against a falling
index — that was in the refusal messages nine times. From 15:00 the index was finally behind
the trade. **This is the clue that separates the 3 pm move from everything earlier.**

**4. Volume, at the break.** 15:08 printed **1,089,725** units and 15:09 printed **1,034,605**,
against a 165k–480k baseline for the previous 20 minutes. A 3x volume candle at the top of a
range is the only version of a breakout worth paying for.

**5. The range itself.** 14:48 high **21.55** was the ceiling for 20 minutes. Everything
between 17.65 and 21.55 was noise. There is nothing to trade inside it.

## Now the hard part — you could not have avoided the shakeout

This is the honest answer to "how not to enter early and get kicked out". I checked every
sensible entry against what happened next:

| Entry | Price | Worst drawdown after | Survives a 5% stop? |
|---|---|---|---|
| Break of 21.55, intrabar at 15:08 | 21.60 | 20.55 at 15:13 = **−4.9%** | barely, by 2 ticks |
| First close above 21.55, buy 15:10 open | 23.50 | 20.55 at 15:13 = **−12.6%** | **no** |
| Pullback after the break, 15:16 | 21.10 | 20.60 at 15:15 = −2.4% | yes |

**There was no entry that avoided a 5% drawdown except a pullback you had to be patient
enough to wait for.** The cleanest-looking entry — wait for the close above the level, then
buy — was the worst one. It faced a 12.6% drawdown before paying 86%.

So: **your 5% / max 5% stop would have been taken out of this trade.** The move that would
have paid for the whole day needed a stop around 19.70 — under the 15:07 low — which is
**10.5% below a 22.00 entry**. Wide stop, small size. That is the only shape that holds this
trade.

## The gate that actually cost you the most

Not the stop. `bookTargetPct 4`.

Enter 22.00, book at +4% = 22.88. On 27 lots (1755) that is **+₹1,544**.
The move ran to 39.65. The same 27 lots held = **+₹30,976**.

Today's four `book_target` exits made +₹15,843 and were the day's only profit — so the 4%
target is earning its place on minute scalps. But it cannot coexist with a breakout trade.
One of the two has to be a different mode with its own settings.

Also fatal: `timeStop2Sec 120` flattens anything not green at 2 minutes. An entry at 21.60
on 15:08 was at 21.35 two minutes later — **not green**. The time stop closes it, 15 minutes
before the move.

## The rule I would write from this

Entry, all four required:
1. Price closes above a level that has held for **15+ minutes** (here 21.55). A close, not a touch.
2. Breakout candle volume **≥ 2.5x** the median of the last 20 bars.
3. At least **5 consecutive higher lows** in the build-up.
4. Index making higher closes, same direction as the option. No exceptions — this is the one
   you broke nine times today.

Then:
5. Do **not** buy the breakout candle or the next open. Wait for the first pullback that holds
   above the broken level, or give up the trade.
6. Stop goes under the **last higher low before the break** (19.75 here), not at a percentage.
7. Size from that stop. 10% stop means roughly a third of your normal quantity.
8. `bookTarget` and `timeStop` **off** for this mode, or it dies at 2 minutes for +4%.
