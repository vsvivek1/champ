# Trade review — 01/12/2026

Built from `tradeLog.json` (rows with `date = 2026-12-01`), `~/.pm2/logs/chartApp-out.log`
and `chartApp-error.log`. chartApp is stopped since 14:30.

## The day in numbers

Real day loss: **about -₹1.6 lakh** (Kite's own day P&L), after being **+₹1.19
lakh** at 10:32. The snapshot taken at
14:40, just before the shutdown, already read **-₹1,17,116** with 4,000
SENSEX26D0386500CE still open and four 1,000-lot stops resting at trigger 31.5.

`tradeLog.json` only accounts for **-₹63,460** of that. This gap is app bug 1
below, not a second opinion on the day: the log holds 102 rows for today, but
only 42 have a known entry price. The other 60 lost their entry when the
process restarted, so they carry no `net` and cannot be totalled. Roughly
**₹96,000 of real loss is money the log cannot explain.**

| Item | Value |
|---|---|
| Day P&L (Kite, the real number) | **about -₹1.6 lakh** |
| P&L at 14:40 snapshot | -₹1,17,116 |
| Of that, accounted for in tradeLog | -₹63,460 over 42 legs |
| Rows with the entry price lost to a restart | 60 of 102 |
| Wins / losses among the 42 | 14 (+₹1,65,750) / 28 (-₹2,29,210) |
| Win rate (of the 42) | 33% |
| Average win / loss | +₹11,839 / -₹8,186 |
| Charges (42 legs only, real total is higher) | ₹12,993 |
| Before 13:00 / after 13:00 (42 legs) | -₹10,690 / **-₹52,769** |
| Median hold | 3.3 min |
| Trades held under 1 minute | 13, together **-₹54,967** |
| Biggest premium at stake in one trade | ₹5,02,290 |

Every number below that comes from tradeLog describes those 42 legs only. The
shape of the day is right; the totals are a floor, not the full damage.

Exit reason, across the 42 legs:

| Exit reason | Trades | Net |
|---|---|---|
| target_hit (the app's own target rule) | 13 | **+₹1,44,790** |
| unknown (resting stop fired / closed outside the app) | 25 | **-₹1,90,126** |
| guard_breach | 3 | -₹15,919 |
| manual_exit (EXIT button) | 1 | -₹2,204 |

Every rupee made today came from the rule-based target exit. Every rupee lost
came from stops being hit.

---

## Time-wise P&L — the real shape of the day

Zerodha Console could not be opened from here (no Chrome extension connected),
so this is rebuilt from the `symbolDayPnl` field in every log row, which is
Kite's own `position.pnl` for that symbol at that moment. Summing the latest
value per symbol gives the running day P&L, realised plus open. It lands on
-₹1,32,882 at 14:25 and the 14:40 snapshot read -₹1,17,116 with the CE still
open, so the curve is right.

| Time | Running day P&L |
|---|---|
| 09:00 | -₹14,809 |
| 09:30 | +₹83,596 |
| 10:00 | +₹107,576 |
| 10:30 | +₹100,683 |
| 11:00 | +₹66,797 |
| 12:00 | +₹91,493 |
| 12:30 | +₹37,100 |
| 13:00 | -₹73,827 |
| 13:30 | -₹104,614 |
| 14:00 | -₹132,882 |

- **Peak: +₹1,19,056 at 10:32.**
- Still +₹88,768 at 11:12, still +₹37,100 at 12:47.
- +₹18,597 at 13:07 → **-₹1,32,882 at 14:25.**
- Final: about -₹1.6 lakh.

You were up **1.19 lakh** and finished down **1.6 lakh**. That is a **2.8 lakh
swing**, effectively all of it inside 100 minutes after 13:07. The morning was
not the problem. The problem is that nothing stopped the afternoon.

The whole day reduces to one line: between 10:32 and 13:07 the profit was
handed back, and after 13:07 the loss was built from scratch at 8,000-9,000
quantity.

---

## Issues caused by the app (me)

### 1. Day P&L and loss streak were wrong by about 20 times — this poisoned every rule
`logClosedTrade` writes a row for each exit chunk. When the entry price is not
known (after a restart) it stores `pnl = position.pnl`, which is the **symbol's
whole-day P&L**, and leaves `net` as null. 60 such ghost rows were written today
(`tag: "partial"`, `buy: null`).

`todayStats()` uses `money = t => (t.net != null ? t.net : (t.pnl || 0))`, so it
added the same symbol-day total 60 times over.

Effect:

- The app believed the day was **-₹14.5 lakh**. Real day P&L: about **-₹1.6 lakh**.
- It reported streaks like "45 straight losses" and "16 losses in a row".
- 122 lock decisions fired, almost all "max 30 min cool-off", on false data.
- The trade counter was inflated the same way, so "max 8 trades a day" was hit
  by noon and 188 setups were printed as BLOCKED.

This is the worst app bug of the day. Every brake in the app was reacting to a
loss nine times bigger than the real one, and at the same time the log could
not even total the real one.

### 2. A crash loop before and during the session
3,868 process starts today. `chartApp-error.log` is full of
`MongooseError: Operation accesstockens.findOne() buffering timed out after 10000ms`
plus `UNHANDLED REJECTION`, worst burst around 09:01 IST (one restart per second).

Every restart wipes in-memory state: tick history, the frozen stop level, the
"exit in progress" flag. That is why 15+ trade reviews read "no tick history for
this entry (the app restarted while it was open)" and why MFE/MAE is missing on
many rows.

### 3. Stop re-placement storm
After each restart or rejection the guard saw "no resting SELL" and placed a
fresh full-size stop. In the afternoon window alone:

- 57 stop sets of 1,000 on SENSEX26D0382500PE
- 3 full sets of 8,000 (8 chunks each) on the same 8,000 position, stacked
- 22 stop sets of 1,000 on SENSEX26D0386500CE
- 11 "⚠️ No resting SELL … placing the first order" events

This is exactly the reverse-order risk you hit. The fix went in today
(commit `0d3c973`): held-quantity clamp on every SELL, a 90-second exit hold and
a one-placement-at-a-time lock. It was not live for most of today.

### 4. Rejections with no recoverable reason
16 "🚫 SELL rejected" and 4 "🚫 BUY rejected" events. The reason
(`u.status_message`) is only sent to the phone, and the phone line says
"alert skipped, no device registered". So the console has no reason at all —
today's four rejected stop chunks cannot be explained after the fact.

### 5. Every warning went nowhere
"No device registered" appears on every alert: stop rejections, naked position
warnings, and the lock offers at +10% and +15% on the 13:07 trade. You were
never told the trade was +15% and offered a stop at +10%.

### 6. The stop was placed inside one minute of noise
On SENSEX26D0382500PE the guard logged a stop 6.0–6.2% under entry and, in the
same breath, "trail clear 6.54% (1m median range 6.54%)". The stop was closer
than the option's own typical one-minute range. 22 of the 25 "unknown" exits
closed at or within 2% of the stop level, 12 of them inside 60 seconds. The
stop was not protecting the trade, it was guaranteeing a loss.

Today's `slBasis` setting (commit `aee2e40`) exists for this: hourly or
3-minute candle low instead of 3 × 1-minute. **It is still on the old default
`1m3`.** Switching it is the single highest-value change for tomorrow.

### 7. Naked-position alert text is misleading
It says "⚠️ No reverse order", for what is a protective SELL. On a day when a
real reverse position was the fear, that wording is actively harmful.

---

## Issues caused by you

### 1. Over-trading a chop day
42 trades. The app's own regime reading was 7–16% efficiency all day, which is
pure chop. 20 trades in one symbol (383600PE), 9 in 382500PE. ₹12,993 of
charges on its own.

### 2. Trading both sides at once
PE: 29 trades, -₹33,499. CE: 13 trades, -₹29,961. Both legs lost. On a flat
index that is paying the spread twice and being stopped out twice.

### 3. Averaging down into a falling option
SENSEX26D0382500PE, same contract, nine entries as it kept dropping:

| Time | Entry | Qty | Net |
|---|---|---|---|
| 13:07 | 33.10 | 8,000 | -₹18,746 |
| 13:08 | 31.31 | 1,000 | -₹1,722 |
| 13:09 | 31.59 | 1,000 | -₹2,202 |
| 13:11 | 30.91 | 1,000 | -₹2,606 |
| 13:25 | 29.98 | 1,000 | -₹2,481 |
| 13:29 | 28.89 | 1,000 | -₹1,781 |
| 13:29 | 28.89 | 1,000 | -₹2,377 |
| 13:55 | 28.71 | 9,000 | +₹6,103 |
| 14:25 | 26.19 | 1,000 | -₹2,204 |

Seven losing re-entries in 80 minutes into the same falling contract.

### 4. Size jumped exactly when the day was going wrong
Morning trades: 200–1,600 quantity. Afternoon: 8,000 and 9,000, with
₹5.02 lakh and ₹2.65 lakh of premium at stake. The afternoon's 13 trades lost
-₹52,769 against the morning's -₹10,690. Size went up as quality went down.

### 5. Giving back winners
7 trades ran +5% or more and still closed red, -₹65,409 together. Worst one:
13:07, 8,000 quantity, ran **+15.8%** (about +₹42,000 open) and closed -6.9%.
The app's own review line on it: "EXIT was the mistake — you were +15.8% up and
gave it all back (-6.9%)."

### 6. Entries a few seconds before the stop
12 of the trades that ended on the stop were entered under a minute before.
Even with a wider stop, entering straight into a down tick cannot work. 13
sub-one-minute trades cost -₹54,967.

### 7. Trading through every warning
188 BLOCKED setups and 122 lock decisions were printed. Manual entries are not
gated by the lockout, so the clicking continued anyway. The lock data was wrong
(see app issue 1) but the direction of the advice — stop trading — was right.

---

## Why no brake worked: every entry came from outside the app

Checked the afternoon window in the log:

- **Zero** quick-buy presses in the app (`QUICK B50 / B100 / B1LOT`): not one.
- 10 "bought from outside / no resting SELL" events.
- The 14:40 snapshot tags the open position `"tag":"tfc_tv","manual":true`.

So the orders were placed straight in Kite, not through chartApp. The app's
money rules did fire — 61 lockout blocks, 16 "max 8 trades a day", 1 "day loss
under ₹3000" — but they only gate `/api/quick`, which was never used. The app
spent the day shouting at a door nobody was walking through.

`hardEnforce` is the one rule that reaches an outside position: it squares off
any position that grows while the day-loss limit is breached or a lock is
running. **It is set to `false` in `noTrade.json`.** With it on, and with the
day P&L fixed (app bug 1), every afternoon entry today would have been dumped
within 60 seconds.

A software brake inside chartApp cannot stop trading done in Kite. Only two
things can: `hardEnforce` squaring the position off after the fact, or
deactivating the F&O segment at Zerodha, which is a Console account setting and
has to be your own hand.

---

## What to fix first

| Priority | Fix | Side |
|---|---|---|
| 1 | Stop counting ghost `partial` rows in `todayStats()` — `money()` must skip rows with `buy == null`. Fixes day P&L, loss streak and the trade cap in one line. | App |
| 2 | Set `slBasis` to `3m` or `1h` so the stop sits outside one minute of noise. | App |
| 3 | Fix the Mongo connect so the process stops crash-looping; never restart chartApp while a position is open. | App |
| 4 | Log `u.status_message` on every rejection, and make alerts fall back to the console/page when no device is registered. | App |
| 5 | One contract, one side, one entry per setup. No re-entry into a contract that stopped you out. | You |
| 6 | Fix the lot size for the day in the morning. No 8,000 after a losing morning. | You |
| 7 | Take the +10% lock when it is offered. 7 winners became losers today. | You |
| 8 | Hard stop for the day after 8 real trades or -₹25,000, whichever comes first. | You |

The reverse-SL fix (`0d3c973`) and the `slBasis` setting (`aee2e40`) are already
committed. chartApp stays stopped until you say otherwise.
