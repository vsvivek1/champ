# Trade review — 30/11/2026 (NIFTY weekly CE)

## Day number

| Item | Value |
|---|---|
| Real trades | 21 |
| Gross P&L | **−₹609** |
| Charges | **−₹4,207** |
| **Net P&L** | **−₹4,816** |
| Win / loss / flat | 5 / 15 / 1 |
| Median hold | 21 seconds |
| Symbols | NIFTY26D0126200CE, NIFTY26D0126250CE |
| Autopilot | OFF (`autoTrade.json` enabled=false) — every trade was a manual click |

The trading was break-even. **Charges alone made the loss.** 87% of the net loss is brokerage
and taxes, not market moves.

## The one thing that killed the day

Two clean blocks:

| Window | Trades | Gross | Charges | Net |
|---|---|---|---|---|
| 09:49 – 12:57 | 5 | −₹874 | ₹313 | **−₹1,187** |
| 14:28 – 14:47 | 16 | **+₹265** | ₹3,893 | **−₹3,628** |

16 trades in 18 minutes. That block was **green on price** and still lost ₹3,628, because
each trade at 100–170 lots carries ₹300–420 of charges and was held for 7–45 seconds.

## Where the money went, by exit reason

| Reason | Trades | Net |
|---|---|---|
| book_target (+4%) | 4 | **+₹15,843** |
| hard_enforce (entry past the walls) | 9 | **−₹4,362** |
| guard_breach (candle low broken) | 2 | **−₹10,286** |
| time_stop / time_stop_half | 4 | −₹3,983 |
| unknown (app restart, no tick history) | 2 | −₹2,028 |

Two things stand out:

1. **9 `hard_enforce` exits.** The guard squared these off in an average of **7 seconds**
   because the entry was already past the allowed gap from the level. These are not trades.
   They are ₹1,880 of pure charges plus ₹2,482 of slippage, for zero exposure.
2. **The 14:31:43 trade** — 154 lots, entry 18.00, guard breach at 17.10, net **−₹9,378**.
   Single biggest loss of the day, and it never ticked green (MFE 0.0%).

## Size went the wrong way

Lots per trade, in order:

`2 · 5 · 6 · 7 · 8 · 33 · 19 · 154 · 19 · 27 · 173 · 27 · 27 · 157 · 27 · 157 · 119 · 135 · 103 · 119 · 135`

Size went from 2 lots in the morning to **154–173 lots inside a losing streak**. The biggest
bets of the day were placed at the worst moment. `riskPctOfCapital` caps quantity, but it did
not stop an 80x size ramp in one session.

## Entry quality

**16 of 21 trades never ran 2% in favour.** The app's own verdict on those:
"ENTRY was the mistake." The index was chopping — the lock advisor logged index
efficiency of 7–21% all through the afternoon, and direction *down* while CE calls were
being bought. Every single afternoon trade was a CE against a down-drifting index.

## The lockout was advised 28 times and ignored 28 times

`lockDecisions.json` asked for a lock after almost every exit:

| Time | Lock asked | Next entry |
|---|---|---|
| 14:28:57 | 25 min | 14:30:30 (1.5 min later) |
| 14:30:32 | 20 min | 14:31:43 (1.2 min later) |
| 14:31:46 | 30 min | 14:32:15 (29 sec later) |
| 14:32:18 | 30 min | 14:34:26 (2.1 min later) |
| 14:34:54 | 30 min | 14:36:21 (1.5 min later) |
| 14:36:24 | 30 min | 14:37:30 (1.1 min later) |

The lockout is advisory on manual clicks. It had no effect.

Autopilot would have blocked almost all of it. Of its 100 logged decisions today,
**72 were BLOCKED** — top blockers "Moving ≥ 5% in 2m or 10m" (36x), "exit lockout running"
(24x), "CE needs the index biased up" (9x), "Day loss under ₹3000" (7x),
"Max 8 trades a day" (7x). Manual clicking did 21 trades and went past ₹3,000 day loss.

## Bug found: the lock advisor was fed a fake P&L

`lockDecisions.json` shows `dayPnl` reaching **−₹100,200** and `lossStreak` **18**, while the
real net was −₹4,816 with 15 losses.

Cause: `tradeLog.json` has 8 "phantom" rows for today — partial-fill rows with
`buy: null` that copy `symbolDayPnl` into the `pnl` field. The streak and day-P&L counters
read those rows as separate full losses, so the numbers compound. The same phantom rows make
a naive sum of `pnl` report **−₹84,063** for the day instead of −₹4,816.

This matters: the advisor's reasoning ("18 losses in a row, day −₹100,200") was wrong, so
its 30-minute max lockouts were firing off bad inputs. Fix the phantom rows before trusting
any day-level number from `tradeLog.json`.

## What to change

1. **Fix the phantom partial rows** in `tradeLog.json` / the writer, so day P&L and loss
   streak are real. Everything downstream reads them.
2. **Make the lockout hard, not advisory, for manual clicks too.** This single change removes
   the whole 14:28–14:47 block.
3. **Make `hard_enforce` a pre-trade block, not a post-trade square-off.** If the entry is
   already past the wall, refuse the order. Saves 9 trades and ₹4,362 for nothing lost.
4. **Cap size ramp per session.** No trade larger than, say, 2x the day's first trade, and
   no size increase at all while the loss streak is above 1.
5. **Add a charges floor.** At 100+ lots a trade costs ₹300–420 round trip. A scalp that aims
   for less than ~0.5% cannot pay for itself. Block entries whose target is under the charge
   break-even.
6. **Honour the index-bias rule manually.** Every afternoon trade was a CE while the index
   drifted down. Autopilot refuses that. The manual path should at least warn loudly.
