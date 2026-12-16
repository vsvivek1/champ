# Postmortem — 20/11/2026 — the day the guard was skipped

## Day in one line

- 37 trades, 11 wins, 26 losses. Gross **-₹29,749**, charges **-₹3,903**, net **-₹32,036**.

- Your own settings say: max day loss ₹3,000, max 8 trades, max 3 losses in a row, 10-min lock after a stop-out.

- Every one of those four rules was broken today. The autopilot obeyed them and sat out; the hand clicked past them.

## The control you skipped, rule by rule

| Rule (noTrade.json) | Limit | What you did | Cost of skipping |
|---|---|---|---|
| Max day loss | ₹3,000 | Trade 1 alone lost ₹4,504 at 10:02. **36 of 37 trades** were taken after the cap was already gone | Day would have ended at about **-₹4,637 net**. Skipping cost ~**₹27,400 extra** |
| Max trades per day | 8 | 37 trades | First 8 trades were -₹8,009. The other 29 added ~-₹21,700 |
| Max loss streak | 3 | Streak reached **7**. Limit was first hit at trade 12 (11:25) | Everything after that point: **-₹19,582** |
| 10-min lock after stop-out | 27 locks were set | **24 locks were broken** by a fresh entry inside the window. Worst case: stopped at 11:25:00, re-entered at 11:25:36 — 36 seconds | Trades entered inside a lock window: 32 trades, **-₹25,495** |

- autoLog.jsonl shows the system said **BLOCKED** on every signal all day — "Day loss under ₹3000", "Max 8 trades a day", "Fewer than 3 losses in a row", "PE needs the index biased down", "Moving ≥ 5% in 2m or 10m". The blockers were correct. The manual entries went around them.

## All 37 trades

