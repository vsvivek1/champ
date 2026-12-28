# Every case chartApp makes a sound (04/12/2026)

## Switches (28/12/2026)

- Sound bar, SOUNDS button: one switch and one test button for every sound (`SOUND_TYPES` in chartApp.html).
- "No sound after the day is locked" is on by default. Locked = trade cap, loss break or rule guard stop.
- "But keep sounds for my open position" is on by default, so a held position is not silent after the lock.
- Saved in `soundSettings.json` by `POST /api/sounds`; every window gets it with `/api/lock` within 10 seconds.
- TONE and SMC buttons still work, and are per window. Market sounds need TONE ON and the chart on the screen.
- A quiet sound is still written in the log with the reason. Phone alerts are not changed.

All sounds are made in the page (chartApp.html), by `beep(freq, count, why)`
or `sosBeep(why)`. One AudioContext for the whole page. The browser keeps
sound off until you click the page once; then the message line says so.
Every beep also writes its reason in words in the message area.

## The list

| # | When it sounds | Tone | Code |
|---|---|---|---|
| 1 | Spot crossed the breakout level (up) | 1320 Hz, 3 | 3097 |
| 2 | Spot crossed the breakdown level (down) | 440 Hz, 3 | 3104 |
| 3 | A hidden chart came BACK and stayed back 15s | 990 Hz, 2 | 3431 |
| 4 | Short covering: price up, OI down | 880 Hz, 1 | 3911 |
| 5 | Chart MOVING FAST (candles 2x normal) | 1320 Hz, 2 | 3917 |
| 6 | Chart went DEAD (candles 0.35x) — only if not hidden | 330 Hz, 1 | 3929 |
| 7 | OI rising on the strike you hold | 990 Hz, 3 | 2637 |
| 8 | Buy alert: the lower-low run ended | 1480 Hz, 2 | 4060 |
| 9 | A trigger fired OVER a warning | 660 Hz, 2 | 4089 |
| 10 | The coil released (feed message) | 1180 Hz, 3 | 4119 |
| 11 | The coil is released and the entry is open (repeats at most every 3 min) | 1180 Hz, 3 | 7733 |
| 12 | The coil is ARMED on a side | 760 Hz, 2 | 7728 |
| 13 | Autopilot BOUGHT something | 880 Hz, 3 | 4145 |
| 14 | A setup was takeable (only when autopilot is on) | 620 Hz, 2 | 4158 |
| 15 | Autopilot refused a setup (only when autopilot is on) | 420 Hz, 1 | 4161 |
| 16 | The guard is asking about locking profit | 760 Hz, 2 | 4192 |
| 17 | A long has NO resting SELL (naked position) | 880 Hz, 1 | 4771 |
| 18 | A manual (hand) position appeared | 880 Hz, 2 | 4810 |
| 19 | Setup verdict TAKE | 1180 Hz, 2 | 7563 |
| 20 | Setup verdict blocked | 420 Hz, 1 | 7564 |
| 21 | Autopilot switched ARMED / off | 880 Hz, 3 / 420 Hz, 1 | 8033 |
| 22 | The resting stop was cancelled for a target | 420 Hz, 2 | 8694 |
| 23 | A BUY click came back with warnings or blockers | 660 Hz, 2 | warnBeep |
| 24 | A BUY click was blocked by the IMPULSE rule (too soon after the last entry) | SOS in morse, 1046 Hz | sosBeep |

## Notes

- 24 is the only sound that is not a plain beep. Three short, three long,
  three short, so you know it before you read the screen.
- A chart GOING hidden by the filter makes no sound on purpose. Coming back
  does (3) — that is the one you can act on.
- A position table painted from the cache (stale) makes no sound, because
  the prices are not live yet.
- There is no sound for the normal things: a fill, a target hit, a stop
  moving up on its own. Those only write a line.
