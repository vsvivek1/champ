// node --test test/
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const { createMobileApi, readKey, writeKey, signRequest, signReply } = require('../mobileApi.js');

const CE = { instrument_token: 11, tradingsymbol: 'NIFTY26D2926200CE', exchange: 'NFO', strike: 26200, instrument_type: 'CE', lot_size: 65 };
const PE = { instrument_token: 12, tradingsymbol: 'NIFTY26D2926100PE', exchange: 'NFO', strike: 26100, instrument_type: 'PE', lot_size: 65 };

async function setup(over = {}) {
    const calls = [];
    const inst = { 11: CE, 12: PE }, ltp = { 256265: 26150, 11: 100, 12: 80 };
    const replies = { '/api/position': { totalPnl: 500, positions: [{ token: 11, tradingsymbol: CE.tradingsymbol, quantity: 195, entry: 90, ltp: 95, resting: [] }] },
        '/api/margin': { cash: 100000 }, '/api/risk': { stop: 92, risk: 600, premium: 6500 }, '/api/quick': { qty: 65, price: 102 }, '/api/exit': { done: [1] } };
    const rg = { enabled: true, stopped: false, reasons: [] };
    const keyFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'champ-')), 'key.json');
    const api = createMobileApi({
        port: 0, isMock: true, keyFile, chartedTokens: () => [256265, 11, 12], inst: t => inst[t],
        tokenOf: s => (s == CE.tradingsymbol ? 11 : s == PE.tradingsymbol ? 12 : null), spotName: () => 'NIFTY',
        ltpOf: t => ltp[t], vwapOf: t => ({ 11: 90, 12: 88 })[t], dayOpenOf: () => 50, moveOf: () => 1.5,
        checks: () => ({ blockers: [{ code: 'chop', label: 'Chop', detail: 'eff 5%' }] }),
        todayStats: () => ({ pnl: -5, trades: 2, losses: 1, lossStreak: 1 }), tradeCount: () => ({ cap: 10 }), lockInfo: () => ({ locked: false }),
        ruleGuard: () => rg, guardOn: () => true, autoRun: () => ({ text: 'auto run off' }), unprotected: () => [], marketOpen: () => true,
        tickerUp: () => true, todaysTrades: () => [], quickBuyPct: () => 99,
        call: async (method, url, body) => { calls.push({ method, url, body }); return { status: 200, json: replies[url.split('?')[0]] || {} }; },
        ...over,
    });
    api.onTick(11); api.onTick(12); api.onTick(256265);
    const app = express();
    app.use('/m', api.router);
    app.use(express.json());
    const server = app.listen(0);
    await new Promise(r => server.once('listening', r));
    const base = `http://127.0.0.1:${server.address().port}`;
    const ask = async (method, url, body, opt = {}) => {
        const text = body ? JSON.stringify(body) : '', nonce = opt.nonce || crypto.randomUUID(), ts = opt.ts || Date.now(), key = opt.key || readKey(keyFile);
        const res = await fetch(base + url, { method, body: body ? (opt.sendBody || text) : undefined, headers: {
            'x-champ-ts': ts, 'x-champ-nonce': nonce, 'x-champ-sig': signRequest(key, { method, url: opt.signUrl || url, ts, nonce, body: text }) } });
        const out = await res.text();
        return { status: res.status, json: JSON.parse(out), signed: res.headers.get('x-champ-sig') == signReply(key, nonce, out) };
    };
    return { api, ask, base, calls, ltp, rg, keyFile, close: () => server.close(), sent: () => calls.filter(c => c.method == 'POST') };
}
const press = (over = {}) => ({ clientId: crypto.randomUUID(), token: 11, action: 'buy1', seenLtp: 100, ...over });

test('only a signed, fresh, never-seen request gets in', async t => {
    const s = await setup(); t.after(s.close);
    assert.equal((await fetch(s.base + '/m/state')).status, 401);
    const good = await s.ask('GET', '/m/state');
    assert.equal(good.status, 200); assert.ok(good.signed);
    assert.equal((await s.ask('GET', '/m/state', null, { key: 'X'.repeat(20) })).status, 401);
    assert.equal((await s.ask('GET', '/m/state?since=1', null, { signUrl: '/m/state' })).status, 401);
    const nonce = crypto.randomUUID();
    await s.ask('GET', '/m/state', null, { nonce });
    assert.equal((await s.ask('GET', '/m/state', null, { nonce })).json.code, 'replay');
    const old = await s.ask('GET', '/m/state', null, { ts: Date.now() - 120000 });
    assert.equal(old.json.code, 'clock'); assert.ok(old.json.now > 0);
    assert.equal((await s.ask('POST', '/m/order', press(), { sendBody: JSON.stringify(press({ action: 'buy100' })) })).status, 401);
    assert.equal((await s.ask('POST', '/m/order', press(), { ts: Date.now() - 15000 })).json.code, 'clock');
    assert.equal(s.sent().length, 0);
});

test('a new key cuts off the old phone without a restart', async t => {
    const s = await setup(); t.after(s.close);
    const old = readKey(s.keyFile);
    writeKey(s.keyFile);
    await new Promise(r => setTimeout(r, 2100));
    assert.equal((await s.ask('GET', '/m/state', null, { key: old })).status, 401);
    assert.equal((await s.ask('GET', '/m/state')).status, 200);
});