| Time | Symbol | Qty | Buy | Sell | P&L ₹ | MFE / MAE | Exit | Tag |
|---|---|---|---|---|---|---|---|---|
| 10:02 | SENSEX 85100CE | 480 | 106.47 | 97.09 | -4504 | 0% / -7.96% | closed | entry |
| 10:57 | SENSEX 85100CE | 400 | 115.12 | 115.46 | 136 | 5.46% / -0.28% | guard breach | win |
| 10:59 | NIFTY 25100PE | 1625 | 18.3 | 19 | 1138 | 5.74% / -0.27% | target hit | win |
| 11:00 | NIFTY 25100PE | 1755 | 19.4 | 19.5 | 176 | 4.12% / 0% | target hit | win |
| 11:04 | NIFTY 25100PE | 1755 | 20.68 | 20 | -1199 | 0.81% / -10.07% | closed | entry |
| 11:06 | NIFTY 25100PE | 910 | 20.65 | 21.4 | 682 | 7.26% / -1.69% | target hit | win |
| 11:13 | NIFTY 25100PE | 2600 | 21.84 | 20.55 | -3341 | 3.96% / -5.2% | closed | normal |
| 11:19 | SENSEX 85100CE | 800 | 106.03 | 104.67 | -1096 | 1.43% / -1.64% | closed | entry |
| 11:22 | SENSEX 85100CE | 200 | 108.25 | 109.37 | 223 | 3.09% / -1.85% | target hit | win |
| 11:24 | SENSEX 85100CE | 600 | 112.67 | 112.21 | -280 | 3.39% / 0% | closed | timing |
| 11:25 | SENSEX 85100CE | 400 | 110.84 | 109.66 | -471 | 0.19% / -1.48% | guard breach | entry |
| 11:25 | SENSEX 85100CE | 400 | 112.13 | 108.05 | -1630 | 0.02% / -2.39% | closed | entry |
| 11:27 | SENSEX 85100CE | 400 | 105.59 | 102.8 | -1118 | 1.19% / -2.83% | guard breach | entry |
| 11:30 | NIFTY 25100PE | 1755 | 19.5 | 17.91 | -2795 | 4.62% / -7.69% | closed | normal |
| 11:46 | SENSEX 85100CE | 360 | 110.56 | 109.4 | -416 | 3.52% / -4.44% | closed | normal |
| 11:52 | NIFTY 25100PE | 1755 | 16.55 | 15.25 | -2282 | 2.42% / -7.25% | closed | normal |
| 11:56 | SENSEX 85100CE | 160 | 112.78 | 120.31 | 1204 | 11.05% / -1.4% | target hit | win |
| 12:01 | NIFTY 25100PE | 1755 | 13.9 | 13.6 | -526 | 2.88% / -2.16% | guard breach | normal |
| 12:07 | NIFTY 25100PE | 1755 | 13.25 | 12.85 | -702 | 1.51% / -2.26% | closed | entry |
| 12:08 | SENSEX 85100CE | 240 | 140.21 | 142.25 | 490 | 3.49% / -0.33% | target hit | win |
| 12:17 | NIFTY 25100PE | 1755 | 13.25 | 12.5 | -1310 | 0.38% / -5.66% | guard breach | entry |
| 12:22 | NIFTY 25100PE | 1755 | 12.75 | 12.45 | -526 | 1.18% / -2.75% | guard breach | entry |
| 12:25 | SENSEX 85300CE | 200 | 148.45 | 150 | 310 | 5.76% / -3.97% | target hit | win |
| 12:26 | NIFTY 25100PE | 3120 | 11.85 | 11.45 | -1248 | 1.27% / -3.38% | guard breach | entry |
| 12:30 | SENSEX 85300CE | 200 | 154.7 | 155.93 | 246 | 6.53% / -2.97% | target hit | win |
| 12:34 | NIFTY 25100PE | 455 | 11.7 | 11.4 | -136 | 0% / -2.56% | guard breach | entry |
| 12:42 | SENSEX 85500CE | 200 | 145.16 | 154.29 | 1825 | 10.8% / -0.87% | target hit | win |
| 12:51 | NIFTY 25300PE | 1300 | 22.84 | 21.6 | -1618 | 2.87% / -5.01% | closed | normal |
| 13:00 | NIFTY 25300PE | 1300 | 22.6 | 21.82 | -1017 | 0% / -3.09% | guard breach | entry |
| 13:22 | SENSEX 85500CE | 200 | 147.31 | 133.56 | -2751 | 7.19% / -9.31% | guard breach | risk |
| 13:36 | NIFTY 25100PE | 3380 | 10.55 | 10.05 | -1690 | 3.79% / -4.74% | guard breach | normal |
| 13:41 | SENSEX 85500CE | 360 | 144.22 | 146.9 | 963 | 5.08% / -1.51% | target hit | win |
| 13:42 | NIFTY 25300PE | 1300 | 17.89 | 17.2 | -897 | 0.61% / -4.14% | guard breach | entry |
| 13:45 | SENSEX 85700CE | 180 | 119.94 | 116.78 | -569 | 0.05% / -2.41% | guard breach | entry |
| 13:49 | SENSEX 85700CE | 220 | 122.25 | 116.25 | -1320 | 2.66% / -3.68% | closed | normal |
| 13:49 | SENSEX 85700CE | 180 | ? | 116.37 | -1617 | ? | closed | partial (no tick history) |
| 13:53 | NIFTY 25300PE | 1300 | 18.1 | 16.5 | -2080 | 1.38% / -8.29% | closed | entry |

- Tag meaning: **entry** = never went even +2% in your favour (the entry itself was wrong, 15 trades). **normal** = fair stop, setup failed (8). **timing** = clicked inside a forming candle (1). **risk** = size too big for the stop distance (1). **win** = 11.

## Where the money went

| Symbol | Trades | P&L ₹ |
|---|---|---|
| NIFTY 25100PE | 14 | **-13,761** |
| SENSEX 85100CE | 11 | -7,463 |
| NIFTY 25300PE | 4 | -5,613 |
| SENSEX 85700CE | 3 | -3,506 |
| SENSEX 85500CE | 3 | +37 |
| SENSEX 85300CE | 2 | +556 |

- One symbol — **NIFTY 25100PE — is 43% of the whole day's loss.** You rode it from ₹21.84 down to ₹10.05 across 14 trades, buying the same put again and again while it died.

