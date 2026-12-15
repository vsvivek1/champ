# Partial stop lift — 09/11/2026

## Part 1: the trade log quantity bug

- `logClosedTrade` sized the exit as `day_sell_quantity - already logged`.
- An app-side partial is in `day_sell_quantity` but is never logged, so the closing
  record booked the WHOLE lot at the runner's exit price.
- 09/11: 455 of 975 out at 4.00 (+Rs 205), runner stopped at 3.10. True day P&L
  -Rs 29 gross. The log said `pnl -438.75`, `net -491.77`, and the verdict blamed the size.
- Fix: new `partialFillsByToken` Map remembers every partial fill; `logClosedTrade`
  subtracts `partialQty`, and the record now carries `partials[]` and `tradePnl`
  (the whole trade, partials included — the number to judge the trade by).

## Part 2: the halfway stop lift

- New `liftStopAfterPartial(token, fillPrice, leftQty)`, called from the SELL/partial
  branch of `guardOnOrderUpdate` the moment the partial fills.
- Formula: `stop = breakEven + (partialFillPrice - breakEven) x PARTIAL_LIFT_FRAC`,
  `PARTIAL_LIFT_FRAC = 0.5`, rounded down to a tick.
- On the 09/11 trade: entry 3.55, 520 left, break-even 3.65, fill 4.00 -> stop 3.80.
  Old stop was 3.05 (-Rs 260 on the runner); new stop gives +Rs 130.

| version | runner gross | whole trade gross |
|---|---|---|
| actual (stop 3.05, filled 3.10) | -Rs 234 | -Rs 29 |
| break-even stop 3.65 | +Rs 52 | +Rs 231 |
| halfway stop 3.80 | +Rs 130 | +Rs 335 |

### Guards on the lift

- Only moves the stop UP (`want <= current breach level` -> return).
- Never parked at or above the price that just paid (`want >= fill` -> return).
- Does nothing if the partial did not clear charges (`fill <= breakEven`).
- Skips if `exitInProgressByToken` or `trailInProgress` holds the token, and takes
  `trailInProgress` itself while modifying, so it cannot race `maybeTrail`.
- Writes `saveBreachOverride` + `writeGuardState`, else `applyBreachOverrides()`
  puts the entry level back.
- `maybeTrail` already skips any ladder rung `<= st.stop`, so the ratchet cannot
  pull the stop back down after the lift.

## Why the existing ratchet never covered this

- `maybeTrail` fires only when `ltp >= L * (1 + trailClearPct/100)`.
- `trailClearPct` is the option's own 1-min median range. On a Rs 3.55 option one
  tick is 1.4%, so the median came out 11.22% while the ladder rungs were 6% apart.
- 4.00 x 1.1122 = 4.4488 needed. The high was exactly 4.00. The trail was never
  entitled to fire. The lift runs on the FILL instead, no clearance needed.

## Files

- `chartApp.js` — both parts. Backup: `chartApp.js.bak-partiallift-*`.
- `node --check` passed. Restarted under PM2, live on 3456, args `--live --i-mean-it`.

## Left

- Run `node mockAutoRun.js` to confirm the halfway stop does not cut runners short.
- Reset the Zerodha password and update `PASSWORD` in `.env` before the 09:00 auto-login.
- `/` still at 97%. `pm2 install pm2-logrotate` not done.
