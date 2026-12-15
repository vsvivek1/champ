# Why the stop did not trail — NIFTY26N0925350CE, 09/11/2026 10:59

## The trade
- Entry 3.55 (quick buy @ 3.60), 975 qty
- Breach level frozen at 3.10, SL trigger 3.05
- Partial: 455 of 975 to be sold at 4.00
- Ladder above entry: `4 → 4.25 → 5.55 → 5.65 → 5.95 → 6.4 → ...`
- **trail clear 11.22%** (the option's own 1-min median range)
- MFE +12.68% = high of **4.00**
- Partial DID fill: 455 @ 4.00, +Rs 205
- The remaining 520 rode back and broke 3.10. Net **-Rs 491.77**

## The answer
The ratchet does not move the stop when price *touches* a level. It moves when price **CLEARS** it by `trailClearPct`:

```js
if (ltp >= L * (1 + clear.pct / 100)) lv = L;
```

First rung `L = 4.00`, `clear.pct = 11.22`:

    4.00 x 1.1122 = 4.4488

**The stop needed 4.45. The high was exactly 4.00.**
Price reached the first rung and stopped dead on it. The trail was never entitled to fire. It worked as written.

## The real problem underneath
`trailClearPct()` is the option's own median 1-minute range, floored at 0.5% and capped at 25%.
At a premium of 3.55, one tick (0.05) is already **1.4%**. So a perfectly ordinary two-tick bar reads 2.8%, and the median came out at **11.22%**.

That means on a sub-5-rupee option the ratchet needs an **11% move past a level** before it will lift the stop.
The ladder rungs themselves are only ~6% apart (4.00 → 4.25). So the clear requirement is nearly **twice the gap between rungs** — the trail is effectively switched off at this premium, without saying so.

This is not a bug in the formula. It is the formula being applied where percentages stop meaning anything.

## The second gap
Nothing moves the stop to breakeven after a partial fills.
Once 455 were sold at 4.00, the remaining 520 still sat behind a stop at 3.05 — 14% under entry. The trade was green, the runner had no protection, and it gave the whole thing back.

chartApp's own coaching line already says this (`chartApp.js` line 1649):
> "once a scalp is +10%, book half or trail the stop to entry. Never let a winner become a loser."

The advice is in the app. The rule is not.

## Options, in order of how much I would trust them
1. **Stop to breakeven on partial fill.** When the app-side partial fills, lift the breach level to entry (or entry + charges = the breakEven field, 3.60 here). Small, local, and it would have turned this -Rs 492 into roughly flat. No effect on anything that never reaches its partial.
2. **Cap `trailClearPct` in TICKS, not just percent.** Something like `min(median%, 2 ticks as a % of the level)`. At 4.00 that is 0.10 = 2.5%, so the clear would have been 4.10 instead of 4.45. Still demands a real break, but scales with the instrument instead of exploding at low premium.
3. **Leave it.** Defensible: the high was 4.00 and the move never confirmed. But then accept that the trail does nothing under ~10 rupees of premium.

I would do 1 first and measure, then consider 2.
