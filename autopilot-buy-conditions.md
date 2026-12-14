# When the autopilot buys (14/12/2026, updated with the volume/OI rules)

Read from autoPilot.js, autoTrade.json, setupAlerts.json, noTrade.json.

## Switch
- `enabled` in autoTrade.json is the only on/off. It is **true now = LIVE orders**.
- When off, it does every check and logs "would have bought". No order goes.

## Which strike it watches
- Index: SENSEX. Strike picked so the premium is ₹15–25. Picked again every 15 min while flat.

## Setup that can start a buy (one of these, on the charted CE/PE)
| Kind | Condition |
|---|---|
| break | 1m candle closes 0.5% above a resistance (1+ touches), the candle before closed below it, AND volume is 1.5x the average or more |
| speedgreen | option moving 2x its own pace, the running minute is green, AND OI is down 0.2%+ in 3 min |
| holdlow | 3+ red candles in a row, their lowest low holds for 3 minutes, OI is down 0.2%+ over the hold, AND the last hold bar has more volume than the hold bars before it |
| shortcover | green candle, price up 1%+ and OI down 2.5%+ over 5 min (oiSignals.json) |
| coil | coil release from coilWatch (coilWatch.json is OFF now, so this never comes) |
| bounce | NOT enabled (not in `kinds`) |

## Checks after a setup (it skips if any fails)
| Check | Rule |
|---|---|
| Verdict | must be TAKE or WARNED (WARNED still buys) |
| Reward/risk | 2R or more; speedgreen 1.2R or more |
| Touches | break needs the level touched 2+ times |
| Stop | must have a usable stop below the price |
| Open positions | max 1 open |
| Trades a day | max 6 autopilot trades a day |
| Gap | 3 min since the last autopilot entry |
| Cash | must buy at least 1 lot |
| 10 trade hard lock | whole day 10 closed trades = no more buys |

## Rules that only WARN, never stop it (noRefuse is on)
- No-trade gate rows: time window, lunch, chop, red candle, volume, wrong way, day loss, loss streak and the rest. Each one is printed, and the buy still goes.
- Chop does not cut the quantity.

## The order
- LIMIT BUY at LTP + 2%, NRML, max 4 lots (or what the cash buys, whichever is smaller).
- The guard puts the stop and the target after the fill.
