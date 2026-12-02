# Every sound chartApp makes (02/12/2026)

All sounds come from one `beep(freq, count)` in `chartApp.html`.
Low pitch = bad or quiet, high pitch = loud or good. Count = how many beeps.

| Sound | Pitch, beeps | When it fires |
|---|---|---|
| OI rising on your position | 990 x3 | A strike you hold has OI at least the alert % above its OI at entry |
| BREAKOUT | 1320 x3 | Spot crosses the up level you typed in the break box |
| BREAKDOWN | 440 x3 | Spot crosses the down level you typed |
| Short covering / OI crash | 880 x1 | Price up with OI down on a charted strike |
| MOVING FAST | 1320 x2 | Candles 2x or more of normal size |
| Dead chart | 330 x1 | Candles 0.35x or less of normal size. SPOT only when the dead filter is on: a curtained CE/PE chart stays silent |
| Hidden chart is back | 990 x2 | A chart that was behind the filter curtain passes again AND holds for 15 seconds. A flicker back and forth makes no sound |
| Impulsive click (SOS) | 1046, morse S-O-S | The impulse rule is in the answer: the click came too soon after the last fill |
| BUY ALERT, lower-low run ended | 1480 x2 | Green candle closed and its low is holding |
| COIL RELEASED | 1180 x3 | Coil watch says the squeeze has broken out |
| Coil armed | 760 x2 | Coil watch arms a side (once per arming, not per poll) |
| Coil still released | 1180 x3 | Repeat, at most once every 3 minutes |
| AUTOPILOT BOUGHT | 880 x3 | Autopilot sent a real order |
| Autopilot would have bought | 620 x2 | Autopilot is off but the setup was takeable |
| Autopilot refused | 420 x1 | Autopilot skipped a takeable setup |
| Lock question from the server | 760 x2 | The guard asks you something about a stop |
| NO RESTING SELL | 880 x1 | A held position has no protective SELL order |
| Held position not on a chart | 880 x2 | A new hand position shows up that no chart is watching |
| Setup row, takeable | 1180 x2 | A new setup with verdict TAKE |
| Setup row, blocked | 420 x1 | A new setup that was not takeable |
| Trigger fired over a warning | 660 x2 | An armed trigger fired while a warning was standing |
| Entry warnings (the new overlay) | 660 x2 | Server answers 428, or the gate bar says warning, on a buy click |
| Autopilot switch | 880 x3 on, 420 x1 off | You arm or disarm autopilot |

Notes:
- Sound needs one click on the page first. The browser blocks audio before that.
- Phone alerts are separate (`phone(...)`) and go out for breakout, breakdown,
  short covering, fast, dead, buy alert and naked position.