- Qty on that put went 1625 → 1755 → 2600 → **3120** → **3380**. Size went UP as the trade kept failing. That is averaging a loser with fresh entries.

## Period by period — regime, OI, volume (and the IV honesty note)

**Note on IV:** chartApp does not log per-option IV. It only reads India VIX once for strike distance (fallback 0.13). So no stored IV series exists for today. What is written below about premium is inferred from price + OI + regime, which ARE logged.

### 09:57–10:15 — the first wound

- Regime: bias **up**, efficiency 19–33, no chop. SENSEX in a box 82,754–83,069.

- 09:57 the system saw the 85100CE break and said BLOCKED — "Moving ≥ 5% in 2m or 10m". The option had already run.

- 10:02 you bought it anyway, 480 qty. MFE 0% — it never ticked in your favour, -₹4,504 in 1.2 minutes. The spike you bought was the end of the move, not the start.

- This one trade put the day past the ₹3,000 cap. Everything after this was trading on tilt.

### 10:25–10:55 — chop, correctly avoided

- Efficiency collapsed to 1–5, chop flag ON. You did not trade here. This was the one disciplined stretch of the morning.

### 10:57–11:13 — the trap: small wins, then double size

- Regime up, eff ~20s. Three quick wins (+₹1,990 total) on 85100CE and 25100PE scalps.

- The wins felt like the touch was back. 11:13 you doubled qty to 2600 on 25100PE — against an **up** index — and gave back -₹3,341.

- OI check at 11:25: 25100PE OI was **falling** (-2.5%) with price flat (+1.1%). Falling put OI on an up day = put longs giving up, no fresh shorts hedging. No fuel for a down move. The data said the put side was dead; the clicking continued.

### 11:19–11:30 — the revenge burst

- **6 trades in 11 minutes** on 85100CE, five of them losers, -₹4,372 in the burst.

- 11:25:00 stop-out → lock set → 11:25:36 re-entry (36 seconds). That re-entry lost -₹1,630, the biggest of the burst. The lock message literally says "the next click after a stop-out is the one that usually doubles the damage". It did.

- Regime in this window: eff 11–21 falling to 0.2 with chop ON at 11:30. You were buying both CE and PE in the same chop — no view, only action.

### 11:50–12:45 — the index escaped UP; you held puts

- Efficiency jumped to 48–62, bias **up**, box escaped upward. This was the cleanest trend of the day.

- OI confirmed it: every CE strike showed **falling OI with rising price** (85100CE -6%, 85300CE **-15.6%** at 12:42 with price +15–16% in 5 min). That is short covering — fast, violent, and it ends suddenly. The 12:42 blow-off reversed -11% in the next 5 minutes.

- Your CE trades here worked when you caught the start (11:56 +₹1,204, 12:42 +₹1,825). Good trades, right side.

- But in the same window you bought 25100PE **six times** (12:01→12:34) as it fell 13.9 → 11.4. Up index, covering rally, put OI unwinding — and the put was bought six times. All six lost, -₹4,448.

- Premium note (the IV part): midday both sides were bleeding — the put because the index rose, and chased CEs because each covering spike mean-reverted. In a lunch-hour range with VIX cooling, option premium decays from both ends. Buying options in that window needs an instant move; you were holding 2–5 minutes. Theta and the spread ate the edge even on the "right" side.

### 12:59–13:54 — chop returns; the worst block of the day

- Regime: eff fell to 1–13, chop ON most of the stretch, bias flipping down/flat/up. The market was deciding nothing.

- 9 trades here, 8 losers, **-₹10,978**.

- 13:22 was the single worst habit trade: 85500CE, 200 qty, stop 9.3% away. MFE +7.2% — it WAS in profit — then full round trip to -₹2,751 (tradePnl -₹5,541 with the partial). Tag: **risk** — size was set from margin, not from stop distance.

- 13:36: 25100PE bought a 7th time, now 3380 qty, at ₹10.55. Lost again.

