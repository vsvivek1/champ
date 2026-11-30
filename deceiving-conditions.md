# Deceiving conditions at the buy click — 30/11/2026

What this is: the setups that LOOK like a buy on the screen at the moment you click, but
pay nothing. Each one is taken from your own trade logs and postmortems, not from a book.

Column "can detect" = does chartApp already compute this, so a reminder can be wired today.

---

## 1. The spike that already ran

- **On screen:** premium up 5-10% in the last 2 minutes. Big green candle. Feels like a train leaving.
- **Why it deceives:** that bar IS the move. You are the exit liquidity for whoever bought 2 minutes ago.
- **Your evidence:** 20/11/2026 — 15 of 26 losers were tagged `entry`, meaning the option never went even
  +2% in your favour after the buy. The 10:02 trade lost ₹4,504 in 72 seconds, MFE 0%.
  13:22 onward: spikes of +6-10% had forward-5-min returns of -5% to -11%. Every spike was exhaustion.
- **Can detect:** YES — this is the existing run-up gate (`runup`).
- **Reminder text:** "already ran X% in 2 min — you are buying the exit"

## 2. Short covering that looks like a trend

- **On screen:** price rising fast, candles clean, nothing wrong anywhere.
- **Why it deceives:** falling CE OI with rising price means writers are covering, not new buyers coming in.
  Covering ENDS. When the last writer is out, the bid vanishes in one minute.
- **Your evidence:** 20/11/2026 12:42 blow-off — reversed -11% in 5 minutes.
- **Can detect:** YES — dOi is already in oiLog. Needs a sign check at click time.
- **Reminder text:** "rise is short covering (CE OI falling) — it stops suddenly, not slowly"

## 3. No fuel on the side you are buying

- **On screen:** your strike is quiet, premium flat, looks cheap and safe.
- **Why it deceives:** falling OI on your side with flat price on a trending day means nobody is
  taking the other side. There is no money flowing into your strike. Flat is not "building up".
- **Your evidence:** 20/11/2026 — 18 PE trades for -₹19,374 on a day the regime index said UP all day,
  with put OI falling and price flat.
- **Can detect:** YES — dOi + price change, both already stored.
- **Reminder text:** "OI falling on your side and price flat — no fuel, this is a dead strike"

## 4. Wrong side of the regime

- **On screen:** your strike just made a nice green candle.
- **Why it deceives:** a 1-minute green candle on a PE during an up-trending index is a pullback
  in the index, not a down move. It pays for 60 seconds and then theta takes it back.
- **Your evidence:** 20/11/2026 — the autopilot `wrongway` blocker fired all day on the PE buys.
  Those 18 PE trades were -₹19,374.
- **Can detect:** YES — `wrongway` gate exists.
- **Reminder text:** "index is biased UP and you are buying a PE"

## 5. Chop that looks like a base

- **On screen:** tight sideways range, small candles, "it is coiling before a breakout".
- **Why it deceives:** a coil and a bleeding range look identical until after the fact. In chop the index
  walks a long distance and displaces nothing, so your delta earns nothing while theta and the spread
  charge you every minute. Random-walk efficiency over 30 bars is about 18%; under 10% is clear
  mean reversion, which means price is actively pulling back on itself.
- **Your evidence:** `coil-vs-chop.md` — the coil theory did not hold on examination.
  20/11/2026 — the two chop windows (11:14-11:30, 12:59-13:54) gave over ₹15,000 of the day's damage,
  and got the MOST clicks, because sitting flat feels like losing.
- **Can detect:** YES — `chop` gate, 30-min efficiency.
- **Reminder text:** "index efficiency X% — under 18% is no-edge, under 10% is mean reverting"

## 6. Cheap premium after a fall

- **On screen:** the option is at ₹10 from ₹25. "Low risk, small downside, big upside if it turns."
- **Why it deceives:** it is cheap because it is dying. Cheap also quietly makes you buy MORE lots for
  the same money, so your risk goes UP exactly when the trade is worst.
- **Your evidence:** 20/11/2026 — 25100PE bought 14 times, size growing 1625 → 1755 → 2600 → 3120 → 3380,
  final buy at ₹10.55. One symbol, **-₹13,761**, 43% of the whole day.
- **Can detect:** PARTLY — `minprice` exists. A per-symbol repeat-loss count does NOT exist yet.
- **Reminder text:** "3rd+ buy on this symbol today, all losing — this is averaging, not conviction"

## 7. It went green first

