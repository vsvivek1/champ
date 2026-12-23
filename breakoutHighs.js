/*
breakoutHighs.js -- two break setups on the option's own 1 minute candles.
(23/12/2026, asked for: "day high break with oi reduction" and "previous
hourly candle high break with volume and oi drop".)

Pure functions: candles in, a hit or null out. No order, no API call.

  dayhigh    last completed candle closes over the high of every candle
             before it today, and OI is down by oiFallPct or more
  hourhigh   last completed candle closes over the high of the last full
             hourly candle (09:15-10:15, 10:15-11:15 ...), on volume of
             volMult x average, and OI is down by oiFallPct or more.
             So the first one can come only after 10:15.

oiPct is the OI change in %, null when there is not enough data. null means
not confirmed, so no hit. The candle before must close at or under the high,
so one break fires once, not on every candle above it.
*/
const OPEN_MIN = 9 * 60 + 15;

function hourOf(date) {
    const d = new Date(date);
    return Math.floor((d.getHours() * 60 + d.getMinutes() - OPEN_MIN) / 60);
}

const fell = (oiPct, oiFallPct) => oiPct != null && oiPct <= -oiFallPct;

function dayHighBreak(c, { oiPct, oiFallPct }) {
    if (!c || c.length < 3 || !fell(oiPct, oiFallPct)) return null;
    const last = c[c.length - 1], prev = c[c.length - 2];
    const high = Math.max(...c.slice(0, -1).map(x => x.high));
    if (!(last.close > high && prev.close <= high)) return null;
    return { high };
}

function hourHighBreak(c, { oiPct, oiFallPct, avgVol, volMult }) {
    if (!c || c.length < 3 || !fell(oiPct, oiFallPct)) return null;
    const last = c[c.length - 1], prev = c[c.length - 2];
    const h = hourOf(last.date) - 1;
    const bars = c.filter(x => hourOf(x.date) == h);
    if (h < 0 || !bars.length) return null;
    const high = Math.max(...bars.map(x => x.high));
    if (!(last.close > high && prev.close <= high)) return null;
    if (!(avgVol > 0 && (last.volume || 0) >= volMult * avgVol)) return null;
    return { high, volX: +(last.volume / avgVol).toFixed(1) };
}

module.exports = { dayHighBreak, hourHighBreak, hourOf };