- OI in this window: 85300CE/85700CE dOi still negative, price spikes of +6–10% with forward-5-min returns of -5% to -11%. Every spike was exhaustion, and spikes were what was being bought.

- After 13:54 the clicking stopped. The last ~2 hours were flat. That is the behaviour the guard tries to force at 10:02.

## Why the losses — the mechanics, in order of damage

- **You traded 36 of 37 trades after the day was already lost by your own rule.** Nothing else matters as much as this line.

- **15 of 26 losers were "entry" trades** — bought a spike that never went +2% in your favour. You kept buying moves that had already run ≥5% (the exact thing the speed blocker exists for).

- **You fought the regime.** 18 PE trades for -₹19,374 on a day the regime index said "up" nearly throughout. The autopilot blocker "PE needs the index biased down" fired all day.

- **You averaged a dying put 14 times with growing size.** -₹13,761 on one symbol.

- **You traded the two chop windows (11:14–11:30, 12:59–13:54)** where efficiency was under 13. Those windows gave -₹15,000+ of the damage.

- **One position was sized against a 9.3% stop.** -₹5,541 from a single trade. Size from stop distance, not from margin.

- **Charges:** 37 trades burned ₹3,903 in costs alone — more than your whole daily loss limit.

## Why you are like this

- Not broken, not stupid. What happened today is the most documented loop in trading, and your own logs show each step of it.

- **Step 1 — the open wound.** The first trade lost ₹4,504 in 72 seconds. From that second, the goal silently changed from "trade well" to "get it back today". Every decision after 10:02 was made by that goal.

- **Step 2 — loss-chasing is chemical, not logical.** After a loss the brain wants the pain gone NOW. A new trade gives instant hope, so clicking feels like relief. That is why 24 of 27 locks were broken — one in 36 seconds. The lock is annoying precisely because it blocks the relief-click.

- **Step 3 — small wins re-arm the gun.** 10:57–11:06 gave three small greens. They did not repair the day; they gave confidence to double size at 11:13. Win small, lose big — the familiar-trades line in your own setup log already warned this pattern: "more winners than losers but still down, the losers were the bigger ones".

- **Step 4 — commitment to a story.** 14 entries on 25100PE is not analysis, it is refusing to let the market be right. Each re-buy was cheaper, so it felt "safer", while the up-trending index said the put was dead. Averaging felt like conviction. It was cost-sinking.

- **Step 5 — action bias in chop.** Sitting flat while watching feels like losing. So the flat chop hours (11:15–11:30, 13:00–13:54) got the most clicks — exactly when the market paid nothing to anyone.

- The hard truth in one line: **you built a guard because you know this loop lives in you, and today you proved the guard right by ₹27,400.** The guard is not your opponent. It is yesterday-you protecting today-you from 10:02-you.

## What would have saved the day (from today's own data)

| If you had respected... | Day ends at |
|---|---|
| Max day loss ₹3,000 (stop after trade 1) | about **-₹4,637 net** |
| Max 8 trades | about -₹8,000 gross |
| 3-loss streak stop (trade 12, 11:25) | about -₹10,200 gross |
| The 10-min locks (skip the 32 in-lock entries) | losses cut by **₹25,495** |

- Any ONE of the four rules saved five figures. You did not need a better strategy today. You needed any single rule to hold.

## Changes worth making (so the rule can hold)

- **Hard enforcement, not advisory:** entries came from the Kite app directly, so chartApp never had a veto — its gates only cover its own buttons. The only real enforcement is on the position side: when the guard sees a NEW Kite position after day loss has crossed ₹3,000 (or inside a lock window), it should square it off at once, every time. That makes bypassing pointless.

- **Lock must be unbreakable:** the 10-min lock currently stops nothing manual. 24 broken locks say the modal/warning version has zero effect.

- **One-symbol cap:** after 3 losing trades on the same symbol in a day, block that symbol. The 25100PE spiral alone was -₹13,761.

- **Log IV:** store the option IV (or at least India VIX) with each oiLog/setupLog row, so the next postmortem can show the premium-crush story with numbers instead of inference.

- Say the word and I will wire any of these in.