test('state: price against VWAP, live mark of the position, warnings', async t => {
    const s = await setup(); t.after(s.close);
    const { json } = await s.ask('GET', '/m/state');
    assert.equal(json.spot.ltp, 26150);
    assert.deepEqual(json.options.map(o => o.vwapPct), [11.11, -9.09]);
    assert.equal(json.options[0].warnings[0].label, 'Chop');
    assert.equal(json.positions[0].pnl, 1950);          // (100 - 90) x 195, off the tick and not Kite's 95
    assert.equal(json.day.trades, 2);
});

test('orders go to /api/quick, never with a bypass', async t => {
    const s = await setup(); t.after(s.close);
    const r = await s.ask('POST', '/m/order', press({ dipBypass: 'x', confirmSlwide: 1 }));
    assert.equal(r.status, 200); assert.equal(r.json.ok, true);
    assert.deepEqual(s.sent()[0], { method: 'POST', url: '/api/quick', body: { tradingsymbol: CE.tradingsymbol, exchange: 'NFO', token: 11, side: 'buy', lots: 1 } });
    await s.ask('POST', '/m/order', press({ action: 'sell50' }));
    assert.equal(s.sent()[1].body.side, 'sell'); assert.equal(s.sent()[1].body.pct, 50);
    await s.ask('POST', '/m/order', press({ action: 'exitall' }));
    assert.equal(s.sent()[2].url, '/api/exit');
    assert.equal((await s.ask('POST', '/m/order', press({ action: 'constructor' }))).status, 400);
});

test('the same press sent twice is one order, and can be looked up', async t => {
    const s = await setup(); t.after(s.close);
    const p = press();
    await Promise.all([s.ask('POST', '/m/order', p), s.ask('POST', '/m/order', p)]);
    assert.equal(s.sent().length, 1);
    const seen = await s.ask('GET', '/m/order?clientId=' + p.clientId);
    assert.equal(seen.json.done, true); assert.equal(seen.json.result.ok, true);
    assert.equal((await s.ask('GET', '/m/order?clientId=never-sent-1')).json.known, false);
});

test('BUY is refused on a moved price, a dead feed and a stopped day; SELL is not', async t => {
    const s = await setup(); t.after(s.close);
    s.ltp[11] = 105;
    const moved = await s.ask('POST', '/m/order', press());
    assert.equal(moved.status, 409); assert.equal(moved.json.moved, true);
    assert.equal((await s.ask('POST', '/m/order', press({ seenLtp: undefined }))).status, 409);
    s.rg.stopped = true; s.rg.reasons = ['3 losses in a row'];
    assert.equal((await s.ask('POST', '/m/order', press({ seenLtp: 105 }))).status, 423);
    assert.equal(s.sent().length, 0);
    assert.equal((await s.ask('POST', '/m/order', press({ action: 'sell100' }))).status, 200);
    const dead = await setup({ inst: t => (t == 13 ? { ...CE, instrument_token: 13 } : null), ltpOf: () => 100 }); t.after(dead.close);
    assert.match((await dead.ask('POST', '/m/order', press({ token: 13 }))).json.error, /No live price/);
});

test('preview sizes a buy like /api/quick does', async t => {
    const s = await setup(); t.after(s.close);
    const p = (await s.ask('GET', '/m/preview?token=11&action=buy50')).json;
    assert.equal(p.price, 99); assert.equal(p.quantity, 455);       // floor(50000 / 99 / 65) x 65
    assert.equal(p.risk.stop, 92);
    const half = (await s.ask('GET', '/m/preview?token=11&action=sell50')).json;
    assert.equal(half.quantity, 130);                               // 195 is 3 lots, half rounds to 2
    assert.equal((await s.ask('GET', '/m/preview?token=12&action=sell50')).status, 400);
});

test('alerts: one per event, linked to the strike, quiet ones marked', async t => {
    const s = await setup(); t.after(s.close);
    s.api.onBroadcast({ type: 'setup_alert', kind: 'bounce', verdict: 'TAKE', token: 11, tradingsymbol: CE.tradingsymbol, ltp: 100, what: 'x' });
    s.api.onPhoneAlert({ title: '🔔 BOUNCE', body: 'dup', key: `setup:${CE.tradingsymbol}:bounce`, outcome: 'sent' });
    s.api.onBroadcast({ type: 'setup_alert', kind: 'break', verdict: 'WARNED', token: 12, tradingsymbol: PE.tradingsymbol, ltp: 80 });
    s.api.onPhoneAlert({ title: `✅ Bought ${CE.tradingsymbol}`, body: '65 @ 100', key: 'k1', outcome: 'channel-off' });
    s.api.onPhoneAlert({ title: 'again', key: 'k2', outcome: 'deduped' });
    s.api.onBroadcast({ type: 'regime' });
    const all = (await s.ask('GET', '/m/state')).json.alerts;
    assert.deepEqual(all.map(a => [a.kind, a.token, a.notify]), [['setup', 11, true], ['setup', 12, false], ['phone', 11, true]]);
    assert.equal((await s.ask('GET', '/m/state?since=' + all[1].id)).json.alerts.length, 1);
});