- **On screen:** nothing. This one only shows up afterwards.
- **Why it deceives:** being 3-7% in profit convinces you the read was right, so you hold through the
  round trip. A trade that goes green and comes back feels different from a trade that never worked,
  but it ends in the same place.
- **Your evidence:** 20/11/2026 13:22 — 85500CE, MFE **+7.2%**, full round trip to -₹2,751,
  -₹5,541 with the partial. The stop was 9.3% away so the green never got booked.
- **Can detect:** NO at click time. This is an exit rule, not an entry rule — book half at 1R.
- **Reminder text:** n/a — fix by booking partial, not by a warning.

## 8. Small wins just before a big size

- **On screen:** three greens in a row. You feel sharp. The next click is bigger.
- **Why it deceives:** the small wins did not repair anything; they only removed your fear.
  Win small, lose big is already written in your own setup log.
- **Your evidence:** 20/11/2026 10:57-11:06 — three small greens, then size doubled at 11:13 for -₹3,341.
- **Can detect:** YES — streak and size history are both known.
- **Reminder text:** "last 3 were wins and this press is 2x your average size"

## 9. The lock feels wrong, so it must be wrong

- **On screen:** a red watermark and a countdown. The setup in front of you looks great.
- **Why it deceives:** the lock is designed to block exactly the click that feels most urgent.
  After a loss, a new trade gives instant relief, and relief is not information.
- **Your evidence:** 20/11/2026 — 24 of 27 locks broken by hand, **one in 36 seconds** (-₹1,630).
  Skipping only the in-lock entries would have cut losses by **₹25,495**.
- **Can detect:** YES — `lock` gate, already a money rule, never waived.
- **Reminder text:** already there. The gap is enforcement on Kite-app entries, not warning.

## 10. Wide stop made to look like a small risk

- **On screen:** margin allows 200 qty, so you buy 200. The stop is wherever structure puts it.
- **Why it deceives:** size from margin instead of from stop distance. A 9% stop with full size is a
  completely different trade from a 3% stop with full size, but the buy button looks the same.
- **Your evidence:** 20/11/2026 13:22 — one position sized against a 9.3% stop, -₹5,541 from one trade.
- **Can detect:** YES — `riskCappedQty` already caps quantity from stop distance. Worth SHOWING the number.
- **Reminder text:** "stop is X% wide, so this size risks ₹Y — cap says Z lots"

## 11. No room to the next wall

- **On screen:** clean breakout, everything green.
- **Why it deceives:** a long option needs the move to be fast AND to have somewhere to go.
  If the next level is 1x your stop away, the best case is break-even after charges.
- **Your evidence:** `gamma-runway.md` — target room must be 2-3x the stop; "no room = no trade,
  even if the setup is pretty". Listed there as a missing gate.
- **Can detect:** NO — "distance to next level ≥ 3x stop" is not built yet.
- **Reminder text:** "next wall is only X away, your stop is Y — less than 2R of room"

## 12. A correct veto that still costs you

- **On screen:** BLOCKED, and you can see the price running away.
- **Why it deceives:** this is the mirror case — the gate is RIGHT about the tape and still wrong about
  the trade, so you learn to distrust the gate in general.
- **Your evidence:** `bounce-0954-postmortem.md` — 09:54 BOUNCE blocked at 0.9% efficiency with a 2.06R
  setup; SPEEDGREEN took the same symbol, same stop, same target 18 seconds later at 0.69R.
  The veto did not cost the trade, it cost the good fill and the good R.
- **Fix, not a reminder:** tie a waiver to R:R (2R floor), never to the setup's name.

---

## The one that beats all twelve

- 36 of 37 trades on 20/11/2026 were taken after the day was already lost by your own ₹3,000 rule.
- Stopping after trade 1 ends the day at about **-₹4,637** instead of -₹32,036.
- No condition-reminder matters as much as that single line.

---

## Ready to wire as buy-click reminders today

| # | Condition | Already computed |
|---|---|---|
| 1 | Spike already ran | yes (`runup`) |
| 2 | Short covering | yes (dOi sign) |
| 3 | No fuel, dead strike | yes (dOi + price) |
| 4 | Wrong side of regime | yes (`wrongway`) |
| 5 | Chop / low efficiency | yes (`chop`) |
| 8 | Small wins then big size | yes (streak + size) |
| 10 | Wide stop, margin-sized | yes (`riskCappedQty`) |

Needs new code: #6 per-symbol losing-buy count, #11 distance to next wall.

Shape I would use: a non-blocking yellow line under the buy buttons listing which of these are true
right now, so the warning is information and not another click to fight.
