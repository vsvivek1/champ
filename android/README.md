# Champ: the Android app for chartApp

Shows what chartApp is watching (price, VWAP, positions, trades, alerts,
warnings) and sends buys and sells back through chartApp's own rules.

## Pair a phone

1. Tailscale on, on the laptop and on the phone.
2. Restart chartApp, so it loads `mobileApi.js`.
3. On the laptop: `node mobilePair.js` (`--port 3457` for a mock run).
4. Scan the code, or type the URL and key into the app.

`node mobilePair.js --new` makes a new key and cuts off every paired phone.
The key is in `mobileKey.json`. It can place real orders. Never commit it.

## What a phone order can and cannot do

- It goes through `/api/quick` or `/api/exit`, the same as a click on the page.
- It never sends `dipBypass`.
- BUY is refused when ruleGuard has stopped the day, when the strike has had no
  tick for 30 s, or when the price moved over 3% from what the phone showed.
- SELL is never refused by the phone API.
- One press is one order: a dropped connection is looked up, never resent.

Alerts reach the phone while its "Champ" notification is showing. It stops 10
minutes after the market shuts. Open the app once each morning to start it.

## Build

Needs JDK 17+ and the Android SDK (platform 35).

    ./gradlew :app:testDebugUnitTest :app:assembleRelease

Set `CHAMP_KEYSTORE` and `CHAMP_KEYSTORE_PASSWORD` to sign with the app's own
key. An update signed with another key will not install over the old app. Raise
`versionCode` in `app/build.gradle.kts` for every release.

Test against a mock chartApp: `CHAMP_SIM=127.0.0.1:3457 CHAMP_SIM_KEY=<key>`.
