# Why the stop shows as two lines (and what one drag would need)

## The two lines are two different things

| line | what it is | where it comes from |
|---|---|---|
| red dashed `SL <qty>` | a **real SELL SL order resting at the exchange**, drawn at its `trigger_price` | `p.resting` → chartApp.html:3573-3582 |
| orange dotted `GUARD SL (app-side)` | **not an order.** The frozen breach level this process watches tick by tick | `breachLevels[token]` → chartApp.html:3586-3597 |

They can never sit on the same price by design: the order goes **one tick under**
the level (`plannedStop`, chartApp.js:5748 — `raw = breach - TICK`). So the level
is the line and the order is a tick below it. Two prices, two lines.

They are also not the same safety:
- the red one works even if chartApp is dead,
- the orange one only works while this process is alive and the socket is connected
  (that is why `olTitle` writes `⚠ NO ORDER RESTING` when the red one is missing).

## The other way you get two SL lines

If the quantity is over the freeze limit (NIFTY 1800, BANKNIFTY 900, SENSEX 1000),
the stop cannot go out as one order. `placeOrderInFreezeChunks.js` splits it into
chunk orders, so you get **two red SL lines of the same price**, each with its own
quantity in the title. chartApp.js:4796 also logs this and switches the app-side
partial off for that trade.

## What a drag does today

- `nearestOrderLine()` (chartApp.html:~3640) grabs **one** line, the closest to the
  cursor. Nothing else moves with it.
- Release on a **red** line → `POST /api/order` → that endpoint modifies **every**
  resting SELL with the same params (chartApp.js:8777-8785). So freeze chunks
  already move together. The **orange level is not touched** — the app keeps
  watching the old level.
- Release on the **orange** line → `POST /api/breach` (chartApp.js:8150) → writes the
  override and sets it live in memory. It does **not** modify the resting SL order.
  The exchange stop stays where it was.
- The only code that moves both at once is `raiseStopTo()`, used by the trail and
  `POST /api/trail`.

So the split is real work, not a display bug: two drags are needed today, and
dragging one of them leaves the other stop in the old place.

## To make one drag move everything

One handler, whichever line is grabbed:
1. snap the **level** to the dragged price, 2. set the SL order trigger to
`level − 1 tick`, 3. send both in one request so they cannot disagree.

Cleanest: a new `POST /api/stop { token, level }` that reuses `raiseStopTo`'s body
(it already modifies every resting SL chunk and writes the override + guard state),
plus a `down: true` flag — `raiseStopTo` refuses to move a stop DOWN, and a hand
drag down has to be allowed, with the `never at or above LTP` check kept.
On the chart: draw the pair as one grab group, move both lines while dragging, one
post on mouseup.

## The two words, plainly

### 1. The watched level (app level) — orange
- One number per open position: `breachLevelByToken[token]` (chartApp.js), saved to
  `guardState.json` and to the breach-override file.
- It is **not an order**. Nothing is sitting at the exchange for it.
- Every tick on that token is compared to it. `ltp <= level` → this app sends a
  SELL (marketable LIMIT at LTP x 0.9) right then.
- It is frozen at the BUY fill (`freezeBreachLevel`) = the 3-candle low, and it
  only changes when the trail, the partial lift, or your drag moves it.
- **It only protects you while chartApp is alive and the socket is connected.**
  Process down, internet down, Kite socket dropped = this level does nothing.

### 2. The real stop — red
- A **SELL SL order resting at the exchange**, with a trigger price.
- Drawn at its `trigger_price`.
- At entry the trigger is put **one tick UNDER the watched level**
  (`plannedStop`, chartApp.js:5748 — `raw = breach - TICK`), fenced by
  `slPct` (floor) and `slMaxPct` (cap).
- It fires whether this app is running or not. This is the only real safety net.

### Why you sometimes see one line and sometimes two
- **Right after entry:** two lines, exactly one tick apart — the watched level and
  the order a tick under it.
- **After a trail or the partial lift:** `raiseStopTo()` (chartApp.js:5935) sets the
  level to `want` and the SL trigger to `roundDownToTick(want)` — the **same price**.
  The two lines sit on top of each other and look like one.
- **Position with no resting SELL:** only the orange line, and it says
  `⚠ NO ORDER RESTING`. That is the dangerous state, not a cosmetic one.

### Where they can disagree (the bug worth killing)
- Drag the orange line → `POST /api/breach` moves ONLY the watched level. The
  exchange SL stays where it was.
- Drag the red line → `POST /api/order` modifies ONLY the resting SL orders. The
  watched level stays where it was.
- So after one drag the app can be watching one price while the exchange holds
  another. `raiseStopTo` is the only path that keeps them equal.

### What "single SL" will mean after the fix
- One stop per position: one number, one line on the chart, one price at the
  exchange (freeze chunks are still several order ids, but all on that one price,
  drawn as one line and modified together).
- Either line, dragged, posts once to a new `POST /api/stop` that sets the watched
  level AND every resting SL trigger to the same price.
