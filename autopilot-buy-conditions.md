# When the autopilot buys (updated 23/12/2026: OI on break, day high, hour high, VWAP lock)

Read from autoPilot.js, autoTrade.json, setupAlerts.json, noTrade.json.

## Switch
- `enabled` in autoTrade.json is the only on/off. True = LIVE orders.
- When off, it does every check and logs "would have bought". No order goes.

## Which strike it watches
- The CE/PE open on the chart page. The SENSEX index and ₹15–25 strike pick in autoTrade.json are used only in headless mode.

## Setup that can start a buy (one of these, on the charted CE/PE)
| Kind | Condition |
|---|---|
| break | 1m candle closes 0.5% above a resistance (2+ touches), the candle before closed below it, AND volume is 1.5x the average or more, AND OI is down 5%+ in 3 min |
| dayhigh | 1m candle closes over the day high, the candle before closed at or under it, AND OI is down 5%+ in 3 min |
| hourhigh | 1m candle closes over the previous hourly candle's high (09:15-10:15 and so on, so from 10:16), volume 1.5x average, AND OI is down 5%+ in 3 min |
| speedgreen | option moving 2x its own pace, the running minute is green, AND OI is down 5%+ in 3 min |
| holdlow | 3+ red candles in a row, their lowest low holds for 3 minutes, OI is down 5%+ over the hold, AND the last hold bar has more volume than the hold bars before it |
| shortcover | green candle, price up 1%+ and OI down 5%+ over 5 min |
| coil | coil release from coilWatch (coilWatch.json is OFF now, so this never comes) |

## Checks after a setup (it skips if any fails)
| Check | Rule |
|---|---|
| Verdict | TAKE, WARNED and THIN all buy |
| Reward/risk | not checked (removed 23/12/2026: the profit is only a guess in advance) |
| Touches | break needs the level touched 2+ times |
| Stop | must have a usable stop below the price |
| Open positions | max 1 open |
| Trades a day | max 10 in total, hand and auto together (hard lock) |
| VWAP | no buy while the option price is below its day VWAP (hard lock) |
| Gap | 3 min since the last autopilot entry |
| Cash | must buy at least 1 lot |

## Rules that only WARN, never stop it (noRefuse is on)
- No-trade gate rows: time window, lunch, chop, red candle, volume, wrong way, day loss, loss streak and the rest. Each one is printed, and the buy still goes.
- Chop does not cut the quantity.

## The order
- LIMIT BUY at LTP + 2%, NRML, quantity = full free cash (`maxLots` 9999, so cash decides).
- The guard puts the stop and the target after the fill.

## Which strikes it watches

- **Chart page open:** only the strikes loaded on the page.
- **No page open (from 23/12/2026):** the server picks one CE and one PE for each index in `watchIndices` (`autoTrade.json`, default NIFTY and SENSEX), inside the `premLo`-`premHi` premium band. Code: `autoWatch.js`.
- Re-picked every `reloadMin` minutes, 09:15 to 15:30, never while a position is open.
- Same buy rules, same hard locks, same one-open-position limit across both indexes.
- Direction (CE/PE against index) is judged on the strike's own index.
- The laptop must be on and awake. Check what is watched: `autoWatch` in `GET /api/autopilot`.

## VWAP lock: who it stops (28/12/2026)

| Order | `vwapHard` true, `vwapChart` false (default) | `vwapChart` true |
|---|---|---|
| autopilot, OI auto-buy | stopped | stopped |
| quick buttons | stopped | stopped |
| order at a point on the chart (level trigger, LIMIT) | warning only | stopped |

Both switches: rules panel, "change these numbers", first group "VWAP lock".
The 10 trade cap and the loss break still stop chart orders.
