# Rule guard + F&O kill switch

The rules (from the FY26 tradebook), enforced by `ruleGuard.js`. Every number is in `ruleGuard.json`.

| Rule | Default | What happens |
|---|---|---|
| Losing trades **in a row** (across all symbols, from Kite's order book) | 3 | everything open squared off at once, then NSE + BSE F&O kill switch |
| Give-back from peak: day P&L (Kite positions) falls `givebackFromPeak` below the day's peak, once the peak reached `givebackArmAt` | ₹10,000 below a peak of ₹5,000+ | everything open squared off, then NSE + BSE F&O kill switch |
| Trades closed in a day (round trips, Kite-app trades included) | 6 (`maxTradesKill`, was 10 till 29/12/2026) | everything open squared off, then NSE + BSE F&O kill switch |
| Any F&O entry between 09:00 and 10:00 (from 28/12/2026) | OFF from 30/12/2026 (`morningKillAt` is `""`; `"10:00"` = on) | at 10:00 no new entries, then NSE + BSE F&O kill switch once flat. Open positions are not squared off |
| Losing trades in a day (any, not only in a row) | 2 | day stops |
| Entry orders a day (freeze chunks of one click = 1) | 10 | day stops at 10; an 11th from the Kite app is squared off |
| Daily loss | 10% of capital | day stops, open F&O longs squared off |
| No bigger qty right after a losing trade | on | champ clamps the size; a bigger entry from the Kite app is squared off and the day stops |
| Half size the day after a green day | on | champ halves its own entries |

- Data comes from Kite (orders, positions, margins) every 15 s, so Kite-app trades count too.
- Capital = Kite `opening_balance`, read once at the start of the day and frozen in `ruleGuardState.json`.
- Day P&L = Kite's position P&L (realised + open), before charges.
- "Yesterday green" = the last P&L the guard saw on the previous trading day. With no record it assumes green (half size). Force it with `prevDayGreenOverride: true|false`.
- A stopped day refuses every champ entry: hand click, trigger, OI auto-buy, autopilot, short covering. No overlay and no waiver. Exits are never blocked.
- Once F&O is flat, resting F&O orders are cancelled and `killSwitch.js` turns NSE + BSE F&O off at console.zerodha.com. Zerodha lets you turn it back on only after 12 hours.
- `GET /api/ruleGuard` shows the live state.

## Before going live (on the ThinkPad)

```bash
npm install
node killSwitch.js --status --debug                # logs in with .env, prints ON/OFF, changes nothing
node killSwitch.js --off bse_fo --dry-run --debug  # toggles, skips Continue, reloads
```

- Screenshots go to `killSwitchDebug/<time>/`. If `--status` reads wrong or `?`, adjust `SEGMENTS` / `CHECKED_MEANS_ACTIVE` at the top of `killSwitch.js`.
- When it reads right, set `"killSwitchDryRun": false` in `ruleGuard.json`. Until then a stop blocks entries and squares off, but the kill switch only runs as a dry run.

Tests: `npm test`

## Login lock

After any failed headless login, `login.js` and `killSwitch.js` write `zerodha-login.lock` and refuse to log in again while it exists. Too many failed logins lock the Zerodha account. Delete the file by hand once the account is fine: `rm zerodha-login.lock`.

## Daily segment check (23/12/2026)

- After login, `segmentCheck.js` reads the enabled exchanges from the Kite profile.
- If NFO or BFO is off, it enables that segment on Zerodha Console, then reads the profile again.
- Once Kite lists both, the check is done for the day. A segment switched off later that day stays off.
- If the rule guard stopped or killed trading the same day, it leaves F&O off.
- It tries at most 2 times a day. After that it alerts, and you enable by hand.
- State: `segmentCheckState.json`. Live app only, never in paper mode.
