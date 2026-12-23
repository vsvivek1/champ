/*

mobileApi.js -- the phone app's door into chartApp.

Mounted at /m by chartApp.js. It adds no trading logic of its own:

  reads    what chartApp already keeps in memory (ticks, VWAP, gate, locks)
  orders   posted to chartApp's own /api/quick, /api/exit, /api/lockProfit
           over 127.0.0.1, so a phone order meets the same VWAP lock, loss
           break, 10-trade lock, guard and logging as a click on the page

Two things are stricter than the page, on purpose:
  - no `dipBypass`: the phone can never skip the rules
  - once ruleGuard has stopped the day, the phone sends no BUY at all

EVERY REQUEST IS SIGNED. The page's /api has no login and relies on the
network being yours. A phone moves between networks, so /m wants an
HMAC-SHA256 over the method, path, time, a one-use nonce and the body, made
with the pairing key in mobileKey.json (gitignored, created on first start).
The key itself never travels. Replies are signed too, so nothing on the
network can feed the phone a fake price.

`node mobilePair.js` prints the pairing code; `node mobilePair.js --new`
makes a new key and cuts off every phone paired before.

*/

const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const express = require('express');

const KEY_FILE = path.join(__dirname, 'mobileKey.json');
const SKEW_MS = 60 * 1000;          // reads: how far the phone's clock may be off
const ORDER_SKEW_MS = 10 * 1000;    // orders: a click older than this is not sent
const MAX_ALERTS = 200;
const REPEAT_MS = 60 * 1000;        // same alert key at most once a minute
const MAX_DRIFT_PCT = 3;            // a BUY is asked again if the price moved more than this

const B32 = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';   // no I, O, 0, 1: it may be typed by hand

function newKey() {
    let k = '';
    for (const b of crypto.randomBytes(20)) k += B32[b % 32];
    return k;                       // 20 characters x 5 bits = 100 bits
}
function writeKey(file) {
    const key = newKey();
    fs.writeFileSync(file, JSON.stringify({ key, created: new Date().toISOString() }, null, 2), { mode: 0o600 });
    fs.chmodSync(file, 0o600);
    return key;
}
function readKey(file = KEY_FILE) {
    try {
        const k = JSON.parse(fs.readFileSync(file, 'utf8')).key;
        return typeof k == 'string' && k.length >= 16 ? k : null;
    } catch (e) { return null; }
}
function ensureKey(file = KEY_FILE) { return readKey(file) || writeKey(file); }

const sha = buf => crypto.createHash('sha256').update(buf || '').digest('hex');
const mac = (key, text) => crypto.createHmac('sha256', key).update(text).digest('hex');
function signRequest(key, { method, url, ts, nonce, body }) {
    return mac(key, [method, url, ts, nonce, sha(body)].join('\n'));
}
function signReply(key, nonce, body) { return mac(key, nonce + '\n' + sha(body)); }
function same(a, b) {
    const x = Buffer.from(String(a)), y = Buffer.from(String(b));
    return x.length == y.length && crypto.timingSafeEqual(x, y);
}

const ACTIONS = {
    buy1: { side: 'buy', lots: 1, label: 'BUY 1 LOT' },
    buy50: { side: 'buy', pct: 50, label: 'BUY 50%' },
    buy100: { side: 'buy', pct: 100, label: 'BUY 100%' },
    sell50: { side: 'sell', pct: 50, label: 'SELL HALF' },
    sell100: { side: 'sell', pct: 100, label: 'SELL ALL' },
    exitall: { side: 'exit', label: 'EXIT EVERYTHING' },
};

const SYMBOL_RE = /\b(?:NIFTY|BANKNIFTY|SENSEX|FINNIFTY|MIDCPNIFTY|BANKEX)[0-9A-Z]{4,}(?:CE|PE)\b/;

// alertPhone keys whose event also arrives through broadcast(), with more in it
const TWICE = /^(setup:|smc:|lockask:|coilfire-|naked:)/;

