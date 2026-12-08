# Autopilot: when it fires, and the target
As on 08/12/2026, read from live config + code.

## Where the signal comes from
- Detector runs on every 1-minute close, only on the CE/PE tokens currently charted (`chartedTokens`).
- Now charted: 256265 (NIFTY spot), 10946818, 10951682 — set by the browser re-watch. A PM2 restart with no browser open leaves this list EMPTY and nothing is scanned, because the process is not running `--headless`.
- Strike pick wants premium between 15 and 25 (premLo/premHi), offset auto.

## Setup kinds enabled
bounce, break, coil, speedgreen, holdlow (`kinds` in autoTrade.json).
`levelKinds` = bounce, break — only these need a touch count.

## Every condition that must pass, in order
| # | Condition | Current value |
|---|---|---|
| 1 | Kind is enabled | bounce/break/coil/speedgreen/holdlow |
| 2 | Checklist verdict is TAKE | not WATCH, not BLOCKED |
| 3 | R multiple at or above floor | 2R, speedgreen 1.2R |
| 4 | Touches on the level (bounce/break only) | 2 or more |
| 5 | A usable stop exists under LTP | else skip "nostop" |
| 6 | Open positions | 0 (max 1) |
| 7 | Autopilot trades today | under 6 |
| 8 | Gap since last entry | 3 min or more |
| 9 | Gate re-run on the price about to be paid | must still pass |
| 10 | Cash buys at least 1 lot at LTP + 2% slip | else skip |
| 11 | Risk cap | quantity cut to 25% of capital risk; refused only if under 1 lot |
| 12 | Chop | not a veto — HALF quantity instead |
| 13 | `enabled` in autoTrade.json | true (false = logs "would have bought", sends nothing) |

## Gate rules inside step 2 (noTrade.json)
- Clock: no entry before 09:20, LOCKED 10:30 to 14:15, no entry after 15:10. Lunch block is off.
- Day loss cap 3000, loss streak 3, 10 trades/day hard cap.
- Red 1m candle blocked, wrong-way blocked, steep bar 2.5x blocked, 3-green run-up 15% blocked.
- Slow mover blocked (needs 5% move in 2m or 10m), dead tape blocked, rev-zone blocked.
- Stop wider than 15% of entry: refused flat for the autopilot. No "take it anyway" for a machine.
- `noVeto: true` only frees HAND clicks. Machines are still refused.
- Clear short covering stands every veto aside.

## Target
- There is NO resting profit target right now.
- guardSettings.json: `guardOn: false`, `firstOrder: "sl"`.
- So on a BUY fill, the only resting SELL is the stop: 3-candle 1m low minus 1 tick (`slMode: breach`, `slBasis: 1m3`), width capped at 25% (`slMaxPct`).
- `targetPct: 50` is ignored because firstOrder is "sl", not "target".
- The "partial at X" number in the autopilot log is the measured resistance used for the R calculation. It does not place an order: `partialPct: 0` and the guard is off.
- Also off while guardOn is false: trailing, partial, time stop, book target, per-tick breach exit, hard enforce.
- Net: exit is the exchange stop, or your own hand.

## To get a real target back
- Set `firstOrder: "target"` in guardSettings.json for a LIMIT at fill + 50%, or
- Set `guardOn: true` to switch the trailing/partial/lock machinery on again.
