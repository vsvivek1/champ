# Every way a position gets closed, and the two setting profiles

## Where to change them (28/12/2026)

- **SL tab**: every stop loss setting. On-fill stop, trail, G-TRAIL, C-TRAIL,
  profit lock, ask to lock, both time stops, breach and the resting SL.
- **exits tab**: partial, book target, hard enforce, trigger lines, your hands.
- `/api/exits` gives each row a `tab` (`sl` or `exits`); the page only sorts by it.
- **STAY or EXIT popup** (rejection and red start) is the first row of the SL tab:

| Key | Default | Means |
|---|---|---|
| `stayAsk` | true | false = no popup, and no exit by it |
| `stayAskSec` | 4 | seconds it waits for STAY, then exits (1-60) |
| `stayAskPct` | 5 | % fall in 4 seconds that opens it (1-50) |
| `stayRedSec` | 10 | seconds after the fill before a red start is asked about (1-60) |

The check runs in the open page. The numbers are on the server, and a save
reaches every open window at once. BUY ALERT is separate and stays on.

## Part 1 — all exits, in the order they are checked

Every price tick on an open position runs this list top to bottom
(chartApp.js:6296-6345). First one that fires wins.

| # | Exit | Setting that controls it | Now | Fires when |
|---|---|---|---|---|
| 1 | app-side partial | `partialPct` | **0 = off** | only as a fallback when the exchange refused the target LIMIT |
| 2 | trail (not an exit) | `trail` | **false = off** | moves the stop UP the resistance ladder. Never sells |
| 3 | ask to lock | `lockAsk`, `lockFrom 10`, `lockStep 5`, `lockBehind 5` | on | only asks you. Needs your click. Asked 28 times today, ignored 28 times |
| 4 | `time_stop_half` | `timeStop1Sec 60`, `timeStop1Pct 1` | on | 60s in and not +1% → sells HALF |
| 5 | `time_stop` | `timeStop2Sec 120` | on | 120s in and not above entry → sells ALL |
| 6 | `book_target` | `bookTarget`, `bookTargetPct 4`, `bookTargetRs 0` | on | +4% touched → sells ALL. Whichever of % or ₹ hits first |
| 7 | `guard_breach` | `slMode breach`, `CANDLE_COUNT 3` | on | LTP touches the 3-candle low. Sells at LTP×0.9 marketable LIMIT |

Those 7 need the app alive. Four more do not go through the tick list:

| # | Exit | Control | Fires when |
|---|---|---|---|
| 8 | **resting SL at the exchange** | `firstOrder "sl"`, stop = level − 1 tick, floor `slPct 2`, cap `slMaxPct 25` | always. Works even if chartApp is dead. This is the only real safety net |
| 9 | `hard_enforce` | `maxDayLoss`, lock timer | you BUY and the quantity grows while day loss is past the limit, or a lock is running → whole symbol dumped. Once per 60s |
| 10 | `trigger_sell` | your chart trigger lines | price crosses a line you drew |
| 11 | `quick_sell` | S25 / S50 / S100 buttons, dashboard sell | you click |

Two things worth knowing:

- **`targetPct 50` is dead right now.** There is only ever ONE resting SELL.
  `firstOrder` is `"sl"`, so the SL is the resting order and the +50% LIMIT is
  never placed. The 50 in the file does nothing.
- **`trail: false` plus `bookTarget: true` means every winner exits at exactly
  +4%.** There is no path to a bigger win. That is by design for scalping and it
  is fatal for a breakout.

## Part 2 — I need to correct something I said

I said the 120s time stop would have killed the 3 pm trade. **Wrong, for the
correct entry.** Checked properly against the tape:

Entry 21.60 at 15:08 (on the level):
- 60s = 15:09, LTP 23.50 ≥ 21.82 → **passes**, half kept
- 120s = 15:10, LTP 23.00 > 21.60 → **passes**, green, `tsDone` set, never checked again

Entry 23.50 at 15:10 (one minute late, after the close above):
- 60s = 15:11, LTP 22.00 < 23.74 → **HALF OFF**
- 120s = 15:12, LTP 22.00 < 23.50 → **ALL OFF** at 22.00, −6.4%

So the time stop is not the enemy. It punishes the late entry and leaves the
on-level entry alone. **Keep it.** It is doing the exact job you want.

The breach stop was also fine. 3-candle low at 15:08 = min(19.40, 19.35, 19.75)
= **19.35**, which is 10.4% under a 21.60 entry. The 15:13 wick to 20.55 does
not reach it. Survives.

**`bookTargetPct 4` is the only setting that killed the trade.** +4% off 21.60
is 22.46, touched inside the 15:09 candle. On 27 lots: **₹1,521** booked against
**₹25,272** if trailed out near 36. That one setting cost roughly ₹24,000.

## Part 3 — the two profiles

| Setting | SCALP (today) | BREAKOUT (3 pm trade) | Why it changes |
|---|---|---|---|
| `slMode` | `breach` | `breach` | no change — the 3-candle low gave the right stop both times |
| `slPct` (floor) | 2 | 2 | no change. Do NOT raise it, 2 is a floor not a target |
| `slMaxPct` (cap) | **8** | **12** | 25 is never reached in scalp mode (only 2 of 21 trades went past −5% MAE). 8 bites on the two bad ones. Breakout genuinely needed 10.4%, so 12 leaves room |
| `timeStop` | true | true | keep |
| `timeStop1Sec` | 60 | 60 | keep |
| `timeStop1Pct` | 1 | 1 | keep |
| `timeStop2Sec` | 120 | **180** | 120 passed the good entry today, but 180 gives a breakout one more minute of slack with no cost to the scalp case |
| `bookTarget` | **true** | **false** | 4 book_target exits made +₹15,843 today, the day's only profit. In breakout mode it caps an 86% move at 4% |
| `bookTargetPct` | 4 | — | — |
| `trail` | false | **true** | **mandatory** when bookTarget is off, or nothing ever books the win. Trail is the replacement exit |
| `partialPct` | 0 | 0 | keep |

Trailed out of the 3 pm trade, by the real ladder rule (stop jumps to the
highest resistance price has cleared by its own 1-minute median range):
roughly 21.60 → 36, about **+67%**, against +4% today.

### The catch you must know about `slMaxPct 8`

`riskPctOfCapital 25` sizes quantity from risk-per-unit. A tighter cap means
smaller risk per unit, which means the app permits **MORE** quantity, not less.
Today's 154-lot and 173-lot clicks got approved partly because the stop was
close. Dropping the cap to 8 makes those clicks easier, not harder. If you set
`slMaxPct 8`, drop `riskPctOfCapital` to about **10** in the same edit or you
have made position size worse while thinking you made risk smaller.

## Part 4 — the blocker

There is **one** `guardSettings.json`. No per-trade mode exists. Right now you
would be hand-editing the file between a scalp and a breakout, mid-session,
with a position possibly open. That is how you end up with bookTarget off on a
scalp and lose the only thing that made money today.

Three ways out, cheapest first:

1. **Two saved profiles and a dashboard toggle.** `guardSettings.json` gets a
   `profile: "scalp" | "breakout"` key and two blocks. `readGuardSettings()`
   returns the active block. One click to switch, and it is visible on screen
   so you cannot forget which one is live.
2. **Per-entry override**, same as `firstOrderOverride.json` already does for
   target-vs-SL. The breakout button sets the profile for that token only.
3. Leave it manual. Not recommended — `readGuardSettings()` is read fresh on
   every tick, so a mid-trade edit changes the rules under an open position.

Option 1 is about 40 lines and reuses the validation that is already in
`readGuardSettings()`.
