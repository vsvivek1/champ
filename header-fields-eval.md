# Header fields above the charts — check and verdict (27/11/2026)

Asked: "some fields are useless in the top of chart now, check and evaluate."
Every field was traced to the code that reads it. Verdicts:

| Field | What it does | Verdict |
|---|---|---|
| index (NIFTY/SENSEX) | picks the chain for Load | keep |
| strikes away | manual strike pick when auto (IV) is off | keep — it is the fallback |
| auto (IV) | premium/IV strike pick on Load | keep |
| brk↑ / brk↓ | amber lines on spot + beep + phone alert on cross | keep — live alerts, defaults to yday H/L |
| tf all | sets timeframe on all three charts | keep |
| Load | loads the whole desk | keep |
| Vol / OI / MA20 / VWAP / R-S | indicator toggles, all wired | keep |
| partial at R, trail | guard knobs, save on change | keep |
| spot LTP | live spot | keep |
| range badge (INSIDE/ABOVE/BELOW yday) | one-word read of spot vs yday range | keep |
| **yday L – H text** | the same numbers that already sit in the brk boxes, and the same state the badge says | **REMOVED** — pure duplicate |
| exp date | expiry of the loaded strikes | keep |
| entry P&L (net), Day P&L | live money | keep |

## Removed
- `ydayTxt` ("yday 25,891 – 26,102"): the brk↑/brk↓ inputs default to those
  exact numbers and stay visible, and the badge already answers "which side
  of yday are we". Three copies of one fact; now two.

## Added in its place (same pass)
- filter group (`filter / >open / >MA20 / >MA50 / vol×1.5 / all-any`) — show
  or hide the option charts by live tests.
- book knob (`book [x] 5% / ₹2000`) — auto book target, guard-side.

Nothing else up there is dead: every remaining field is read by live code.
