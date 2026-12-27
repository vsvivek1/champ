/*
NET DELTA OF ORDER FLOW (27/12/2026, the user: "shall we do instead of that
net delta of order flow", in place of the bids and asks bars on the chart).

Delta = quantity bought at the ask minus quantity sold at the bid.

Kite does not send each trade. It sends a snapshot, with the day's volume so
far. So the new volume since the last snapshot is given to ONE side, by the
last price against the bid and ask that stood BEFORE it:
  at or above the ask -> buyers,  at or below the bid -> sellers,
  in between -> price up is buyers, price down is sellers, same = last side.
So this is a close estimate, not the exchange's own figure.

Volume is not counted when nobody can say who traded it: the first snapshot,
and the first one after a gap of more than GAP_MS (app was down).

Display only. No gate and no order path reads any of this.

Run directly, `node orderDelta.js <ticks dir> <before ms>` prints the last
traded day's state as JSON. chartApp runs it as a child at boot, so reading
a 150 MB tick file never holds up the live stop loss guard.
*/
const GAP_MS = 60000;
const BAR_SEC = 5;            // the smallest candle on the page
const IST_MS = 19800000;
const OPEN_MIN = 9 * 60 + 15, CLOSE_MIN = 15 * 60 + 30;

class OrderDelta {
    constructor() { this.byTok = new Map(); }

    // t: epoch ms, p: last price, v: day volume so far, b/a: best bid and ask
    push(tok, { t, p, v, b, a }) {
        if (!(v > 0) || !(p > 0)) return;
        const ist = t + IST_MS, day = Math.floor(ist / 86400000);
        const min = Math.floor((ist % 86400000) / 60000);
        if (min < OPEN_MIN || min >= CLOSE_MIN) return;
        let s = this.byTok.get(tok);
        if (!s || day > s.day) {
            s = { day, since: t, net: 0, rows: new Map(), bars: new Map(), recent: [], side: 0, last: null };
            this.byTok.set(tok, s);
        }
        if (day < s.day) return;
        const was = s.last;
        // a late copy of an old snapshot; a very big drop is yesterday's volume going away
        if (was && v < was.v && v > was.v / 2) return;
        s.last = { t, p, v, b, a };
        if (!was || v <= was.v || t - was.t > GAP_MS) return;
        let side = s.side;
        if (was.a > 0 && p >= was.a) side = 1;
        else if (was.b > 0 && p <= was.b) side = -1;
        else if (p > was.p) side = 1;
        else if (p < was.p) side = -1;
        if (!side) return;
        s.side = side;
        const q = side * (v - was.v);
        s.net += q;
        s.rows.set(p, (s.rows.get(p) || 0) + q);
        const bar = Math.floor(t / 1000 / BAR_SEC) * BAR_SEC;
        s.bars.set(bar, (s.bars.get(bar) || 0) + q);
        s.recent.push([t, q]);
        while (s.recent.length && s.recent[0][0] <= t - 60000) s.recent.shift();
    }

    // what the page needs; m1 = the last 60 seconds
    view(tok, now = Date.now()) {
        const s = this.byTok.get(tok);
        if (!s) return null;
        const m1 = s.recent.reduce((n, [t, q]) => n + (t > now - 60000 ? q : 0), 0);
        return { since: s.since, net: s.net, m1, rows: [...s.rows] };
    }

    // net delta per time slot of `sec` seconds, [start in epoch sec, net], oldest first
    barsOf(tok, sec, from = 0) {
        const s = this.byTok.get(tok), out = new Map();
        if (s) for (const [t, q] of s.bars) {
            const k = Math.floor(t / sec) * sec;
            if (k >= from) out.set(k, (out.get(k) || 0) + q);
        }
        return [...out].sort((x, y) => x[0] - y[0]);
    }

    dump() {
        return [...this.byTok].map(([tok, s]) => [tok, { day: s.day, since: s.since, net: s.net, rows: [...s.rows], bars: [...s.bars] }]);
    }

    // add what was on disk to what has come in live since the start
    seed(list) {
        for (const [tok, d] of list) {
            const s = this.byTok.get(tok);
            if (s && s.day > d.day) continue;
            if (!s) {
                this.byTok.set(tok, { ...d, rows: new Map(d.rows), bars: new Map(d.bars), recent: [], side: 0, last: null });
                continue;
            }
            s.since = Math.min(s.since, d.since);
            s.net += d.net;
            for (const [p, q] of d.rows) s.rows.set(p, (s.rows.get(p) || 0) + q);
            for (const [t, q] of d.bars) s.bars.set(t, (s.bars.get(t) || 0) + q);
        }
    }
}

module.exports = { OrderDelta };

if (require.main === module) (async () => {
    const fs = require('fs'), path = require('path');
    const [dir, before] = [process.argv[2], Number(process.argv[3]) || Infinity];
    const files = fs.readdirSync(dir).filter(f => /^\d{4}-\d\d-\d\d\.jsonl$/.test(f)).sort().reverse();
    let out = [];
    for (const f of files.slice(0, 7)) {          // holidays leave files with no trades in them
        const od = new OrderDelta();
        const rl = require('readline').createInterface({ input: fs.createReadStream(path.join(dir, f)) });
        for await (const line of rl) {
            let k; try { k = JSON.parse(line); } catch (e) { continue; }
            if (k.t < before) od.push(k.tok, k);
        }
        out = od.dump().filter(([, s]) => s.rows.length);
        if (out.length) break;
    }
    process.stdout.write(JSON.stringify(out));
})();
