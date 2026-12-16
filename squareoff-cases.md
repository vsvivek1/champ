# All square-off cases — chartApp.js (live, 30/11/2026)

| # | Case | Trigger | How much | Live now |
|---|---|---|---|---|
| 1 | `sl_hit` | resting SL order fires at the exchange | all | yes (firstOrder `sl`) |
| 2 | `guard_breach` | LTP touches or goes below the watched level (3-candle low − 1 tick, trailed/lifted) | all | yes |
| 3 | `book_target` | LTP is +4% over fill (`bookTargetPct`), or +Rs `bookTargetRs` if set | all | yes |
| 4 | `time_stop_half` | 60s after fill and LTP under entry +1% | half (needs 2+ lots) | yes |
| 5 | `time_stop` | 120s after fill and LTP not above entry | all that is left | yes |
| 6 | `hard_enforce` | position GREW while day loss past maxDayLoss, or an entry lock is running | all | yes (`hardEnforce: true`) |
| 7 | `manual_exit` | EXIT button on the page | all | manual |
| 8 | `quick_sell` | S50 / S100 buttons | 50% / 100% | manual |
| 9 | `trigger_sell` | price trigger with direction SELL hits its level | all | manual setup |
| 10 | `target_hit` | resting LIMIT target at +`targetPct` (50%) fills | all | only if a target order is resting |
| 11 | partial at level | `partialPct` share sold at immediate resistance | part | NO — `partialPct: 0` |

## Order of checks on each tick (guardOnTick)
1. `maybePartial` (off)
2. `maybeTrail` — moves the stop up, does not sell
3. `maybeAskLock`
4. `maybeTimeStop` (#4, #5)
5. `maybeBookTarget` (#3)
6. breach check (#2)

## Notes
- Book target at 4% fires before the +50% resting target can ever fill, so #10 is effectively dead at current settings.
- #2 and #1 are the only ones that start the 10-minute lockout (`STOP_REASONS`).
- Time stops skip positions that have a partial, and skip positions whose clock started at a restart.
- `scalpGreenTarget` is in guardSettings.json but nothing reads it — dead key.
