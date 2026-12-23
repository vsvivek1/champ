const test = require('node:test'), assert = require('node:assert');
const { dayHighBreak, hourHighBreak } = require('../breakoutHighs.js');
const { createAutoPilot } = require('../autoPilot.js');
const bar = (h, m, high, close, volume = 100) => ({ date: new Date(2026, 11, 23, h, m), high, close, volume });
const oi = { oiPct: -5, oiFallPct: 5, avgVol: 100, volMult: 1.5 };

test('dayhigh needs a fresh close over the high and OI down 5%', () => {
    const c = [bar(9, 15, 20, 19), bar(9, 16, 19, 18), bar(9, 17, 22, 21)];
    assert.equal(dayHighBreak(c, oi).high, 20);
    assert.equal(dayHighBreak(c, { ...oi, oiPct: -4.9 }), null);
    assert.equal(dayHighBreak(c, { ...oi, oiPct: null }), null);
    assert.equal(dayHighBreak([...c.slice(0, 2), bar(9, 17, 22, 20)], oi), null);
});
test('hourhigh uses the previous full hour, volume and OI', () => {
    const c = [bar(9, 30, 30, 25), bar(10, 14, 20, 19), bar(10, 15, 40, 29), bar(11, 14, 25, 24), bar(11, 15, 42, 41, 150)];
    assert.equal(hourHighBreak(c, oi).high, 40);
    assert.equal(hourHighBreak([...c.slice(0, 4), bar(11, 15, 42, 41, 149)], oi), null);
    assert.equal(hourHighBreak(c, { ...oi, oiPct: -1 }), null);
    assert.equal(hourHighBreak([bar(9, 15, 20, 19), bar(9, 16, 20, 19), bar(9, 17, 30, 29, 900)], oi), null);
});
test('10 trade cap and VWAP stop the autopilot, other rows only warn', async () => {
    const fs = require('fs');
    const read = fs.readFileSync, app = fs.appendFileSync;
    fs.appendFileSync = () => {};      // do not write to the real autoLog
    fs.readFileSync = (f, ...a) => String(f).endsWith('autoTrade.json')
        ? JSON.stringify({ enabled: true, kinds: ['dayhigh'], maxLots: 9999, minGapMin: 0 }) : read(f, ...a);
    try {
        const run = async (code, opened) => {
            const sent = [];
            const ap = createAutoPilot({
                kite: { getMargins: async () => ({ equity: { net: 19052 } }) },
                lotOf: () => 20, ltpOf: () => 20, openCount: () => 0, isMock: true,
                noTradeChecks: () => {
                    const row = { code, label: code, detail: 'x', ok: false, blocked: !opened, scOpen: !!opened };
                    return { checks: [row], blockers: opened ? [] : [row], blocked: !opened, settings: { noRefuse: true } };
                },
                riskCappedQty: ({ qty }) => ({ qty, capped: false }), setFirstOrderOverride: () => {},
                placeOrderInFreezeChunks: async (k, o) => { sent.push(o); return ['1']; },
                roundToTick: x => +x.toFixed(2),
            });
            const out = await ap.onSetup({ kind: 'dayhigh', verdict: 'WARNED', rr: null, ltp: 20, stop: 18, token: 1, tradingsymbol: 'SENSEXTEST' });
            return { action: out.action, sent };
        };
        for (const code of ['cap', 'vwap']) {
            for (const opened of [false, true]) {   // true = a breakout opened every veto
                const r = await run(code, opened);
                assert.equal(r.action, 'blocked'); assert.equal(r.sent.length, 0);
            }
        }
        const ok = await run('chop');
        assert.equal(ok.action, 'placed'); assert.equal(ok.sent[0].quantity, 920);
    } finally { fs.readFileSync = read; fs.appendFileSync = app; }
});
