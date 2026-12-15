# chartApp down - 03/12/2026

## Cause
- Zerodha login fails: **"Invalid username or password"**.
- No access token for today, so chartApp refuses to start blind and exits.
- PM2 restarted it 9765 times, each try firing `login.js` again.

## Damage
- **778 failed Zerodha login attempts logged today.** Account is very likely blocked now.
- Mongo/Atlas is fine (tested: connect OK, accesstockens has 1462 docs).
- Network, DNS SRV and port 27017 to Atlas: all OK.

## Action taken
- `pm2 stop chartApp` - stopped the loop so it stops hammering Zerodha.

## To fix
1. Check USER_ID and PASSWORD in `.env` - password was most likely changed on Kite.
2. Log in once by hand on kite.zerodha.com to see if the account is blocked. If blocked, reset password / unblock from Zerodha.
3. Fix `.env`, then run `node login.js` once by hand and confirm it gets a token.
4. Only then `pm2 restart chartApp`.

## Guard worth adding
- `login.js` keeps retrying on a credential error. A credential error must be sticky: write a flag file and stop retrying until it is cleared by hand. Cooldown backoff is not enough - 778 attempts got through.

## Real cause found (09:45, 03/12/2026)
Zerodha's own API reply, captured off the login page:

```
POST https://kite.zerodha.com/api/login -> 403
{"status":"error","message":"Invalid username or password.",
 "data":{"captcha":true,"locked":false},"error_type":"UserException"}
```

- **`captcha: true`** - Zerodha now demands "I'm not a robot" on this login, because of the 778+ failed tries today. The headless script cannot solve it, so it will fail for ever, whatever the password is.
- `locked: false` - the account is NOT locked. Good.
- USER_ID `DV3463` is right, and the new password typed in fine (9 chars reached the field).
- The login page is a single page, both #userid and #password visible. No DOM change by Zerodha.

## Fix
1. Open kite.zerodha.com in your own Chrome and log in by hand once, solving the captcha. That clears the failure counter.
2. Then run `node login.js`. It should get a token and write today's row.
3. `pm2 restart chartApp`.

Password and TOTP secret in .env are already updated (old .env saved as .env.bak.20261203).