/*
deps -- read access to chartApp, nothing here can place an order:
  port, isMock, keyFile
  chartedTokens(), inst(token), tokenOf(symbol), spotName(token)
  ltpOf(token), vwapOf(token), dayOpenOf(token, symbol), moveOf(token, minutes)
  checks({premium, tradingsymbol}), todayStats(), tradeCount(), lockInfo()
  ruleGuard(), guardOn(), autoRun(), unprotected(), marketOpen(), tickerUp()
  todaysTrades(), quickBuyPct()
  call(method, path, body)   optional, for tests
*/
function createMobileApi(deps) {
    const keyFile = deps.keyFile || KEY_FILE;
    ensureKey(keyFile);

    // ------------------------------------------------------------- alerts

    const alerts = [];
    const lastByKey = new Map();
    let alertSeq = Date.now();      // still increasing after a restart

    /*
    level   good | warn | bad | info -- the colour on the phone
    notify  false = goes in the list, does not buzz
    */
    function push({ key, kind, level = 'info', title, body = '', token = null, tradingsymbol = null, notify = true, lock = null, ltp = null, both = false }) {
        const now = Date.now();
        const k = key || `${title}|${body}`;
        if (now - (lastByKey.get(k) || 0) < REPEAT_MS) return null;
        lastByKey.set(k, now);
        if (lastByKey.size > 500) for (const [x, at] of lastByKey) if (now - at > REPEAT_MS) lastByKey.delete(x);

        if (!tradingsymbol) tradingsymbol = (`${title} ${body}`.match(SYMBOL_RE) || [null])[0];
        if (!token && tradingsymbol) token = deps.tokenOf(tradingsymbol) || null;
        const option = token ? deps.inst(Number(token)) : null;
        const a = {
            id: ++alertSeq, at: now, kind, level, notify,
            title: String(title).slice(0, 160), body: String(body == null ? '' : body).slice(0, 600),
            token: option ? Number(token) : null,
            tradingsymbol: option ? option.tradingsymbol : tradingsymbol,
            ltp: ltp > 0 ? ltp : (option ? deps.ltpOf(Number(token)) || null : null),
            lock,
            both: both && !option,      // about the index: the phone offers the charted CE and PE
        };
        alerts.push(a);
        if (alerts.length > MAX_ALERTS) alerts.splice(0, alerts.length - MAX_ALERTS);
        return a;
    }

    // everything chartApp says to its own page
    function onBroadcast(m) {
        const at = { token: m.token, tradingsymbol: m.tradingsymbol, ltp: m.ltp };
        switch (m.type) {
        case 'setup_alert': {
            const take = m.verdict == 'TAKE';
            return push({ ...at, key: `setup:${m.tradingsymbol}:${m.kind}`, kind: 'setup', level: take ? 'good' : 'info', notify: take,
                title: `${String(m.kind || 'setup').toUpperCase()} ${m.tradingsymbol} — ${m.verdict}`,
                body: `@ ${m.ltp} — ${m.what || ''}` + (m.rr != null ? `\nStop ${m.stop}, target ${m.target}, ${m.rr}R` : '')
                    + (m.blockers && m.blockers.length ? `\n⚠ ${m.blockers.join(' | ')}` : '') });
        }
        case 'oi_signal':
            return push({ ...at, key: `oi:${m.tradingsymbol}`, kind: 'oi', level: 'good',
                title: `${m.clear ? 'CLEAR ' : ''}SHORT COVERING ${m.tradingsymbol}`,
                body: `OI ${m.dOi}% while price +${m.dPx}% to ${m.ltp} in ${m.lookMin}m`
                    + (m.rr != null ? `\nStop ${m.stop}, target ${m.target}, ${m.rr}R` : '')
                    + (m.bought ? `\nBOUGHT ${m.quantity}` : m.skipped ? `\nNot bought: ${m.skipped}` : '') });
        case 'smc_alert':
            return push({ ...at, key: `smc:${m.token}|${m.id}`, kind: 'smc', level: 'info', both: true, title: `🎯 ${m.tradingsymbol}`, body: m.text });
        case 'coil':
            if (m.event != 'released') return null;     // "armed" arrives as a phone alert
            return push({ ...at, key: `coil:${m.tradingsymbol}`, kind: 'coil', level: 'good',
                title: `🚀 COIL RELEASED ${String(m.side || '').toUpperCase()} ${m.tradingsymbol || ''}`,
                body: `@ ${m.ltp}, stop ${m.stop} — ${m.verdict}` + (m.blockers && m.blockers.length ? `\n⚠ ${m.blockers.join(' | ')}` : '') });
        case 'alert':
            if (!m.alert) return null;
            return push({ key: `box:${m.alert.id}`, kind: 'warning', level: 'warn', token: m.alert.token, tradingsymbol: m.alert.symbol,
                title: `${m.alert.head}${m.alert.symbol ? ' — ' + m.alert.symbol : ''}`, body: m.alert.why });
        case 'unprotected': {
            const l = m.list || [];
            if (!l.length) return null;
            return push({ key: `bare:${l.map(x => x.tradingsymbol).join()}`, kind: 'unprotected', level: 'bad',
                token: l[0].token, tradingsymbol: l[0].tradingsymbol,
                title: `🔴 NO STOP on ${l.map(x => x.tradingsymbol).join(', ')}`, body: l[0].why || 'no resting SELL' });
        }
        case 'lock_ask':
            return push({ ...at, key: `lock:${m.token}:${m.rung}`, kind: 'lock_ask', level: 'good',
                lock: { token: Number(m.token), stop: m.stop, lockPct: m.lockPct },
                title: `🔒 Lock +${m.lockPct}% on ${m.tradingsymbol}?`, body: `Price ${m.ltp}. Move the stop to ${m.stop}?` });
        case 'guard_exit':
            return push({ ...at, key: `gexit:${m.tradingsymbol}`, kind: 'exit', level: 'bad',
                title: `🚨 GUARD SOLD ${m.tradingsymbol}`, body: `LTP ${m.ltp} broke ${m.level}. Sell sent at ${m.price}.` });
        case 'time_stop': case 'book_target':
            return push({ ...at, key: `${m.type}:${m.tradingsymbol}`, kind: 'exit', level: 'warn',
                title: `${m.type == 'time_stop' ? '⏱ Time stop' : '💰 Target'} ${m.tradingsymbol}`, body: m.why || `at ${m.ltp}` });
        case 'partial_exit':
            return push({ ...at, key: `part:${m.tradingsymbol}:${m.qty}:${m.price}`, kind: 'exit', level: 'good',
                title: `✂️ Part sold ${m.tradingsymbol}`, body: `${m.qty} @ ${m.price}` });
        case 'trail': case 'green_trail':
            return push({ ...at, key: `trail:${m.tradingsymbol}:${m.level || m.stop}`, kind: 'trail', level: 'info', notify: false,
                title: `🪜 Stop up: ${m.tradingsymbol}`, body: `Stop is now ${m.level || m.stop}` });
        }
        return null;
    }

    // everything sent through alertPhone, the page's own alerts included
    function onPhoneAlert({ title, body, key, outcome }) {
        if (outcome == 'deduped' || TWICE.test(key || '')) return null;
        const level = /🔴|🛑|🚫|❌|⛔|🚨/u.test(title) ? 'bad' : /⚠/u.test(title) ? 'warn' : /✅|💰|🟢|🚀|🔔/u.test(title) ? 'good' : 'info';
        return push({ key: `phone:${key}`, kind: 'phone', level, title, body, both: /^coil-/.test(key || '') });
    }

    // the warning lines chartApp prints, last 30, newest first
    const log = [];
    function onWarnRow(r) {
        if (r.source != 'console' || !['warn', 'reject', 'lock', 'alert'].includes(r.level)) return;
        log.unshift({ at: String(r.at).slice(11), level: r.level, text: String(r.text).slice(0, 400) });
        if (log.length > 30) log.length = 30;
    }

    // -------------------------------------------------------------- ticks

    const tickAt = new Map();
    let lastTickAt = 0;
    function onTick(token) { lastTickAt = Date.now(); tickAt.set(Number(token), lastTickAt); }

    // ----------------------------------------------- chartApp's own /api

    function loopback(method, url, body) {
        return new Promise((resolve, reject) => {
            const data = body == null ? null : JSON.stringify(body);
            const req = http.request({
                host: '127.0.0.1', port: deps.port, method, path: url, timeout: 30000,
                headers: data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {},
            }, res => {
                let out = '';
                res.setEncoding('utf8');
                res.on('data', d => { out += d; });
                res.on('end', () => {
                    let json = null;
                    try { json = JSON.parse(out); } catch (e) { json = { error: out.slice(0, 300) }; }
                    resolve({ status: res.statusCode, json });
                });
            });
            req.on('timeout', () => req.destroy(new Error('chartApp did not answer in 30s — check Kite before trying again')));
            req.on('error', reject);
            if (data) req.write(data);
            req.end();
        });
    }
    const call = deps.call || loopback;

    /*
    /api/position costs two Kite calls, so the phone's fast polling is served
    from a short cache; the prices in it are re-marked from the live ticks.
    */
    const cached = {};
    async function cachedCall(url, ms) {
        const c = cached[url] || (cached[url] = { at: 0, value: null, error: null, busy: null });
        if (Date.now() - c.at > ms && !c.busy) {
            c.busy = call('GET', url).then(r => {
                if (r.status == 200) { c.value = r.json; c.error = null; }
                else c.error = (r.json && r.json.error) || `HTTP ${r.status}`;
            }).catch(e => { c.error = String(e.message || e); })
                .finally(() => { c.at = Date.now(); c.busy = null; });
        }
        if (c.busy && c.value == null) await c.busy;
        return c;
    }

    function live(token, fallback) { return deps.ltpOf(Number(token)) || fallback || null; }

    async function positions(slow) {
        const c = await cachedCall('/api/position', slow ? 12000 : 4000);
        const list = ((c.value && c.value.positions) || []).map(p => {
            const ltp = live(p.token, p.ltp);
            return {
                token: p.token, tradingsymbol: p.tradingsymbol, quantity: p.quantity,
                entry: p.entry, ltp, pnl: Math.round((ltp - p.entry) * p.quantity),
                pct: p.entry > 0 ? +((ltp / p.entry - 1) * 100).toFixed(2) : null,
                breakEven: p.breakEven,
                resting: (p.resting || []).map(o => ({ type: o.order_type, price: o.trigger_price || o.price, quantity: o.quantity })),
            };
        });
        return { list, dayPnl: c.value ? Math.round(c.value.totalPnl) : null, error: c.error };
    }

    // -------------------------------------------------------------- state

    // the gate is not free and the phone asks every second: 3s per strike
    const gateCache = new Map();
    function warningsFor(token, symbol, ltp) {
        const hit = gateCache.get(token);
        if (hit && Date.now() - hit.at < 3000) return hit.rows;
        let rows = [];
        try {
            const g = deps.checks({ premium: ltp || undefined, tradingsymbol: symbol });
            rows = (g.blockers || []).map(b => ({ code: b.code, label: b.label, detail: String(b.detail || '') }));
        } catch (e) { rows = [{ code: 'error', label: 'Rules could not be read', detail: String(e.message || e) }]; }
        gateCache.set(token, { at: Date.now(), rows });
        return rows;
    }

    function option(token) {
        const i = deps.inst(token);
        const ltp = live(token), vwap = deps.vwapOf(token) || null, open = deps.dayOpenOf(token, i.tradingsymbol);
        const mv = deps.moveOf ? deps.moveOf(token, 5) : null;
        return {
            token, tradingsymbol: i.tradingsymbol, strike: Number(i.strike), type: i.instrument_type,
            lot: Number(i.lot_size) || 1, ltp,
            vwap: vwap ? +vwap.toFixed(2) : null,
            vwapPct: vwap && ltp ? +((ltp / vwap - 1) * 100).toFixed(2) : null,
            openPct: open && ltp ? +((ltp / open - 1) * 100).toFixed(2) : null,
            move5: Number.isFinite(mv) ? +mv.toFixed(2) : null,
            tickAge: tickAt.has(token) ? Date.now() - tickAt.get(token) : null,
            warnings: warningsFor(token, i.tradingsymbol, ltp),
        };
    }

    // these two read tradeLog.json from disk
    let dayCache = null;
    function dayNow() {
        if (!dayCache || Date.now() - dayCache.at > 3000) {
            dayCache = { at: Date.now(), stats: deps.todayStats(), count: deps.tradeCount(), trades: deps.todaysTrades() };
        }
        return dayCache;
    }

    function stopped() {
        const rg = deps.ruleGuard() || {};
        return rg.enabled && rg.stopped ? `Stopped for the day: ${(rg.reasons || []).join('; ') || 'rule guard'}` : null;
    }

    async function state({ since = 0, slow = false } = {}) {
        const charted = deps.chartedTokens().map(Number);
        const spotTok = charted.find(t => !deps.inst(t));
        const pos = await positions(slow);
        const { stats: day, count, trades } = dayNow(), lock = deps.lockInfo(), rg = deps.ruleGuard() || {};
        const useKite = rg.readAt && rg.trades != null;     // the whole order book, Kite-app trades included
        return {
            now: Date.now(),
            mock: !!deps.isMock,
            marketOpen: deps.marketOpen(),
            feedUp: deps.tickerUp(),
            tickAge: lastTickAt ? Date.now() - lastTickAt : null,
            spot: spotTok ? { token: spotTok, name: deps.spotName(spotTok), ltp: live(spotTok) } : null,
            options: charted.filter(t => deps.inst(t)).map(option),
            positions: pos.list, positionsError: pos.error,
            day: {
                pnl: pos.dayPnl != null ? pos.dayPnl : Math.round(day.pnl),
                trades: useKite ? rg.trades : day.trades, cap: count.cap,
                losses: useKite ? rg.losses : day.losses,
                lossStreak: useKite ? rg.lossStreak : day.lossStreak,
                source: useKite ? 'Kite order book' : 'champ trade log',
            },
            trades: trades.slice(-20).reverse().map(t => ({
                tradingsymbol: t.tradingsymbol, time: t.time, quantity: t.qty || t.quantity,
                buy: t.buy, sell: t.sell, pnl: Math.round(t.net != null ? t.net : (t.pnl || 0)), reason: t.reasonLabel || t.reason,
            })),
            lock: {
                locked: !!lock.locked, secondsLeft: lock.secondsLeft || 0, why: lock.why || null,
                breakOn: !!lock.breakOn, breakSecondsLeft: lock.breakSecondsLeft || 0, capLocked: !!lock.capLocked,
            },
            stopped: stopped(), killed: !!rg.killed, killError: rg.killError || null,
            guardOn: deps.guardOn(), autoRun: deps.autoRun().text,
            unprotected: deps.unprotected().map(u => ({ tradingsymbol: u.tradingsymbol, why: u.why })),
            alerts: alerts.filter(a => a.id > since),
            log: slow ? [] : log,
        };
    }

    // ------------------------------------------------------------- orders

    /* What a press would do, before it is pressed. An estimate: the order is sized again when it goes. */
    async function preview(token, action) {
        const act = ACTIONS[action];
        if (!act || act.side == 'exit') return { status: 400, json: { error: 'unknown action' } };
        const i = deps.inst(token);
        if (!i) return { status: 400, json: { error: 'unknown instrument' } };
        const ltp = live(token), lot = Number(i.lot_size) || 1;
        const out = { action, label: act.label, token, tradingsymbol: i.tradingsymbol, ltp, lot };
        if (act.side == 'sell') {
            const p = (await positions()).list.find(x => x.token == token);
            if (!p || !(p.quantity > 0)) return { status: 400, json: { error: `Nothing held in ${i.tradingsymbol}` } };
            let q = p.quantity;
            if (act.pct == 50) q = Math.min(p.quantity, Math.max(lot, Math.round(p.quantity / 2 / lot) * lot));
            return { status: 200, json: { ...out, quantity: q, held: p.quantity, entry: p.entry, pnl: Math.round((ltp - p.entry) * q) } };
        }
        out.blocked = stopped();
        out.warnings = warningsFor(token, i.tradingsymbol, ltp);
        out.vwap = deps.vwapOf(token) || null;
        if (!(ltp > 0)) return { status: 200, json: out };
        const price = +(Math.round(ltp * (act.lots ? 102 : deps.quickBuyPct()) / 100 / 0.05) * 0.05).toFixed(2);
        const m = await call('GET', '/api/margin');
        const cash = m.status == 200 ? m.json.cash : null;
        const quantity = act.lots ? act.lots * lot : (cash != null ? Math.floor(cash * act.pct / 100 / price / lot) * lot : null);
        Object.assign(out, { price, cash, quantity });
        if (quantity > 0) {
            const r = await call('GET', `/api/risk?price=${price}&quantity=${quantity}&token=${token}`);
            if (r.status == 200) out.risk = { stop: r.json.stop, risk: r.json.risk, premium: r.json.premium };
        }
        return { status: 200, json: out };
    }

    /*
    ONE PRESS, ONE ORDER. The phone gives every press its own id. The same id
    twice gets the first answer back and never a second order, and after a
    dropped connection the phone asks GET /m/order what became of its id.
    */
    const orders = new Map();       // clientId -> { at, promise, done }

    async function send({ token, action, seenLtp }) {
        const act = ACTIONS[action];
        if (act.side == 'exit') return call('POST', '/api/exit', {});
        const i = deps.inst(token);
        if (!i) return { status: 400, json: { error: 'unknown instrument' } };
        if (act.side == 'buy') {
            const why = stopped();
            if (why) return { status: 423, json: { error: `⛔ ${why}. The phone sends no buy.` } };
            const ltp = live(token);
            if (!(ltp > 0) || !(Date.now() - (tickAt.get(token) || 0) < 30000)) {
                return { status: 409, json: { error: `No live price for ${i.tradingsymbol} in the last 30 seconds. Nothing was sent.` } };
            }
            if (!(seenLtp > 0) || Math.abs(ltp / seenLtp - 1) * 100 > MAX_DRIFT_PCT) {
                return { status: 409, json: { error: `Price moved from ${seenLtp} to ${ltp}. Nothing was sent. Look again and press BUY if you still want it.`, moved: true, ltp } };
            }
        }
        return call('POST', '/api/quick', {
            tradingsymbol: i.tradingsymbol, exchange: i.exchange, token, side: act.side,
            ...(act.lots ? { lots: act.lots } : { pct: act.pct }),
        });
    }

    function order(b) {
        const id = String(b.clientId || '');
        if (!/^[A-Za-z0-9-]{8,64}$/.test(id)) return Promise.resolve({ status: 400, json: { error: 'clientId required' } });
        if (!Object.prototype.hasOwnProperty.call(ACTIONS, b.action)) return Promise.resolve({ status: 400, json: { error: 'unknown action' } });
        const had = orders.get(id);
        if (had) return had.promise;
        const req = { token: Number(b.token), action: b.action, seenLtp: Number(b.seenLtp) };
        const sym = (deps.inst(req.token) || {}).tradingsymbol || 'all positions';
        const rec = { at: Date.now(), done: false, promise: null };
        rec.promise = send(req)
            .catch(e => ({ status: 502, json: { error: String(e.message || e) } }))
            .then(r => {
                rec.done = true;
                delete cached['/api/position'];
                const ok = r.status == 200;
                console.log(`📲 PHONE ${ACTIONS[req.action].label} ${sym}: ${ok ? 'sent' : `not sent (${r.status}) — ${r.json && r.json.error}`}`);
                return { status: r.status, json: { ok, ...r.json } };
            });
        orders.set(id, rec);
        for (const [k, v] of orders) if (Date.now() - v.at > 3600000) orders.delete(k);
        return rec.promise;
    }

    // ------------------------------------------------------------- router

    const router = express.Router();
    const nonces = new Map();
    let keyNow = readKey(keyFile), keyAt = Date.now();
    function currentKey() {         // --new takes effect without a restart
        if (Date.now() - keyAt > 2000) { keyNow = readKey(keyFile); keyAt = Date.now(); }
        return keyNow;
    }

    router.use(express.raw({ type: () => true, limit: '16kb' }));
    router.use((req, res, next) => {
        const key = currentKey();
        const ts = Number(req.get('x-champ-ts')), nonce = String(req.get('x-champ-nonce') || ''), sig = String(req.get('x-champ-sig') || '');
        const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
        if (!key || !/^[A-Za-z0-9-]{16,64}$/.test(nonce)
            || !same(sig, signRequest(key, { method: req.method, url: req.originalUrl, ts: req.get('x-champ-ts'), nonce, body }))) {
            return res.status(401).json({ error: 'This phone is not paired. Run `node mobilePair.js` on the laptop.', code: 'pair' });
        }
        // signed from here on, so the phone can trust the clock and the prices
        res.json = obj => {
            const out = JSON.stringify(obj);
            res.set('Content-Type', 'application/json; charset=utf-8');
            res.set('X-Champ-Sig', signReply(key, nonce, out));
            return res.send(out);
        };
        const now = Date.now();
        const skew = req.method == 'POST' && req.path == '/order' ? ORDER_SKEW_MS : SKEW_MS;
        if (!(Math.abs(now - ts) <= skew)) return res.status(401).json({ error: 'The request was too old. Nothing was sent.', code: 'clock', now });
        if (nonces.has(nonce)) return res.status(401).json({ error: 'repeated request', code: 'replay' });
        nonces.set(nonce, now);
        for (const [n, at] of nonces) { if (now - at > 2 * SKEW_MS + 5000) nonces.delete(n); else break; }
        try { req.json = body.length ? JSON.parse(body.toString('utf8')) : {}; }
        catch (e) { return res.status(400).json({ error: 'bad JSON' }); }
        next();
    });

    const wrap = fn => (req, res) => Promise.resolve(fn(req)).then(r => res.status(r.status).json(r.json))
        .catch(e => { console.log('❌ /m' + req.path, e.message || e); res.status(500).json({ error: String(e.message || e) }); });

    router.get('/state', wrap(async req => ({ status: 200, json: await state({ since: Number(req.query.since) || 0, slow: req.query.slow == '1' }) })));
    router.get('/preview', wrap(req => preview(Number(req.query.token), String(req.query.action))));
    router.post('/order', wrap(req => order(req.json)));
    router.get('/order', wrap(async req => {
        const rec = orders.get(String(req.query.clientId));
        if (!rec) return { status: 200, json: { known: false } };
        if (!rec.done) return { status: 200, json: { known: true, done: false } };
        const r = await rec.promise;
        return { status: 200, json: { known: true, done: true, status: r.status, result: r.json } };
    }));
    router.post('/lock', wrap(req => call('POST', '/api/lockProfit', { token: Number(req.json.token), action: String(req.json.action) })));
    // choosing strikes moves the page's charts too, so the phone may only do it when nothing is charted
    router.post('/watch', wrap(async req => {
        if (deps.chartedTokens().length) return { status: 409, json: { error: 'chartApp is already watching a script' } };
        const r = await call('GET', `/api/setup?index=${encodeURIComponent(String(req.json.index || 'NIFTY'))}&offset=auto`);
        return { status: r.status, json: r.status == 200 ? { ok: true } : r.json };
    }));
    router.use((req, res) => res.status(404).json({ error: 'not found' }));

    return { router, onBroadcast, onPhoneAlert, onWarnRow, onTick, state, order, preview, alerts };
}

module.exports = { createMobileApi, ensureKey, writeKey, readKey, signRequest, signReply, KEY_FILE };
