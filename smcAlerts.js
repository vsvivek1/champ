/*
SMC ALERTS -- liquidity sweep, order block test, FVG test (14/12/2026,
asked for: "make alerts for liquidity sweeps, order block test and fvg
test irrespective whether they are in screen or not and enable view").

Pure maths on completed 1-minute bars. No orders, no blocks, no Kite calls:
it only says what happened. The server runs it for every charted and every
held token once a minute, so the alert comes even when no page is open.

  swing high/low   a bar whose high (low) beats the 2 bars on each side.

  liquidity sweep  the last closed bar went past a swing level that was
                   still untouched, and CLOSED BACK inside it. Stops resting
                   beyond that level were taken, and price did not stay there.
                     bull sweep = took a swing LOW, closed back above it
                     bear sweep = took a swing HIGH, closed back below it

  FVG              bar i-2 and bar i do not overlap: price ran so fast that
                   nothing traded in the band between them.
                     bull FVG = bar[i-2].high < bar[i].low
                     bear FVG = bar[i-2].low  > bar[i].high
                   TEST = the first bar after it that trades back into the band.
                   A bull FVG is gone once a bar trades through its bottom.

  order block      the last opposite colour candle just before the move that
                   made an FVG: the last RED candle before a bull FVG, the last
                   GREEN candle before a bear FVG. Zone = that candle's low..high.
                   TEST = the first bar after the move that comes back into it.
                   Gone once a bar CLOSES through the far side.
*/

const LOOK = 90;          // bars scanned
const KEEP = 3;           // zones of each kind kept for the chart

function r2(x) { return +Number(x).toFixed(2); }

// a gap smaller than this is noise: 0.05% of price, at least two 0.05 ticks
function minGap(px) { return Math.max(0.1, px * 0.0005); }

function swings(bars, upto) {
    const hi = [], lo = [];
    for (let i = 2; i <= upto - 2; i++) {
        const b = bars[i];
        if (b.high > bars[i - 1].high && b.high > bars[i - 2].high &&
            b.high >= bars[i + 1].high && b.high >= bars[i + 2].high) hi.push({ i, level: b.high, time: b.time });
        if (b.low < bars[i - 1].low && b.low < bars[i - 2].low &&
            b.low <= bars[i + 1].low && b.low <= bars[i + 2].low) lo.push({ i, level: b.low, time: b.time });
    }
    return { hi, lo };
}

/*
bars: completed 1m bars, oldest first, { time (epoch sec), open, high, low, close }.
Returns the zones still alive and the events that happened ON THE LAST BAR.
Every event has an id that stays the same for the same zone, so the caller
can fire it once.
*/
function smcScan(bars) {
    bars = bars.slice(-LOOK);
    const n = bars.length;
    const out = { zones: { fvg: [], ob: [] }, events: [] };
    if (n < 8) return out;
    const L = bars[n - 1], last = n - 1;

    /* ---- liquidity sweep on the last bar ---- */
    const sw = swings(bars, last - 1);
    const sweptHi = sw.hi.filter(s => {
        for (let j = s.i + 1; j < last; j++) if (bars[j].high > s.level) return false;  // taken already
        return L.high > s.level && L.close < s.level;
    });
    const sweptLo = sw.lo.filter(s => {
        for (let j = s.i + 1; j < last; j++) if (bars[j].low < s.level) return false;
        return L.low < s.level && L.close > s.level;
    });
    if (sweptLo.length) {
        const s = sweptLo.reduce((a, b) => (b.level < a.level ? b : a));
        out.events.push({ id: `sweep|bull|${s.time}`, kind: 'sweep', side: 'bull', level: r2(s.level), time: L.time,
            text: `LIQUIDITY SWEEP ↑ — low ${r2(L.low)} took the swing low ${r2(s.level)}, closed back above at ${r2(L.close)}` });
    }
    if (sweptHi.length) {
        const s = sweptHi.reduce((a, b) => (b.level > a.level ? b : a));
        out.events.push({ id: `sweep|bear|${s.time}`, kind: 'sweep', side: 'bear', level: r2(s.level), time: L.time,
            text: `LIQUIDITY SWEEP ↓ — high ${r2(L.high)} took the swing high ${r2(s.level)}, closed back below at ${r2(L.close)}` });
    }

    /* ---- FVGs and order blocks ---- */
    const obSeen = new Set();       // two gaps from one move share one block
    for (let i = 2; i < last; i++) {
        const a = bars[i - 2], c = bars[i];
        let side = null, lo, hi;
        if (a.high < c.low && c.low - a.high >= minGap(c.close)) { side = 'bull'; lo = a.high; hi = c.low; }
        else if (a.low > c.high && a.low - c.high >= minGap(c.close)) { side = 'bear'; lo = c.high; hi = a.low; }
        if (!side) continue;
        zoneLife(bars, i, last, side, lo, hi, 'fvg', a.time, out);

        // the order block: last opposite colour candle at or before the move
        for (let k = i - 1; k >= Math.max(0, i - 4); k--) {
            const b = bars[k];
            const opp = side == 'bull' ? b.close < b.open : b.close > b.open;
            if (!opp) continue;
            if (obSeen.has(b.time)) break;
            obSeen.add(b.time);
            zoneLife(bars, i, last, side, b.low, b.high, 'ob', b.time, out);
            break;
        }
    }
    // newest few of each, so the chart stays readable
    out.zones.fvg = out.zones.fvg.slice(-KEEP * 2);
    out.zones.ob = out.zones.ob.slice(-KEEP * 2);
    return out;
}

/*
Walk the bars after the zone was made (bar i). Bars before the last one
decide whether the zone is already tested or gone; the last bar decides
whether THIS minute is the test.
*/
function zoneLife(bars, i, last, side, lo, hi, kind, born, out) {
    let touched = false;
    for (let j = i + 1; j < last; j++) {
        const b = bars[j];
        if (side == 'bull') {
            if (kind == 'fvg' ? b.low <= lo : b.close < lo) return;      // gone
            if (b.low <= hi) touched = true;
        } else {
            if (kind == 'fvg' ? b.high >= hi : b.close > hi) return;
            if (b.high >= lo) touched = true;
        }
    }
    const L = bars[last];
    const brokeNow = side == 'bull' ? (kind == 'fvg' ? L.low <= lo : L.close < lo)
                                    : (kind == 'fvg' ? L.high >= hi : L.close > hi);
    const inNow = side == 'bull' ? L.low <= hi : L.high >= lo;
    const z = { kind, side, lo: r2(lo), hi: r2(hi), born, tested: touched || inNow };
    if (!brokeNow) out.zones[kind].push(z);
    if (!touched && inNow) {
        const name = kind == 'fvg' ? 'FVG' : 'ORDER BLOCK';
        const arrow = side == 'bull' ? '↑' : '↓';
        const held = side == 'bull' ? L.close >= lo : L.close <= hi;
        out.events.push({
            id: `${kind}|${side}|${born}`, kind, side, lo: z.lo, hi: z.hi, time: L.time,
            text: `${name} TEST ${arrow} — price came back into the ${side} ${name.toLowerCase()} `
                + `${z.lo}–${z.hi}, closed ${r2(L.close)}`
                + (held ? ' (held the zone)' : ' (closed through it)'),
        });
    }
}

module.exports = { smcScan };
