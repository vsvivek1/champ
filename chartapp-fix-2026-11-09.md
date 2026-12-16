# chartApp down + Zerodha login — 09/11/2026

## 1. Login is failing: wrong password, not the new UI (NOT blocking today)
- Today's token IS in Mongo (date 2026-11-09, DV3463, ...cTyl) and Kite `/user/profile` accepts it. chartApp is live on it.
- The password still has to be fixed before tomorrow's 09:00 auto-login, or there will be no token.
- Kite API itself answers `403 {"status":"error","message":"Invalid username or password."}` for `DV3463`.
- The new login page (v3.0.0, floating labels, "Phone number or User ID") still uses the SAME selectors:
  `#userid`, `#password`, `button[type=submit]`. So the UI change did not break the script.
- **You must fix `PASSWORD` in `.env`.** Current value is 11 characters and Zerodha rejects it.
  Reset it on Zerodha, then update `.env`. Do not retry more by hand — a few more wrong tries locks the account.

## 2. Bug fixed in login.js (backup: login.js.bak-totpfix-*)
- `typeTotp()` had `#userid` and `input[type="password"]` in its fallback selector list.
  When the password step failed, the login page was still on screen, so the script typed the
  6-digit OTP into the user id box and pressed Login again — a second wrong login every run.
  Those two selectors are removed.
- After submitting credentials the script now reads the page and stops with a clear message if it
  sees "Invalid username or password" / "blocked" / "locked", instead of walking into the OTP step.

## 3. chartApp under PM2 was running in MOCK mode — FIXED
- PM2 entry has NO script args, so `chartApp.js` defaults to mock on port **3457**. Port 3456 is dead.
- Live command (from UNIFIED_CHARTAPP.md line 147):

      pm2 delete chartApp
      pm2 start chartApp.js --name chartApp -- --live --i-mean-it
      pm2 save

- `pm2 save` is the missing piece — `~/.pm2/dump.pm2` has no chartApp entry, so the args are lost
  on every reboot/resurrect. Run `pm2 save` after starting it correctly.
- DONE on 09/11/2026: deleted and restarted with those flags, `pm2 save` run. http://localhost:3456 answers 200,
  ticker connected, guard armed, phone alerts on, COIL WATCH flagged LIVE.

## 4. Disk was full — this is what crashed chartApp
- `/` was at 99% (926 MB free) and PM2 logged `ENOSPC: write` crashes.
- Truncated these PM2 logs (content gone, files kept): alertOiDrop-error, server-out, server-error,
  mainfull-out, mainfull-error, startInstruments-out, startInstruments-error, newFetch-out.
- Now 1.8 GB free, still 97%. Needs a real clean-up. Biggest things on disk:
  `~/actions-runner` 6.5G, `~/flutter` 2.4G, `~/shimna` 2.0G, `~/champ` 1.8G,
  `~/Downloads` 589M, `~/cameraIcons` 574M, `~/snap` 373M.
  Inside champ: `appv3` 389M, `node_modules` 371M, `champ` 126M, `champWithShortAndSTK` 124M,
  `whatsapp` 108M, `all_instruments.json` 35M, `newfetchlog.txt` 30M, plus ~25 `chartApp.*.bak-*` files.
- Add log rotation so this does not come back: `pm2 install pm2-logrotate`.

## Left to do
1. Reset the Zerodha password and put it in `.env` — needed before tomorrow's auto-login.
2. `node login.js` by hand to confirm it gets a request_token.
3. Free real disk space (see list above) and `pm2 install pm2-logrotate`.

Done already: chartApp is live on 3456 with `pm2 save`, login.js lockout bug patched, 8 PM2 logs truncated.
