// node --test test/
const test = require('node:test');
const assert = require('node:assert');
const { buildDay, evaluate, gateEntry, DEFAULTS } = require('../ruleGuard.js');

let id = 0;
const o = (sym, side, qty, price, time, extra = {}) => ({
    order_id: String(++id), tradingsymbol: sym, exchange: 'NFO', transaction_type: side,
    filled_quantity: qty, average_price: price, status: 'COMPLETE',
    order_timestamp: `2026-12-08 ${time}`, ...extra,
});
const cfg = { ...DEFAULTS };
const noPos = { net: [] };

test('round trips, losses and entries from fills', () => {
    const day = buildDay([
        o('A', 'BUY', 75, 100, '09:20:00'), o('A', 'SELL', 75, 90, '09:25:00'),   // loss -750
        o('B', 'BUY', 75, 50, '09:30:00'), o('B', 'SELL', 75, 60, '09:40:00'),    // win +750
    ], noPos);
    assert.strictEqual(day.entries.length, 2);
    assert.deepStrictEqual(day.trades.map(t => t.pnl), [-750, 750]);
    assert.strictEqual(day.pos.A, 0);
});

test('freeze chunks of one click count as one entry; adds count separately', () => {
    const day = buildDay([
        o('A', 'BUY', 1800, 10, '09:20:00'), o('A', 'BUY', 1800, 10, '09:20:01'), o('A', 'BUY', 1800, 10, '09:20:02'),
        o('A', 'BUY', 75, 10, '09:30:00'),
    ], noPos);
    assert.strictEqual(day.entries.length, 2);
    assert.strictEqual(day.entries[0].qty, 5400);
    assert.strictEqual(day.entries[1].sizeAfter, 5475);
});

test('closing an overnight position is not a trade or an entry', () => {
    const pos = { net: [{ exchange: 'NFO', tradingsymbol: 'A', overnight_quantity: 75, quantity: 0 }] };
    const day = buildDay([o('A', 'SELL', 75, 1, '09:16:00')], pos);
    assert.strictEqual(day.entries.length, 0);
    assert.strictEqual(day.trades.length, 0);
});

test('2 losing trades (not in a row) stop the day', () => {
    const day = buildDay([
        o('A', 'BUY', 75, 100, '09:20:00'), o('A', 'SELL', 75, 90, '09:25:00'),
        o('B', 'BUY', 75, 50, '09:30:00'), o('B', 'SELL', 75, 60, '09:40:00'),
        o('C', 'BUY', 75, 50, '09:50:00'), o('C', 'SELL', 75, 40, '09:55:00'),
    ], noPos);
    const st = evaluate({ day, pnl: -750, capital: 100000, prevGreen: false, cfg });
    assert.ok(st.breaches.some(b => b.code === 'losses'));
});

test('day loss = 10% of capital', () => {
    const day = buildDay([], noPos);
    assert.strictEqual(evaluate({ day, pnl: -9999, capital: 100000, prevGreen: false, cfg }).breaches.length, 0);
    const st = evaluate({ day, pnl: -10000, capital: 100000, prevGreen: false, cfg });
    assert.strictEqual(st.limit, 10000);
    assert.ok(st.breaches.find(b => b.code === 'dayloss').squareOffAll);
});

test('10th entry stops the day, 11th from outside is squared off', () => {
    const orders = [];
    for (let i = 0; i < 11; i++) {
        const m = String(20 + i * 2).padStart(2, '0');
        orders.push(o('S' + i, 'BUY', 75, 10, `10:${m}:00`), o('S' + i, 'SELL', 75, 11, `10:${m}:30`));
    }
    orders.pop();   // the 11th still open
    const st = evaluate({ day: buildDay(orders, noPos), pnl: 0, capital: 1e5, prevGreen: false, cfg });
    assert.ok(st.breaches.find(b => b.code === 'entries' && !b.symbol));
    assert.strictEqual(st.breaches.find(b => b.code === 'entries' && b.symbol).squareOffSymbol, 'S10');
});

test('bigger size right after a loss is a breach (outside entry)', () => {
    const day = buildDay([
        o('A', 'BUY', 75, 100, '09:20:00'), o('A', 'SELL', 75, 90, '09:25:00'),
        o('B', 'BUY', 150, 50, '09:30:00'),
    ], noPos);
    // the rule is off in ruleGuard.json since 10/12; test the mechanism with it on
    const st = evaluate({ day, pnl: -750, capital: 1e5, prevGreen: false, cfg: { ...cfg, noBiggerAfterLoss: true } });
    assert.strictEqual(st.breaches.find(b => b.code === 'size').squareOffSymbol, 'B');
    assert.strictEqual(st.maxSizeNow, 75);
});

