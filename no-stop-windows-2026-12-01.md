# 01/12/2026 — the three "no stop" windows

Source: `~/.pm2/logs/chartApp-out.log` (lines 548380-549400, the 09:24-12:40 run),
`tradeLog.json`, `slwideLog.json`, `guardSettings.json`, `noTrade.json`.

## Short answer

A resting SELL existed in all three cases. The app placed it, logged the order ID,
and the fill came within a tick of the trigger. Nothing was naked.

What was wrong is the **width**. The stop sat 9%, 14% and 17.6% under entry, because
the stop is the 3-candle low frozen at entry, and all three entries were made right
after a vertical run-up — so the 3-candle low was already far below the price you paid.

The 15% rule that should have refused two of them never ran, because these buys did
not go through the app.

## The log, case by case

| time | symbol | entry | 3-candle low frozen | stop placed | % under entry | order ID | exit |
|---|---|---|---|---|---|---|---|
| 11:12 | 385200CE | 224.98 | 204.00 | trigger 203.95 @ 201.90 | 9.3% | 261201150788400 | 203.01 |
| 11:21 | 383600PE | 222.66 (200) | 191.60 | trigger 191.55 @ 189.60 | 14.0% | 261201150821115 | 190.20 |
| 11:21 | 383600PE | 222.76 (1000) | 191.60 | trigger 191.55 @ 189.60 | 14.0% | 261201150821121 | 190.30 |
| 12:25 | 385500CE | 218.90 | 180.50 | trigger 180.45 @ 178.60 | 17.6% | 261201151067510 | 180.16 |

Every exit price is just under its own trigger. That is a stop-limit filling, not a
hand exit at a random price.

### Proof the orders stayed alive
`guardRefresh()` runs every 15s. When an open long has no resting SELL it prints
`⚠️ No resting SELL for <symbol>, placing the first order`.

In the whole 09:24-12:40 run that line appears **4 times** — 3 for 382500PE (13:07-13:11)
and 1 for 385500CE (13:15). **Zero** for 383600PE or 385200CE.
If 383600PE had been bare for 44 minutes there would be ~176 of those lines.

### The REJECTED sell
`🚫 SELL rejected: SENSEX26D0385200CE` does appear right after the SL placement.
But `phoneAlertForOrder()` (chartApp.js:326) only sends the **title** to the phone —
the body (`status_message`, price, quantity, order_id) is never written to the console.
So the log cannot say which SELL was refused or why. That is a logging hole, not a
guard hole. See "Fix list" below.

## Why the stops were that wide

1. `slBasis: "1m3"` — the stop is the low of the last 3 one-minute candles, **frozen at
   entry** and never recomputed. Buy after a 25% vertical move and the 3-candle low is
   20% below you by construction.
2. `slMaxPct: 25` — the cap only bites past 25%. 9.3%, 14% and 17.6% all walk through.
3. `maxStopPct: 15` in noTrade.json would have refused 383600PE (14% — just under) and
   385500CE (17.6% — over). It never fired: `slwideLog.json` has only **2 rows today**,
   both 09:20-09:21 on NIFTY26D0125800PE. Nothing for any SENSEX trade.
   The gate only sits on `/api/buy`, autopilot, OI signals and triggers. These entries
   came in from Kite directly, so there was nothing to gate. Same root cause as
   commit 76fe605.
4. `lockAsk: true` — the +10% and +15% lock rungs are **offers that need a tap**.
   385500CE first leg ran +15.3% (187.62 → 216.25) and the log shows
   `🔒 LOCK? ... offering a stop at 206.35 (+10%), stop is 172.6 now`.
   No tap, so the stop stayed at 172.60 through the whole run.

## Also in that window

- `⚠️ naked-position check failed Too many requests` — the 30s unprotected-position
  watch was rate-limited once. It did not stop guardRefresh.
- Many `Trade logged: ... buy undefined ... no tick history for this entry` rows —
  the app saw the position but never saw the BUY fill. Those are the Kite-side entries.
- 383600PE real size was ~1200 (200 app + 1000 Kite), which is why your -39k does not
  match the -6.5k row in tradeLog: 32.46 points x 1200 = -38,952.

## Fix list, in order of money saved

1. **Log the rejection body.** chartApp.js:326 — `console.log` the full order update on
   REJECTED (order_id, transaction_type, quantity, price, trigger_price, status_message).
   Right now a refused stop is invisible after the phone alert.
2. **Drop `slMaxPct` from 25 to 12-15.** The cap is the only thing standing between a
   post-run-up entry and a 20% stop.
3. **Make the stop width a hard gate on every path, not just app buys.** Either move the
   `maxStopPct` check into `placeFirstOrder` (so a Kite entry gets refused/squared off),
   or use the existing `hardEnforce` to square off a Kite-side entry whose frozen stop
   is wider than 15%. `hardEnforce` is currently `false`.
4. **Auto-take the lock rungs.** `lockAsk: false` so +10% and +15% lift the stop without
   a tap. 385500CE would have exited near 206 instead of 180 — about +26k instead of -39k.
5. **Cap the stop by candle choice, not just by percent.** After a bar wider than ~2x the
   median, use that bar's own low, not the 3-candle low.
