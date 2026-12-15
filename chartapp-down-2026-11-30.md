# chartApp not working — 30/11/2026 09:34

## What is wrong

- PM2 says `chartApp` is `online`, but it is running in **MOCK mode on port 3457**.
- Port **3456 is dead** (connection refused). That is why the page does not open.
- Market is open (Monday, 09:34). Right now the guard is paper only. No real SELL will go out.

## Why

- PM2 started it as plain `node chartApp.js` with **no args** (`script args: N/A`).
- `chartApp.js` line 68-69: with no `--live`, it sets `CHART_MOCK=1` and port `3457`.
- Live needs two flags: `--live --i-mean-it` (line 57 guard).
- The saved PM2 dump (`~/.pm2/dump.pm2`) still has the right args: `["--live","--i-mean-it"]`.
- So the running process drifted from the saved one. Started 30/11/2026 03:03, 1 restart.

## Fix

```
pm2 delete chartApp
pm2 start chartApp.js --name chartApp -- --live --i-mean-it
pm2 save
```

Then check:

```
curl -s -o /dev/null -w "%{http_code}\n" http://localhost:3456/
pm2 logs chartApp --lines 30 --nostream
```

Expect to see `🌐 chartApp on http://localhost:3456` and no `🧪 MOCK MODE` line.

## Checked and ruled out

- Mongo Atlas is reachable. DNS SRV resolves, TCP 27017 open on all 3 shards.
- The `accesstockens.findOne() buffering timed out` errors are **old**. Error log last
  written 26/11/2026 08:32. Not today's problem.
- `connectToDatabase()` did run at boot and the Kite session came up
  (`🔑 access token present`, `🟢 Ticker connected`).
- `mongod` is not installed locally on purpose. The DB is Atlas.

## Other things seen (not the cause)

- `⚠️ regime seed failed from date cannot be after to date` repeats many times, then
  `📐 regime seeded: 0 index minutes for token 256265`. The regime seed is getting nothing.
  Worth a separate look.
- `connectToDatabase.js` has the Mongo URI with user and password **hardcoded in the file**,
  and the file is in git. `.env` already has `MONGO_URL`. Should move to env and rotate the
  password.
- `MongoseConnect.js` builds a `mongodb://` URL and its `module.exports` is commented out.
  Dead file. `ZerodhaAPI.js` still requires it.
- `ZerodhaAPI.js:17` and `mongose.js:4` do `MONGO_URL + DB_NAME`, which makes a broken URL
  because `MONGO_URL` already ends with `?retryWrites=true&w=majority`. Dead code today,
  but it will bite if anyone reuses it.