test('gate: clamps size after a loss, halves after a green day, refuses when stopped', () => {
    const base = { trades: 1, losses: 1, entries: 1, pnl: -750, limit: 10000, halfSize: false, maxSizeNow: 75 };
    assert.deepStrictEqual(gateEntry({ status: base, stopped: false, reasons: [], cfg, qty: 150, lotSize: 75 }).qty, 75);
    assert.strictEqual(gateEntry({ status: base, stopped: false, reasons: [], cfg, qty: 75, lotSize: 75, sizeNow: 75 }).allow, false);
    const green = { ...base, losses: 0, maxSizeNow: null, halfSize: true };
    assert.strictEqual(gateEntry({ status: green, stopped: false, reasons: [], cfg, qty: 300, lotSize: 75 }).qty, 150);
    assert.strictEqual(gateEntry({ status: green, stopped: false, reasons: [], cfg, qty: 75, lotSize: 75 }).qty, 75);
    assert.strictEqual(gateEntry({ status: green, stopped: true, reasons: ['x'], cfg, qty: 75, lotSize: 75 }).allow, false);
    assert.strictEqual(gateEntry({ status: { ...green, entries: 9 }, stopped: false, reasons: [], cfg, qty: 75, lotSize: 75, pendingEntries: 1 }).allow, false);
});

test('3 losses in a row across symbols: square off everything, stop', () => {
    const day = buildDay([
        o('A', 'BUY', 75, 100, '11:00:00'), o('A', 'SELL', 75, 90, '11:01:00'),
        o('B', 'BUY', 75, 100, '11:02:00'), o('B', 'SELL', 75, 99, '11:03:00'),
        o('C', 'BUY', 75, 100, '11:04:00'), o('C', 'SELL', 75, 95, '11:05:00'),
        o('D', 'BUY', 75, 100, '11:06:00'),
    ], noPos);
    const st = evaluate({ day, pnl: -1200, capital: 1e6, prevGreen: false, cfg: { ...cfg, maxLosingTrades: 99 } });
    const b = st.breaches.find(x => x.code === 'streak');
    assert.ok(b && b.squareOffAll);
    assert.strictEqual(st.worstStreak, 3);
    const g = gateEntry({ status: st, stopped: false, reasons: [], cfg: { ...cfg, maxLosingTrades: 99 }, qty: 75, lotSize: 75 });
    assert.strictEqual(g.allow, false);
});

test('a win breaks the streak', () => {
    const day = buildDay([
        o('A', 'BUY', 75, 100, '11:00:00'), o('A', 'SELL', 75, 90, '11:01:00'),
        o('B', 'BUY', 75, 100, '11:02:00'), o('B', 'SELL', 75, 101, '11:03:00'),
        o('C', 'BUY', 75, 100, '11:04:00'), o('C', 'SELL', 75, 95, '11:05:00'),
        o('E', 'BUY', 75, 100, '11:06:00'), o('E', 'SELL', 75, 95, '11:07:00'),
    ], noPos);
    const st = evaluate({ day, pnl: 0, capital: 1e6, prevGreen: false, cfg: { ...cfg, maxLosingTrades: 99 } });
    assert.ok(!st.breaches.some(x => x.code === 'streak'));
    assert.strictEqual(st.lossStreak, 2);
});

test('give-back from peak: +30.2k peak, fires at 10k below, not before or if never armed', () => {
    const day = buildDay([], noPos);
    const c = { ...cfg, maxLosingTrades: 99, givebackFromPeak: 10000, givebackArmAt: 5000 };
    const at = (pnl, peak) => evaluate({ day, pnl, peak, capital: 1e7, prevGreen: false, cfg: c }).breaches.find(x => x.code === 'giveback');
    assert.ok(!at(20300, 30200));            // 9.9k below: not yet
    const b = at(20200, 30200);              // 10k below
    assert.ok(b && b.squareOffAll);
    assert.ok(at(-15000, 30200));
    assert.ok(!at(-6000, 4000));             // peak under 5k: never armed (day-loss rule covers it)
    assert.ok(!evaluate({ day, pnl: 0, peak: 30200, capital: 1e7, prevGreen: false, cfg: { ...c, givebackFromPeak: 0 } }).breaches.some(x => x.code === 'giveback'));
});

test('max trades kill: fires on the 10th closed round trip, not the 9th', () => {
    const mk = n => buildDay(Array.from({ length: n }, (_, i) => {
        const m = String(10 + i).padStart(2, '0');
        return [o('S' + i, 'BUY', 75, 100, `11:${m}:00`), o('S' + i, 'SELL', 75, 101, `11:${m}:30`)];
    }).flat(), noPos);
    const c = { ...cfg, maxLosingTrades: 99, maxEntries: 99, maxTradesKill: 10 };
    const hit = n => evaluate({ day: mk(n), pnl: 0, capital: 1e7, prevGreen: false, cfg: c }).breaches.find(x => x.code === 'trades');
    assert.ok(!hit(9));
    assert.ok(hit(10) && hit(10).squareOffAll);
});
