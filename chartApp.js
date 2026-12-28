
/*

chartApp.js -- unified live chart dashboard with mock & headless modes.

MODES:
- chartApp.js                         UI dashboard with live Zerodha feeds
- chartApp.js --headless              headless autopilot (picks strikes, trades)
- chartApp.js --mock [options]        paper trading (mock fills, real prices)
- chartApp.js --live --i-mean-it      real trading (both flags required)

UI mode:
- Pick the index (NIFTY SENSEX BANKNIFTY FINNIFTY MIDCPNIFTY BANKEX): spot chart
  with yesterday's high/low, INSIDE/OUTSIDE badge
- CE and PE n strikes away from spot (nearest expiry) charted alongside
- Position panel: qty, entry, P&L, single resting SELL order, place/modify targets
- Built-in GUARD: on BUY fill places resting SELL, freezes 3-candle breach level,
  exits on breach. After stop: 5 min lock. After target: no lock.

Headless/Mock:
- Set up strikes and lots in autoTrade.json
- Rules (stop, risk, clock, streak, premium band) shared from guardSettings.json
- Mock writes to mock-prefixed files (mock-tradeLog.json, mock-guardState.json etc)
- Real settings (guardSettings.json, noTrade.json) stay shared
- HTTP /api endpoints for monitoring, --port for running alongside live app

OPTIONS:
  --headless                autopilot mode (requires autoTrade.json)
  --mock                    paper trading (default for headless)
  --live                    real orders (needs --i-mean-it too)
  --i-mean-it               confirmation flag for --live
  --watch                   dry-run: log what would trade, don't execute
  --arm                     autopilot on (default after --watch)
  --cash N                  paper trading balance (default 200000)
  --port N                  HTTP port (default 3456 live, 3457 mock)
  --index KEY               which index to trade (see INDICES; default NIFTY)
  --offset N                strike offset (default from autoTrade.json)
  --lots N                  max lots per trade
  --max N                   max trades per day
  --alerts                  enable phone alerts in mock mode
  --help                    show this

*/

/* ===== COMMAND-LINE MODE DETECTION ===== */
const args = process.argv.slice(2);
const has = f => args.includes(f);
const val = (f, d) => { const i = args.indexOf(f); return i >= 0 && args[i + 1] ? args[i + 1] : d; };

if (has('--help') || has('-h')) {
    console.log(require('fs').readFileSync(__filename, 'utf8').split('*/')[0].replace(/^\/\*/, ''));
    process.exit(0);
}

const live = has('--live');
const headless = has('--headless') || has('--watch') || has('--arm') || has('--mock');

// Two flags to go live, checked here before any connections
if (live && !has('--i-mean-it')) {
    console.error('\n❌ --live places REAL orders with no human in the loop.');
    console.error('   If that is what you want, say so twice:\n');
    console.error('       node chartApp.js --live --i-mean-it\n');
    console.error('   Before you do: run in mock mode first and read mock-tradeLog.json.\n');
    process.exit(1);
}

// Set env vars from CLI args
process.env.CHART_HEADLESS = headless ? '1' : '0';
process.env.CHART_MOCK = live ? '0' : '1';
process.env.CHART_PORT = val('--port', live ? '3456' : '3457');
if (val('--cash', null)) process.env.CHART_MOCK_CASH = val('--cash');
if (has('--alerts')) process.env.CHART_MOCK_ALERTS = '1';

// Write autoTrade.json config if headless mode with overrides
let headlessCfg = null;
if (headless) {
    const ap = require('./autoPilot.js');
    const cfg = ap.readCfg();
    let touched = false;
    if (has('--watch')) { cfg.enabled = false; touched = true; }
    if (has('--arm')) { cfg.enabled = true; touched = true; }
    if (val('--index', null)) { cfg.index = val('--index').toUpperCase(); touched = true; }
    if (val('--offset', null)) { const o = val('--offset'); cfg.offset = o == 'auto' ? 'auto' : (parseInt(o, 10) || 0); touched = true; }
    if (val('--lots', null)) { cfg.maxLots = parseInt(val('--lots'), 10) || cfg.maxLots; touched = true; }
    if (val('--max', null)) { cfg.maxTradesPerDay = parseInt(val('--max'), 10) || cfg.maxTradesPerDay; touched = true; }
    if (touched) ap.writeCfg(cfg);
    headlessCfg = cfg;
}

console.log('');
if (headless && headlessCfg) {
    console.log(`🤖 chartApp HEADLESS — ${live ? '🔴 LIVE: ORDERS GO TO THE EXCHANGE' : '🧪 MOCK: paper orders only'}`);
    console.log(`   index ${headlessCfg.index} ${headlessCfg.offset == 'auto' ? '(auto strike)' : `offset ${headlessCfg.offset}`}`
        + `, autopilot ${headlessCfg.enabled ? 'ARMED' : 'DISARMED (watch only)'}`
        + `, port ${process.env.CHART_PORT}`);
} else if (!headless) {
    console.log('🚀 chartApp UI mode — open browser to http://localhost:' + process.env.CHART_PORT);
}
console.log('');

console.log("🚀 chartApp starting", new Date().toISOString());

process.on('unhandledRejection', r => console.error('🔥 UNHANDLED REJECTION', r));
process.on('uncaughtException', e => console.error('💥 UNCAUGHT EXCEPTION', e.stack || e));

// the Anthropic key for the lockout decision lives in .env, same as the rest
try { require('dotenv').config(); } catch (e) { /* no dotenv: claudeLock just stays off */ }

const fs = require('fs');
const path = require('path');
const express = require('express');
const WebSocket = require('ws');
// older ws versions export the server class as WebSocket.Server
const WebSocketServer = WebSocket.WebSocketServer || WebSocket.Server;
const dayjs = require('dayjs');

const { connectToDatabase } = require('./connectToDatabase.js');
const { getTodaysAccessToken } = require('./getTodaysAccessToken.js');
const { ensureTodaysAccessToken, loginStatus } = require('./ensureAccessToken.js');
const { createFeed, waitConnected } = require('./tickerSwap.js');
const AccessTokens = require('./models/AccessTokens');
const { getKiteConnectInstance, getTickerInstance } = require('./getKiteConnectInstance.js');
const tradeLegs = require('./tradeLegs.js');
const { placeOrderInFreezeChunks: placeChunksRaw } = require('./placeOrderInFreezeChunks.js');
const { getFreezeLimit } = require('./getFreezeLimit.js');
const { initAlerts, alertPhone, marketOpenIst, alertStatus, setAlertSink } = require('./chartAlerts.js');
// the behaviour rules from the FY26 tradebook, read from Kite and enforced -- see ruleGuard.js
const { createRuleGuard } = require('./ruleGuard.js');
const killSwitch = require('./killSwitch.js');
const { createSegmentCheck } = require('./segmentCheck.js');
let ruleGuard = null;
const warnLog = require('./warnLog.js');
const claudeLock = require('./claudeLock.js');
const { createMockBroker } = require('./mockBroker.js');
const { createAutoPilot } = require('./autoPilot.js');
const { dayHighBreak, hourHighBreak } = require('./breakoutHighs.js');
const { createCoilWatch } = require('./coilWatch.js');
const { createAutoWatch } = require('./autoWatch.js');
const { roundTrip } = require('./charges.js');
const familiar = require('./familiar.js');

/* ---------------------------------------------------------------------
HEADLESS / MOCK MODE

Three env flags, all off by default, so plain `node chartApp.js` is exactly
the dashboard it has always been. CLI args at the top set them.

  CHART_HEADLESS=1   nobody is going to press Load. The process picks the
                     strikes itself at startup, re-picks them while flat,
                     and runs the autopilot off the setup detector. The
                     HTTP server still comes up -- it is the read-out.
  CHART_MOCK=1       every order goes to mockBroker instead of the
                     exchange. Real prices, real candles, real levels,
                     real gate, paper fills.
  CHART_PORT=n       so a mock run can sit alongside the live dashboard.

MOCK MODE ISOLATES ITS PAPERWORK. The guard writes state and journals as
it trades (guardState, tradeLock, tradeLog, setupLog, triggers...). A paper
session writing those would corrupt the real account's level freeze, lock
out real entries after a paper stop-out, and poison the P&L history the
review and the no-trade gate are computed from. So in mock mode every
WRITTEN file gets a mock- prefix, while the SETTINGS files (guardSettings,
noTrade, setupAlerts, oiSignals) stay shared -- a paper run has to be
judged against the same rules as a real one, or it proves nothing.
--------------------------------------------------------------------- */
const HEADLESS = process.env.CHART_HEADLESS == '1';
const MOCK = process.env.CHART_MOCK == '1';
const MOCK_CASH = Number(process.env.CHART_MOCK_CASH) || 200000;
// phone alerts on paper fills are noise; CHART_MOCK_ALERTS=1 turns them back on
const ALERTS_ON = !MOCK || process.env.CHART_MOCK_ALERTS == '1';

function dataFile(name) {
    return path.join(__dirname, MOCK ? 'mock-' + name : name);
}

/* ---------------------------------------------------------------------
EVERY WARNING AND EVERY ALERT, WRITTEN DOWN

Warnings only ever existed as console lines, and PM2 rotates those away.
By the next morning there was no way to ask what the app had warned about
before a trade -- which gate spoke, which brake was overruled, which SELL
the exchange refused and why. If it is not written, it cannot be checked,
and what cannot be checked cannot be fixed.

Two taps, set up here before anything else can log:

  console.log   any line carrying ⚠️ ‼️ 🔴 🚫 ❌ 🚨 🔒 is appended to
                warnLog.jsonl as well as printed. A tap, not 80 edited
                call sites, so warnings added later are caught too.
  alertPhone    every phone alert with its title AND body, delivered or
                not. The dropped ones matter most: channel off, no device
                registered, or a repeat inside the dedup minute.

Read it back at GET /api/warnLog.
--------------------------------------------------------------------- */
warnLog.tapConsole(dataFile('warnLog.jsonl'));
setAlertSink(warnLog.logAlert);

const PORT = Number(process.env.CHART_PORT) || 3456;
const TICK = 0.05;

/*
The indices that can be loaded. NIFTY and SENSEX carry their spot token in the
table because those two are proven; the rest are left null on purpose and the
token is looked up from Kite's own instrument dump at boot (resolveSpotTokens).
A guessed index token is a silent wrong chart -- the dump cannot be wrong.
An index whose token does not resolve is dropped from the table, so the page
never offers something that would load a blank spot chart.

Only NIFTY and SENSEX have weekly expiries. The other four are monthly, which
needs no code: the nearest expiry is read off the instrument dump either way.
*/
const INDICES = {
    NIFTY: { spotKey: "NSE:NIFTY 50", spotToken: 256265, optName: "NIFTY", optExchange: "NFO", strikeStep: 50 },
    SENSEX: { spotKey: "BSE:SENSEX", spotToken: 265, optName: "SENSEX", optExchange: "BFO", strikeStep: 100 },
    BANKNIFTY: { spotKey: "NSE:NIFTY BANK", spotToken: null, optName: "BANKNIFTY", optExchange: "NFO", strikeStep: 100 },
    FINNIFTY: { spotKey: "NSE:NIFTY FIN SERVICE", spotToken: null, optName: "FINNIFTY", optExchange: "NFO", strikeStep: 50 },
    MIDCPNIFTY: { spotKey: "NSE:NIFTY MID SELECT", spotToken: null, optName: "MIDCPNIFTY", optExchange: "NFO", strikeStep: 25 },
    BANKEX: { spotKey: "BSE:BANKEX", spotToken: null, optName: "BANKEX", optExchange: "BFO", strikeStep: 100 },
};

function indexKeys() { return Object.keys(INDICES); }

/*
Fill in the spot tokens from the instrument dump and throw out any index this
account cannot actually trade. Two things have to be true to keep an index:
the spot instrument is in the dump (so the spot chart and yesterday's range
work), and the option chain for it is in the dump (so there is something to
buy). Called once at boot with the full dump.
*/
function resolveSpotTokens(all) {
    const chains = new Set();
    for (const i of optionInstruments) chains.add(i.exchange + '|' + i.name);

    const spots = new Map();
    for (const i of all) {
        // index spot rows sit in segment INDICES on NSE/BSE, not in NFO/BFO
        if (i.segment == 'INDICES') spots.set(i.exchange + ':' + i.tradingsymbol, Number(i.instrument_token));
    }

    const kept = [], dropped = [];
    for (const [key, idx] of Object.entries(INDICES)) {
        const tok = idx.spotToken || spots.get(idx.spotKey);
        const hasChain = chains.has(idx.optExchange + '|' + idx.optName);
        if (!tok || !hasChain) {
            dropped.push(`${key} (${!tok ? 'no spot ' + idx.spotKey : 'no ' + idx.optName + ' chain'})`);
            delete INDICES[key];
            continue;
        }
        idx.spotToken = Number(tok);
        INDEX_SPOT_TOKENS.add(Number(tok));
        kept.push(`${key}:${tok}`);
    }
    console.log(`📊 indices: ${kept.join(' ')}`);
    if (dropped.length) console.log(`   not offered: ${dropped.join(', ')}`);
}

const RESTING_ORDER_STATUSES = ["TRIGGER PENDING", "OPEN"];

function roundToTick(v) { return +(Math.round(v / TICK) * TICK).toFixed(2); }

/*
Kite's HTTP client aborts a call now and then (ECONNABORTED / NetworkException)
and rate-limits a burst -- and a page reload fires one: setup + three candle
calls + margin + positions. One such miss used to 500 /api/position, which
blanked the dashboard's positions table, so give a transient failure two more
goes before handing the error up.
*/
async function kiteRetry(fn, tries = 3, waitMs = 350) {
    let last;
    for (let i = 0; i < tries; i++) {
        try { return await fn(); } catch (e) { last = e; }
        await new Promise(r => setTimeout(r, waitMs * (i + 1)));
    }
    throw last;
}

let kite, ticker;
/*
The real KiteConnect, kept apart from `kite` because MOCK mode replaces
`kite` with the paper broker. A re-login has to re-point the live
connection, and mockBroker has no setAccessToken of its own.
*/
let liveKite = null;
let liveToken = null;                           // the token kite and the feed are on now
const feed = createFeed(getTickerInstance);     // can move the ticker to a new token
let mock = null;        // the paper broker in MOCK mode, else null
let autoPilot = null;   // the entry decision when nobody is clicking
let coilWatch = null;   // the pre-move sign watcher, see coilWatch.js
let autoWatch = null;   // strikes picked when no page is open, see autoWatch.js
const autoWatchTokens = () => autoWatch ? autoWatch.tokens() : [];
// the strikes to scan: what the page loaded, plus the no-page pick
const scanned = tok => chartedTokens.some(t => Number(t) == Number(tok)) || (!!autoWatch && autoWatch.has(tok));
let optionInstruments = [];          // NFO + BFO option master
const lotSizeByToken = new Map();
const instByToken = new Map();       // token -> the option's master row (symbol, exchange)
const tokenBySymbol = new Map();     // tradingsymbol -> token (reverse of the above)

// tokens the dashboard currently charts (spot + CE + PE)
let chartedTokens = [];

/*
Tokens of instruments we actually HOLD. Subscribed on top of the charted ones
and never unsubscribed while the position is open, so the live P&L on an open
entry keeps ticking even when that strike is not one of the two on screen.
Harvested from /api/position (no extra Kite call).
*/
const heldTokens = new Set();
function subscribeHeld() {
    const toks = [...heldTokens].filter(t => !chartedTokens.includes(t));
    if (toks.length == 0) return;
    try {
        ticker.subscribe(toks);
        ticker.setMode(ticker.modeFull, toks);
    } catch (e) {
        console.log("⚠️ held subscribe failed", e.message || e);
    }
}

// browser clients
const wsClients = new Set();

function subscribeCharted() {
    if (chartedTokens.length == 0) return;
    try {
        ticker.subscribe(chartedTokens);
        ticker.setMode(ticker.modeFull, chartedTokens); // full: ltp + day volume + OI
    } catch (e) {
        console.log("⚠️ subscribe failed", e.message || e);
    }
}

function setChartedTokens(tokens) {
    // never unsubscribe a token a pending trigger still watches
    const needed = new Set(spotTriggers.flatMap(t => [Number(t.spotToken), Number(t.token)]));
    for (const t of heldTokens) needed.add(Number(t));   // an open position keeps its ticks
    for (const t of guardTokens) needed.add(Number(t));  // the guard watches its own tokens
    for (const t of atmWatchTokens) needed.add(Number(t)); // the OI detector's ATM +- N band
    for (const t of autoWatchTokens()) needed.add(Number(t));
    const old = chartedTokens.filter(t => !tokens.includes(t) && !needed.has(Number(t)));
    chartedTokens = tokens;
    try { if (old.length) ticker.unsubscribe(old); } catch (e) { /* ignore */ }
    subscribeCharted();
}

function broadcast(obj) {
    const p = JSON.stringify(obj);
    for (const c of wsClients) if (c.readyState == 1) c.send(p);
    phoneAlertFor(obj);
}

// Trigger outcomes go to the phone too, not just to open browser tabs.
function phoneAlertFor(obj) {
    if (obj.type == 'trigger_fired') {
        alertPhone(`⚡ Trigger #${obj.id} fired`,
            `${String(obj.action).toUpperCase()} ${obj.tradingsymbol} at level ${obj.level}`
            + (obj.warn ? ` — ⚠ over a warning: ${obj.warn}` : ''));
    } else if (obj.type == 'trigger_failed') {
        alertPhone(`❌ Trigger #${obj.id} failed`, obj.error || 'order failed');
    }
}

/*
Fills and rejections from Kite's order_update stream. Kite sends several
updates per order (OPEN, UPDATE, COMPLETE...), so only the final states
alert, once per order_id + status.
*/
const alertedOrders = new Set();
function phoneAlertForOrder(u) {
    if (!['COMPLETE', 'REJECTED'].includes(u.status)) return;
    const k = `${u.order_id}:${u.status}`;
    if (alertedOrders.has(k)) return;
    alertedOrders.add(k);
    const qty = u.filled_quantity || u.quantity;
    const px = u.average_price || u.price;
    if (u.status == 'REJECTED') {
        alertPhone(`🚫 ${u.transaction_type} rejected: ${u.tradingsymbol}`,
            u.status_message || 'rejected by Kite', { key: k });
    } else if (u.transaction_type == 'BUY') {
        alertPhone(`✅ Bought ${u.tradingsymbol}`, `${qty} @ ${px}`, { key: k });
    } else {
        alertPhone(`💰 Sold ${u.tradingsymbol}`, `${qty} @ ${px}${u.tag ? ` (${u.tag})` : ''}`, { key: k });
    }
}

/*
Unprotected position watch: during market hours, every 30s, any long F&O
position with no resting SELL (target or SL) for two checks in a row
alerts once; it re-arms when the position is covered or closed. Two
checks, so the few seconds between a fill and simpleGuard's target don't
cause false alarms.
*/
const nakedSince = new Map();   // tradingsymbol -> consecutive naked checks
async function checkNakedPositions() {
    if (!marketOpenIst()) return;
    try {
        const [positions, orders] = await Promise.all([kite.getPositions(), kite.getOrders()]);
        const longs = (positions.net || []).filter(p =>
            (p.exchange == 'NFO' || p.exchange == 'BFO') && p.quantity > 0);
        const seen = new Set();
        for (const p of longs) {
            seen.add(p.tradingsymbol);
            const covered = orders.some(o => o.tradingsymbol == p.tradingsymbol &&
                o.transaction_type == 'SELL' && RESTING_ORDER_STATUSES.includes(o.status));
            if (covered) { nakedSince.delete(p.tradingsymbol); continue; }
            const n = (nakedSince.get(p.tradingsymbol) || 0) + 1;
            nakedSince.set(p.tradingsymbol, n);
            if (n == 2) {
                alertPhone(`⚠️ No reverse order: ${p.tradingsymbol}`,
                    `${p.quantity} qty open with no resting SELL (target/SL). Check simpleGuard.`,
                    { key: `naked:${p.tradingsymbol}` });
            }
        }
        for (const sym of [...nakedSince.keys()]) if (!seen.has(sym)) nakedSince.delete(sym);
    } catch (e) {
        console.log('⚠️ naked-position check failed', e.message || e);
    }
}

/*
Price-level triggers, watched server-side on the tick stream; one-shot.
Two flavours, set by `watch`:
  'spot'   — "BUY/SELL the loaded CE/PE when the INDEX crosses a level"
  'option' — "BUY/SELL this option when ITS OWN price reaches a level"
`watchToken` is the instrument whose ticks arm the trigger, so the matching
loop does not care which flavour it is. Persisted to disk so a restart keeps
them — but only same-day triggers are restored (an overnight gap firing a
stale trigger at open would be dangerous).
*/
let spotTriggers = [];
let trigSeq = 1;
const lastLtpByToken = new Map();
const lastLtpAt = new Map();   // token -> ms of that tick

/*
Rolling 5s candles built from live ticks (Kite has no history below 1min).
Covers every charted token (spot + CE + PE) from the moment it's charted.
The first bucket swallows the day's cumulative volume so far, so the sum of
bucket volumes always equals the day's cumulative — the page's live-volume
math (cumVol − volBase) stays consistent. Capped at a full session.
*/
// Kite timestamps arrive as Date objects; anything unparseable becomes null
// rather than a string the page would silently fail to read.
function isoOrNull(v) {
    if (!v) return null;
    const d = v instanceof Date ? v : new Date(v);
    return isNaN(d.getTime()) ? null : d.toISOString();
}

/*
13/11/2026: EVERY tick goes to disk, for analysis later. One JSONL file
per day in ticks/, one line per tick: t (exchange time, epoch ms), tok,
p (last price), v (day cumulative volume), oi, b/a (best bid/ask — the
spread study needs them). Appended in 5s batches so the tick loop never
touches the filesystem. ~20-30 MB a day for 5-6 tokens; delete old days
by hand when the disk complains.
*/
const TICKS_DIR = path.join(__dirname, 'ticks');
let tickLogBuf = [];
// the exchange's own day VWAP (average traded price) per token, from full ticks
const atpByToken = new Map();
/*
Not every strike's tick carries the average traded price (seen 15/12/2026:
most ATM-watch strikes came with none). For those the VWAP is worked out
from today's Kite 1m bars, refreshed once a minute per token.
*/
const vwapHist = new Map();   // token -> { vw, at } or 'busy'
function vwapOf(tok) {
    tok = Number(tok);
    const ap = atpByToken.get(tok);
    if (ap > 0) return ap;
    const h = vwapHist.get(tok);
    const fresh = h && h !== 'busy' && Date.now() - h.at < 60000;
    if (!fresh && h !== 'busy' && kite) {
        vwapHist.set(tok, 'busy');
        const from = dayjs().format('YYYY-MM-DD') + ' 09:15:00', to = dayjs().format('YYYY-MM-DD HH:mm:ss');
        kiteRetry(() => kite.getHistoricalData(tok, 'minute', from, to)).then(bars => {
            let pv = 0, vv = 0;
            for (const b of bars || []) { pv += ((b.high + b.low + b.close) / 3) * (b.volume || 0); vv += (b.volume || 0); }
            vwapHist.set(tok, { vw: vv > 0 ? pv / vv : 0, at: Date.now() });
        }).catch(e => { console.log('\u26A0\uFE0F VWAP bars failed', tok, e.message || e); vwapHist.set(tok, { vw: (h && h.vw) || 0, at: Date.now() - 50000 }); });
    }
    return h && h !== 'busy' ? h.vw : 0;
}
/*
Net delta of order flow, see orderDelta.js. Today's ticks from before this
start are read back from disk by a child process, so a restart keeps the day.
*/
const { OrderDelta } = require('./orderDelta.js');
const orderDelta = new OrderDelta();
function seedOrderDelta() {
    require('child_process').execFile(process.execPath,
        [path.join(__dirname, 'orderDelta.js'), TICKS_DIR, String(Date.now())],
        { maxBuffer: 64 * 1024 * 1024, timeout: 120000 }, (e, out) => {
            try {
                if (e) throw e;
                const list = JSON.parse(out);
                orderDelta.seed(list);
                console.log(`⚖️ net delta read back from disk for ${list.length} tokens`);
            } catch (err) { console.log('⚠️ net delta read back failed —', err.message || err); }
        });
}
function logTick(tok, t) {
    if (t.average_traded_price > 0) atpByToken.set(Number(tok), t.average_traded_price);
    const d = t.depth || {};
    const bid = d.buy && d.buy[0] ? d.buy[0].price : null;
    const ask = d.sell && d.sell[0] ? d.sell[0].price : null;
    const ts = t.exchange_timestamp || t.last_trade_time;
    const at = ts ? new Date(ts).getTime() : Date.now();
    const dayVol = t.volume_traded != null ? t.volume_traded : (t.volume || 0);
    orderDelta.push(Number(tok), { t: at, p: t.last_price, v: dayVol, b: bid, a: ask });
    tickLogBuf.push(JSON.stringify({
        t: at, tok,
        p: t.last_price,
        v: dayVol,
        oi: t.oi || 0,
        ...(t.average_traded_price > 0 ? { ap: t.average_traded_price } : {}),
        ...(bid != null ? { b: bid } : {}), ...(ask != null ? { a: ask } : {}),
    }));
}
setInterval(() => {
    if (!tickLogBuf.length) return;
    const lines = tickLogBuf.join('\n') + '\n';
    tickLogBuf = [];
    try {
        fs.mkdirSync(TICKS_DIR, { recursive: true });
        const day = new Date().toLocaleDateString('en-CA'); // YYYY-MM-DD, local
        fs.appendFileSync(path.join(TICKS_DIR, `${day}.jsonl`), lines);
    } catch (e) { console.log('⚠️ tick log write failed —', e.message || e); }
}, 5000);

const IST_OFFSET_SEC = 19800;         // IST is UTC +5:30
const SEC_BUCKET = 5, SEC_CAP = 5400; // 5400 × 5s = 7.5h
const secCandles = new Map();  // token -> [{time,open,high,low,close,volume,oi}]
const secVolBase = new Map();  // token -> day volume attributed to closed buckets
function pushSecTick(tok, ltp, cumVol, oi) {
    const bucket = Math.floor(Date.now() / 1000 / SEC_BUCKET) * SEC_BUCKET;
    let arr = secCandles.get(tok);
    if (!arr) { arr = []; secCandles.set(tok, arr); }
    let c = arr[arr.length - 1];
    if (!c || bucket > c.time) {
        if (c) secVolBase.set(tok, (secVolBase.get(tok) || 0) + (c.volume || 0));
        // 15/12/2026: the first bucket after a start used to carry the whole
        // day's volume, which broke volume bars and VWAP on 5s/15s/30s charts
        else secVolBase.set(tok, cumVol || 0);
        c = {
            time: bucket, open: ltp, high: ltp, low: ltp, close: ltp,
            volume: Math.max(0, cumVol - (secVolBase.get(tok) || 0)), oi: oi || 0
        };
        const ap0 = atpByToken.get(Number(tok));
        if (ap0 > 0) c.ap = ap0;          // the exchange's day VWAP at this bucket
        arr.push(c);
        if (arr.length > SEC_CAP) arr.shift();
    } else {
        c.high = Math.max(c.high, ltp);
        c.low = Math.min(c.low, ltp);
        c.close = ltp;
        if (cumVol) c.volume = Math.max(0, cumVol - (secVolBase.get(tok) || 0));
        if (oi) c.oi = oi;
        const ap1 = atpByToken.get(Number(tok));
        if (ap1 > 0) c.ap = ap1;
    }
}
/*
THE LIVE 1-MINUTE CANDLE, built off the 5s buckets above rather than off
whatever timeframe a chart happens to be showing. The red-candle gate has
to mean the same thing whether the screen is on 5s or on 15m, so it reads
this and not `candleData`.

Returns null only when no tick has printed in the current minute at all --
the caller treats that as "no opinion", which is the same answer a flat bar
gets, so there is no window where the absence of data reads as a green light
it has not earned.
*/
function liveMinCandle(tok) {
    const arr = secCandles.get(Number(tok));
    if (!arr || !arr.length) return null;
    const bucket = Math.floor(Date.now() / 1000 / 60) * 60;
    let open = null, high = -Infinity, low = Infinity, close = null, n = 0;
    for (let i = arr.length - 1; i >= 0; i--) {
        const c = arr[i];
        if (c.time < bucket) break;
        if (close == null) close = c.close;
        open = c.open;
        high = Math.max(high, c.high);
        low = Math.min(low, c.low);
        n++;
    }
    if (!n) return null;
    return { time: bucket, open, high, low, close, buckets: n };
}

/*
The breach level off our OWN tick buckets: min low of the last N COMPLETED
1-minute bars. computeBreachLevel() stays the authority at entry (it reads
Kite historical, which is what the frozen level must agree with); this one
exists so the ADVISORY stops -- setup alerts, /api/levels, the risk preview
-- quote the same number the SL will actually rest at instead of a swing
support the order will never use. The forming minute is excluded: a retest
of a low the live bar itself just printed is not a breach.
*/
/*
Bars of any timeframe are anchored to 09:15 IST, the way the exchange (and
Kite's historical data) counts them -- not to the epoch, or a 3-minute bar
here would not be the same bar the frozen level came from.
*/
function sessionAnchor(t) {
    const istMidnight = Math.floor((t + IST_OFFSET_SEC) / 86400) * 86400 - IST_OFFSET_SEC;
    return istMidnight + 9 * 3600 + 15 * 60;
}

function breachFromSec(tok, count, tfMin = 1) {
    const arr = secCandles.get(Number(tok));
    if (!arr || !arr.length) return null;
    const size = tfMin * 60;
    const nowSec = Math.floor(Date.now() / 1000);
    const anchor = sessionAnchor(nowSec);
    const barOf = t => anchor + Math.floor((t - anchor) / size) * size;
    const cur = barOf(nowSec);
    const lowByBar = new Map();
    for (const c of arr) {
        const m = barOf(c.time);
        if (m >= cur) continue;                       // the forming bar is not completed
        const prev = lowByBar.get(m);
        if (prev == null || c.low < prev) lowByBar.set(m, c.low);
    }
    if (!lowByBar.size) return null;
    const bars = [...lowByBar.keys()].sort((a, b) => a - b).slice(-count);
    /*
    A wide bar we only caught the tail of would read a low that never
    happened, so it does not count. The 1-minute case keeps the old
    behaviour: a part-minute low is close enough, and returning nothing
    there would leave the preview with no level at all for three minutes
    after a fresh subscribe.
    */
    if (tfMin > 1 && arr[0].time > bars[0]) return null;
    const low = Math.min(...bars.map(m => lowByBar.get(m)));
    return Number.isFinite(low) ? low : null;
}

/*
The ADVISORY breach level off our own buckets, on whatever basis the setting
says, so a preview quotes the number the SL will really rest at. Falls back
to the 1-minute level when the wider bar is not fully in our data yet --
same fallback computeBreachLevel() makes at entry.
*/
function breachNow(tok) {
    const b = slBasisOf(readGuardSettings());
    const wide = breachFromSec(tok, b.count, b.min);
    return wide != null ? wide : breachFromSec(tok, CANDLE_COUNT, 1);
}

/*
The FORMING minute's low so far. Everything above excludes the live bar on
purpose; the near-stop fallback is the one reader that wants it, because the
user's rule is "or the current candle low" -- the lowest print of the bar
being built right now. null before the first tick of the minute.
*/
function formingLow(tok) {
    const arr = secCandles.get(Number(tok));
    if (!arr || !arr.length) return null;
    const cur = Math.floor(Date.now() / 1000 / 60) * 60;
    let low = null;
    for (const c of arr) {
        if (Math.floor(c.time / 60) * 60 < cur) continue;
        if (low == null || c.low < low) low = c.low;
    }
    return low;
}

/*
The move over the last N CANDLES, signed, as a % -- the forming 1-min
candle plus the (N-1) before it, open of the oldest to the latest close,
off the 5s buckets. Candle-aligned on the user's instruction: "2 min"
means the forming candle and the previous one, not a rolling 120
seconds. The slow-mover lock reads this for its 2- and 10-candle
windows. Uses whatever buckets exist inside the window, so a freshly
charted strike answers with the history it has; null only when there is
no bucket at all.
*/
function movePctOver(tok, minutes) {
    const arr = secCandles.get(Number(tok));
    if (!arr || !arr.length) return null;
    const curMin = Math.floor(Date.now() / 1000 / 60) * 60;
    const cutoff = curMin - (minutes - 1) * 60;
    let open = null, last = null;
    for (const c of arr) {
        if (c.time < cutoff) continue;
        if (open == null) open = c.open;
        last = c.close;
    }
    if (open == null || !(open > 0) || last == null) return null;
    return +((last - open) / open * 100).toFixed(2);
}

/*
Day open per token, for the ABOVE-OPEN RELAX (27/11/2026): a strike
trading above its own day open is already paying for itself, so the
slow-mover lock and the red-candle veto stop BLOCKING and only warn.
Filled from Kite's OHLC the first time a token is asked about each
day; until the answer arrives the relax does not apply (the locks keep
their old behaviour). A failed fetch is retried on the next check.
*/
const dayOpenByToken = new Map();   // token -> { day, open } (open null while fetching)
function dayOpenOf(tok, tradingsymbol) {
    tok = Number(tok);
    const day = dayjs().format('YYYY-MM-DD');
    const hit = dayOpenByToken.get(tok);
    if (hit && hit.day == day) return hit.open;
    if (!tradingsymbol || !kite) return null;
    dayOpenByToken.set(tok, { day, open: null });
    const key = `${exchangeOf(tok) || 'NFO'}:${tradingsymbol}`;
    kite.getOHLC([key]).then(q => {
        const o = q && q[key] && q[key].ohlc && q[key].ohlc.open;
        if (o > 0) dayOpenByToken.set(tok, { day, open: o });
        else dayOpenByToken.delete(tok);
    }).catch(() => dayOpenByToken.delete(tok));
    return null;
}

/*
Completed 1-minute bars off our own tick buckets, newest last. breachFromSec
only needs the lows; the steep-candle gate needs the whole bar, so this is
the shared builder. The forming minute is NEVER included -- a gate that read
the live bar would change its mind mid-minute.
*/
function minBarsFromSec(tok, count) {
    const arr = secCandles.get(Number(tok));
    if (!arr || !arr.length) return [];
    const cur = Math.floor(Date.now() / 1000 / 60) * 60;
    const byMin = new Map();
    for (const c of arr) {
        const m = Math.floor(c.time / 60) * 60;
        if (m >= cur) continue;
        const b = byMin.get(m);
        if (!b) byMin.set(m, { time: m, open: c.open, high: c.high, low: c.low, close: c.close });
        else {
            b.high = Math.max(b.high, c.high);
            b.low = Math.min(b.low, c.low);
            b.close = c.close;
        }
    }
    return [...byMin.keys()].sort((a, b) => a - b).slice(-count).map(m => byMin.get(m));
}

/*
STEEP CANDLE

"Do not enter after a steep candle." A steep bar is not a fixed percentage:
on 28/10 the median 1-minute move on these strikes was 3.8%, on expiry day
29/10 it was 6.9%, and the 90th percentile went from 16% to 27%. A hard
number would be half the market's normal breath one day and three times it
the next, so the gate measures the option against ITSELF: the last completed
bar's body against the median body of the window behind it.

Two conditions, both required, because each alone misfires:
  - more than steepMult x the median body  -- relative, so it tracks expiry
  - at least steepMinPct in absolute terms -- so a dead strike with a 0.3%
    median does not call a routine 1% bar "steep"

Why it matters here: you buy the top tick of the move and the 3-candle low
is now miles below, so the same stop that is 6% away on a normal bar is 25%
away on this one. That is the -7,947 trade's shape.
*/
function steepBar(tok, s) {
    const bars = minBarsFromSec(tok, (s.steepWin || 30) + 1);
    if (bars.length < 6) return { ok: false, why: `only ${bars.length} completed 1m bars so far` };
    const body = b => (b.open > 0 ? Math.abs(b.close - b.open) / b.open * 100 : 0);
    const last = bars[bars.length - 1];
    const hist = bars.slice(0, -1).map(body).sort((a, b) => a - b);
    const med = hist[Math.floor(hist.length / 2)];
    const mv = body(last);
    const mult = med > 0 ? mv / med : 0;
    const steep = med > 0 && mult > (s.steepMult || 2.5) && mv >= (s.steepMinPct || 5);
    return {
        ok: true, steep, move: +mv.toFixed(1), median: +med.toFixed(1),
        mult: +mult.toFixed(1), bar: last,
        dir: last.close >= last.open ? 'up' : 'down', n: hist.length
    };
}

/*
3-GREEN RUN-UP (26/11/2026). The last runupBars COMPLETED 1m bars, all
green, and the span from the lowest low to the highest high across them
past runupPct of that low. That is a move that already happened: the gate
in noTradeChecks reads this and says "wait for the retest".
*/
function greenRunup(tok, s) {
    const n = s.runupBars || 3;
    const bars = minBarsFromSec(tok, n);
    if (bars.length < n) return { ok: false, why: `only ${bars.length} completed 1m bars so far` };
    const allGreen = bars.every(b => b.close > b.open);
    const lo = Math.min(...bars.map(b => b.low));
    const hi = Math.max(...bars.map(b => b.high));
    const span = lo > 0 ? +((hi - lo) / lo * 100).toFixed(1) : 0;
    return {
        ok: true, runup: allGreen && span > (s.runupPct || 15),
        allGreen, lo, hi, span, n,
        from: bars[0].time, to: bars[bars.length - 1].time
    };
}

/*
HIGHER HIGHS -- the direction half of the momentum override.

calcSpeed() says the option is moving fast. It does not say which way. A
collapsing premium is just as "fast" as a vertical one, so speed alone was
softening the red-candle and steep-candle gates on exactly the bars those
gates exist for. This is the other half: each of the last n completed
1-minute bars must print a higher high than the one before it.
*/
function higherHighs(tok, n) {
    const bars = minBarsFromSec(tok, n);
    if (bars.length < n) return { ok: false, higher: false, why: `only ${bars.length} of ${n} completed 1m bars` };
    let higher = true;
    for (let i = 1; i < bars.length; i++) if (!(bars[i].high > bars[i - 1].high)) higher = false;
    return {
        ok: true, higher, n,
        highs: bars.map(b => b.high),
        from: bars[0].time, to: bars[bars.length - 1].time
    };
}

/*
VOLUME OF THE LAST COMPLETED 1-MINUTE BAR, against its own recent median.
The liquidity test the premium floor used to stand in for.
*/
function volFlow(tok, win) {
    const arr = secCandles.get(Number(tok));
    if (!arr || !arr.length) return { ok: false, why: 'no ticks yet on this strike' };
    const cur = Math.floor(Date.now() / 1000 / 60) * 60;
    const byMin = new Map();
    for (const c of arr) {
        const m = Math.floor(c.time / 60) * 60;
        if (m >= cur) continue;                       // never read the forming minute
        byMin.set(m, (byMin.get(m) || 0) + (c.volume || 0));
    }
    const mins = [...byMin.keys()].sort((a, b) => a - b).slice(-(win + 1));
    if (mins.length < 6) return { ok: false, why: `only ${mins.length} completed 1m bars so far` };
    const last = byMin.get(mins[mins.length - 1]) || 0;
    const hist = mins.slice(0, -1).map(m => byMin.get(m) || 0).sort((a, b) => a - b);
    const med = hist[Math.floor(hist.length / 2)] || 0;
    return {
        ok: true, vol: last, median: med, n: hist.length,
        volX: med > 0 ? +(last / med).toFixed(2) : null,
        at: mins[mins.length - 1]
    };
}

/*
VOLUME + OI AGREEMENT -- the quick-buy caution (19/11/2026).

B100/B50 is a hand firing at market speed, so before the order goes out
the tape is asked one question: is anybody actually behind this move?

  volume  the last completed minute against this strike's own median.
          Under the median minute means the move is running on air.
  oi      the last completed minute's |change| against the median
          per-minute |change| today. Volume with no OI change is the
          same contracts going round (see the dead gate) -- nobody is
          opening a position behind the move.

Either axis failing is a CAUTION, not a block: /api/quick answers 423
once with the numbers, and PROCEED ANYWAY sends the same order back with
confirmVolOi set. Too little data is no opinion, not a caution -- the
same stance volFlow and the bounce OI test take.
*/
function volOiAgree(token) {
    const tok = Number(token);
    const parts = [];
    let caution = false;

    const f = volFlow(tok, 20);
    if (!f.ok) parts.push(`volume: no opinion (${f.why})`);
    else if (f.median > 0 && f.vol < f.median) {
        caution = true;
        parts.push(`volume NOT confirming — last minute ${f.vol} is under this strike's own ${f.n}-min median ${f.median} (${f.volX}x)`);
    } else parts.push(`volume ok — last minute ${f.vol} vs median ${f.median} (${f.volX}x)`);

    // completed minutes only: the forming minute's OI is still being written
    const curMin = Math.floor(Date.now() / 60000);
    const a = (oiSeries.get(tok) || []).filter(r => r.min < curMin);
    const diffs = [];
    for (let i = 1; i < a.length; i++)
        if (a[i].min - a[i - 1].min == 1) diffs.push(Math.abs(a[i].oi - a[i - 1].oi));
    if (diffs.length < 5) parts.push('OI: no opinion (too few minutes on this strike yet)');
    else {
        const med = diffs.slice().sort((x, y) => x - y)[Math.floor(diffs.length / 2)];
        const lastD = diffs[diffs.length - 1];
        if (med > 0 && lastD < 0.25 * med) {
            caution = true;
            parts.push(`OI NOT confirming — moved ${lastD} last minute vs its own median ${Math.round(med)}: churn, nobody is opening positions`);
        } else parts.push(`OI ok — moved ${lastD} last minute vs median ${Math.round(med)}`);
    }
    return { caution, why: parts.join(' | ') };
}

/*
REVERSAL ZONES -- where a buy after a drop is allowed to stand.

Two kinds of ground, both read off this strike's own completed 1-minute
bars, nothing fetched:

  bullish FVG   bar i-2's high never touched bar i's low: the move up was so
                one-sided that a price band traded zero contracts. Price
                falling back into that band is meeting resting interest, not
                air. A gap is DROPPED once a later low trades through its
                bottom -- a filled gap already spent its interest.
  swing low     a bar whose low undercuts the two bars on each side. The
                plainest support there is: a price the sellers pushed to
                twice and could not keep.

Returned raw; the revzone gate and the chart both read this one list, so
the line on the screen and the rule in the gate can never disagree.
*/
function revZones(tok, s) {
    const bars = minBarsFromSec(tok, Math.max(20, s.revScanBars || 60));
    if (bars.length < 10) return { ok: false, why: `only ${bars.length} completed 1m bars so far` };

    // "after a move": how far the last close sits under the recent high
    const win = Math.min(bars.length, Math.max(3, s.revWin || 15));
    const recent = bars.slice(-win);
    const hi = Math.max(...recent.map(b => b.high));
    const lastClose = recent[recent.length - 1].close;
    const dropPct = hi > 0 ? +(((hi - lastClose) / hi) * 100).toFixed(1) : 0;

    const fvgs = [];
    for (let i = 2; i < bars.length; i++) {
        if (!(bars[i - 2].high < bars[i].low)) continue;
        const lo = bars[i - 2].high, top = bars[i].low;
        let filled = false;
        for (let j = i + 1; j < bars.length; j++) {
            if (bars[j].low <= lo) { filled = true; break; }
        }
        if (!filled) fvgs.push({ lo: +lo.toFixed(2), hi: +top.toFixed(2), at: bars[i].time });
    }

    const sups = [];
    for (let i = 2; i < bars.length - 2; i++) {
        const lw = bars[i].low;
        if (lw <= bars[i - 1].low && lw <= bars[i - 2].low &&
            lw <= bars[i + 1].low && lw <= bars[i + 2].low) {
            // keep only the newest print of a level tested twice
            if (!sups.some(z => Math.abs(z.level - lw) / (lw || 1) < 0.005)) {
                sups.push({ level: +lw.toFixed(2), at: bars[i].time });
            }
        }
    }
    return { ok: true, dropPct, hi: +hi.toFixed(2), lastClose, fvgs, sups, win, bars: bars.length };
}

const TRIG_FILE = dataFile('chartTriggers.json');

function saveTriggers() {
    try {
        fs.writeFileSync(TRIG_FILE, JSON.stringify({ seq: trigSeq, triggers: spotTriggers }, null, 2));
    } catch (e) { console.log('⚠️ trigger save failed', e.message || e); }
}

function loadTriggers() {
    try {
        if (!fs.existsSync(TRIG_FILE)) return;
        const d = JSON.parse(fs.readFileSync(TRIG_FILE, 'utf8'));
        trigSeq = d.seq || 1;
        const today = dayjs().format('YYYY-MM-DD');
        const all = d.triggers || [];
        spotTriggers = all.filter(t => (t.created || '').slice(0, 10) == today);
        const dropped = all.length - spotTriggers.length;
        if (dropped) { console.log(`🗑 dropped ${dropped} stale trigger(s) from a previous day`); saveTriggers(); }
        if (spotTriggers.length) console.log(`🔁 restored ${spotTriggers.length} pending trigger(s):`,
            spotTriggers.map(t => `#${t.id} ${t.action.toUpperCase()} ${t.tradingsymbol} ${t.direction} ${t.level}`).join(' | '));
    } catch (e) { console.log('⚠️ trigger load failed', e.message || e); }
}

// pending triggers must get ticks even before anyone presses Load in the browser
function subscribeTriggerTokens() {
    const toks = [...new Set(spotTriggers.flatMap(t => [Number(t.spotToken), Number(t.token)]))].filter(Boolean);
    if (!toks.length) return;
    try {
        ticker.subscribe(toks);
        ticker.setMode(ticker.modeFull, toks);
    } catch (e) { console.log('⚠️ trigger subscribe failed', e.message || e); }
}

/*
Dump long option positions NOW at a deep marketable LIMIT (ltp × 0.97 —
Kite rejects plain MARKET). Resting SELLs are MODIFIED to that price
(single-resting-order rule); any uncovered remainder gets fresh SELL
chunks. only = one tradingsymbol, null = everything. Used by the EXIT
buttons (/api/exit) and by 'exitall' spot triggers.
*/
/*
The price an exit is built on (28/12/2026). The position row's own last_price
can be old: on 28/12 an exit went out at 16.95 with the market at 16.60 and
simply rested. So: a tick from the last 5 s, else ask Kite, else the lowest
number known.
*/
async function exitLtp(p) {
    const t = Number(p.instrument_token);
    const tick = lastLtpByToken.get(t);
    if (tick > 0 && Date.now() - (lastLtpAt.get(t) || 0) <= 5000) return tick;
    try {
        const key = `${p.exchange}:${p.tradingsymbol}`;
        const q = await Promise.race([kite.getLTP([key]), new Promise(ok => setTimeout(ok, 1500))]);
        if (q && q[key] && q[key].last_price > 0) return q[key].last_price;
    } catch (e) { console.log('⚠️ exit: live price not read —', e.message || e); }
    const known = [tick, p.last_price].filter(x => x > 0);
    return known.length ? Math.min(...known) : 0;
}

/*
ONE EXIT AT A TIME PER POSITION (28/12/2026). Every open window runs its own
popup and auto exit, so two of them can ask in the same second; both read
"nothing resting" and both sent a SELL. A caller who comes while an exit is
going out, or whose snapshot is older than that exit, gets the first one's
answer. The 10 s limit is so that a hung call can never block a later exit.
*/
const exitRunByToken = new Map();   // token -> { at, doneAt, run }
async function exitAllLongs(only, reason) {
    const asked = Date.now();
    const [positions, orders] = await Promise.all([kite.getPositions(), kite.getOrders()]);
    const longs = (positions.net || []).filter(p =>
        (p.exchange == "NFO" || p.exchange == "BFO") && p.quantity > 0 &&
        (!only || p.tradingsymbol == only));
    const done = [];
    for (const p of longs) {
        const t = Number(p.instrument_token);
        const cur = exitRunByToken.get(t);
        if (cur && (cur.doneAt ? asked <= cur.doneAt : Date.now() - cur.at < 10000)) {
            console.log(`🚨 EXIT ${p.tradingsymbol}: already going out, not sent twice (${reason || 'manual_exit'})`);
            done.push(await cur.run);
            continue;
        }
        const me = { at: Date.now(), doneAt: 0, run: null };
        exitRunByToken.set(t, me);
        me.run = exitOne(p, orders, reason || 'manual_exit');
        try { done.push(await me.run); me.doneAt = Date.now(); }
        catch (e) { if (exitRunByToken.get(t) === me) exitRunByToken.delete(t); throw e; }
    }
    return done;
}

async function exitOne(p, orders, reason) {
    const t = Number(p.instrument_token);
    /*
    Said BEFORE the orders leave: the fill can land before Kite's reply does.
    The hold keeps the guard from reading "no resting SELL" as a bare position
    and placing a new SL behind the exit -- that is how a flat position used
    to end up short. Both are taken back if nothing could be sent, so a failed
    exit never leaves the position unguarded.
    */
    const heldBefore = exitInProgressByToken.has(t);
    // two causes in the same 10 s: the first one is the reason
    const was = exitReasonByToken.get(t);
    const noted = !(was && Date.now() - was.at < 10000);
    if (noted) noteExitReason(t, reason);
    holdExit(t);
    const ids = [];
    try {
        const price = roundToTick(await exitLtp(p) * 0.97);
        if (!(price > 0)) throw new Error(`no live price for ${p.tradingsymbol}, exit not sent`);
        const resting = orders.filter(o =>
            o.tradingsymbol == p.tradingsymbol && o.transaction_type == "SELL" &&
            RESTING_ORDER_STATUSES.includes(o.status));
        let covered = 0;
        for (const o of resting) {
            await kite.modifyOrder("regular", o.order_id, { order_type: "LIMIT", price, trigger_price: 0 });
            ids.push(o.order_id);
            covered += o.quantity - (o.filled_quantity || 0);
        }
        const remaining = p.quantity - covered;
        if (remaining > 0) {
            const newIds = await placeOrderInFreezeChunks(kite, {
                exchange: p.exchange, tradingsymbol: p.tradingsymbol,
                transaction_type: "SELL", quantity: remaining,
                order_type: "LIMIT", price,
                product: p.product || "NRML", validity: "DAY", tag: "EXIT"
            }, lotSizeByToken.get(t) || remaining);
            ids.push(...newIds);
        }
        console.log(`🚨 EXIT ${p.tradingsymbol}: ${p.quantity} qty @ ${price} → ${ids.join(',')} [${reason}]`);
        return { tradingsymbol: p.tradingsymbol, quantity: p.quantity, price, order_ids: ids };
    } catch (e) {
        if (!ids.length) {
            if (noted) exitReasonByToken.delete(t);
            if (!heldBefore) exitInProgressByToken.delete(t);
        }
        throw e;
    }
}

/*
Per-entry "what to place on this fill" override, keyed by instrument token.
The guard normally reads guardSettings.json, which is one global choice for
every fill. This file lets a single entry say "SL first" without flipping that
global and having to remember to flip it back. Written just BEFORE the BUY goes
out, so it is already on disk when the fill arrives; takeFirstOrderOverride
consumes and deletes the entry, so it applies to exactly one fill (a file, not
a Map, so a restart between the BUY and its fill still honours the choice).

Same shape and failure style as breachOverride.json: if the file is missing or
unreadable, everyone falls back to the global setting.
*/
const FIRST_ORDER_FILE = dataFile('firstOrderOverride.json');
function setFirstOrderOverride(token, which) {
    if (!['target', 'sl'].includes(which) || !(Number(token) > 0)) return false;
    let ov = {};
    try { ov = JSON.parse(fs.readFileSync(FIRST_ORDER_FILE, 'utf8')); } catch (e) { }
    ov[Number(token)] = { which, at: new Date().toISOString() };
    try { fs.writeFileSync(FIRST_ORDER_FILE, JSON.stringify(ov, null, 2)); }
    catch (e) { console.log(e, '❌ could not write firstOrderOverride'); return false; }
    console.log(`📌 on this fill for token ${token}: ${which.toUpperCase()} first (one fill only)`);
    return true;
}

async function fireTrigger(trig, spotLtp) {
    // spotLtp is the watched instrument's ltp -- the index for a spot trigger,
    // the option's own price for an option trigger. Name the right one in logs.
    const firedAt = trig.watch == 'option' ? `${trig.tradingsymbol} ${spotLtp}` : `spot ${spotLtp}`;
    try {
        if (trig.action == 'exitall') {
            const done = await exitAllLongs(null, 'trigger_sell');
            console.log(`⚡ trigger #${trig.id} fired at ${firedAt}: EXIT ALL → ${done.map(d => `${d.tradingsymbol} ${d.quantity} @ ${d.price}`).join(' | ') || 'nothing open'}`);
            broadcast({ type: "trigger_fired", id: trig.id, action: 'exitall', tradingsymbol: done.map(d => d.tradingsymbol).join(',') || 'no longs', level: trig.level, order_ids: done.flatMap(d => d.order_ids) });
            return;
        }
        let optLtp = lastLtpByToken.get(Number(trig.token));
        if (!optLtp) {
            const key = `${trig.exchange}:${trig.tradingsymbol}`;
            const q = await kite.getLTP([key]);
            optLtp = q[key].last_price;
        }
        let orderIds = [];
        let fireWarn = null;   // level buy: the rules that said no but did not stop it
        if (trig.action == 'sell') {
            /*
            Exit the open long position. Single-resting-order rule: if a SELL
            is already resting, MODIFY it to a marketable LIMIT — never add
            a second SELL (margin-rejected as naked short).
            */
            const positions = await kite.getPositions();
            const pos = (positions.net || []).find(p =>
                p.tradingsymbol == trig.tradingsymbol && p.exchange == trig.exchange && p.quantity > 0);
            if (!pos) throw new Error(`no open long position in ${trig.tradingsymbol}`);
            noteExitReason(Number(trig.token), 'trigger_sell', `price trigger #${trig.id} ${trig.direction} ${trig.level}`);
            const sellPrice = roundToTick(optLtp * 0.98); // marketable LIMIT
            const orders = await kite.getOrders();
            const resting = orders.filter(o =>
                o.tradingsymbol == trig.tradingsymbol && o.transaction_type == 'SELL' &&
                ['OPEN', 'TRIGGER PENDING'].includes(o.status));
            if (resting.length) {
                for (const o of resting) {
                    await kite.modifyOrder('regular', o.order_id, { order_type: 'LIMIT', price: sellPrice, trigger_price: 0 });
                    orderIds.push(o.order_id);
                }
            } else {
                orderIds = await placeOrderInFreezeChunks(kite, {
                    exchange: trig.exchange, tradingsymbol: trig.tradingsymbol,
                    transaction_type: "SELL", quantity: pos.quantity,
                    order_type: "LIMIT", price: sellPrice,
                    product: "NRML", validity: "DAY", tag: "SPOTTRIG"
                }, lotSizeByToken.get(Number(trig.token)));
            }
            console.log(`⚡ trigger #${trig.id} fired at ${firedAt}: SELL ${trig.tradingsymbol} @ ${sellPrice} → ${orderIds.join(',')}`);
        } else {
            // the gate still runs at fire time -- it was armed minutes ago and
            // the clock/streak/lock may have turned since. For a level buy it
            // only WARNS; LEVEL_HARD (naked position, price floor) still skips
            // the fire, and a money brake cuts the size to a quarter.
            const g = noTradeChecks({ premium: optLtp, tradingsymbol: trig.tradingsymbol });
            let moneyAtFire = false;
            if (g.blocked) {
                const hard = levelHardBlockers(g);
                const money = levelMoneyBlockers(g);
                const why = g.blockers.map(b => b.label).join(' | ');
                if (hard.length) {
                    const hardWhy = hard.map(b => b.label).join(' | ');
                    console.log(`⛔ trigger #${trig.id} BUY ${trig.tradingsymbol} SKIPPED — ${hardWhy}`);
                    broadcast({ type: "trigger_failed", id: trig.id, error: `NO TRADE: ${hardWhy}` });
                    return;
                }
                fireWarn = why;
                console.log(`⚠️ trigger #${trig.id} ${trig.tradingsymbol}: fired OVER A WARNING — ${why} (level buy: warn only)`);
                if (money.length) {
                    moneyAtFire = true;
                    console.log(`‼️ trigger #${trig.id} ${trig.tradingsymbol}: MONEY BRAKE OVERRULED — `
                        + money.map(b => `${b.label} — ${b.detail}`).join(' | ')
                        + ` — firing at FULL quantity: the size is yours, not the gate's`);
                }
            }
            const price = roundToTick(optLtp * 1.02); // marketable LIMIT
            /*
            10/12/2026 ("when i place a chart order as limit no veto shall
            over ride it"). A level BUY is a price picked by hand on the
            chart and sent as a LIMIT order, so it fires at the FULL
            quantity that was armed. The chop half and the money-brake
            quarter are gone: cutting the size is the gate overriding the
            order, only quieter. Every rule is still printed above.
            */
            const buyQty = trig.quantity;
            if (g.halfQty || trig.quarter || moneyAtFire) {
                console.log(`✋ trigger #${trig.id} ${trig.tradingsymbol}: hand LIMIT order — `
                    + `size NOT cut, firing full ${buyQty}`
                    + (g.halfWhy ? ` (${g.halfWhy})` : '')
                    + (moneyAtFire ? ' (money brake overruled)' : ''));
            }
            // must be on disk before the BUY: the fill can land immediately
            if (trig.firstOrder) setFirstOrderOverride(trig.token, trig.firstOrder);
            orderIds = await placeOrderInFreezeChunks(kite, {
                exchange: trig.exchange,
                tradingsymbol: trig.tradingsymbol,
                transaction_type: "BUY",
                quantity: buyQty,
                order_type: "LIMIT",
                price,
                product: "NRML",
                validity: "DAY",
                tag: "SPOTTRIG"
            }, lotSizeByToken.get(Number(trig.token)), { noVeto: true });
            console.log(`⚡ trigger #${trig.id} fired at ${firedAt}: BUY ${buyQty} ${trig.tradingsymbol} @ ${price} → ${orderIds.join(',')}`);
        }
        broadcast({ type: "trigger_fired", id: trig.id, action: trig.action, tradingsymbol: trig.tradingsymbol, level: trig.level, order_ids: orderIds, warn: fireWarn });
    } catch (e) {
        console.log(e, `❌ trigger #${trig.id} order failed`);
        broadcast({ type: "trigger_failed", id: trig.id, error: String(e.message || e) });
    }
}

function checkSpotTriggers(token, ltp) {
    if (spotTriggers.length == 0) return;
    /*
    Match on watchToken -- the index spot for a spot trigger, the option
    itself for an option trigger. Triggers restored from a file written
    before `watch` existed have no watchToken; those were all spot-watched.
    */
    const due = spotTriggers.filter(g => Number(g.watchToken || g.spotToken) == Number(token) &&
        ((g.direction == 'above' && ltp >= g.level) ||
         (g.direction == 'below' && ltp <= g.level)));
    if (due.length == 0) return;
    spotTriggers = spotTriggers.filter(g => !due.includes(g)); // remove first: no double-fire on the next tick
    saveTriggers();
    for (const g of due) fireTrigger(g, ltp);
}

/*
Resolve the CE/PE n strikes away from spot for the nearest expiry.
CE strike = ATM + n*step, PE strike = ATM - n*step (n=0 -> both ATM).
want = {ceStrike, peStrike} overrides the offset math (auto-strike mode);
those are snapped to the nearest strike that actually trades.
*/
function resolveOptions(indexKey, spot, offset, want) {

    const idx = INDICES[indexKey];
    const atm = Math.round(spot / idx.strikeStep) * idx.strikeStep;
    const ceStrike = want ? want.ceStrike : atm + offset * idx.strikeStep;
    const peStrike = want ? want.peStrike : atm - offset * idx.strikeStep;

    const today = dayjs().startOf('day');

    const candidates = optionInstruments.filter(i =>
        i.exchange == idx.optExchange &&
        i.name == idx.optName &&
        dayjs(i.expiry).isAfter(today.subtract(1, 'day'))
    );

    if (candidates.length == 0) return null;

    const nearestExpiry = candidates
        .map(i => dayjs(i.expiry).format('YYYY-MM-DD'))
        .sort()[0];

    const atExpiry = candidates.filter(i => dayjs(i.expiry).format('YYYY-MM-DD') == nearestExpiry);

    const snap = (type, target) => {
        let best = null;
        for (const i of atExpiry) {
            if (i.instrument_type != type) continue;
            if (!best || Math.abs(Number(i.strike) - target) < Math.abs(Number(best.strike) - target)) best = i;
        }
        return best;
    };

    const ce = atExpiry.find(i => i.instrument_type == "CE" && Number(i.strike) == ceStrike)
        || (want && snap("CE", ceStrike));
    const pe = atExpiry.find(i => i.instrument_type == "PE" && Number(i.strike) == peStrike)
        || (want && snap("PE", peStrike));

    return { atm, expiry: nearestExpiry, ce, pe };
}

/*
AUTO-STRIKE BY PREMIUM, which is the number that decides the trade.

The old pick stood at 0.6 sigma OTM (autoStrikes below). That is a
defensible place to stand, but it never looks at the premium, and on
06/11/2026 it chose CE 24850 at ₹66.30 and PE 24350 at ₹78.35. With
₹1.2L of cash that is 1,800 and 1,500 units. The same money at ₹20 buys
6,000.

MEASURED, over the 157 closed trades in tradeLog.json, bucketed by entry
premium and judged on the money put in (charges inside):

  under 8   22 trades  45% green  median net -1.63%   -₹2,051
  8-15      35 trades  49% green  median net -2.07%   -₹5,553
  15-25     28 trades  61% green  median net +0.89%   -₹1,336
  25-40     34 trades  29% green  median net -2.96%   -₹6,120
  over 40   38 trades  71% green  median net +0.91%  -₹12,736

Two things in that table matter.

THE CHEAP END IS NOT WHERE THE MONEY IS. "More quantity per rupee" sounds
like more profit and this book says the opposite: the two cheapest bands
are the two worst by median net. The reason is the tick, not the charges.
Charges are a flat ~0.23% of the money deployed at ANY premium -- a round
trip on ₹1.2L costs about ₹270 whether that buys 1,950 units at 60 or
24,000 at 5 -- so going cheaper saves nothing. But one 0.05 tick is 1.0%
of a ₹5 option and 0.08% of a ₹60 one. Cheaper multiplies the spread you
pay on the way in and the way out; it does not multiply the edge.

THE RICH END WINS MORE OFTEN AND STILL LOST THE MOST. 71% green, and
-₹12,736 -- because a stop on a ₹60 option is a big rupee number. One
trade in that band cost ₹8,026, more than the band's whole net loss.

So the band to stand in is 15-25: the only positive median net, and about
three times the quantity the sigma pick was buying, which is the part that
serves the original instinct. premLo/premHi in autoTrade.json.

This quotes the chain around the ATM and picks by premium instead of
computing a distance. OTM only, both sides. If the quotes do not arrive it
falls back to the sigma formula -- a chart on a less ideal strike beats no
chart at all.

ONE HONEST CAVEAT, because it would be easy to over-read the table: 157
trades over 6 days, and the band is a proxy for moneyness and days to
expiry both. It is enough to say the cheap end is not the answer. It is
not enough to call 15-25 the optimum, and the number is in the config
file rather than in the code for exactly that reason.
*/
async function premiumStrikes(indexKey, spot, expiry, lo, hi) {
    const idx = INDICES[indexKey];
    const step = idx.strikeStep;
    const atm = Math.round(spot / step) * step;
    const mid = (lo + hi) / 2;

    const side = type => optionInstruments.filter(i =>
        i.exchange == idx.optExchange && i.name == idx.optName &&
        i.instrument_type == type &&
        dayjs(i.expiry).format('YYYY-MM-DD') == expiry &&
        // OTM only: this buys direction, and an ITM premium is mostly
        // intrinsic -- paying for a move that has already happened
        (type == 'CE' ? Number(i.strike) >= atm : Number(i.strike) <= atm) &&
        Math.abs(Number(i.strike) - atm) <= 20 * step);

    const want = [...side('CE'), ...side('PE')];
    if (!want.length) return null;

    const keys = want.map(i => `${i.exchange}:${i.tradingsymbol}`);
    const q = {};
    // getLTP takes a limited list, and 40 strikes x 2 sides can exceed it
    for (let i = 0; i < keys.length; i += 180) {
        Object.assign(q, await kite.getLTP(keys.slice(i, i + 180)));
    }

    const best = type => {
        let win = null;
        for (const i of want) {
            if (i.instrument_type != type) continue;
            const row = q[`${i.exchange}:${i.tradingsymbol}`];
            const prem = row ? Number(row.last_price) : 0;
            if (!(prem > 0)) continue;
            // inside the band first; among those, nearest to its middle
            const inBand = prem >= lo && prem <= hi;
            const score = (inBand ? 0 : 1e6) + Math.abs(prem - mid);
            if (!win || score < win.score) win = { strike: Number(i.strike), prem, inBand, score };
        }
        return win;
    };

    const ce = best('CE'), pe = best('PE');
    if (!ce || !pe) return null;
    return {
        by: 'premium', lo, hi,
        ceStrike: ce.strike, peStrike: pe.strike,
        cePrem: ce.prem, pePrem: pe.prem,
        inBand: ce.inBand && pe.inBand,
    };
}

/*
IMPLIED VOL PER STRIKE (02/12/2026). The strike strip shows the IV of every
strike near the money, so a chain that is priced oddly on one strike can be
seen before the money goes in. Nothing here trades: it is a display number.

Black-Scholes with r = 0 and no dividend, inverted by bisection. r = 0 is
fine for a weekly: a 7% rate on 2 days of a 1% option is far below the
tick. Bisection, not Newton, because vega goes to nothing on a deep OTM
strike and Newton then walks off to a silly number.
*/
function erf(x) {
    const s = x < 0 ? -1 : 1;
    x = Math.abs(x);
    const t = 1 / (1 + 0.3275911 * x);
    const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t
        - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
    return s * y;
}
function normCdf(x) { return 0.5 * (1 + erf(x / Math.SQRT2)); }

function bsPrice(type, S, K, T, v) {
    if (!(S > 0) || !(K > 0) || !(T > 0) || !(v > 0)) return 0;
    const sd = v * Math.sqrt(T);
    const d1 = (Math.log(S / K) + 0.5 * sd * sd) / sd;
    const d2 = d1 - sd;
    return type == 'CE'
        ? S * normCdf(d1) - K * normCdf(d2)
        : K * normCdf(-d2) - S * normCdf(-d1);
}

// returns the IV as a fraction (0.142 = 14.2%), or null when the premium
// cannot come from any vol -- below intrinsic, zero bid, or past the cap
function impliedVol(type, S, K, T, price) {
    if (!(price > 0) || !(S > 0) || !(K > 0) || !(T > 0)) return null;
    const intrinsic = type == 'CE' ? Math.max(0, S - K) : Math.max(0, K - S);
    if (price <= intrinsic + 1e-6) return null;      // all intrinsic, no vol in it
    let lo = 0.005, hi = 5;
    if (bsPrice(type, S, K, T, hi) < price) return null;   // off the top of the scale
    for (let i = 0; i < 60; i++) {
        const mid = (lo + hi) / 2;
        if (bsPrice(type, S, K, T, mid) < price) lo = mid; else hi = mid;
    }
    const v = (lo + hi) / 2;
    return v > 0.0051 && v < 4.99 ? +v.toFixed(4) : null;
}

// days to expiry the same way autoStrikes counts them: today is 1, and half
// a day once the expiry afternoon starts
function daysToExpiry(expiry) {
    let D = dayjs(expiry).startOf('day').diff(dayjs().startOf('day'), 'day') + 1;
    if (D <= 1 && dayjs().hour() >= 12) D = 0.5;
    return D;
}

/*
Auto-strike: OTM strike = spot ± 0.6 × spot × IV × √(D/365), rounded to the
index's own strike step (50 NIFTY, 100 SENSEX, 25 MIDCPNIFTY, and so on).
+ for CE, − for PE.
D = calendar days to nearest expiry counting today as 1; 0.5 on expiry
afternoon (≥12:00 IST). IV from India VIX, fallback 0.13.
*/
async function autoStrikes(idx, spot, expiry) {
    let D = dayjs(expiry).startOf('day').diff(dayjs().startOf('day'), 'day') + 1;
    if (D <= 1 && dayjs().hour() >= 12) D = 0.5;
    let iv = 0.13, ivSource = 'fallback';
    try {
        const v = await kite.getLTP(["NSE:INDIA VIX"]);
        if (v["NSE:INDIA VIX"] && v["NSE:INDIA VIX"].last_price > 0) {
            iv = v["NSE:INDIA VIX"].last_price / 100;
            ivSource = 'India VIX';
        }
    } catch (e) { /* keep fallback */ }
    const dist = 0.6 * spot * iv * Math.sqrt(D / 365);
    const step = idx.strikeStep;
    return {
        iv: +iv.toFixed(4), ivSource, D, dist: Math.round(dist),
        ceStrike: Math.round((spot + dist) / step) * step,
        peStrike: Math.round((spot - dist) / step) * step,
    };
}

/*
Pick the index and its two strikes, and register them as the charted
tokens. This is what pressing Load does -- the page's /api/setup is a thin
wrapper over it, and headless mode calls it directly at startup and again
on a timer while flat, because nobody is there to press anything and spot
drifts away from the strike that was picked at 09:20.

Throws on a bad index or an unresolvable chain; the route turns that into a
400/500 and the headless loop just retries on its next pass.
*/
async function loadIndex(index, offsetArg, pick) {
    const indexKey = String(index || 'NIFTY').toUpperCase();
    const isAuto = String(offsetArg || '') == 'auto';
    const offset = isAuto ? 0 : (parseInt(offsetArg || '0', 10) || 0);
    const idx = INDICES[indexKey];
    if (!idx) throw new Error("index must be one of " + indexKeys().join(', '));

    const ltpData = await kite.getLTP([idx.spotKey]);
    const spot = ltpData[idx.spotKey].last_price;

    const yday = await yesterdayRange(idx.spotToken);
    let auto = null;
    let opts = resolveOptions(indexKey, spot, offset); // also gives nearest expiry for auto's D
    if (isAuto && opts) {
        /*
        Premium first, the IV distance only if the chain will not answer.
        The band comes from autoTrade.json so it can be moved without a
        code change; the defaults are the measured 15-25.
        */
        const apCfg = require('./autoPilot.js').readCfg();
        const lo = Number(apCfg.premLo) > 0 ? Number(apCfg.premLo) : 15;
        const hi = Number(apCfg.premHi) > lo ? Number(apCfg.premHi) : lo + 10;

        let byPrem = null;
        try { byPrem = await premiumStrikes(indexKey, spot, opts.expiry, lo, hi); }
        catch (e) { console.log(`⚠️ premium strike pick failed (${e.message}) -- falling back to the IV distance`); }

        if (byPrem) {
            auto = byPrem;
            opts = resolveOptions(indexKey, spot, 0, auto);
            console.log(`🎛 auto-strike ${indexKey} by premium ₹${lo}-${hi}: spot ${spot}`
                + ` → CE ${auto.ceStrike} @ ₹${auto.cePrem} / PE ${auto.peStrike} @ ₹${auto.pePrem}`
                + (auto.inBand ? '' : ' ⚠️ nothing listed inside the band, took the nearest'));
        } else {
            auto = await autoStrikes(idx, spot, opts.expiry);
            auto.by = 'iv';
            opts = resolveOptions(indexKey, spot, 0, auto);
            console.log(`🎛 auto-strike ${indexKey} by IV distance: spot ${spot}, IV ${auto.iv} (${auto.ivSource}), D ${auto.D}, dist ${auto.dist} → CE ${auto.ceStrike} / PE ${auto.peStrike}`);
        }
    }
    /*
    HAND-PICKED STRIKES (01/12/2026). The chart window can name the CE strike
    and the PE strike itself, instead of taking whatever the offset or the
    auto pick chose. A hand pick wins for that leg only -- the other leg keeps
    its auto/offset strike -- so one side can be aimed by hand while the other
    follows the premium band. resolveOptions snaps a strike that is not listed
    to the nearest one that trades, so a wrong number lands on a real contract
    instead of failing the Load.
    */
    const handCe = pick && Number(pick.ceStrike) > 0 ? Number(pick.ceStrike) : null;
    const handPe = pick && Number(pick.peStrike) > 0 ? Number(pick.peStrike) : null;
    if ((handCe != null || handPe != null) && opts && opts.ce && opts.pe) {
        const wantCe = handCe != null ? handCe : Number(opts.ce.strike);
        const wantPe = handPe != null ? handPe : Number(opts.pe.strike);
        opts = resolveOptions(indexKey, spot, 0, { ceStrike: wantCe, peStrike: wantPe }) || opts;
        console.log(`✋ hand-picked strikes ${indexKey}: CE ${wantCe}${handCe == null ? ' (auto)' : ''}`
            + ` / PE ${wantPe}${handPe == null ? ' (auto)' : ''}`);
    }

    if (!opts || !opts.ce || !opts.pe) throw new Error("could not resolve CE/PE instruments");

    /*
    How far out the auto pick actually landed, in strike steps from the
    ATM. Measured off the LOADED strike, not autoStrikes()'s ideal one:
    if that strike is not listed, resolveOptions snaps to the nearest
    one that is, and the honest answer is where the chart ended up.
    Positive = OTM (CE above the ATM, PE below it).
    */
    if (auto) {
        auto.atm = opts.atm;
        auto.step = idx.strikeStep;
        auto.ceSteps = Math.round((Number(opts.ce.strike) - opts.atm) / idx.strikeStep);
        auto.peSteps = Math.round((opts.atm - Number(opts.pe.strike)) / idx.strikeStep);
    }

    setChartedTokens([idx.spotToken, Number(opts.ce.instrument_token), Number(opts.pe.instrument_token)]);
    setRegimeToken(idx.spotToken);
    seedSpotSeries(regimeToken).catch(() => { });

    return {
        index: indexKey,
        // spotKey rides along so the page can build the Kite link for any index
        spot: { token: idx.spotToken, ltp: spot, yday, key: idx.spotKey, inside: yday ? (spot <= yday.high && spot >= yday.low) : null },
        auto,
        atm: opts.atm,          // the ATM at Load; the chart recomputes it live from spot
        step: idx.strikeStep,   // so the chart can count strikes away without hardcoding it
        expiry: opts.expiry,
        // where each leg's strike came from, so the page can say so honestly
        pickedBy: {
            ce: handCe != null ? 'hand' : (auto ? 'auto' : 'offset'),
            pe: handPe != null ? 'hand' : (auto ? 'auto' : 'offset'),
        },
        ce: { token: Number(opts.ce.instrument_token), tradingsymbol: opts.ce.tradingsymbol, strike: Number(opts.ce.strike), exchange: opts.ce.exchange, lot_size: opts.ce.lot_size },
        pe: { token: Number(opts.pe.instrument_token), tradingsymbol: opts.pe.tradingsymbol, strike: Number(opts.pe.strike), exchange: opts.pe.exchange, lot_size: opts.pe.lot_size },
    };
}

// Keep only the candles of the latest date in `data` (Kite returns oldest first).
function lastSession(data) {
    if (!data || data.length == 0) return [];
    const day = c => dayjs(c.date).format('YYYY-MM-DD');
    const last = day(data[data.length - 1]);
    return data.filter(c => day(c) == last);
}

async function yesterdayRange(spotToken) {
    const from = dayjs().subtract(10, 'day').format('YYYY-MM-DD HH:mm:ss');
    const to = dayjs().format('YYYY-MM-DD HH:mm:ss');
    const days = await kite.getHistoricalData(spotToken, 'day', from, to);
    const todayStr = dayjs().format('YYYY-MM-DD');
    const prior = days.filter(c => dayjs(c.date).format('YYYY-MM-DD') != todayStr);
    if (prior.length == 0) return null;
    const y = prior[prior.length - 1];
    return { high: y.high, low: y.low, date: dayjs(y.date).format('YYYY-MM-DD') };
}

/* =====================================================================
BUILT-IN GUARD -- this is simpleGuard.js, now living inside chartApp so
there is only ONE process to run (and only one KiteTicker / order_update
stream). Behaviour is unchanged:

1. On a BUY fill (order_update): record the actual fill price and place
   ONE resting SELL -- a LIMIT target at fill + targetPct%, or an SL at
   fill - slPct%, per guardSettings.json (a per-entry choice from the
   chart wins once).
2. Freeze a breach level at entry = lowest low of the last CANDLE_COUNT
   COMPLETED 1-min candles. Never recomputed while the position is open;
   the chart can drag it (POST /api/breach), which now applies instantly
   instead of within one refresh.
3. Every live tick: the moment LTP <= breach level, MODIFY that same
   resting order into a marketable LIMIT (never a second SELL -- Kite
   margin-checks a second resting SELL as a naked short and rejects it).

IMPORTANT: do NOT also run simpleGuard.js / stopLossGuard.js / targetGuard.js
as separate processes -- two guards would both place a target on the same
buy (duplicate SELL -> margin rejection). `pm2 delete simpleGuard`.
===================================================================== */

const GUARD_REFRESH_MS = 15000;    // positions/orders/level refresh
const CANDLE_COUNT = 3;            // completed candles forming the breach level

/*
WHICH CANDLE THE STOP HIDES UNDER -- a setting, not a constant any more
(user, 01/12/2026: "SL has to be a setting of below hourly candle or 3
minute candle below").

Only the SOURCE of the breach level changes. Everything after it is the
same: the stop is one tick under the level, the max-width cap still applies,
and the line the per-tick watcher uses is that same number, so a position
still carries exactly ONE stop.
*/
const SL_BASIS = {
    '1m3': { tf: 'minute',   min: 1,  count: CANDLE_COUNT, label: `${CANDLE_COUNT}-candle low` },
    '3m':  { tf: '3minute',  min: 3,  count: 1, label: '3-minute candle low' },
    '1h':  { tf: '60minute', min: 60, count: 1, label: 'hourly candle low' },
};
function slBasisOf(s) { return SL_BASIS[(s || {}).slBasis] || SL_BASIS['1m3']; }
function breachLabel(s) { return slBasisOf(s || readGuardSettings()).label; }
// is the guard allowed to act on its own? (the resting SL is placed either way)
function guardIsOn() { return readGuardSettings().guardOn !== false; }
const TARGET_ORDER_TAG = 'TGT50PCT';
const OPTION_EXCHANGES = ['NFO', 'BFO'];
const FIRST_ORDER_TTL_MIN = 15;

const GUARD_SETTINGS_FILE = path.join(__dirname, 'guardSettings.json');
const GUARD_DEFAULTS = {
    /*
    THE GUARD'S OWN ON/OFF (04/12/2026: "ur fuckin guard is causing me
    troubles switch it off . and needed if switch on fecility from front
    end. sl as usual").

    OFF does NOT mean an unprotected position. The resting exchange SL is
    still placed on every BUY fill and still re-placed if it goes missing
    -- "sl as usual". What stops is everything the guard does on its own
    while the trade is running:
      - the per-tick breach exit (LTP under the frozen level -> dump)
      - trailing the stop up
      - the partial at the resistance
      - the lock-profit question
      - the 1-minute / 2-minute time stop
      - the +% / +Rs book target
      - hard enforce (squaring off a buy made during a lock or day loss)
    So the exchange SL is the only thing that can close the trade, plus
    your own hand. Switched from the page; no restart.
    */
    guardOn: true,
    firstOrder: 'target', targetPct: 50, slPct: 2,
    partialPct: 50,       // share of the lot sold at the immediate resistance
    /*
    How the partial is taken:
      'app'      ONE SL at the exchange for the WHOLE position, and this app
                 sells the partial when price reaches the level. The entire
                 position is stopped exchange-side at all times.
      'exchange' the partial rests as a real LIMIT at the level and the SL
                 covers only the remainder. The partial then fills even if
                 this app is dead -- but the partial's half has no
                 exchange-side stop, which is exactly the hole that cost
                 INR 7,947 on 28/10. A missed profit-take costs nothing by
                 comparison, so 'app' is the default.
    */
    partialMode: 'app',
    trail: true,          // a cleared resistance becomes the new stop

    /*
    PROFIT LOCK LADDER -- ASKS, DOES NOT ACT.

    The user's rule (09/11/2026): "when the profit is 10% ask me to lock at
    least 5, or dismiss. 5% lower, starting from 10, 15, 20 etc -- put stop
    loss at that point."

    So the rungs are lockFrom, lockFrom+lockStep, ... and the stop offered
    at each one sits lockBehind under it:

        +10% reached -> offer a stop at  +5%
        +15% reached -> offer a stop at +10%
        +20% reached -> offer a stop at +15%

    Both numbers are percentages of the ENTRY premium, not of capital.

    Why it asks instead of acting. The ladder in maybeTrail is automatic
    because a cleared resistance is evidence -- price proved that level. A
    round percentage proves nothing about the chart; it is a money rule, and
    whether +5% is the right place to stand depends on where the next level
    is. So this one surfaces the number and the user decides. That is also
    why it is a separate ladder and not an extra rung inside maybeTrail.

    Nagging is the thing to avoid. One ask per rung, ever: answering it --
    lock OR dismiss -- retires that rung and every rung below it, so a
    dismiss at +10% goes quiet until +15%. The ask is also dropped the
    moment the stop is already at or above what it would offer, which is
    the usual case once maybeTrail has done its job.
    */
    /*
    THE GREEN TRAIL (15/12/2026, the user's words: "when the gain is more
    than 5% we first move SL to 5% and then onwards if its green candles we
    will raise it to green candles below. this must be an on off switch").
    Gain over greenTrailPct: the stop goes to entry + greenTrailPct. After
    that, every closed GREEN 1m candle lifts the stop to that candle's low
    minus one tick. Only ever up. Switch: greenTrail (the page's G-TRAIL chip).
    */
    greenTrail: true,
    greenTrailPct: 5,
    /*
    ROOM (16/12/2026). On 16/12 SENSEX 82500PE (entry 21.10) touched +5.2%,
    the stop jumped to 22.15 with the price at 22.2, the price fell back
    under it in the same second and the trade was sold at 21.75 -- a
    profit trade cut by its own trail. So the first lock waits until the
    price is this many % ABOVE the lock level (5% + 2% = about +7.1%).
    0 = the old behaviour.
    */
    greenTrailRoomPct: 2,
    /*
    CANDLE TRAIL (15/12/2026, asked for: "tailing sl on off shall place the
    trailing sl below last candles low -1 tick"). Separate from the green
    trail. ON: the stop sits one tick under the LOW of the last completed 1m
    candle, whatever its colour, and is moved to each new closed candle's
    low minus one tick. Only ever up, and only while it stays under the price.
    Switch: candleTrail (the page's C-TRAIL chip). Needs the guard ON.
    */
    candleTrail: false,
    /*
    STAY OR EXIT POPUP (28/12/2026, asked for: "this also shall be togglable
    along with time of waiting"). The page watches the held position; these
    numbers live here so every open window runs on the same ones.
    stayAsk false = no popup and no exit by it. stayAskSec = how long it waits
    for STAY before it exits. stayAskPct = the fall inside 4 seconds that opens
    it. stayRedSec = seconds after the fill before a red start is asked about.
    */
    stayAsk: true,
    stayAskSec: 4,
    stayAskPct: 5,
    stayRedSec: 10,
    /*
    The page's auto exit (15/12/2026): 3 or more sell warnings held this many
    seconds in a row sells the position. Switch and seconds since 28/12/2026.
    false = the red box still shows, nothing sells by itself.
    */
    autoExit: false,       // 28/12/2026: "make alert only" -- the box asks SELL NOW or WAIT
    autoExitSec: 30,
    /*
    PROFIT LOCK (21/12/2026, the user's words: "if its more than 30% profit
    trail sl to 20%"). Gain over profitLockAt %: the stop goes to entry +
    profitLockTo %. Then ("each 20 % then up , 10 % sl trail") every further
    profitLockStep % moves the stop again, the same gap behind: +30 -> +20,
    +50 -> +40, +70 -> +60. Step 0 = the first move only. No question asked,
    once per step, only ever up. So a stop dragged down by hand is left
    alone until the next step. Needs the guard ON.
    */
    profitLock: true,
    /*
    28/12/2026: "profit lock and book target give as warning". false = the
    level only raises an alert box and a phone message; the stop is not moved
    and nothing is sold. true = the old way, it acts by itself.
    */
    profitLockAuto: false,
    bookTargetAuto: false,
    profitLockAt: 30,
    profitLockTo: 20,
    profitLockStep: 20,
    lockAsk: true,        // ask to lock profit as the rungs are reached
    lockFrom: 10,         // first rung, % above entry
    lockStep: 5,          // a rung every this many %
    lockBehind: 5,        // the offered stop sits this many % under the rung
    levelGapPct: 2,       // ignore a resistance closer than this (inside the noise)
    levelMaxPct: 60,      // ignore one further than this (not a target, a dream)
    /*
    Where the resting exchange SL goes:
      'breach'  one TICK under the frozen CANDLE_COUNT-candle low -- the SAME
                level the per-tick watcher exits on, so a position carries
                exactly ONE stop. Two sources used to race and the exchange
                one always won: on 29/10 the frozen 3-candle low was 9.25 and
                the rested SL was an 8%-capped 10.30, which took the trade out
                1.05 above the level that was supposed to decide it.
      'level'   a tick under the immediate clustered support, no further
                fence than the slPct floor
      'pct'     flat slPct under entry

    */
    slMode: 'breach',
    /*
    WHICH CANDLE THE BREACH LEVEL COMES FROM -- see SL_BASIS above.

      '1m3'  min low of the last 3 completed 1-minute candles (the old
             behaviour, and still the default)
      '3m'   the low of the last completed 3-minute candle
      '1h'   the low of the last completed hourly candle

    A wide candle has no completed bar in the first minutes of the session.
    Yesterday's bar is not a stop for an option whose premium has moved
    overnight, so in that window the level falls back to the 1-minute one
    and says so in the log.
    */
    slBasis: '1m3',
    /*
    MAXIMUM STOP WIDTH -- back on the user's instruction of 06/11/2026.

    An 8% cap used to live here and was deleted on 29/10/2026, for a good
    reason: on expiry day the 3-candle low sat more than 8% under the close
    on about 65% of tradeable bars, so the cap was overriding the actual
    rule on two entries out of three. Worse, a capped stop lands ABOVE the
    level it was meant to hide under, so the 14:15 trade exited 1.05 above
    its own 9.25 line.

    25% is a different number, not the same mistake. On 06/11/2026 exactly
    1 fire out of 130 had a 3-candle low wider than 25% under entry, and
    across every logged day 15 out of 377 -- so this bites the few really
    wild bars and leaves the normal rule alone.

    The 29/10 race is handled, not ignored: when the cap bites,
    placeFirstOrder moves the frozen breach line ONTO the capped line, so
    the per-tick watcher and the resting exchange SL are still ONE number.
    A capped stop never hides under a level that the app is still watching
    lower down.

    0 switches the cap off. Must stay wider than slPct, else a "cap" would
    be the tightest stop in the file.
    */
    slMaxPct: 25,
    /*
    Quick scalp on a rising 1m bar: rest the TARGET first instead of the SL.
    A scalp taken while the candle is green is a momentum trade -- the race is
    to the exit, not to the stop. Applies ONLY to /api/quick with no explicit
    per-entry choice; the app-side breach line is armed either way, and a
    refused target still falls back to an SL.
    */

    /*
    TIME STOP -- see maybeTimeStop. 1 minute in and not clearly positive:
    half off. 2 minutes in and not green: all off. timeStop1Pct is what
    "clearly positive" means -- at least this % above entry at the 1-minute
    look; the 2-minute look is plain "above entry".
    */
    timeStop: true,
    /*
    The 60-second half is a separate switch from the 120-second all-off.
    30/11/2026: on a breakout the first minute is often still red while
    the move is building, so the half goes off and only a third of the
    position rides the thing you waited for. Turning the half off while
    keeping the 2-minute wall is a real setting, not a tweak.
    */
    timeStop1On: true,
    timeStop1Sec: 60,
    timeStop1Pct: 1,
    timeStop2Sec: 120,

    /*
    BOOK TARGET -- see maybeBookTarget. When ON, the moment an open entry
    is up bookTargetPct % over its fill (or bookTargetRs rupees on the
    position, whichever hits first), the whole position is booked at
    market through the normal exit path. Watched app-side on every tick,
    so the resting SELL stays the one resting order (the stop); no second
    exchange order is ever parked. 0 on either number switches that
    number off; both 0 with bookTarget true books nothing.
    */
    bookTarget: false,
    bookTargetPct: 5,
    bookTargetRs: 0
};
const PIVOT_WIN = 2;            // bars each side of a 1-min swing pivot
const LEVEL_CLUSTER_PCT = 0.75; // pivots within this % of each other are one level
/*
TRAIL CLEAR -- how far price must go ABOVE a resistance before that level
becomes the stop.

It used to be a flat 0.5%. That number is not small, it is meaningless: it
has to be read against how much the option moves in one minute, and that
changes completely by strike and by day. On 05/11/2026 the median 1-minute
high-low range on SENSEX 79800CE inside the 13:19-13:48 leg was 15.3% and
the 90th percentile was 38%. So 0.5% was about 30x tighter than one normal
breath. The level was cleared on the first tick, the stop snapped onto it,
and the very next wiggle took the trade out -- the two exits that day lasted
20 and 36 seconds on a move that ran 7x.

So the same trick the steep-candle gate uses: measure the option against
ITSELF. Clear = the median 1-minute high-low range of the last
TRAIL_CLEAR_WIN completed bars, floored and capped:

  - floor 0.5%  -- a dead strike with a 0.2% range keeps the old behaviour
  - cap 25%     -- a wild bar must not switch trailing off completely

A bigger clear is NOT a bigger risk. The 3-candle breach line is still
sitting under the trade the whole time; a slower trail only means the stop
stays at that line longer instead of jumping up onto a level price has
barely touched.
*/
const TRAIL_CLEAR_MIN_PCT = 0.5;
const TRAIL_CLEAR_MAX_PCT = 25;
const TRAIL_CLEAR_WIN = 20;     // completed 1-min bars behind the current one

function trailClearPct(tok) {
    const bars = minBarsFromSec(tok, TRAIL_CLEAR_WIN);
    // too early in the session to have a range: fall back to the old flat number
    if (bars.length < 6) return { pct: TRAIL_CLEAR_MIN_PCT, median: null, n: bars.length };
    const rng = bars
        .map(b => (b.open > 0 ? (b.high - b.low) / b.open * 100 : 0))
        .sort((a, b) => a - b);
    const med = rng[Math.floor(rng.length / 2)];
    const pct = Math.min(TRAIL_CLEAR_MAX_PCT, Math.max(TRAIL_CLEAR_MIN_PCT, med));
    return { pct: +pct.toFixed(2), median: +med.toFixed(2), n: rng.length };
}
const GUARD_STATE_FILE = dataFile('guardState.json');
const BREACH_OVERRIDE_FILE = dataFile('breachOverride.json');
const TRADE_LOG_FILE = dataFile('tradeLog.json');

const guardStartedAt = Date.now();

/*
EPS is not cosmetic. 9.2 / 0.05 is 183.99999999999997 in binary floating
point, so a plain Math.floor() pushed 1395 of the first 4000 exact tick
values a WHOLE TICK down -- a stop asked to sit at 9.20 rested at 9.15, and
which prices it happened to apply to was arbitrary. Nudge before truncating
so a value already on a tick stays on it.
*/
const TICK_EPS = 1e-9;
function roundDownToTick(v) { return +(Math.floor(v / TICK + TICK_EPS) * TICK).toFixed(2); }
// a target rounds UP so the locked profit is never less than targetPct
function roundUpToTick(v) { return +(Math.ceil(v / TICK - TICK_EPS) * TICK).toFixed(2); }

/*
What to place on a BUY fill -- editable from the dashboard, stored in
guardSettings.json. Read fresh at every placement so a change applies to
the NEXT fill with no restart.
*/
// the STAY / EXIT popup's numbers: lowest and highest allowed
const STAY_LIMITS = { stayAskSec: [1, 60], stayAskPct: [1, 50], stayRedSec: [1, 60], autoExitSec: [5, 300] };
function readGuardSettings() {
    const def = { ...GUARD_DEFAULTS };
    try {
        const s = { ...def, ...JSON.parse(fs.readFileSync(GUARD_SETTINGS_FILE, 'utf8')) };
        if (!['target', 'sl'].includes(s.firstOrder)) s.firstOrder = def.firstOrder;
        if (!(s.targetPct > 0 && s.targetPct <= 50)) s.targetPct = def.targetPct;
        if (!(s.slPct > 0 && s.slPct <= 50)) s.slPct = def.slPct;
        if (!(s.partialPct >= 0 && s.partialPct < 100)) s.partialPct = def.partialPct;
        if (!(s.levelGapPct >= 0 && s.levelGapPct <= 50)) s.levelGapPct = def.levelGapPct;
        if (!(s.levelMaxPct > 0 && s.levelMaxPct <= 300)) s.levelMaxPct = def.levelMaxPct;
        if (!['level', 'pct', 'breach'].includes(s.slMode)) s.slMode = def.slMode;
        if (!SL_BASIS[s.slBasis]) s.slBasis = def.slBasis;
        // 0 = cap off. Anything tighter than the slPct floor is not a cap, so drop it
        if (!(s.slMaxPct === 0 || (s.slMaxPct > s.slPct && s.slMaxPct <= 100))) s.slMaxPct = def.slMaxPct;
        if (!['app', 'exchange'].includes(s.partialMode)) s.partialMode = def.partialMode;
        s.trail = s.trail !== false;
        s.lockAsk = s.lockAsk !== false;
        // a rung ladder only means anything while behind < from, else the
        // "lock" would be at or above the rung price itself
        if (!(s.lockFrom > 0 && s.lockFrom <= 200)) s.lockFrom = def.lockFrom;
        if (!(s.lockStep > 0 && s.lockStep <= 100)) s.lockStep = def.lockStep;
        if (!(s.lockBehind > 0 && s.lockBehind < s.lockFrom)) s.lockBehind = def.lockBehind;
        s.profitLock = s.profitLock !== false;
        s.profitLockAuto = s.profitLockAuto === true;
        s.bookTargetAuto = s.bookTargetAuto === true;
        if (!(s.profitLockTo > 0 && s.profitLockTo < s.profitLockAt && s.profitLockAt <= 500)) {
            s.profitLockAt = def.profitLockAt; s.profitLockTo = def.profitLockTo;
        }
        if (!(s.profitLockStep >= 0 && s.profitLockStep <= 500)) s.profitLockStep = def.profitLockStep;
        s.stayAsk = s.stayAsk !== false;
        s.autoExit = s.autoExit === true;
        for (const [k, [lo, hi]] of Object.entries(STAY_LIMITS)) if (!(s[k] >= lo && s[k] <= hi)) s[k] = def[k];
        s.timeStop = s.timeStop !== false;
        s.timeStop1On = s.timeStop1On !== false;
        s.bookTarget = s.bookTarget === true;
        if (!(s.bookTargetPct >= 0 && s.bookTargetPct <= 200)) s.bookTargetPct = def.bookTargetPct;
        if (!(s.bookTargetRs >= 0)) s.bookTargetRs = def.bookTargetRs;
        return s;
    } catch (e) {
        return def;
    }
}

/*
Per-entry "what to place on this fill", written by setFirstOrderOverride
just before a BUY goes out. Read once and deleted, so it can never apply
to a second fill. An entry whose BUY was rejected and never filled is
retired by age instead.
*/
function takeFirstOrderOverride(token) {
    try {
        const ov = JSON.parse(fs.readFileSync(FIRST_ORDER_FILE, 'utf8'));
        const e = ov[Number(token)];
        if (!e) return null;
        // tolerate the plain-string form in case an old file is lying around
        const which = typeof e == 'string' ? e : e.which;
        const at = typeof e == 'string' ? null : e.at;
        delete ov[Number(token)];
        fs.writeFileSync(FIRST_ORDER_FILE, JSON.stringify(ov, null, 2));
        if (!['target', 'sl'].includes(which)) return null;
        if (at && dayjs().diff(dayjs(at), 'minute') > FIRST_ORDER_TTL_MIN) {
            console.log(`⏭ ignoring a ${FIRST_ORDER_TTL_MIN}min+ stale on-fill choice for token ${token} (its BUY never filled)`);
            return null;
        }
        return which;
    } catch (e) {
        return null;
    }
}

// instrument_token -> actual entry fill of the CURRENT lot (from the BUY
// order_update). Kite's position.average_price blends every buy of the day
// and must not be used.
const actualBuyPriceByToken = new Map();

// per-token caches the guard's tick check reads (kept current by guardRefresh)
const guardPositionByToken = new Map();
const guardRestingByToken = new Map();
const breachLevelByToken = new Map();
const breachSymbolByToken = new Map();

// a modify fired from an earlier tick is still in flight for this token
const exitInProgressByToken = new Set();

/*
01/12/2026 -- THE REVERSE SL BUG.
An exit was given by hand. That exit used up the resting SELL, so the next
guard pass saw "a long with no resting SELL" on a snapshot taken a moment
before the fill, and placed a FRESH SL SELL for the whole quantity. The exit
filled, the position went flat, and the leftover SL fired into a SHORT.

Fix: every SELL this process sends now goes through one gate. Just before the
order leaves, we re-read positions and orders and allow only the quantity that
is really held and not already covered by a resting SELL. Held nothing -> no
SELL goes out at all. So no exit of any kind can be followed by a reverse
order, and five duplicate SL sets can never add up to more than the position.

placeOrderInFreezeChunks is the single door every order goes through, so the
gate sits here and the call sites stay as they are.
*/

// token -> { at, qty } SELLs we sent in the last few seconds (Kite's order
// book can lag a second, and a lagged order looks like no cover at all)
const sellSentByToken = new Map();
// token -> { at, qty } the BUY that just filled. getPositions() may not show
// it yet, and a stale zero must never stop the first SL from going out.
const buyFilledByToken = new Map();
const SELL_MEMORY_MS = 25000;

/*
Mark a token as "being exited" for a while. Self-clearing, so a failed or
unfilled exit cannot keep the guard quiet for the rest of the day.
*/
const EXIT_HOLD_MS = 90000;
function holdExit(token) {
    const t = Number(token);
    exitInProgressByToken.add(t);
    setTimeout(() => exitInProgressByToken.delete(t), EXIT_HOLD_MS);
}

function noteSellSent(token, qty) {
    const t = Number(token);
    const prev = sellSentByToken.get(t);
    const live = prev && Date.now() - prev.at < SELL_MEMORY_MS ? prev.qty : 0;
    sellSentByToken.set(t, { at: Date.now(), qty: live + qty });
}

function noteBuyFilled(token, qty) {
    buyFilledByToken.set(Number(token), { at: Date.now(), qty });
    sellSentByToken.delete(Number(token));   // a new entry, old cover is gone
}

/*
How much of this symbol may still be sold: held now, minus what a resting
SELL already covers, minus what we sent in the last few seconds.
*/
async function sellableQty(tradingsymbol, token) {
    const t = Number(token);
    const [positions, orders] = await Promise.all([
        kiteRetry(() => kite.getPositions()),
        kiteRetry(() => kite.getOrders())
    ]);
    const pos = (positions.net || []).find(p => p.tradingsymbol == tradingsymbol);
    let held = pos && pos.quantity > 0 ? pos.quantity : 0;

    /*
    10/12/2026 -- WHY THE STOP DID NOT REST.

    This used to read `held = max(Kite, what we think we bought)`. A BUY
    that goes out in freeze chunks can have some chunks REJECTED (today:
    "Insufficient funds, margin required 125186, available 119572"), so
    the intent was 5785 and the real long was smaller. The SL was then
    sent for 5785, the extra was a NAKED SHORT to the exchange, and
    Zerodha refused it for 42.7 lakh of margin -- leaving the position
    with no stop at all.

    The memory now only covers the lag case: Kite shows nothing yet and
    the fill is seconds old. Once Kite reports a long, that number wins.
    Asking for less than is held is safe -- the next refresh tops it up.
    Asking for more gets the whole stop rejected.
    */
    const buy = buyFilledByToken.get(t);
    if (held <= 0 && buy && Date.now() - buy.at < SELL_MEMORY_MS) held = buy.qty;
    if (held <= 0) return 0;

    let covered = 0;
    for (const o of orders) {
        if (o.tradingsymbol != tradingsymbol) continue;
        if (o.transaction_type != "SELL") continue;
        if (!RESTING_ORDER_STATUSES.includes(o.status)) continue;
        covered += (o.quantity || 0) - (o.filled_quantity || 0);
    }
    const sent = sellSentByToken.get(t);
    if (sent && Date.now() - sent.at < SELL_MEMORY_MS) covered = Math.max(covered, sent.qty);

    return Math.max(0, held - covered);
}

/*
Same signature as the module it wraps. BUY orders pass straight through; an
option SELL is clamped to what is really sellable first.
*/
async function placeOrderInFreezeChunks(kiteArg, orderParams, lotSize, opts) {

    const sym = orderParams.tradingsymbol;
    // 10/12/2026: set by the hand-placed chart LIMIT order only. The rule
    // guard below is skipped for it, nothing else changes.
    const noVeto = !!(opts && opts.noVeto);
    const isOptionSell = orderParams.transaction_type == "SELL" &&
        OPTION_EXCHANGES.includes(orderParams.exchange || 'NFO');

    /*
    THE RULE GUARD (08/12/2026). Every F&O BUY from champ -- hand click,
    trigger, OI auto-buy, autopilot, short covering -- passes here. No
    overlay, no ticket, no waiver: a refused entry throws, a clamped one
    goes at the smaller size. Exits (SELLs) never come this way.
    */
    if (noVeto && ruleGuard && orderParams.transaction_type == "BUY") {
        const rg = ruleGuard.entryBlock();
        console.log(`✋ RULE GUARD SKIPPED for a hand LIMIT order: ${orderParams.quantity} ${sym}`
            + (rg ? ` — it would have refused: ${rg}` : ' — it was allowing this anyway'));
    }
    /*
    10/12/2026: the same two openings as the checklist -- a clear short
    covering fire, or a range breakout with volume on this strike. The rule
    guard is checked here as well as in noTradeChecks, so without this the
    waiver over there would be undone right at the order.
    */
    const openNow = ruleGuard && orderParams.transaction_type == "BUY"
        ? vetoOpenNow(orderParams.instrument_token || tokenBySymbol.get(sym)) : null;
    if (openNow) {
        const rg = ruleGuard.entryBlock();
        console.log(`\u{1F513} RULE GUARD STANDS ASIDE for ${orderParams.quantity} ${sym}: `
            + `${openNow.kind} ${openNow.age}m ago (${openNow.why})`
            + (rg ? ` — it would have refused: ${rg}` : ''));
    }
    if (!noVeto && !openNow && ruleGuard && orderParams.transaction_type == "BUY" &&
        OPTION_EXCHANGES.includes(orderParams.exchange || 'NFO')) {
        const lot = lotSize || lotSizeByToken.get(Number(orderParams.instrument_token || tokenBySymbol.get(sym))) || 1;
        const g = ruleGuard.checkEntry({ tradingsymbol: sym, quantity: orderParams.quantity, lotSize: lot });
        if (!g.allow) {
            console.log(`⛔ RULE GUARD refused BUY ${orderParams.quantity} ${sym}: ${g.reason}`);
            alertPhone('⛔ Entry refused', `${sym}: ${g.reason}`, { key: `rgbuy:${sym}:${Math.floor(Date.now() / 60000)}` }).catch(() => {});
            throw new Error(`⛔ RULE GUARD: ${g.reason}`);
        }
        if (g.qty != orderParams.quantity) {
            console.log(`🛡️ RULE GUARD: ${sym} ${g.notes.join('; ')}`);
            orderParams = { ...orderParams, quantity: g.qty };
        }
    }

    if (!isOptionSell) return placeChunksRaw(kiteArg, orderParams, lotSize);

    const token = Number(orderParams.instrument_token ||
        tokenBySymbol.get(sym) || 0);

    let allowed = null;
    try {
        allowed = await sellableQty(sym, token);
    } catch (e) {
        // could not check: keep the old behaviour rather than sit on an exit
        console.log(`⚠️ ${sym}: could not check the held quantity (${String(e.message || e).slice(0, 80)}) — sending the SELL as asked`);
    }

    if (allowed != null) {
        if (allowed <= 0) {
            console.log(`🛡️ BLOCKED a SELL of ${orderParams.quantity} ${sym}: nothing is held and uncovered right now (this is the reverse-SL guard)`);
            await alertPhone('🛡️ Reverse SELL blocked',
                `${sym}: the app tried to sell ${orderParams.quantity} but nothing is held and uncovered. No order was sent.`,
                { key: `revsell:${sym}:${Date.now()}` }).catch(() => {});
            return [];
        }
        if (allowed < orderParams.quantity) {
            console.log(`🛡️ ${sym}: SELL asked for ${orderParams.quantity}, only ${allowed} is held and uncovered — sending ${allowed}`);
            orderParams = { ...orderParams, quantity: allowed };
        }
    }

    /*
    A SELL refused for funds is the one rejection that must not be left
    alone: it means the quantity asked for was bigger than the long, so
    the exchange priced it as a fresh short. Read the real held quantity
    again -- no memory, no guessing -- and send the stop once more at that
    size, so the position is never left bare.
    */
    try {
        const ids = await placeChunksRaw(kiteArg, orderParams, lotSize);
        if (token) noteSellSent(token, orderParams.quantity);
        return ids;
    } catch (e) {
        const why = String(e.message || e);
        if (!/insufficient funds|margin/i.test(why)) throw e;
        let real = 0;
        try {
            const positions = await kiteRetry(() => kite.getPositions());
            const pos = (positions.net || []).find(p => p.tradingsymbol == sym);
            real = pos && pos.quantity > 0 ? pos.quantity : 0;
        } catch (e2) { /* fall through to the throw below */ }
        if (!(real > 0) || real >= orderParams.quantity) throw e;
        console.log(`🛡️ ${sym}: SELL of ${orderParams.quantity} refused for margin `
            + `(${why.slice(0, 90)}) — the real long is ${real}, re-sending the stop at ${real}`);
        const ids = await placeChunksRaw(kiteArg, { ...orderParams, quantity: real }, lotSize);
        if (token) noteSellSent(token, real);
        return ids;
    }
}

// tokens the guard needs ticks for (an open position), so setChartedTokens
// never unsubscribes one
const guardTokens = new Set();

function subscribeGuard() {
    const toks = [...guardTokens];
    if (toks.length == 0) return;
    try {
        ticker.subscribe(toks);
        ticker.setMode(ticker.modeFull, toks);
    } catch (e) { console.log('⚠️ guard subscribe failed', e.message || e); }
}

function guardSubscribeToken(token) {
    const t = Number(token);
    if (guardTokens.has(t)) return;
    guardTokens.add(t);
    try {
        ticker.subscribe([t]);
        ticker.setMode(ticker.modeFull, [t]);
        console.log(`📡 guard subscribed to token ${t}`);
    } catch (e) { console.log('⚠️ guard subscribe failed', e.message || e); }
}

// guardState.json is no longer needed to talk to another process, but it is
// kept as the on-disk record of the frozen levels (handy when debugging, and
// read by anything else that still looks at it).
function writeGuardState() {
    try {
        const levels = {};
        for (const [t, lvl] of breachLevelByToken) {
            levels[t] = { level: lvl, tradingsymbol: breachSymbolByToken.get(t) || '' };
        }
        fs.writeFileSync(GUARD_STATE_FILE, JSON.stringify({ updated: new Date().toISOString(), levels }, null, 2));
    } catch (e) { console.log('⚠️ guardState write failed', e.message || e); }
}

/*
A level dragged on the chart wins over the frozen one. POST /api/breach now
sets it in memory immediately; this re-read only matters after a restart
mid-trade, where the level would otherwise re-freeze and lose the drag.
*/
function applyBreachOverrides() {
    let ov;
    try { ov = JSON.parse(fs.readFileSync(BREACH_OVERRIDE_FILE, 'utf8')); } catch (e) { return; }
    let changed = false;
    for (const [tok, lvl] of Object.entries(ov)) {
        const token = Number(tok), level = Number(lvl);
        if (!guardPositionByToken.has(token) || !(level > 0)) continue;
        if (breachLevelByToken.get(token) != level) {
            breachLevelByToken.set(token, level);
            console.log(`✏️ Breach level set from chart for ${breachSymbolByToken.get(token) || token}: ${level}`);
            changed = true;
        }
    }
    if (changed) writeGuardState();
}

function saveBreachOverride(token, level) {
    try {
        let ov = {};
        try { ov = JSON.parse(fs.readFileSync(BREACH_OVERRIDE_FILE, 'utf8')); } catch (e) { }
        ov[Number(token)] = +Number(level).toFixed(2);
        fs.writeFileSync(BREACH_OVERRIDE_FILE, JSON.stringify(ov, null, 2));
    } catch (e) { console.log('⚠️ breachOverride write failed', e.message || e); }
}

// the override must not outlive its trade: a re-entry freezes a fresh level
function clearBreachOverride(token) {
    try {
        if (!fs.existsSync(BREACH_OVERRIDE_FILE)) return;
        const ov = JSON.parse(fs.readFileSync(BREACH_OVERRIDE_FILE, 'utf8'));
        if (token == null) {
            if (Object.keys(ov).length > 0) fs.writeFileSync(BREACH_OVERRIDE_FILE, '{}');
            return;
        }
        if (ov[token] != null) { delete ov[token]; fs.writeFileSync(BREACH_OVERRIDE_FILE, JSON.stringify(ov, null, 2)); }
    } catch (e) { /* no file yet */ }
}

/* ---------------------------------------------------------------------
POST-TRADE REVIEW + STOP-LOSS LOCKOUT

Every close produces a record rich enough to answer "why did that go
wrong?" without reading the chart again, so the page can throw a full-page
review up the moment a trade ends:

- how the trade was exited (target / SL order / guard breach / manual /
  price trigger),
- how far it ran in your favour before it died (MFE) and how much heat it
  took (MAE) -- tracked tick by tick from the entry fill,
- how long it was held, and how far the guard level sat under entry,
- a verdict naming the part that actually failed (entry, exit, level,
  timing) rather than just the number.

And the rule a quick-entry/quick-exit buyer breaks most: re-entering
straight after the last trade. EVERY exit -- stop, target, EXIT button,
quick S100, price trigger -- locks NEW entries for LOCKOUT_MIN minutes
(noTrade.json lockAllExits). Exits are never blocked: you can always
close what you are holding.

Only one thing opens it early, and it is a number, not a mood: the trade
that just closed made at least ultraPosPct NET of the money put in. See
ultraPositive(). That single bar governs all three ways out --

  - the dashboard clear button (refuses with 423 and says the number),
  - Claude's review, which may always lengthen the lock but may only
    shorten it on an ultra-positive exit,
  - nothing else. There is no override.

LOCKOUT_MIN is the opening bid. reviewLockout() asks Claude to judge the
exit and it may extend it freely, or cut it (0..30 min) on an
ultra-positive trade. See claudeLock.js. If that call cannot run,
LOCKOUT_MIN stands.
--------------------------------------------------------------------- */

// 5 minutes, cut from 10 on 07/12/2026 on the user's own instruction. Ten
// minutes was long enough to miss the re-entry on a fast leg; five still
// breaks the revenge click, which is all this lock is for. Claude's review
// can still extend it up to 30.
const LOCKOUT_MIN = 5;
const LOCK_FILE = dataFile('tradeLock.json');

// token -> live picture of the open trade, from its BUY fill onward
const tradeCtxByToken = new Map();

// token -> {reason, detail, at}: set by whichever code path is about to
// cause the exit, read when the SELL fill lands
const exitReasonByToken = new Map();
const EXIT_REASON_TTL_MS = 5 * 60 * 1000;

const EXIT_LABELS = {
    target_hit: 'target hit',
    book_target: 'target booked by the app (over break-even)',
    sl_hit: 'SL order triggered',
    guard_breach: 'guard breach (candle low broken)',
    manual_exit: 'manual EXIT button',
    stay_timeout: 'STAY popup: no answer in time',
    stay_exit: 'EXIT pressed in the STAY popup',
    auto_exit: 'auto exit: 3 or more sell warnings',
    warn_exit: 'EXIT pressed in the warning box',
    quick_sell: 'quick S50/S100',
    trigger_sell: 'price-trigger SELL',
    hard_enforce: 'squared off by the guard (entry past the walls)',
    time_stop_half: 'time stop: not clear positive at 1 min — half off',
    time_stop: 'time stop: not green at 2 min — all off',
    unknown: 'closed'
};
// the two that mean "you were stopped out" -> lockout
const STOP_REASONS = ['sl_hit', 'guard_breach'];
/*
The two that mean "the target paid": the resting LIMIT target filling at the
exchange, and the app firing the sell itself once the +% over break-even is
touched. Counted together because to the day they are the same event --
the trade ended where it was meant to end (11/12/2026, the user's
instruction: "need number of sl hit and number of tgt hit also have t be
shown").
*/
const TARGET_REASONS = ['target_hit', 'book_target'];

// the reasons a page may give with /api/exit
const PAGE_EXIT_REASONS = ['manual_exit', 'stay_timeout', 'stay_exit', 'auto_exit', 'warn_exit'];

let lockUntil = 0, lockWhy = null;

/*
THE COMPULSORY BREAK (11/12/2026, the user's instruction: "compulsary break
of 5 minute srequired after tarded").

The 5 minute lockout could always be opened early: an ultra positive exit
cleared it, by hand from the dashboard or by the Claude review. The BREAK
cannot be opened at all. Every exit -- SL, target, manual, green or red --
stamps `breakUntil` five minutes ahead, and nothing in this file lifts it:
unlockTrading() refuses, the dashboard clear button refuses, and the
review's "no lock" answer is held off until it runs out.

It is a floor under the lock, not a second lock. The lock can still be
longer than the break; it can never end sooner.
*/
const BREAK_MIN = 5;
let breakUntil = 0, breakWhy = null;

function breakLeftMs() { return Math.max(0, breakUntil - Date.now()); }
function breakIsOn() { return breakLeftMs() > 0; }

function startBreak(why) {
    breakUntil = Date.now() + BREAK_MIN * 60000;
    breakWhy = why;
    saveLock();
    console.log(`⏸️ COMPULSORY BREAK ${BREAK_MIN} min — ${why}. Nothing clears this one.`);
}

/* ================== THE STANDING ALERT (the warning box) ==================
11/12/2026, the user's instructions: "closed means in alett wqwrning box",
"also break after closing below buy price or sl , the same warning shall
come in open in new tab also", "write if there is no trade dont force
trade".

The post-trade review window is thrown up by the LIVE `trade_closed` push,
so a tab opened after the event knew nothing about it. This is the same
warning held on the server instead: it rides on lockInfo(), so /api/lock
paints it on a fresh tab, on a reload and on the second screen, for as long
as the break runs.

It only talks. No backdrop, nothing disabled, every EXIT button keeps
working while it is up -- the same rule as the break reminder.
========================================================================= */
let standAlert = null;   // {id, kind, token, head, symbol, why, points[], until}

function alertInfo() {
    if (!standAlert) return null;
    if (standAlert.until && standAlert.until <= Date.now()) { standAlert = null; return null; }
    const left = standAlert.until ? Math.max(0, standAlert.until - Date.now()) : 0;
    return { ...standAlert, secondsLeft: Math.ceil(left / 1000) };
}

/*
Trades done against the day's cap (11/12/2026: "alos show against decison
of 10 trades how much i traded"). It goes in the box and in the review
window, because the count is the one number that decides whether the day
is over.
*/
/*
What a B100 / B50 press pays, as a percent of the LTP (11/12/2026). Kept
in noTrade.json so it is one number in one file, like every other entry
setting. Clamped to a sane band: a price under half the LTP or over twice
it is a typo, not a decision.
*/
function quickBuyPct() {
    const v = Number(readNoTrade().quickBuyPct);
    if (!(v > 0)) return 99;
    return Math.min(200, Math.max(50, v));
}

function tradeCount() {
    try {
        const st = todayStats(), cap = readNoTrade().maxTradesPerDay || 0;
        const trades = st.trades || 0;
        return { trades, cap, left: Math.max(0, cap - trades), allDay: st.tradesAllDay };
    } catch (e) { return { trades: 0, cap: 0, left: 0 }; }
}

function raiseAlert(a) {
    standAlert = Object.assign({
        id: Date.now(),
        at: Date.now(),
        // it lives as long as the break does; the page gives it one more
        // minute on screen and then takes it down by itself
        until: breakIsOn() ? breakUntil : Date.now() + 60000,
        count: tradeCount()
    }, a);
    saveLock();
    broadcast({ type: 'alert', alert: alertInfo(), lock: lockInfo() });
    console.log(`⚠️ WARNING BOX — ${a.head}: ${a.why}`);
}

/* ============ CLOSED BELOW THE BUY PRICE, OR BELOW THE STOP ============
11/12/2026, the user's instruction: "also break after closing below buy
price or sl".

Not a tick dipping under -- a 1-minute candle CLOSING under. Two ways,
both while the position is still open:

  - closed under the buy price: on the minute the trade is under water,
    not on a wick. The entry has not worked.
  - closed under the stop: the stop basis itself has broken. The resting
    exchange SL is the real exit; this only says it out loud.

Both arm the same compulsory 5 minute break and the same warning box.

One candle fires at most one alert: the bar's own timestamp is the key, so
a hundred ticks inside the minute cannot repeat it, and while the break
from this position is still running the same reading does not come again.
======================================================================= */
const closeBelowBar = new Map();   // token -> the bar time already judged

function checkCloseBelow(token, position) {
    const tok = Number(token);
    const ctx = tradeCtxByToken.get(tok);
    if (!ctx || !(ctx.entry > 0)) return;

    const bars = minBarsFromSec(tok, 1);
    const bar = bars[bars.length - 1];
    if (!bar) return;
    if (closeBelowBar.get(tok) == bar.time) return;
    closeBelowBar.set(tok, bar.time);

    const stop = breachLevelByToken.get(tok);
    const underBuy = bar.close < ctx.entry;
    const underStop = stop != null && bar.close < stop;
    if (!underBuy && !underStop) return;

    const kind = underStop ? 'below_sl' : 'below_buy';
    // the same reading on the same position, while its break still runs,
    // is not news
    if (breakIsOn() && standAlert && standAlert.token == tok && standAlert.kind == kind) return;

    const sym = position.tradingsymbol || ctx.tradingsymbol;
    const pct = (bar.close - ctx.entry) / ctx.entry * 100;
    const why = underStop
        ? `${hhmmIst(bar.time)} candle CLOSED ${fmtRs(bar.close)} — under the stop ${fmtRs(stop)}. The stop basis itself has broken, not a wick.`
        : `${hhmmIst(bar.time)} candle CLOSED ${fmtRs(bar.close)} — under your buy ${fmtRs(ctx.entry)} (${pct.toFixed(1)}%). On the minute, the entry has not worked.`;

    startBreak(underStop ? `closed under the stop on ${sym}` : `closed under the buy price on ${sym}`);

    let after = null;
    try { after = postExitRead(tok, sym, bar.close); }
    catch (e) { console.log('⚠️ close-below read failed —', e.message || e); }

    raiseAlert({
        kind, token: tok,
        head: underStop ? '⚠ CLOSED UNDER THE STOP' : '⚠ CLOSED UNDER YOUR BUY PRICE',
        symbol: sym,
        why,
        points: (after && after.points) || [],
        after
    });
}

/*
When the last entry actually FILLED. Set in placeFirstOrder(), which every
entry path funnels through on its BUY fill, so there is exactly one writer
and no path can forget to update it. The impulse gate reads it.
*/
let lastEntryAt = 0, lastEntrySym = null;

// the review the page re-opens with its "last trade" button
let lastClosedTrade = null;

/* ================= THE POST-EXIT CHECK (the break window) =================
11/12/2026, the user's instruction: "need a window after a trade sl or
target . check the chart structure , check the candle below", with
"compulsary break of 5 minute srequired after tarded".

What it answers, on the strike that just closed, the moment it closes:

  1. THE CHART STRUCTURE -- the last 10 closed 1-minute candles. Is it
     making higher highs and higher lows, lower highs and lower lows, or
     neither; and did the last candle close under the low of the three
     before it (the same 3-candle low the stop rests on). That one line is
     the difference between "the trend is still up, I was shaken out" and
     "the trend turned, re-entry is a donation".

  2. THE CANDLE BELOW -- the nearest closed candle that sits fully under
     the price now. That is the first shelf price has to lean on: how far
     under it is, in rupees and in average candles, whether it closed green
     or red, and where its low is. No candle below means there is no shelf
     at all in the last 10 minutes.

Everything is read off our own 5-second buckets, so it needs no Kite call
and cannot slow the SELL fill down. No opinion is faked: a field that is
not known comes back null and the window says so.
======================================================================== */
function minBarsFromSec(tok, count) {
    const arr = secCandles.get(Number(tok));
    if (!arr || !arr.length) return [];
    const cur = Math.floor(Date.now() / 60000) * 60;
    const byMin = new Map();
    for (const c of arr) {
        const m = Math.floor(c.time / 60) * 60;
        if (m >= cur) continue;                 // the forming minute is not a candle yet
        const b = byMin.get(m);
        if (!b) byMin.set(m, { time: m, open: c.open, high: c.high, low: c.low, close: c.close });
        else {
            b.high = Math.max(b.high, c.high);
            b.low = Math.min(b.low, c.low);
            b.close = c.close;
        }
    }
    return [...byMin.values()].sort((a, b) => a.time - b.time).slice(-count);
}

function hhmmIst(sec) {
    return dayjs.unix(sec).format('HH:mm');
}

function postExitRead(token, sym, exitPrice) {
    const tok = Number(token);
    const bars = minBarsFromSec(tok, 10);
    const ltp = lastLtpByToken.get(tok) || exitPrice || null;
    const out = {
        tradingsymbol: sym || null,
        ltp,
        bars: bars.map(b => ({ time: b.time, hhmm: hhmmIst(b.time), open: b.open, high: b.high, low: b.low, close: b.close })),
        avgSize: null,
        structure: { trend: 'unknown', text: 'not enough candles to read the structure yet', broke3: null },
        below: null,
        points: []
    };
    if (bars.length < 3 || !(ltp > 0)) return out;

    const sizes = bars.map(b => b.high - b.low).filter(v => v > 0);
    const avg = sizes.length ? sizes.reduce((a, v) => a + v, 0) / sizes.length : 0;
    out.avgSize = avg || null;
    const inCandles = d => (avg > 0 ? d / avg : null);

    // ---- 1. the structure, off the last three closed candles ----
    const l3 = bars.slice(-3);
    const upH = l3[2].high > l3[1].high && l3[1].high > l3[0].high;
    const upL = l3[2].low > l3[1].low && l3[1].low > l3[0].low;
    const dnH = l3[2].high < l3[1].high && l3[1].high < l3[0].high;
    const dnL = l3[2].low < l3[1].low && l3[1].low < l3[0].low;
    let trend = 'sideways', text = '';
    if (upH && upL) { trend = 'up'; text = 'higher highs and higher lows — the structure is still UP, the stop took you out inside an uptrend'; }
    else if (dnH && dnL) { trend = 'down'; text = 'lower highs and lower lows — the structure has TURNED DOWN, a fresh long here is against it'; }
    else if (upH || upL) { trend = 'sideways'; text = 'part higher, part not — the structure is unclear, no trend to lean on'; }
    else if (dnH || dnL) { trend = 'sideways'; text = 'part lower, part not — the structure is unclear and leaning down'; }
    else text = 'flat highs and lows — chop, the worst place to pay the spread again';

    // the same 3-candle low the stop rests on: did the last candle close under it
    let broke3 = null;
    if (bars.length >= 4) {
        const prior = bars.slice(-4, -1);
        const low3 = Math.min(...prior.map(b => b.low));
        broke3 = bars[bars.length - 1].close < low3;
        out.structure.low3 = low3;
    }
    out.structure = { trend, text, broke3, low3: out.structure.low3 };

    // ---- 2. the candle below: the nearest closed candle fully under the price ----
    const lastBar = bars[bars.length - 1];
    out.insideLast = ltp <= lastBar.high && ltp >= lastBar.low;
    for (let i = bars.length - 1; i >= 0; i--) {
        const b = bars[i];
        if (b.high < ltp) {
            const gap = ltp - b.high;
            out.below = {
                hhmm: hhmmIst(b.time), time: b.time,
                open: b.open, high: b.high, low: b.low, close: b.close,
                green: b.close >= b.open,
                gap, gapPct: (gap / ltp) * 100,
                candles: inCandles(gap),
                toLow: ltp - b.low,
                toLowPct: ((ltp - b.low) / ltp) * 100,
                bars_back: bars.length - 1 - i
            };
            break;
        }
    }

    // ---- what it all means, in the words the window prints ----
    out.points.push(`structure: ${text}.`);
    if (broke3 === true) out.points.push(`the last candle CLOSED under the 3-candle low (${fmtRs(out.structure.low3)}) — that is the stop basis itself breaking, not a wick.`);
    else if (broke3 === false) out.points.push(`the last candle held above the 3-candle low (${fmtRs(out.structure.low3)}) — the structure is not broken on a closing basis.`);
    if (out.below) {
        const b = out.below;
        const cs = b.candles == null ? '' : ` (${b.candles.toFixed(1)} candles)`;
        out.points.push(`the candle below is ${b.hhmm}, ${b.green ? 'GREEN' : 'RED'}: its high ${fmtRs(b.high)} is ${b.gapPct.toFixed(1)}% under the price${cs}, its low ${fmtRs(b.low)} is ${b.toLowPct.toFixed(1)}% under.`);
        out.points.push(b.green
            ? `a green candle below is the first shelf price can stand on — a re-entry has something to put the stop under.`
            : `a red candle below is not support, it is the last leg of the fall — the stop under it is wide and it has already failed once.`);
    } else {
        out.points.push(`there is NO candle below in the last ${bars.length} minutes — the price is under the whole lot, so there is nothing to put a stop under.`);
    }
    if (out.insideLast) out.points.push(`the price is sitting inside the last candle's range — that is the middle of the move, the worst entry in it.`);
    out.points.push(`break: ${BREAK_MIN} minutes, compulsory. Watch the next candles close before you touch anything.`);
    return out;
}

function fmtRs(v) {
    return v == null ? '—' : '₹' + Number(v).toFixed(2);
}

/*
THE LOSS BREAK (15/12/2026: "loss break non negotiable is 10 % of starting
capital"). The starting capital is fixed ONCE a day from Kite's opening
balance and kept in dayCapital.json, so a restart or a mid-day deposit does
not move the line. Hit = today's NET realised loss >= lossBreakPct of it.
*/
const DAY_CAP_FILE = path.join(__dirname, MOCK ? 'mock-dayCapital.json' : 'dayCapital.json');
let dayCap = (() => { try { return JSON.parse(fs.readFileSync(DAY_CAP_FILE, 'utf8')) || {}; } catch (e) { return {}; } })();

async function fixDayCapital() {
    const today = dayjs().format('YYYY-MM-DD');
    if (dayCap.date == today && dayCap.rs > 0) return;
    if (!kite) return;
    try {
        const m = await kite.getMargins();
        const eq = (m && m.equity) || {};
        const ob = Number(eq.available && eq.available.opening_balance) || 0;
        const net = Number(eq.net) || 0;
        const rs = ob > 0 ? ob : net;
        if (!(rs > 0)) return;
        dayCap = { date: today, rs: +rs.toFixed(2), src: ob > 0 ? 'opening_balance' : 'net', at: new Date().toISOString() };
        fs.writeFileSync(DAY_CAP_FILE, JSON.stringify(dayCap, null, 2));
        console.log(`\u{1F9EE} starting capital for ${today}: \u20B9${dayCap.rs} (${dayCap.src})`);
    } catch (e) { console.log('\u26A0\uFE0F starting capital read failed', e.message || e); }
}

function lossBreak(nt, stats) {
    const s = nt || readNoTrade();
    const st = stats || todayStats();
    const pct = Number(s.lossBreakPct) > 0 ? Number(s.lossBreakPct) : 10;
    const today = dayjs().format('YYYY-MM-DD');
    const fromKite = dayCap.date == today && dayCap.rs > 0;
    const capital = fromKite ? dayCap.rs : (Number(s.startCapital) || 0);
    const limit = capital > 0 ? Math.round(capital * pct / 100) : 0;
    const on = s.lossBreakHard !== false;
    // one-time reset by the user (21/12/2026): count the loss from resetAt;
    // dayCapital.json then holds the re-based capital and pnlBase
    const base = fromKite && dayCap.pnlBase != null ? Number(dayCap.pnlBase) : 0;
    const pnl = +(st.pnl - base).toFixed(2);
    return { on, pct, capital, src: fromKite ? dayCap.src : (capital ? 'startCapital' : null),
             limit, pnl, dayPnl: st.pnl, resetAt: fromKite ? dayCap.resetAt || null : null,
             hit: on && limit > 0 && pnl <= -limit };
}

/*
THE SOUND SWITCHES (28/12/2026). One file for every window: the page posts a
change to /api/sounds and gets the whole set back on every /api/lock read.
Only what was changed is stored; the defaults live in SOUND_TYPES on the page.
*/
const SOUND_FILE = dataFile('soundSettings.json');
function readSounds() {
    let s = {};
    try { s = JSON.parse(fs.readFileSync(SOUND_FILE, 'utf8')) || {}; } catch (e) { }
    return { types: s.types || {}, lockQuiet: s.lockQuiet !== false, lockKeepPos: s.lockKeepPos !== false };
}
function writeSounds(patch) {
    const s = readSounds();
    for (const k of ['lockQuiet', 'lockKeepPos']) if (typeof patch[k] == 'boolean') s[k] = patch[k];
    for (const [k, v] of Object.entries(patch.types || {})) {
        if (/^[a-zA-Z0-9]{1,20}$/.test(k) && typeof v == 'boolean') s.types[k] = v;
    }
    fs.writeFileSync(SOUND_FILE, JSON.stringify(s, null, 2));
    return s;
}

function lockInfo() {
    const left = Math.max(0, lockUntil - Date.now());
    const info = {
        locked: left > 0,
        until: lockUntil || null,
        secondsLeft: Math.ceil(left / 1000),
        minutes: LOCKOUT_MIN,
        why: left > 0 ? lockWhy : null
    };
    /*
    Whether the clear button can do anything, decided here rather than on
    the page: a button that looks live and then returns 423 teaches you to
    keep clicking it. Guarded because lockInfo() is also called before
    readNoTrade/ultraPositive exist in the module's own startup order.
    */
    if (left > 0) {
        try {
            const u = ultraPositive(lastClosedTrade);
            info.canClear = u.ultra;
            info.clearWhy = u.why;
            info.netPct = u.pct;
            info.needPct = u.need;
        } catch (e) { info.canClear = false; info.clearWhy = 'not known yet'; }
    } else {
        info.canClear = false;
    }
    // the compulsory break: reported on its own, and it wins over canClear
    info.breakOn = breakIsOn();
    info.breakMinutes = BREAK_MIN;
    info.breakSecondsLeft = Math.ceil(breakLeftMs() / 1000);
    info.breakWhy = info.breakOn ? breakWhy : null;
    // the warning box, held here so a tab opened after the event gets it
    info.alert = alertInfo();
    /*
    THE COUNT AND THE HARD LOCK RIDE ALONG (11/12/2026: "lock in the open
    new tab window also", "pause between trades in open new winow also").
    Every tab polls /api/lock and gets every lock push, so a chart-only tab
    opened with the new-tab button holds the same two facts as the main
    page: how many of the day's trades are gone, and whether the day is
    shut.
    */
    try {
        const nt = readNoTrade();
        info.count = tradeCount();
        info.capHard = nt.capHard !== false;
        info.capLocked = info.capHard && info.count.cap > 0
            && (info.count.allDay != null ? info.count.allDay : info.count.trades) >= info.count.cap;
    } catch (e) { info.capLocked = false; }
    try { info.lossLock = lossBreak(); } catch (e) { info.lossLock = null; }
    // the rule guard has stopped the day (cap, losses, 10:00 rule): the page
    // uses it to hold its sounds. Entries are refused elsewhere, not by this.
    try { info.dayStopped = !!(ruleGuard && ruleGuard.status().stopped); } catch (e) { info.dayStopped = false; }
    info.sounds = readSounds();
    if (info.breakOn) {
        info.canClear = false;
        info.clearWhy = `compulsory ${BREAK_MIN} min break — ${info.breakSecondsLeft}s left, nothing opens it`;
    }
    return info;
}

function saveLock() {
    try { fs.writeFileSync(LOCK_FILE, JSON.stringify({ until: lockUntil, why: lockWhy, breakUntil, breakWhy, alert: standAlert }, null, 2)); }
    catch (e) { console.log('⚠️ lock save failed', e.message || e); }
}

// a restart must not hand back the entries the lockout was protecting you from
function loadLock() {
    try {
        const d = JSON.parse(fs.readFileSync(LOCK_FILE, 'utf8'));
        if (d.until > Date.now()) {
            lockUntil = d.until; lockWhy = d.why;
            console.log(`\u{1F512} trading still locked for ${lockInfo().secondsLeft}s (${lockWhy})`);
        }
        // a restart in the middle of the break does not hand the break back
        if (d.breakUntil > Date.now()) {
            breakUntil = d.breakUntil; breakWhy = d.breakWhy;
            console.log(`⏸️ compulsory break still running for ${Math.ceil(breakLeftMs() / 1000)}s (${breakWhy})`);
        }
        // and so does the warning box that went with it
        if (d.alert && d.alert.until > Date.now()) standAlert = d.alert;
    } catch (e) { /* no lock file */ }
}

function lockTrading(minutes, why) {
    lockUntil = Date.now() + minutes * 60000;
    // the break is a floor: a shorter lock is lifted to it, never under it
    if (breakIsOn() && lockUntil < breakUntil) {
        lockUntil = breakUntil;
        why = `${why} (held to the ${BREAK_MIN} min break)`;
    }
    lockWhy = why;
    saveLock();
    console.log(`🔒 NEW ENTRIES LOCKED for ${minutes} min — ${why}`);
    broadcast({ type: 'lock', lock: lockInfo() });
}

function unlockTrading(by) {
    if (breakIsOn()) {
        console.log(`⏸️ clear refused — compulsory break, ${Math.ceil(breakLeftMs() / 1000)}s left (${breakWhy})`);
        return false;
    }
    if (!lockInfo().locked) return false;
    lockUntil = 0; lockWhy = null;
    saveLock();
    console.log(`🔓 lockout cleared early${by ? ' (' + by + ')' : ''}`);
    broadcast({ type: 'lock', lock: lockInfo() });
    return true;
}

// net P&L as a % of the money actually put in (entry price x quantity)
function netGainPct(rec) {
    if (!rec) return null;
    const cost = Number(rec.buy) * Number(rec.quantity);
    const net = rec.net != null ? Number(rec.net) : null;
    if (!(cost > 0) || net == null || !isFinite(net)) return null;
    return +(net / cost * 100).toFixed(2);
}

/*
WHAT COUNTS AS "ULTRA POSITIVE", AND WHY IT IS THE ONLY WAY OUT EARLY.

The lockout is there to stop the NEXT click, so by default nothing
relaxes it. There is exactly one exception and it is measured, not felt:
the trade that just closed made at least ultraPosPct NET on the money put
in. Net, so every charge on both legs is already paid out of it.

Note what the denominator is: the money PUT IN (entry x qty), not the
premium move. A +10% move on the premium is nowhere near +10% net, since
the charges come out of the same pot -- 163 -> 180 on 20 SENSEX units is
+10.4% on the price and +8.8% net on the money. The screen number people
feel good about is always the bigger one.

A "+3% winner" is noise and must not buy a fresh entry: that re-entry is
the impulse trade wearing a green shirt.

Always returns the same shape, pass or fail: the reason is shown on the
page and written to the lock log, and "you cannot" is useless without the
number next to it.
*/
function ultraPositive(rec) {
    const need = Number(readNoTrade().ultraPosPct);
    const pct = netGainPct(rec);
    if (pct == null) return { ultra: false, pct: null, need, why: 'no net figure for the last trade' };
    /*
    One decimal, except when one decimal would round to exactly the bar --
    "made only 15.0%, needs 15%" reads like a bug and gets argued with.
    */
    const show = pct.toFixed(1) == need.toFixed(1) ? pct.toFixed(2) : pct.toFixed(1);
    if (pct >= need) return { ultra: true, pct, need, why: `last trade made ${show}% net (needs ${need}%)` };
    return { ultra: false, pct, need, why: `last trade made only ${show}% net, needs ${need}% to open early` };
}

/*
CLAUDE REVIEWS THE LOCKOUT.

The flat lock is armed first, by the caller, exactly as before. This runs
after it, in the background, and may shorten, clear or extend it.

Why it is not armed by this call: a network call must never sit between a
SELL fill and the protection it triggers. If the key is missing, the call
fails, the model is slow or the answer does not parse, decideLockout()
returns null and the flat LOCKOUT_MIN lock simply stands. Failure always leaves
you MORE protected, never less.

On 05/11/2026 two breaches exited GREEN (+8.7%, +21.1%) and the flat rule
locked both, refusing re-entry at 13:30, 13:33 and 13:42 while SENSEX ran
+346 points. That is the case this is here to catch.
*/
const LOCK_DECISION_FILE = dataFile('lockDecisions.json');

async function reviewLockout(rec, flatMinutes) {
    if (!rec) return;
    const armedAt = lockUntil;        // if a newer trade re-locks, this call is stale
    const day = todayStats();
    let regime = null;
    try { regime = spotRegime(); } catch (e) { /* no index subscribed */ }

    const out = await claudeLock.decideLockout({
        trade: rec,
        day,
        regime,
        side: legOfSymbol(rec.tradingsymbol),
        nowHHmm: dayjs().format('HH:mm'),
        flatMinutes
    });
    if (!out) return;                 // flat lock stands

    claudeLock.logDecision(LOCK_DECISION_FILE, {
        date: rec.date, time: dayjs().format('HH:mm:ss'),
        tradingsymbol: rec.tradingsymbol, reason: rec.reason,
        exitPct: rec.exitPct, mfePct: rec.mfePct, maePct: rec.maePct,
        dayPnl: day.pnl, lossStreak: day.lossStreak,
        eff: regime && regime.ok ? regime.eff : null,
        chop: regime && regime.ok ? regime.chop : null,
        bias: regime && regime.ok ? regime.bias : null,
        flatMinutes, lock: out.lock, minutes: out.minutes, why: out.why,
        model: out.model, requestId: out.requestId
    });

    // a trade that closed while we were waiting owns the lock now, not this one
    if (lockUntil !== armedAt) {
        console.log(`🔒 claude said ${out.lock ? out.minutes + ' min' : 'no lock'} but a newer exit re-locked — ignored`);
        return;
    }

    /*
    Claude can always make the lock LONGER. It can only make it shorter on
    an ultra-positive exit.

    Without this the relaxation is unbounded: a model that reads one green
    print as "that was a good exit, carry on" hands back exactly the
    re-entry this whole lock exists to refuse, and it does it on the
    trades where the pull to click again is strongest. The 05/11 case this
    was built for (+8.7% and +21.1% breaches) is what the ultra bar is set
    around: +21.1% gross clears the bar, +8.7% does not.
    */
    const ultra = ultraPositive(rec);
    if (!ultra.ultra && (!out.lock || out.minutes < flatMinutes)) {
        console.log(`🔒 claude wanted ${out.lock ? out.minutes + ' min' : 'no lock'} — refused, ${ultra.why}`);
        return;
    }

    /*
    FIVE MINUTES, NEVER LONGER (10/12/2026, the user's instruction: "also
    lock time in 5 minutes", "that too not hard one overridable one").

    The review used to be allowed to make the lock longer without any
    bar -- today it moved a 5 minute lock to 15 and refused four setups
    while it ran. The flat LOCKOUT_MIN is now the ceiling as well as the
    opening bid: the review may shorten or clear it on an ultra-positive
    exit, and nothing else.
    */
    if (out.lock && out.minutes > flatMinutes) {
        console.log(`🔒 claude wanted ${out.minutes} min — capped at the flat ${flatMinutes} min lock — ${out.why}`);
        return;
    }

    if (!out.lock) {
        unlockTrading(`claude: ${out.why}`);
        broadcast({ type: 'lock', lock: lockInfo(), claude: out });
        console.log(`🔓 claude cleared the lockout — ${out.why} (${ultra.why})`);
        return;
    }
    if (out.minutes === flatMinutes) {
        console.log(`🔒 claude kept the ${flatMinutes} min lock — ${out.why}`);
        return;
    }
    lockTrading(out.minutes, `claude: ${out.why}`);
    console.log(`🔒 claude moved the lockout ${flatMinutes} → ${out.minutes} min — ${out.why}`);
}

function noteExitReason(token, reason, detail) {
    exitReasonByToken.set(Number(token), { reason, detail: detail || null, at: Date.now() });
}

function startTradeCtx(token, { tradingsymbol, entry, qty, entryAt }) {
    tradeCtxByToken.set(Number(token), {
        tradingsymbol, entry: Number(entry), qty: Number(qty) || 0,
        entryAt: entryAt || Date.now(),
        maxLtp: Number(entry), minLtp: Number(entry), ticks: 0
    });
}

// MFE/MAE, tick by tick -- the only honest way to tell a bad entry from a
// bad exit after the fact
function touchTradeCtx(token, ltp) {
    const c = tradeCtxByToken.get(Number(token));
    if (!c || !ltp) return;
    if (ltp > c.maxLtp) c.maxLtp = ltp;
    if (ltp < c.minLtp) c.minLtp = ltp;
    c.ticks++;
}

/*
How did this position actually end? The code path that caused it wins (it
knows); otherwise the filled SELL itself tells us -- an SL order type means
the stop triggered, the target tag on a LIMIT above entry means the target
filled.
*/
function classifyExit(u, ctx) {
    const noted = exitReasonByToken.get(Number(u.instrument_token));
    exitReasonByToken.delete(Number(u.instrument_token));
    if (noted && Date.now() - noted.at < EXIT_REASON_TTL_MS) return noted.reason;
    if (u.order_type == 'SL' || u.order_type == 'SL-M') return 'sl_hit';
    if (u.order_type == 'LIMIT' && u.tag == TARGET_ORDER_TAG && ctx && u.average_price > ctx.entry) return 'target_hit';
    return 'unknown';
}

/*
The verdict. Deliberately opinionated and scalper-specific: for a
quick-in/quick-out buyer there are only a few ways a trade dies, and which
one it was is decided by MFE (did it ever work?), hold time (did you give
it a chance / did you sit in chop?) and the gap to the stop level (was the
risk even sane?).
*/
function diagnoseTrade({ reason, entry, exit, mfePct, maePct, exitPct, heldMin, levelGapPct, qty, pnl }) {

    const pts = [];
    const n = v => (v == null ? '—' : (v >= 0 ? '+' : '') + v.toFixed(1) + '%');

    // the facts first -- same four numbers every time, so they become readable at a glance
    pts.push(`ran ${n(mfePct)} in your favour at best (MFE), ${n(maePct)} against at worst (MAE)`);
    pts.push(`held ${heldMin < 1 ? Math.round(heldMin * 60) + 's' : heldMin.toFixed(1) + ' min'}, exited ${n(exitPct)} from entry ${entry} → ${exit}`);
    if (levelGapPct != null) pts.push(`guard level sat ${levelGapPct.toFixed(1)}% under entry`);

    let verdict, tag;

    if (exitPct >= 0) {
        tag = 'win';
        verdict = reason == 'target_hit'
            ? `Worked as planned — target filled ${n(exitPct)} in ${heldMin.toFixed(1)} min.`
            : `Closed green ${n(exitPct)}.`;
        if (maePct < -10) pts.push(`⚠ it was ${n(maePct)} underwater first — you got paid for sitting through real heat, which is not repeatable. Size for that next time.`);
        if (mfePct - exitPct > 10) pts.push(`⚠ left ${(mfePct - exitPct).toFixed(1)}% on the table (best was ${n(mfePct)}) — a 50% scale-out at the spike would have banked it.`);
        if (reason == 'guard_breach') pts.push(`exit was the guard, not your target — the move stalled and broke the candle low while still green.`);
        return { verdict, points: pts, tag };
    }

    // ---- losses: name the part that actually failed ----
    if (mfePct < 2) {
        tag = 'entry';
        verdict = `ENTRY was the mistake — it never went ${mfePct < 0 ? 'green at all' : '2% in your favour'} (best ${n(mfePct)}).`;
        pts.push(`no follow-through from the first tick: you bought into chop, or after the move was already spent.`);
        pts.push(`fix: enter on a level breaking with momentum, not on a feeling that it "should" go.`);
    } else if (mfePct >= 15) {
        tag = 'exit';
        verdict = `EXIT was the mistake — you were ${n(mfePct)} up and gave it all back (${n(exitPct)}).`;
        pts.push(`a 50% scale-out at ${n(mfePct / 2)} would have turned this into a flat-to-green trade.`);
        pts.push(`fix: once a scalp is +10%, book half or trail the stop to entry. Never let a winner become a loser.`);
    } else if (reason == 'guard_breach' && levelGapPct != null && levelGapPct < 1) {
        tag = 'level';
        verdict = `LEVEL was too tight — the guard sat only ${levelGapPct.toFixed(1)}% under entry, which is inside one candle of noise.`;
        pts.push(`you entered right on top of the 3-candle low: a late entry into support stops out on a normal wick.`);
        pts.push(`fix: enter when the level is 2–4% below, or wait for the retest to hold.`);
    } else if (reason == 'guard_breach' && levelGapPct != null && levelGapPct > 8) {
        tag = 'risk';
        verdict = `RISK was wrong — the stop level was ${levelGapPct.toFixed(1)}% away, so one breach cost ${n(exitPct)}.`;
        pts.push(`the level was fine, the size was not: ${qty} qty against that distance is a big single loss.`);
        pts.push(`fix: size from the stop distance (risk per trade ÷ entry-to-level), not from % of margin.`);
    } else if (heldMin < 2) {
        tag = 'timing';
        verdict = `TOO EARLY — stopped out in ${heldMin < 1 ? Math.round(heldMin * 60) + 's' : heldMin.toFixed(1) + ' min'}.`;
        pts.push(`you clicked inside a forming candle and the candle went the other way.`);
        pts.push(`fix: let the 1-min candle close above/below the level before entering.`);
    } else if (heldMin > 15 && Math.abs(exitPct) < 4) {
        tag = 'theta';
        verdict = `DEAD TRADE — ${heldMin.toFixed(0)} min sideways, closed ${n(exitPct)}.`;
        pts.push(`a scalp that goes nowhere is already a loss: theta charges rent every minute you hold a long option.`);
        pts.push(`fix: time-stop it. No movement in 5–10 min → out, take the small loss.`);
    } else {
        tag = 'normal';
        verdict = `Normal stop — the setup simply failed (${n(exitPct)}).`;
        pts.push(`it worked ${n(mfePct)} then rolled over: nothing obviously broken in entry or exit.`);
        pts.push(`this is the cost of doing business — only the size of it is yours to control.`);
    }

    if (STOP_REASONS.includes(reason)) {
        pts.push(`🔒 stop-style exit → new entries locked for ${LOCKOUT_MIN} min. The next click after a stop-out is the one that usually doubles the damage.`);
    }

    return { verdict, points: pts, tag };
}

/* ---------------------------------------------------------------------
NO-TRADE GATE

The checklist a quick-in/quick-out buyer breaks when the screen is moving
and judgement is not. It is not advice printed on the page -- every HARD
rule here refuses the order server-side (HTTP 423), so B50/B100, a chart
BUY and even an already-parked BUY trigger all go through it. Exits are
never gated: you can always close what you hold.

Thresholds live in noTrade.json so they can be tuned without a restart
(re-read on every check).

HARD (order refused):
  clock      -- the first minutes after open, the lunch chop, and the
                late-session window where a long option is all theta
  lockout    -- the 10-min stop-out cooldown (see the review section)
  day loss   -- the day's realised loss has hit its cap
  streak     -- N losses in a row: the problem is you, not the setup
  trade cap  -- N closed trades today is enough clicking
  premium    -- too cheap (all gamma, no liquidity) or too rich (one tick
                of slippage eats the scalp)
  stacking   -- already holding the max number of open longs, or already
                holding THIS symbol (averaging into a loser)

SOFT (shown on the page, does not refuse): a dead chart -- the browser
owns the candles, so the speed check lives there and greys the buttons.
--------------------------------------------------------------------- */


/* ---------------------------------------------------------------------
REGIME GATE -- the choppy-day blocker.

28/10/2026 is the day this exists for. SENSEX travelled 922 points and
closed 7 points from its open; spot walked 7,846 points of path to go
nowhere, and the ATM straddle went 910 -> 621, down 32%. As a buyer you
paid decay all day for swings that never paid. The worst cluster in the
replay was six consecutive PE buys between 11:20 and 12:41 for -Rs 5,904
-- every one of them placed inside a +604 point index RALLY, because the
support-bounce signal has no idea which way the index is going.

Two numbers, both off the index's own 1-min closes:

  efficiency = |last - first| / sum(|close_i - close_i-1|)   over regimeWin
      How much of the distance walked became progress. On 28/10 the
      09:30-10:45 chop measured 3% and the dead 13:10-15:30 afternoon 5%,
      while the one tradeable leg (10:45-13:10) measured 23%. Under
      minEff -> CHOP, refuse the entry.

  bias = which side of the emaMin EMA price sits on, AND the EMA moving
      that way. A CE is a long bet on the index and a PE a short one, so
      a CE needs bias up and a PE needs bias down. 'flat' blocks both --
      no side, no trade. This is the rule that refuses those six PE buys.

The series is kept from live ticks (one sample a minute) and seeded once
from history so a restart mid-session is not blind for half an hour. Both
rules are hard blocks in noTradeChecks and both are switchable from
noTrade.json. The numbers broadcast every 30s so the chart can show chop
BUILDING, instead of only refusing the click after the fact.
--------------------------------------------------------------------- */

// filtered, because an index waiting for resolveSpotTokens still has a null here
/*
SMC ALERTS (14/12/2026): liquidity sweep, order block test, FVG test.
Run here off the tick stream, once a minute per token, for every charted
AND every held token -- so the alert comes with no page open and for a
strike that is not on screen. Each zone fires once. Sent to open pages
(type smc_alert) and to the phone. The zones go to the page as smc_zones
so the chart can draw them. Alerts only: nothing here buys or sells.
*/
const { smcScan } = require('./smcAlerts.js');
const smcLastMin = new Map();       // token -> minute last scanned
const smcFired = new Set();         // token|event id, fired once
const smcZonesByTok = new Map();    // token -> latest zones
const smcLog = [];                  // newest first, all tokens
/*
After a restart the tick buckets hold only a few minutes, so today's
1-minute bars are fetched from Kite once per token and put UNDER the live
bars (live bars win for any minute both have).
*/
const smcHist = new Map();          // token -> today's Kite 1m bars, or 'busy'
function smcSeed(tok) {
    if (smcHist.has(tok)) return;
    smcHist.set(tok, 'busy');
    const from = dayjs().hour(9).minute(0).second(0).format('YYYY-MM-DD HH:mm:ss');
    const to = dayjs().format('YYYY-MM-DD HH:mm:ss');
    kiteRetry(() => kite.getHistoricalData(tok, 'minute', from, to)).then(bars => {
        smcHist.set(tok, (bars || []).map(b => ({ time: Math.floor(new Date(b.date).getTime() / 1000),
            open: b.open, high: b.high, low: b.low, close: b.close })));
    }).catch(e => { smcHist.delete(tok); console.log('⚠️ SMC seed failed', e.message || e); });
}
function smcBars(tok) {
    const live = minBarsFromSec(tok, 120);
    const hist = smcHist.get(tok);
    if (!Array.isArray(hist)) { smcSeed(tok); return live; }
    const first = live.length ? live[0].time : Infinity;
    const cur = Math.floor(Date.now() / 60000) * 60;
    return [...hist.filter(b => b.time < first && b.time < cur), ...live].slice(-120);
}
function smcName(tok) {
    const inst = instByToken.get(tok);
    if (inst) return inst.tradingsymbol;
    for (const [k, v] of Object.entries(INDICES)) if (Number(v.spotToken) == tok) return k;
    return String(tok);
}
function smcCheck(tok) {
    tok = Number(tok);
    if (!(chartedTokens.map(Number).includes(tok) || heldTokens.has(tok))) return;
    const min = Math.floor(Date.now() / 60000);
    if (smcLastMin.get(tok) == min) return;
    smcLastMin.set(tok, min);
    const bars = smcBars(tok);
    if (bars.length < 8) { smcLastMin.delete(tok); return; }
    const res = smcScan(bars);
    smcZonesByTok.set(tok, res.zones);
    broadcast({ type: 'smc_zones', token: tok, zones: res.zones });
    const sym = smcName(tok);
    for (const e of res.events) {
        const key = tok + '|' + e.id;
        if (smcFired.has(key)) continue;
        smcFired.add(key);
        const ev = { ...e, token: tok, tradingsymbol: sym, at: dayjs().format('YYYY-MM-DD HH:mm:ss') };
        smcLog.unshift(ev);
        if (smcLog.length > 100) smcLog.length = 100;
        console.log(`\u{1F3AF} SMC ${sym}: ${e.text}`);
        broadcast({ type: 'smc_alert', ...ev });
        alertPhone(`🎯 ${sym}`, e.text, { key: 'smc:' + key }).catch(() => { });
    }
}

const INDEX_SPOT_TOKENS = new Set(Object.values(INDICES).map(i => Number(i.spotToken)).filter(Boolean));
const spotSeries = new Map();     // index spot token -> [{ min, px }]
const SPOT_SERIES_MAX = 400;      // a full session of minutes, plus slack
const spotSeeded = new Set();

/*
One sample a minute off the tick stream. A gap of over an hour means a new
session (or a long restart), so the stale series is dropped rather than
averaged across the boundary.
*/
function pushSpotSample(token, px) {
    if (!INDEX_SPOT_TOKENS.has(Number(token)) || !(px > 0)) return;
    const min = Math.floor(Date.now() / 60000);
    let a = spotSeries.get(token);
    if (!a) { a = []; spotSeries.set(token, a); }
    if (a.length && min - a[a.length - 1].min > 60) a.length = 0;
    const last = a[a.length - 1];
    if (last && last.min == min) {
        last.px = px;
        if (!(last.hi >= px)) last.hi = Math.max(last.hi ?? px, px);
        if (!(last.lo <= px)) last.lo = Math.min(last.lo ?? px, px);
        return;
    }
    a.push({ min, px, hi: px, lo: px });
    if (a.length > SPOT_SERIES_MAX) a.shift();
}

/*
Backfill today's minutes once per token, so the gate is live immediately
after a restart instead of waiting regimeWin minutes. History bars are
merged UNDER whatever ticks already arrived -- live samples win.
*/
async function seedSpotSeries(token) {
    if (spotSeeded.has(token)) return;
    spotSeeded.add(token);
    try {
        const from = dayjs().hour(9).minute(0).second(0).format('YYYY-MM-DD HH:mm:ss');
        const to = dayjs().format('YYYY-MM-DD HH:mm:ss');
        const bars = await kiteRetry(() => kite.getHistoricalData(token, 'minute', from, to));
        const live = spotSeries.get(token) || [];
        const byMin = new Map();
        for (const b of bars) byMin.set(Math.floor(new Date(b.date).getTime() / 60000),
            { px: b.close, hi: b.high, lo: b.low });
        for (const s of live) {
            // a live sample beats the bar for the close; the wider hi/lo wins
            const bar = byMin.get(s.min);
            byMin.set(s.min, {
                px: s.px,
                hi: bar ? Math.max(bar.hi, s.hi ?? s.px) : (s.hi ?? s.px),
                lo: bar ? Math.min(bar.lo, s.lo ?? s.px) : (s.lo ?? s.px)
            });
        }
        const merged = [...byMin.entries()].sort((a, b) => a[0] - b[0])
            .map(([min, v]) => ({ min, px: v.px, hi: v.hi, lo: v.lo })).slice(-SPOT_SERIES_MAX);
        spotSeries.set(token, merged);
        console.log(`📐 regime seeded: ${merged.length} index minutes for token ${token}`);
    } catch (e) {
        spotSeeded.delete(token);   // let the next tick try again
        console.log('⚠️ regime seed failed', e.message || e);
    }
}

// the index the chart is on; falls back to any index we have samples for
const REGIME_IDX_FILE = path.join(__dirname, 'regimeIndex.json');
let regimeToken = (() => {
    try { return Number(JSON.parse(fs.readFileSync(REGIME_IDX_FILE, 'utf8')).token) || null; }
    catch { return null; }
})();

function setRegimeToken(tok) {
    regimeToken = Number(tok) || null;
    if (!regimeToken) return;
    try { fs.writeFileSync(REGIME_IDX_FILE, JSON.stringify({ token: regimeToken })); }
    catch (e) { console.log('⚠️ regimeIndex write failed', e.message); }
}

function activeSpotToken() {
    if (regimeToken && INDEX_SPOT_TOKENS.has(Number(regimeToken))) return Number(regimeToken);
    const c = chartedTokens.map(Number).find(t => INDEX_SPOT_TOKENS.has(t));
    if (c) return c;
    for (const t of spotSeries.keys()) if (INDEX_SPOT_TOKENS.has(Number(t))) return Number(t);
    return null;
}

function computeRegime(token) {
    const s = readNoTrade();
    const a = spotSeries.get(token) || [];
    const win = Math.max(5, Math.round(s.regimeWin));
    if (a.length < win + 1) {
        return { ok: false, token, bars: a.length,
            why: `only ${a.length} min of index data, need ${win + 1}` };
    }
    const seg = a.slice(-(win + 1));
    const net = seg[seg.length - 1].px - seg[0].px;
    let path = 0;
    for (let i = 1; i < seg.length; i++) path += Math.abs(seg[i].px - seg[i - 1].px);
    const eff = path > 0 ? +(Math.abs(net) / path * 100).toFixed(1) : 0;

    /*
    HAS PRICE LEFT THE BOX. The last breakWin minutes are set aside as the
    candidate break; the high and low of the window BEFORE them is the
    range that was being traded. See the breakWin note in the noTrade
    defaults for why this is measured instead of efficiency over a shorter
    window.
    */
    const bw = Math.max(2, Math.round(s.breakWin || 5));
    const frac = Math.max(0, Number(s.escapeFrac) || 0);
    const box = seg.slice(0, Math.max(0, seg.length - bw));
    let boxHi = null, boxLo = null, escape = null, escapePts = null;
    if (box.length >= 5) {
        boxHi = Math.max(...box.map(q => q.px));
        boxLo = Math.min(...box.map(q => q.px));
        const w = boxHi - boxLo;
        const margin = w * frac;
        const now = seg[seg.length - 1].px;
        if (now > boxHi + margin) { escape = 'up'; escapePts = +(now - boxHi).toFixed(1); }
        else if (now < boxLo - margin) { escape = 'down'; escapePts = +(boxLo - now).toFixed(1); }
        boxHi = +boxHi.toFixed(2); boxLo = +boxLo.toFixed(2);
    }

    const n = Math.max(5, Math.round(s.emaMin));
    const k = 2 / (n + 1);
    const e = [];
    let ema = a[0].px;
    for (const q of a) { ema = q.px * k + ema * (1 - k); e.push(ema); }
    const emaNow = e[e.length - 1];
    const slope = emaNow - e[Math.max(0, e.length - 6)];   // 5-minute EMA slope
    const px = a[a.length - 1].px;
    const bias = (px > emaNow && slope > 0) ? 'up'
        : ((px < emaNow && slope < 0) ? 'down' : 'flat');

    /*
    V-REVERSAL (20/11/2026). The EMA bias is an average of the past, so at
    a sharp turn it points the old way for 5-10 minutes and the wrongway
    gate blocks the right leg exactly at the reversal. This measures the
    turn itself, on the minute candles of the same window. Only a REAL V
    qualifies -- three parts, all required, so a sideways market can never
    fire it:
      1. STAIRS IN: the vTrendBars candles into the extreme each step the
         old way (lower high AND lower low into a low; mirrored for a top).
         Sideways wiggle has no staircase.
      2. FRESH + DEEP: the extreme printed within the last vWin minutes and
         price has snapped back at least vFrac of the window range and at
         least vMinPts points.
      3. ONE RUNG OUT: at least one candle after the extreme makes a higher
         high AND a higher low (mirrored) -- new structure, not just a wick.
    Old samples without hi/lo fall back to the close, which can only make
    the staircase tests stricter, never looser.
    */
    const cs = seg.map(q => ({ min: q.min, px: q.px, hi: q.hi ?? q.px, lo: q.lo ?? q.px }));
    const range = Math.max(...cs.map(c => c.px)) - Math.min(...cs.map(c => c.px));
    const vWin = Math.max(1, Math.round(s.vWin ?? 5));
    const vFrac = Math.max(0, Number(s.vFrac ?? 0.5));
    const vMinPts = Math.max(0, Number(s.vMinPts ?? 15));
    const vTrend = Math.max(1, Math.round(s.vTrendBars ?? 3));
    const vNeed = Math.max(vMinPts, vFrac * range);
    const vCheck = (dir) => {            // 'up' = V bottom (for a CE), 'down' = V top (for a PE)
        let iX = 0;
        for (let i = 1; i < cs.length; i++)
            if (dir == 'up' ? cs[i].px < cs[iX].px : cs[i].px > cs[iX].px) iX = i;
        const age = cs[cs.length - 1].min - cs[iX].min;
        if (age > vWin || iX < vTrend || iX >= cs.length - 1) return null;
        const snap = dir == 'up' ? px - cs[iX].px : cs[iX].px - px;
        if (snap < vNeed) return null;
        for (let i = iX - vTrend + 1; i <= iX; i++) {          // stairs in
            if (!(dir == 'up'
                ? cs[i].hi < cs[i - 1].hi && cs[i].lo < cs[i - 1].lo
                : cs[i].hi > cs[i - 1].hi && cs[i].lo > cs[i - 1].lo)) return null;
        }
        for (let i = iX + 1; i < cs.length; i++) {             // one rung out
            if (dir == 'up'
                ? cs[i].hi > cs[i - 1].hi && cs[i].lo > cs[i - 1].lo
                : cs[i].hi < cs[i - 1].hi && cs[i].lo < cs[i - 1].lo)
                return { pts: +snap.toFixed(1), age };
        }
        return null;
    };
    const vu = vCheck('up'), vd = vCheck('down');
    const vturn = vu && !vd ? 'up' : (vd && !vu ? 'down' : null);
    const v = vturn == 'up' ? vu : (vturn == 'down' ? vd : null);

    return {
        ok: true, token, bars: a.length, win, eff, minEff: s.minEff,
        chop: eff < s.minEff, bias,
        vturn, vPts: v ? v.pts : null, vAge: v ? v.age : null,
        breakWin: bw, boxHi, boxLo, escape, escapePts,
        px: +px.toFixed(2), ema: +emaNow.toFixed(2), slope: +slope.toFixed(2),
        net: +net.toFixed(1), path: +path.toFixed(1)
    };
}

/*
The index a strike belongs to. With NIFTY and SENSEX watched together
(autoWatch) a SENSEX strike must not be judged on the NIFTY direction.
*/
function spotOfSymbol(sym) {
    const inst = sym ? instByToken.get(tokenBySymbol.get(sym)) : null;
    const idx = inst && Object.values(INDICES).find(i => i.optName == inst.name && i.optExchange == inst.exchange);
    return idx && spotSeries.has(Number(idx.spotToken)) ? Number(idx.spotToken) : null;
}

function spotRegime(sym) {
    const t = spotOfSymbol(sym) || activeSpotToken();
    if (!t) return { ok: false, why: 'no index subscribed — press Load on the chart' };
    return computeRegime(t);
}

// 'ce' | 'pe' | null, straight off the tradingsymbol's tail
function legOfSymbol(sym) {
    const m = /(CE|PE)$/.exec(String(sym || '').trim().toUpperCase());
    return m ? m[1].toLowerCase() : null;
}

/* ---------------------------------------------------------------------
PARTICIPATION GATE -- "is size still in this tape?", measured, not clocked.

This replaces the 12:00-13:15 lunch block. The clock was only ever a
stand-in for one real question: is there enough institutional flow here
for a directional move to carry? Some days the big money is gone by
11:40 and back at 13:05; some days it never leaves. A fixed window is
wrong on both, and it is wrong in the expensive direction -- it refuses
the 13:00 breakout that pays and waves through the 13:20 drift that
does not.

Four things go dead when size stops participating, and they go dead
INDEPENDENTLY, which is what makes a score across them worth more than
any one of them alone. All four are read off the charted option legs
(CE + PE folded into one tape) -- the index itself prints no volume, so
it cannot answer this question at all.

  flow   contracts traded per minute. The obvious one: size leaves, the
         tape thins.
  size   mean last_traded_quantity -- the average PRINT. This is the
         institutional tell proper. A tape made of 1-2 lot prints is
         retail churn even when total volume still looks respectable,
         and it is independent of flow because fifty small prints and
         five big ones sum to the same volume.
  oi     |change in open interest| per minute. Volume with no OI change
         is the same contracts going round between day traders --
         churn, not positioning. Institutions build and unwind, and
         that lands in OI or it did not happen.
  book   top-of-book spread as a % of mid. Market makers quote tight
         when there is flow to lean on and widen when there is not, so
         the spread is their own live read on participation. It is the
         only one of the four that goes UP when the tape dies.

Each is scored against TODAY'S OWN MEDIAN minute, never a fixed number.
That self-calibrates: a quiet expiry and a busy Thursday are each judged
on their own terms, a 40-rupee strike and a 300-rupee one need no
separate tuning, and switching index or strike mid-day does not
invalidate the baseline. Dead on >= deadScore of the four (default 3)
blocks the entry; two dead is a thin tape, not an empty one.

The measurement window is deliberately short (default 10 min). The whole
point of measuring instead of clock-watching is that the gate LIFTS the
minute the flow comes back -- 12:50 on a day when the clock would still
have been saying no for another 25 minutes.
--------------------------------------------------------------------- */

const partSeries = new Map();   // option token -> [{min, vol, oi, ltqSum, ltqN, spSum, spN}]
const PART_CAP = 420;           // a session of minutes, plus slack

/*
One row a minute per charted option leg. `vol` and `oi` are stored as the raw
CUMULATIVE values off the tick and differenced at read time, so a minute the
socket missed can be skipped rather than silently double-counted into the
next one. ltq and spread are accumulated as sum+count so the minute's mean
survives however many ticks happened to arrive.
*/
function pushPartSample(tok, t) {
    tok = Number(tok);
    if (INDEX_SPOT_TOKENS.has(tok)) return;                    // the index prints no tape
    if (!scanned(tok)) return;    // only the legs being scanned
    const min = Math.floor(Date.now() / 60000);
    let a = partSeries.get(tok);
    if (!a) { a = []; partSeries.set(tok, a); }
    if (a.length && min - a[a.length - 1].min > 60) a.length = 0;   // new session / long restart
    let r = a[a.length - 1];
    if (!r || r.min != min) {
        r = { min, vol: 0, oi: 0, ltqSum: 0, ltqN: 0, spSum: 0, spN: 0 };
        a.push(r);
        if (a.length > PART_CAP) a.shift();
    }
    const v = t.volume_traded != null ? t.volume_traded : (t.volume || 0);
    if (v > 0) r.vol = v;        // cumulative: the last tick of the minute is the minute's close
    if (t.oi > 0) r.oi = t.oi;
    const q = Number(t.last_traded_quantity);
    if (q > 0) { r.ltqSum += q; r.ltqN++; }
    const d = t.depth;
    const bid = d && d.buy && d.buy[0] && Number(d.buy[0].price);
    const ask = d && d.sell && d.sell[0] && Number(d.sell[0].price);
    if (bid > 0 && ask > 0 && ask >= bid) {
        const mid = (bid + ask) / 2;
        if (mid > 0) { r.spSum += (ask - bid) / mid * 100; r.spN++; }
    }
}

function participation(sym) {
    const s = readNoTrade();
    const win = Math.max(3, Math.round(s.partWin));
    const need = Math.max(10, Math.round(s.partMinMin));

    /*
    Fold every charted option leg into one per-minute row. The ATM straddle's
    combined tape is a better read of option participation than either leg on
    its own -- on a one-sided move the losing leg goes quiet for reasons that
    have nothing to do with whether size is in the market -- and it keeps
    working when the strike is switched mid-session.
    */
    // one index at a time: two chains added together is not one tape
    const spotTok = spotOfSymbol(sym) || activeSpotToken();
    const idx = Object.values(INDICES).find(i => Number(i.spotToken) == Number(spotTok));
    const tape = [...partSeries.entries()].filter(([tok]) => {
        const inst = instByToken.get(Number(tok));
        return !idx || !inst || inst.name == idx.optName;
    });
    const byMin = new Map();
    for (const [, a] of tape) {
        for (let i = 1; i < a.length; i++) {
            const p = a[i - 1], c = a[i];
            if (c.min - p.min != 1) continue;          // a gap cannot be differenced honestly
            const row = byMin.get(c.min) ||
                { min: c.min, flow: 0, ltqSum: 0, ltqN: 0, spSum: 0, spN: 0 };
            if (c.vol > 0 && p.vol > 0 && c.vol >= p.vol) row.flow += c.vol - p.vol;
            row.ltqSum += c.ltqSum; row.ltqN += c.ltqN;
            row.spSum += c.spSum;   row.spN += c.spN;
            byMin.set(c.min, row);
        }
    }
    const rows = [...byMin.values()].sort((x, y) => x.min - y.min);
    if (rows.length < need) {
        return { ok: false, mins: rows.length, need,
            why: `only ${rows.length} min of option tape, need ${need} — press Load on the charts` };
    }

    /* Median for the baseline, not mean: the opening and the 15:20 squaring-off
       are genuine outliers and a mean lets them set a bar the middle of the day
       can never clear. Mean for "right now", because over 10 minutes the
       outlier IS the information. */
    const med = arr => {
        const v = arr.filter(x => x > 0).sort((x, y) => x - y);
        return v.length ? v[Math.floor(v.length / 2)] : 0;
    };
    const mean = arr => {
        const v = arr.filter(x => x > 0);
        return v.length ? v.reduce((x, y) => x + y, 0) / v.length : 0;
    };
    const sizeOf = r => r.ltqN ? r.ltqSum / r.ltqN : 0;
    const spOf = r => r.spN ? r.spSum / r.spN : 0;

    /*
    OI needs its own treatment: Kite republishes open interest roughly every
    three minutes, not every tick, so differencing consecutive MINUTES gives
    two zeros and a spike and a median of zero -- the axis would never fire.
    Measure it across the whole window instead (contracts of OI moved per
    minute, averaged over `win`), and build the baseline from every sliding
    window of the same length, so like is compared with like. Each leg's last
    known OI is carried forward before summing, so a leg that simply has not
    reprinted this minute does not read as its OI going to zero.
    */
    const oiAt = (() => {
        const legs = tape.map(([tok, a]) => [tok, new Map(a.filter(r => r.oi > 0).map(r => [r.min, r.oi]))]);
        const out = new Map();
        const last = new Map();
        for (const r of rows) {
            let sum = 0, have = false;
            for (const [tok, m] of legs) {
                if (m.has(r.min)) last.set(tok, m.get(r.min));
                const v = last.get(tok);
                if (v > 0) { sum += v; have = true; }
            }
            if (have) out.set(r.min, sum);
        }
        return out;
    })();
    const oiRateOver = i => {           // contracts of OI moved per minute, ending at rows[i]
        const a = oiAt.get(rows[Math.max(0, i - win)].min), b = oiAt.get(rows[i].min);
        return (a > 0 && b > 0) ? Math.abs(b - a) / win : 0;
    };
    const oiWindows = [];
    for (let i = win; i < rows.length; i++) oiWindows.push(oiRateOver(i));

    const recent = rows.slice(-win);
    const bFlow = med(rows.map(r => r.flow)),  nFlow = mean(recent.map(r => r.flow));
    const bOi   = med(oiWindows),               nOi  = oiWindows.length ? oiWindows[oiWindows.length - 1] : 0;
    const bSize = med(rows.map(sizeOf)),       nSize = mean(recent.map(sizeOf));
    const bSp   = med(rows.map(spOf)),         nSp   = mean(recent.map(spOf));

    const pct = (n, b) => b > 0 ? Math.round(n / b * 100) : null;
    const axes = [
        { key: 'flow', label: 'contracts/min', now: Math.round(nFlow), base: Math.round(bFlow),
          at: pct(nFlow, bFlow), need: s.flowPct,
          dead: bFlow > 0 && nFlow < bFlow * s.flowPct / 100 },
        { key: 'size', label: 'avg print', now: +nSize.toFixed(1), base: +bSize.toFixed(1),
          at: pct(nSize, bSize), need: s.sizePct,
          dead: bSize > 0 && nSize < bSize * s.sizePct / 100 },
        { key: 'oi', label: 'OI move/min', now: Math.round(nOi), base: Math.round(bOi),
          at: pct(nOi, bOi), need: s.oiPct,
          dead: bOi > 0 && nOi < bOi * s.oiPct / 100 },
        { key: 'book', label: 'spread', now: +nSp.toFixed(2), base: +bSp.toFixed(2),
          at: pct(nSp, bSp), need: Math.round(s.spreadMult * 100), wide: true,
          dead: bSp > 0 && nSp > bSp * s.spreadMult }
    ];
    const score = axes.filter(a => a.dead).length;
    return { ok: true, mins: rows.length, win, axes, score,
             deadScore: s.deadScore, dead: score >= s.deadScore };
}

const NO_TRADE_FILE = path.join(__dirname, 'noTrade.json');

const NO_TRADE_DEFAULTS = {
    noEntryBefore: '09:20',   // let the open settle; the first prints are noise
    lunchFrom: '12:00',       // volume-based dead zone window start
    lunchTo: '13:15',         // volume-based dead zone window end
    noEntryAfter: '15:10',    // nothing new this late -- only theta and squaring off
    minVolumePct: 60,         // block lunch/late if volume < this % of opening vol (1-min candle)
    minPrice: 1,              // INR minimum price for entry (09/11/2026: was 3)
    blockLunch: false,        // off: volume-based participation block now, not clocked
    /*
    THE CLOCK LOCK (02/12/2026, user's own instruction: "lock the trading at
    10:30 am as testing and open it at 2:15 pm ... dont trade in these times
    u will be fucked").

    A plain window on the clock with NO way past it. Every other rule can be
    taken by hand now (noVeto gives the overlay with 1/4, 1/2, full), but
    this one refuses the entry outright -- by hand, by trigger, by autopilot,
    by the OI auto-buy. Exits are never touched: you can always get out.

    Set blockWindow false to switch it off.
    */
    blockWindow: true,
    windowFrom: '10:30',      // trading locks at this time
    windowTo: '14:15',        // and opens again at this time
    maxDayLoss: 3000,         // INR realised, today
    maxLossStreak: 3,         // consecutive losing trades today
    maxTradesPerDay: 10,      // closed trades today
    /*
    The price a B100 / B50 press sends, as a percent of the LTP
    (11/12/2026: "when we clik b100 .99% of ltp must be shot"). 99 = a
    rupee under the last trade, so the fill is better and not certain;
    102 = the old marketable limit, which always fills. B1 ignores this
    and stays marketable, because it is the press that tests the path.
    */
    quickBuyPct: 99,
    /*
    THE CAP IS ENFORCED (02/12/2026, user's instruction: "enforce trade
    limits 10 trades"). Like the clock lock, this one is a flat refusal:
    noVeto cannot warn past it and there is no 1/4 button. Set capHard
    false to put it back to a warning.
    */
    capHard: true,
    /*
    THE LOSS BREAK (15/12/2026, the user's words: "loss break non
    negotiable is 10 % of starting capital"). Once the day's NET realised
    loss reaches lossBreakPct of the day's starting capital, every entry is
    refused for the rest of the day -- hand, trigger, autopilot, short
    covering fire. No clear, no skip. Exits still work. Starting capital is
    Kite's opening balance, fixed once a day in dayCapital.json;
    startCapital > 0 is used only when Kite cannot be read.
    */
    lossBreakHard: true,
    vwapHard: true,           // 15/12/2026: no buy while the strike's LTP is under its day VWAP
    /*
    28/12/2026 ("ordering at a point in chart dont put vwap hard lock"): an
    order placed at a price on the chart -- a level trigger, or a LIMIT from
    /api/buy -- only gets the VWAP warning. true locks those too. Quick
    buttons and automatic buys follow vwapHard alone.
    */
    vwapChart: false,
    lossBreakPct: 10,
    startCapital: 0,
    /*
    HARD ENFORCEMENT. 20/11/2026: every rule above was skipped by buying
    straight from the Kite app -- this process never had a veto, only its
    own buttons did. So the guard now enforces from the position side:
    a NEW long (new token, or more quantity on an open one) that appears
    while the day's NET loss is past maxDayLoss, or while an entry lock
    is running, is squared off at once. Positions already open when this
    process boots are left alone.
    */
    hardEnforce: true,        // square off outside entries made past the walls
    /*
    NO VETO (02/12/2026). With this on, a hand click is never refused: the
    rules come back as warnings with a gravity and the money at risk, and
    the overlay offers 1/4, 1/2, full, or exit. The machines still skip --
    see the GRAVITY block. Set false to get the old refusals back.
    */
    noVeto: true,
    /*
    THE IMPULSE LOCK. Every exit arms the lockout now, not only the
    stop-style ones: the click straight after closing something by hand is
    the same impulse as the click after a stop-out, and it was not blocked.
    Only one thing opens it early -- a trade that actually worked, meaning
    a NET gain (all charges on both legs already paid) of at least
    ultraPosPct of the money that was put in.
    */
    lockAllExits: true,       // every exit locks new entries, not just stops
    /*
    15% NET, and the number is picked from the two exits of 05/11/2026,
    not from taste. That day one breach filled +8.7% gross and another
    +21.1% gross. After charges they are roughly +6.7% and +19%: the bar
    sits between them on purpose. The wobble stays locked, the runner
    opens the door.
    */
    ultraPosPct: 15,          // % NET gain that counts as "ultra positive"
    /*
    PREMIUM BAND. minPremium used to be 8, on the theory that a cheap option
    has a thin book. On SENSEX expiry strikes that theory is simply false.
    Measured over all of 05/11/2026 (2,920 option-minutes, 8 strikes):

      premium 0-3    median 172,460 units a minute
      premium 3-6    median 123,760
      premium 6-10   median 188,280
      premium 10-20  median 269,380

    A 2.75 option traded as much as a 9 rupee one. And the 8 floor hid the
    two biggest moves of the day: 80300CE at 2.75 went to 20.25 (7.36x) and
    80000CE at 5.65 went to 41.30 (7.31x), both inside 30 minutes.

    So the floor is now only the honest one: TICK RISK. One tick is 0.05, so
    at 2.00 a single tick is 2.5% of the premium. Below that the spread
    itself decides the trade. Liquidity is no longer guessed from the price
    -- the `thin` gate below reads the traded volume instead.

    09/11/2026: floor dropped again, 2 -> 1. One tick at 1.00 is 5% of the
    premium, so the spread cost doubles. This is deliberate: the `thin` gate
    and the stop width are what keep a cheap strike honest, not the price
    itself. Watch two things on these trades -- the trail almost never fires
    (trailClearPct is a PERCENT of the premium, and at 1.00 the option's own
    median 1-min range is huge), so the halfway lift after a partial is doing
    most of the work; and the stop cap (slMaxPct 25) is only 0.25 wide here,
    which is 5 ticks. Both floors moved together, because minPrice 3 was the
    binding one -- minPremium alone would not have let a 1.50 option through.
    */
    minPremium: 1,            // INR per unit: one tick = 5% here
    maxPremium: 400,

    /*
    THIN GATE -- the real liquidity test, replacing the price proxy.
    Blocks only a strike with genuinely no flow: BOTH below its own recent
    median volume AND below an absolute floor. 50,000 units cuts the bottom
    5% of minutes (p5 was 47,960 on 05/11), so a normal cheap strike passes
    and a dead one does not. AND, not OR, on purpose: low volume relative to
    its own median is the chop and direction gates' business, not this one.
    */
    minVolUnits: 50000,       // absolute floor, units traded in the last completed 1m bar
    minVolX: 1,               // and below this much of its own 20-bar median

    /*
    MOMENTUM OVERRIDE. Speed on its own is direction-blind: a crash is fast
    too, and softening the red-candle gate on a falling option is exactly
    backwards. So the override needs the direction half as well -- the last
    momentumBars completed bars each printing a higher high.

    Measured on 05/11/2026 -- 2,664 option-minutes, entry at the bar close,
    exit on the 3-candle low or 30 minutes, whichever came first:

      every bar (no filter)          11% win, avg +3.5%
      speed > 1.2 alone (old gate)   21% win, avg +18%
      speed >= 1.5 AND higher highs  45% win, avg +19%

    Adding the direction half doubles the hit rate at the same payoff, and it
    fires on 2% of bars instead of 21%, so it stays an override and never
    becomes the normal path.
    */
    momentumSpeed: 1.5,       // x the recent range, from calcSpeed()
    momentumBars: 3,          // completed 1m bars that must each make a higher high
    maxOpenPositions: 1,      // how many option longs at once
    oneEntryPerSymbol: true,  // no averaging into an open position
    minSpeed: 0.6,            // page-side only: chart dead-ness cutoff

    /* regime gate -- see the REGIME block above */
    blockChop: true,          // chop check on. 19/11/2026: it WARNS and halves the quantity, it does not refuse
    regimeWin: 30,            // minutes in the efficiency window
    minEff: 10,               // % efficiency below which it counts as chop
    /*
    THE BREAKOUT OVERRIDE -- why the efficiency window alone was wrong.

    A range is low efficiency BY DEFINITION. The index walks up and down
    inside it and ends near where it started, so the 30-minute number goes
    to near zero -- and the breakout, when it comes, is the last one or two
    minutes of that same window, drowned by the 28 minutes of rotation in
    front of it.

    Worked through: 30 bars rotating in a 20-point range walk ~300 points
    for ~0 net, so efficiency ~0%. A 40-point break then reads about 5%,
    still under the 10% line. Make the coil wider and the SAME break reads
    1.5%. So the tighter and longer the coil -- the better the setup -- the
    more certainly this gate said no. Exactly backwards, and that is the
    resistance break and the range break that got missed.

    A shorter efficiency window does not fix it either, and that is worth
    writing down so it is not tried again: a 10-minute window still holds
    6 minutes of rotation in front of a 4-minute break, which measured
    17.6% on the case above -- nowhere near a thrust. Efficiency is a ratio
    of net to DISTANCE WALKED, and the whole problem is that a coil walks a
    lot. No window length rescues it.

    So the override measures the thing a breakout actually is: price has
    LEFT THE BOX. Take the window, set aside the last breakWin minutes, and
    the high and low of what remains is the range that was being traded.
    A move clear of that edge by escapeFrac of the box's own width is a
    break -- and because the margin scales with the box, a longer and
    tighter coil makes this EASIER to satisfy instead of harder, which is
    the right way round.

    It must point the way of the leg. A vertical collapse leaves the box
    just as convincingly as a vertical rise, and must never be the thing
    that unlocks a CE.

    This is an override with evidence, not a waiver. A fake break inside a
    rotting range never leaves the box, so it is still refused -- which is
    the whole reason the gate exists.
    */
    breakWin: 5,              // minutes set aside as "the break", the rest is the box
    escapeFrac: 0.10,         // clear of the box edge by this fraction of its width
                              // 0.25 -> 0.10 on 09/11/2026. A 21-day sweep: 0.25 gave
                              // 42 releases, 28.6% win, -174 pts; 0.10 gave 82 releases,
                              // 39.0% win, +45 pts. On the 24650PE at 13:15 a 59-pt box
                              // needed 14.8 pts at 0.25 but only 5.9 pts at 0.10, so 0.10
                              // released a full minute earlier, at 4.85 instead of 5.65.
    blockWrongWay: true,      // a CE needs the index biased up, a PE down
    emaMin: 20,               // minutes in the direction EMA
    /*
    V-REVERSAL OVERRIDE on the wrongway gate -- see computeRegime. The EMA
    is late by construction at a sharp turn, so a measured V (stairs in,
    deep fresh snap, one rung of new structure out) passes the gate, at
    HALF quantity because it is counter-trend.
    */
    vWin: 5,                  // the extreme must have printed within this many minutes
    vFrac: 0.5,               // snap back at least this fraction of the window range...
    vMinPts: 15,              // ...and at least this many points, so a dead day cannot fake it
    vTrendBars: 3,            // candles that must stair-step INTO the extreme

    /* red-candle gate -- do not buy into a falling bar */
    blockRedCandle: true,     // refuse the buy while the live 1m candle is red

    /*
    STEEP-CANDLE GATE -- see the steepBar() block above. Measured against the
    option's own recent bars, so one setting works on a quiet strike and on
    expiry day. Both conditions must hold before a bar counts as steep.
    */
    blockSteep: true,
    steepMult: 2.5,           // x the median 1m body of the window behind it
    steepMinPct: 5,           // and at least this much in absolute terms
    steepWin: 30,             // completed bars in the median window

    /*
    REVERSAL ZONE GATE (13/11/2026). "If after a move a reversal is to
    happen, only allow buy at points of FVG or any real support."

    After the premium has dropped, a buy is a reversal bet, and a reversal
    bought mid-air has nothing under it: the stop lands under no level and
    the bounce has no reason to start where you clicked. So once the drop
    is big enough, the buy must stand ON ground -- inside an unfilled
    bullish FVG, or within revNearPct of a swing low. No drop in the
    window, no opinion: the gate only exists after a move.
    */
    blockRevZone: true,
    revWin: 15,               // completed 1m bars that define "after a move"
    revDropPct: 8,            // % off the window high that counts as a move down
    revNearPct: 2,            // % of price that counts as "at" a zone edge
    revScanBars: 60,          // completed 1m bars scanned for FVGs and swing lows

    /*
    IMPULSE GATE. Not a judgement about your entries -- a speed limit. The
    measured leak over 149 trades was 37 clicks a day against a stated cap of
    8, and 97.6% of 29/10's premium movement was round-trip churn. A minimum
    gap makes the second click a decision instead of a reflex. The 10-minute
    stop-out lockout (LOCKOUT_MIN) already covers the post-loss case.
    */
    minGapSec: 60,            // seconds since the last entry FILL, 0 = off

    /*
    NO-STOP ENTRIES. Every BUY must have a resting SL at the exchange when it
    fills (either the explicit SL, or the breach level if target rests first).
    Refuse the entry if something would leave the position with no exchange-side
    protection -- the app-side breach line is not enough, it dies with a restart.
    */
    blockNoStop: true,

    /*
    NOTHING IS REFUSED, EVERYTHING IS WARNED (10/12/2026, the user's words:
    "dont refuse anything just warn me"). Every blocking row is printed
    with its number and the order goes as asked. false = the old refusals.
    The autopilot is not covered -- see the note in entryBlocked.
    */
    noRefuse: true,

    /*
    RISK-BASED SIZE. Max loss per trade = riskPctOfCapital of the Kite cash
    balance, and the SIZE is what moves to honour it -- never the stop. If
    the 3-candle low is far, the quantity shrinks; the stop stays where the
    candles put it. 0 = off (fall back to the margin-percentage buttons).

    This is NOT the "15% stop" rule -- see maxStopPct below. On 09/11/2026
    this was briefly cut to 15 on a misreading of that instruction and put
    back to 25, because the user's correction was explicit: "not the
    quantity change. i told to stop taking that trade." A far stop is now
    refused by the slwide gate instead of being sized down to fit here.
    */
    riskPctOfCapital: 0,      // OFF from 10/12/2026 -- the user never asked for a size cap

    /*
    MAX STOP WIDTH -- a hard refusal, not a resize.

    "If the stop loss is more than 15% away dont take the trade."
    (09/11/2026, after the quantity-shrinking reading was rejected.)

    Measured on the RAW candle-derived stop, before slMaxPct caps it, so the
    cap cannot walk a too-wide setup through the gate. See the slwide block
    in noTradeChecks for the full reasoning. 0 = off.
    */
    maxStopPct: 15,

    /*
    THE ONE WAY PAST maxStopPct -- a second, separate click.

    "i mean dont take the trade. or ask a double confirmation" (09/11/2026).
    So the gate stays a refusal everywhere nobody is watching, and the only
    exception is a human saying yes twice:

      autopilot, OI signal, armed triggers   refused, always. There is no
                                             human at fire time to ask, and
                                             a yes given now is not a yes to
                                             a price five minutes from now.
      a hand click (/api/buy, /api/quick)    refused the first time, with the
                                             exact stop distance on screen.
                                             Clicking TAKE IT ANYWAY sends
                                             the same order back with a
                                             one-shot ticket, and that one
                                             goes through.

    The ticket is deliberately hard to reuse: one order, 90 seconds, same
    symbol, and the price must still be within slwideAskBand% of the price
    that was quoted in the question. If the premium has moved more than
    that, the stop distance has moved too, so the question is asked again
    instead of being answered by an old yes.

    false = no exception at all, the gate simply refuses.
    */
    maxStopAsk: true,
    maxStopAskSec: 90,        // how long one ticket stays valid
    maxStopAskBand: 2,        // % the premium may drift before re-asking

    /* participation gate -- see the PARTICIPATION block above */
    blockDead: true,          // refuse entries once size has left the tape
    partWin: 10,              // minutes averaged for "right now"
    partMinMin: 25,           // minutes of tape before the gate is allowed an opinion
    deadScore: 3,             // how many of the four axes must be dead to block
    flowPct: 35,              // contracts/min, as % of today's median minute
    sizePct: 50,              // mean print size, as % of today's median
    oiPct: 25,                // |OI change|/min, as % of today's median
    spreadMult: 1.8,          // spread counts as dead above this x today's median

    /* slow-mover lock -- 13/11/2026, on the user's own instruction: if
       neither the 10-min nor the 2-min move is +5% or more, lock the
       entry and say so in his words */
    blockSlow: true,
    slowMovePct: 5,           // the +% at least one window must show
    slowShortMin: 2,          // the quick window, minutes
    slowLongMin: 10,          // the patient window, minutes

    /*
    3-GREEN RUN-UP GATE -- 26/11/2026, in the user's own words: "if after 3
    continious green candles which from lowest to highest is more than 15%
    warn me dont be in a hurry. u will get fucked, wait to retest. if i say
    still proceed go with 1/4 the amount."

    Three straight completed green 1m bars whose combined range (lowest low
    to highest high) is past runupPct means the move already happened and a
    buy here pays its top. Refused like slwide; a hand click may say STILL
    PROCEED a second time and the order goes, cut to ONE QUARTER quantity.
    Machines (autopilot, OI, triggers) are refused flat -- nobody is there
    to say yes.
    */
    blockRunup: true,
    runupBars: 3,             // consecutive completed green 1m candles
    runupPct: 15              // low→high span across them, % of the low
};

function readNoTrade() {
    try { return { ...NO_TRADE_DEFAULTS, ...JSON.parse(fs.readFileSync(NO_TRADE_FILE, 'utf8')) }; }
    catch (e) { return { ...NO_TRADE_DEFAULTS }; }
}

function writeNoTrade(s) {
    fs.writeFileSync(NO_TRADE_FILE, JSON.stringify(s, null, 2));
}

// "09:20" -> minutes since midnight, so the windows compare as plain numbers
function hhmmToMin(s) {
    const m = /^(\d{1,2}):(\d{2})$/.exec(String(s || '').trim());
    return m ? (+m[1]) * 60 + (+m[2]) : null;
}

/*
Today's realised record, straight off tradeLog.json: how much is gone, how
many clicks, and the current losing streak (counted from the newest trade
backwards -- one green trade resets it, which is the point).
*/
function todayStats() {
    let log = [];
    try { log = JSON.parse(fs.readFileSync(TRADE_LOG_FILE, 'utf8')); } catch (e) { }
    const today = dayjs().format('YYYY-MM-DD');
    const rows = log.filter(t => t.date == today);

    /*
    The day is judged on NET, not gross.

    The brakes exist to stop a bad day getting worse, and the money that
    left the account is the net. A row with gross +40 and net -20 is a
    LOSS: it fed the loss streak nothing and the day-loss brake nothing,
    while the balance went down. Over a day of scalps that gap is the
    difference between the brake working and the brake being decorative.

    `net` falls back to `pnl` because every row logged before charges.js
    has no net field. Those rows read gross, exactly as they always did --
    no history is rewritten, and nothing has to be backfilled.
    */
    const money = t => (t.net != null ? t.net : (t.pnl || 0));

    let streak = 0;
    for (let i = rows.length - 1; i >= 0; i--) {
        if (money(rows[i]) < 0) streak++; else break;
    }
    /*
    A mid-day reset of the CLICK COUNT only. Set `countFrom` (POST
    /api/countFrom) and the trade cap starts counting from that time, so a
    morning spent over-clicking does not lock the rest of the day out.

    Deliberately NOT applied to pnl, lossStreak, wins or losses: the day-loss
    brake and the streak brake exist to stop a bad day getting worse, and a
    reset that wiped those would hand back the exact protection that keeps a
    -3000 day from becoming a -6000 one. Only the count moves.

    `countFromDate` pins it to one session, so tomorrow ignores a stale value
    without anyone having to clear it.
    */
    const cfg = readNoTrade();
    let counted = rows, since = null;
    if (cfg.countFrom && cfg.countFromDate == today) {
        since = String(cfg.countFrom);
        counted = rows.filter(t => String(t.time || '') >= since);
    }
    return {
        trades: counted.length,
        tradesAllDay: rows.length,
        countFrom: since,
        pnl: +rows.reduce((s, t) => s + money(t), 0).toFixed(2),
        lossStreak: streak,
        wins: rows.filter(t => money(t) > 0).length,
        losses: rows.filter(t => money(t) < 0).length,
        grossPnl: +rows.reduce((s, t) => s + (t.pnl || 0), 0).toFixed(2),
        charges: +rows.reduce((s, t) => s + (t.charges || 0), 0).toFixed(2),
        // how the day's trades ENDED, not whether they paid
        slHits: rows.filter(t => STOP_REASONS.includes(t.reason)).length,
        tgtHits: rows.filter(t => TARGET_REASONS.includes(t.reason)).length
    };
}

/*
Every check, every time -- returned as a list so the page can render the
whole checklist (passing rules included) instead of only the first failure.
`premium` and `tradingsymbol` are optional: without them the premium and
same-symbol rules are reported as "n/a", which is what the page wants on
load, before you have picked anything.
*/
/*
WHY EACH RULE EXISTS. The reason text says what tripped; this says what the
rule believes. It rides along on every check so the block modal can show the
theory next to the number instead of leaving "efficiency 5.6%" to be taken on
faith.
*/
const RULE_THEORY = {
    slwide: 'HOW FAR THE STOP IS, AS A STATEMENT ABOUT THE ENTRY.\n\nThe stop is a tick under the 3-candle low -- the nearest price at which the reason for being long is simply wrong. So the DISTANCE to it is not a sizing input, it is a measure of how far into open air the entry sits. A stop 30% away says the nearest honest invalidation level is 30% below: there is nothing underneath, and the entry is in the middle of the move rather than at the edge of a structure.\n\nThis is the gate that refuses instead of adjusting, and that is the point of it. Two other mechanisms already react to a far stop by changing something else and taking the trade anyway: riskPctOfCapital shrinks the quantity until the rupee loss fits, and slMaxPct moves the stop up to a fixed maximum width. Both keep a bad entry alive.\n\nNeither of those fixes anything real. Sizing down a poor entry does not improve the entry -- it buys the same low-probability outcome in smaller units, and pays the same spread twice to do it. Tightening the stop is worse: it moves the exit to a price no level defends, which converts a large occasional loss into a small frequent one and usually a worse expectancy, because the trade now dies on noise it would have survived.\n\nMeasured on the RAW candle stop, before slMaxPct caps it. Reading the capped number would let the cap massage a 40%-wide setup down to exactly the limit and walk it through -- the same "change something else and take it anyway" move, one level down.\n\nNever waived. speedgreen and holdlow waive most of this gate because they are defined by what it vetoes, but neither has anything to say about how far the stop is.\n\nONE EXCEPTION, AND IT NEEDS TWO CLICKS. For a machine -- the autopilot, the OI signal, an armed trigger -- this is a flat refusal, because there is nobody there to ask and a yes given now is not a yes to the price five minutes later. For a hand click the first press is refused and shows you the real distance; pressing TAKE IT ANYWAY sends the same order back with a one-shot ticket, good for one order, 90 seconds, the same symbol, and only while the premium has not drifted more than 2%. Move further than that and the question is asked again with the new number, because the old answer was about a stop distance that no longer exists. Set maxStopAsk false to remove the exception.\n\nTHE NEAR-STOP OFFER (12/11/2026). When the 3-candle stop is past the limit, the refusal now also looks one step nearer: first the 2-candle low, then the current (forming) bar\'s low. If one of them puts the stop under the limit -- and not inside the slPct noise band -- the TAKE IT ANYWAY click takes the trade WITH THAT stop: the breach line and the resting SL both move onto the nearer level, so one line is watched and rested at. Still two clicks, still hand-only; a machine is refused exactly as before. If neither nearer low fits under the limit, the old refusal stands unchanged.',

    open: 'The first prints of the day are a price-discovery auction, not a trend. Spreads are at their widest and the first 5 minutes routinely reverse, so an entry here pays the widest cost for the least information.',

    lunch: 'The clock-based version of the participation rule, kept switchable but off by default. It encodes a real effect -- institutional flow does thin midday while theta keeps charging -- but it encodes it as a fixed window, which is wrong on any day the flow leaves early or comes back early. The measured gate below asks the same question of the tape itself.',

    dead: 'The question a lunch-hour block was always trying to ask: is size still in this tape? Four things go dead independently when institutions stop participating, and all four are read off the CE+PE tape, because the index prints no volume of its own.\n\nflow -- contracts per minute. The obvious one.\n\nsize -- the mean last_traded_quantity, i.e. the average PRINT. This is the institutional tell proper: a tape of 1-2 lot prints is retail churn even when total volume still looks fine, and it is independent of flow because fifty small prints and five big ones sum to the same number.\n\noi -- |change in open interest| per minute. Volume with no OI change is the same contracts going round between day traders. Positioning lands in OI or it did not happen.\n\nbook -- top-of-book spread as a % of mid. Market makers quote tight when there is flow to lean on and widen when there is not, so this is their own live read on participation, and it is the one axis that goes UP as the tape dies.\n\nEvery axis is scored against TODAY\'S OWN MEDIAN minute, never a fixed number, so a quiet expiry and a busy Thursday are each judged on their own terms and a change of strike needs no re-tuning. Three of four dead is the block; two is a thin tape, not an empty one.\n\nWhy a score and not a single number: any one axis alone is noisy enough to fire several times an hour, and requiring all four would mean it never fires. Three of four is the point where the four disagree rarely enough to mean something.\n\nThe honest caveat: this measures participation, not direction. A dead tape can still break out on news, and the gate will refuse that first minute until the flow shows up in the numbers -- which, with a 10-minute window, is usually one to two minutes after the move starts rather than before it.',

    late: 'A long option this late has no time left to be right. Theta is at its steepest in the final hour and the exchange-wide square-off pressure makes the last prints mechanical rather than directional.',

    lock: 'A stop-out is the market saying your read was wrong, and the urge to immediately win it back is the single most reliable way a bad trade becomes a bad day. The lock is not about the market, it is about the ten minutes after a loss.',

    dayloss: 'A hard floor on the day. Position sizing protects you per trade; this protects you from the sequence. Any day can be recovered tomorrow, which is only true if there is capital left tomorrow.',

    runup: 'THE 3-GREEN RUN-UP (26/11/2026), in the user\'s own words: "if after 3 continious green candles which from lowest to highest is more than 15% warn me dont be in a hurry. u will get fucked, wait to retest. if i say still proceed go with 1/4 the amount."\n\nThree straight green completed 1m bars spanning 15%+ from their lowest low to their highest high means the move you want to be in already happened. A buy here pays the top tick of someone else\'s trade: the stop is far below, the retest has not come, and the first pullback takes you out at a loss on a move you were RIGHT about. Waiting for the retest buys the same idea at a defended level instead of in open air.\n\nNever waived, and never softened by momentum -- a fast green tape is exactly the condition this gate exists to slow down.\n\nTHE ONE WAY PAST IT: a second click by hand. Machines (autopilot, OI signal, armed triggers) are refused flat. A hand click is refused once with the numbers on screen; clicking STILL PROCEED sends the same order back with a one-shot ticket and it goes through at ONE QUARTER of the quantity -- the yes buys a toe in the water, not the full position at the top.',

    streak: 'Three losses in a row is evidence the read is wrong, not that variance is unlucky. At a genuine 60% win rate three straight losses happen about 6% of the time; more often it means conditions changed and the setup stopped working.',

    cap: 'Every click costs brokerage, STT and a bid-ask crossing whatever the outcome. Those costs are linear in the number of trades while edge is not, so past some count the day is paying the broker to break even. The cap is a brake on the clicking, not on the opportunity.',

    chop: 'EFFICIENCY RATIO (Kaufman). Over the window, efficiency = |net displacement| / total distance walked, as a percent. 100% is a straight line; 0% is ending exactly where it started after walking all day.\n\nIt matters for a LONG option specifically because of which side each cost sits on. What pays you is NET displacement (delta times the move). What charges you is TIME (theta) and every bid-ask crossing. Distance walked pays you nothing at all. So efficiency is literally the ratio of the thing that pays to the thing you sit through.\n\nThe anchor worth knowing: a pure coin-flip random walk over n bars has an expected efficiency of about 1/sqrt(n). Over 30 bars that is roughly 18%. So ~18% is what NO edge looks like; meaningfully below it means price is actively pulling back on itself (mean-reverting), and above it means it is trending more than chance.\n\nCaveat worth being honest about: this rule assumes you are making a DIRECTIONAL bet that needs follow-through. A small fixed-target scalp that harvests pops does not need net displacement and can prefer a choppy tape - against that style this rule is mis-aimed.\n\nTHE BREAKOUT OVERRIDE. A range is low efficiency by construction -- price ends near where it started -- and the break out of it is the last minute or two of the same 30-minute window, drowned by the rotation in front of it. 30 bars rotating in a 20-point range walk ~300 points for ~0 net; a 40-point break then still reads only ~5%, and on a wider coil the SAME break reads 1.5%. The tighter and longer the coil -- the better the setup -- the more certainly this gate said no.\n\nA shorter efficiency window does not fix it: 10 minutes still holds 6 minutes of rotation in front of a 4-minute break, which measures 17.6%. Efficiency is net over DISTANCE WALKED, and the problem is that a coil walks a lot. No window length rescues it.\n\nSo the override measures what a breakout actually is: price has LEFT THE BOX. The last breakWin minutes are set aside as the candidate break, and the high and low of the rest of the window is the range that was being traded. Clear of that edge by escapeFrac of the box own width and it is a break. Because the margin scales with the box, a longer and tighter coil makes this easier to satisfy, not harder -- the right way round.\n\nIt must point the way of the leg: a collapse leaves the box just as convincingly as a rise, and must not unlock a CE. This is an override with evidence, not a waiver -- a fake break inside a rotting range never leaves the box, so it is still refused.',

    wrongway: 'Buying a CE is a long delta bet and a PE is a short delta bet, so the position has a side whether or not the trade was framed that way. Price above a rising EMA and below a falling one is the cheapest honest read of which side the index is paying. Taking the other side means needing the index to turn before theta runs out - paying for time while betting against the drift.\n\nTHE V-REVERSAL OVERRIDE (20/11/2026). The EMA is an average of the past, so at a sharp turn it points the old way for 5-10 minutes and this gate blocks the right leg exactly at the reversal. The override measures the turn itself and needs all three: stairs INTO the extreme (vTrendBars candles each making a lower high and lower low into a low, mirrored for a top - a sideways market has no staircase, so it can never fire this), a FRESH DEEP snap (the extreme within vWin minutes, price back by vFrac of the window range and at least vMinPts points), and ONE RUNG OUT (a candle after the extreme with a higher high and higher low, mirrored). It is still counter-trend, so the entry goes at HALF quantity.',

    redcandle: 'A red bar means the last print is below where the minute opened: right now, in the only timeframe an entry actually lives in, sellers are winning. Buying into that is paying the ask while the bar is still falling, and the fill lands at the worst price the minute has printed so far.\n\nWhat the rule buys you is not direction, it is ENTRY PRICE. The bar being green does not make the trade right -- it makes the fill land on a tick that something is already lifting, which is the difference between a stop placed under a low and a stop placed under nothing. On a tape where the median 1-minute range is 15-20% of premium, that one tick of position is worth more than most of the other rules combined.\n\nRead off the live 1-MINUTE candle regardless of what the chart is showing, so the answer cannot be changed by switching timeframes. Close below open is red; close equal to open, or a minute with no print yet, is flat and passes -- the rule only ever refuses a bar it can see going down.\n\nThe honest caveat: this is a momentum entry filter and it will cost you the exact bottom. The best fills of a reversal are red bars by definition, and a V-shaped low will always refuse until the minute has already turned. It trades the first tick of the move for not being the one holding the falling knife.',

    guarded: 'A position with no resting SELL is protected only by your attention, and attention is exactly what goes missing in the move that needs it. One resting order per position, placed on the fill, is the difference between a known loss and an open-ended one.',

    open_count: 'Two positions do not halve the risk, they double the number of things needing a decision in the same moment. Attention is the scarce resource intraday, not capital.',

    same_symbol: 'Adding to the same strike is averaging into a position the market is already disagreeing with, and it concentrates the whole day into one strike\'s outcome.',

    premium: 'This rule used to do two jobs and only one of them honestly. The expensive side is real: a single stop on a rich option costs a disproportionate slice of the day. The cheap side was guessing -- a low price was treated as proof of a thin book, and on 05/11/2026 that guess cost the whole day. Measured over 2,920 option-minutes, median volume per minute by premium band was: ₹0-3 = 172,460 units, ₹3-6 = 123,760, ₹6-10 = 188,280, ₹10-20 = 269,380, ₹20-60 = 447,520, ₹60+ = 551,760. The cheap bands are not thin; they are within a factor of two of the ₹20-60 band. The floor was set at ₹8 and it hid 80300CE at ₹2.75, which went 7.36x in the next 25 minutes on 207,560 units a minute, while the ₹7.60-11.55 strikes it allowed through went 1.04-1.47x on half their own median volume.\n\nSo the floor is now ₹2, and it is there for one reason only: tick risk. At ₹2 a single 0.05 tick is 2.5% of the price, so the spread alone decides the trade. Liquidity is no longer inferred from the price -- the `thin` rule reads the traded volume instead.',

    thin: 'The measured replacement for the premium floor. Price never predicted liquidity; volume is liquidity.\n\nTwo tests, and both must fail before this blocks. The absolute floor (50,000 units in the last completed minute) is set at roughly the 5th percentile of the day: measured percentiles were p1 20,500, p5 47,960, p10 94,600, p25 180,320, median 324,320. The relative test asks whether this minute is under the strike\'s own 20-bar median, so a strike with a naturally small median is not punished for it.\n\nEither one failing alone is normal -- a quiet minute inside a busy strike, or a small-median strike having an ordinary minute. Both failing together is the real thing: no size, no median to fall back on, and an exit that will be worse than the entry.\n\nWhy per-strike and not the folded tape: `dead` reads CE+PE together on purpose, because on a one-sided move the losing leg goes quiet for reasons that have nothing to do with participation. That is the right question for the market and the wrong question for the one contract you are about to buy. A busy day can still contain a dead strike.\n\nmomentum turns this soft: speed plus consecutive higher highs is live buying flow, which is itself the proof of tradeability that the volume number was being used to establish.',

    momentum: 'calcSpeed() is direction-blind. It measures range, so a premium collapsing at 3x reads exactly as fast as one going vertical at 3x -- and it was being used on its own to soften the red-candle and steep-candle gates, which exist for precisely those collapsing bars.\n\nThis is the direction half: each of the last 3 completed 1-minute bars must print a higher high than the one before it. Speed at or above 1.5x AND higher highs together means the move is real and one-way, and only that combination is allowed to soften the liquidity gate.\n\nIt never blocks anything. It is reported so the checklist can say why a soft row passed, instead of showing a green tick with no reason behind it.',

    speed: 'A flat option chart cannot pay for the spread it costs to enter. If the instrument is not moving, the only certain outcome is the crossing cost.',

    slow: 'THE SLOW-MOVER LOCK (13/11/2026, added on the user\'s own instruction). Two windows, one question: has this premium MOVED 5% or more -- either way -- over the forming candle plus the previous one (2m), or plus the previous nine (10m)? One yes is enough. Two nos is a crawling strike, and a long option in a crawling strike has only certain costs -- theta every minute, spread on both doors -- and no movement paying for them.\n\nWhy two windows: the 2-minute one catches a move that just started, the 10-minute one keeps a strike alive mid-run when the latest 2 minutes happen to pause.\n\nDirection-blind on purpose (same day, second thought): a strike down 8% in 10 minutes is alive, and that is exactly where bounce and holdlow do their buying. Which WAY to trade stays the job of the direction gates -- redcandle, wrongway, revzone -- this one only refuses the tape where nothing is happening at all.\n\nDiffers from `speed`: speed measures range against the strike\'s own median, so the bar moves with the day. This one is an absolute net-move floor: crawl is crawl on any day.\n\nApplies to everything -- hand clicks, autopilot, triggers -- and is not waived by speedgreen or holdlow. Tune or switch off with blockSlow / slowMovePct / slowShortMin / slowLongMin in noTrade.json.',

    revzone: 'WHERE A REVERSAL BUY IS ALLOWED TO STAND.\n\nAfter a drop, a buy is a bet that the move turns here -- and "here" has to be a price with a reason, not the spot where the finger landed. Two kinds of price have a reason, both read off this strike\'s own completed 1-minute bars:\n\nAn unfilled bullish FVG -- a band the move up crossed so fast that nothing traded in it. Price falling back into that band meets the resting interest that never got filled on the way up. Once a later bar trades through the bottom of the gap, that interest is spent and the gap stops counting.\n\nA swing low -- a bar whose low undercuts its neighbours on both sides. The plainest support: a price sellers reached twice and could not hold.\n\nMid-air between those, the gate refuses. A reversal bought at no level has a stop under nothing and a bounce with no reason to start at the entry -- it is the falling-knife catch this checklist already refuses one bar at a time (redcandle), stated structurally.\n\nOnly in play AFTER a move: no recent drop in the window means buys are judged by the other gates alone, because without a drop there is no reversal being bet on.'
};

// Calculate speed: ratio of last 3 candles' avg range vs previous 20 candles' avg range
/*
The R floor that applies to one kind -- its own if it has one, else minRR.
See minRRByKind in SETUP_DEFAULTS for why speedgreen gets a lower one.
*/
function rrFloorFor(kind, cfg) {
    const own = Number((cfg.minRRByKind || {})[kind]);
    return own > 0 ? own : Number(cfg.minRR);
}

function calcSpeed(token) {
    const arr = secCandles.get(Number(token)) || [];
    if (arr.length < 23) return null; // need 20 prior + 3 recent

    const last3 = arr.slice(-3);
    const last3Ranges = last3.map(c => (c.high - c.low) || 0);
    const avg3 = last3Ranges.reduce((a, b) => a + b, 0) / 3;

    const prev20 = arr.slice(-23, -3);
    const prev20Ranges = prev20.map(c => (c.high - c.low) || 0);
    const avgPrev20 = prev20Ranges.reduce((a, b) => a + b, 0) / 20;

    return avgPrev20 > 0 ? +(avg3 / avgPrev20).toFixed(2) : null;
}

/*
WAIVED VETOES.

Two of the setups are DEFINED by the very thing some of the gates veto, so
running them through the full gate is not caution, it is a contradiction:

  speedgreen  fires because the option is moving 2x its own pace. The steep
              gate exists to stop you buying a bar like that. The chop gate
              reads the index, which can be going nowhere while this single
              strike runs. Both would refuse every single one of these.
  holdlow     fires after three red candles whose low then holds. A base IS
              a stretch of chop, the bars behind it ARE red, and the index
              bias is usually still pointing the wrong way at a turn.

So these kinds carry a waiver list. A waived check still runs, still shows
in the checklist, and is marked `waived` with the reason -- it just does not
block. The checklist must never quietly lose a line, or it starts lying
about why an order went out.

WHAT A SETUP MAY NEVER WAIVE ON ITS OWN, whatever it asks for: the day loss
cap, the loss streak, the trade cap, the exit lockout, an open position with
no resting SELL, the open-position limit, already holding the symbol, and
the premium and price floors. Those are not opinions about the tape, so a
setup, a trigger or the autopilot is not allowed to vote on them.
*/
const NO_BLIND_WAIVE = ['dayloss', 'streak', 'cap', 'lossbreak', 'vwap', 'guarded',
    'open_count', 'same_symbol', 'premium', 'minprice', 'slwide', 'runup'];
/*
'lock' left this list on 10/12/2026 ("that too not hard one overridable
one"). The 5 minute pause after an exit is now a warning on every path,
not only on a hand click: it is logged and shown, and the entry goes.
*/

/*
SHORT COVERING DISABLES EVERY VETO (07/12/2026, user's instruction: "time
break hour break or number of trade break shall not applicable to clear
short covering signal", then "i told u when short covering comes all veto
must disable").

Not a list of rules. EVERY row in this checklist stands aside -- the clock
lock, the hour windows, the trade cap, the day loss cap, the loss streak,
the exit lockout, and every tape opinion (chop, wrongway, slwide, runup,
slow, thin, steep...). Nothing blocks.

The user's reasoning, and it is the same one behind noVeto: a refusal here
does not stop the trade, it moves the trade to Kite where there is no
stop, no size cut and no record. A short unwinding is the one move that
pays a long option fastest and it lasts minutes, so a gate that argues
with it is a gate that gets bypassed.

MY CONCERN, STATED ONCE AND THEN OVERRULED BY THE USER: the day loss cap,
the loss streak and the exit lockout are about the ACCOUNT, not the tape.
A clear signal does not make a bleeding day safe, and a run of losses is
evidence that today's reads are wrong -- including this one. The user was
asked and said all of it goes. It all goes.

WHAT STILL HOLDS, because none of it is a veto:
  - the resting SL and the guard still go on every entry
  - riskCappedQty still sizes the position
  - halfQty still halves it in chop
  - every waived row stays in the checklist, marked, with the fire's own
    numbers on it, so the record of what was overruled is complete

SC_OPEN is kept as the single place to narrow this again if it ever has to
be narrowed: null means every rule, a list means only those codes.
*/
const SC_OPEN = null;

/*
WARN, DO NOT PREVENT (01/12/2026, user's instruction: "the more u prevent
the more i bye pass u . so dont prevent give a warning or 1/4 the offer or
proceed any way").

A hard refusal here does not stop the trade. It only moves the trade to
Kite, where there is no stop, no size cut and no record. On 01/12/2026 the
gate refused 188 setups and every single order of the day was still placed
-- by hand, outside this app. A rule that is bypassed protects nothing.

So the money rules now ASK instead of refuse. The day loss cap, the loss
streak, the trade cap, the exit lockout, the open-position limit, the
same-symbol rule and the premium ceiling all go through the same one-shot
ticket as the tape rules: the order comes back with a loud warning, and the
second click takes it at ONE QUARTER quantity. The rule still fires, the
warning still says the number, the log still records that it was overruled
-- but the trade stays inside the app, with a stop on it.

MONEY_RULES is only for wording: these rows are warned about in stronger
language than a tape opinion, because overruling them costs money, not
accuracy.
*/
const MONEY_RULES = ['dayloss', 'streak', 'cap', 'lock',
    'open_count', 'same_symbol', 'premium'];

/*
WHAT STILL REFUSES, with no button of any kind:

  guarded   an open position with no resting SELL. Not willpower -- the
            guard cannot size or protect a position it is still fixing, and
            buying more mid-repair is how a stop ends up on the wrong
            quantity.
  minprice  the price floor. A one-rupee option is not a trade.
  slwide    the wide stop
  runup     the run-up
            -- both of these already have their OWN ask-and-confirm path a
            few lines below, so they must not fall into the general quarter
            ticket as well.
*/
const NEVER_WAIVED = ['guarded', 'minprice', 'slwide', 'runup'];   // 'window' dropped 10/12/2026

/*
A LEVEL BUY ONLY WARNS (01/12/2026, user's instruction: "for level buy just
warn and no vetos").

A level buy is a BUY parked on a price -- clicked on the chart as an entry
trigger, or armed as a spot-level BUY trigger. The level IS the decision:
it was chosen by hand off the structure on the screen, and the tape rules
have no better opinion about that price than the person who picked it. So
for these two paths every tape-opinion rule, plus the wide-stop and run-up
questions, is downgraded to a WARNING: the trigger arms, the trigger fires,
and the reason is logged, broadcast and sent to the phone.

The money rules used to refuse a level buy outright. Since 01/12/2026 they
do not (user's instruction: "dont prevent give a warning or 1/4 the offer
or proceed any way"). A refused level buy was not a trade avoided -- the
same trade went to Kite at full size with no stop on it. So the day loss
cap, the streak, the trade cap, the lock, the open-position count, the same
symbol and the premium ceiling now WARN and cut the size to a quarter: the
trigger arms, the trigger fires, the warning says which brake was overruled,
and the position is at least small and guarded.

Only two things still skip the fire, and neither is about willpower: an
open position with no resting SELL (the guard cannot size what it is still
repairing) and the price floor (a one-rupee option is not a trade).
*/
const LEVEL_HARD = ['guarded', 'minprice'];

// the two locks no automatic buy may pass: 10 trade cap and VWAP (see autoPilot.js)
function autoHardLocks(g) {
    const s = (g && g.settings) || {};
    return ((g && g.checks) || []).filter(b => !b.ok
        && ((b.code == 'cap' && s.capHard !== false) || (b.code == 'vwap' && s.vwapHard !== false)));
}

// the blockers a level buy must still obey; [] = nothing hard, only warnings
// 10/12/2026 ("remobve all blocks all vetos only warnings"): under noRefuse
// even these two only warn, so a level trigger arms and fires whatever the
// rows say. The naked-SELL guard in placeOrderInFreezeChunks is untouched --
// that one stops a short, it does not stop a trade.
function levelHardBlockers(g) {
    const blk = (g && g.blocked ? g.blockers : []);
    /*
    The one exception to noRefuse (11/12/2026: "10 trades only hrd lock").
    The trade cap stops a level trigger from arming and from firing, the
    same as it stops a quick button, because a trigger armed before the
    10th trade would otherwise fire as the 11th.
    */
    const cap = [...((g && g.settings && g.settings.capHard !== false)
        ? blk.filter(b => b.code == 'cap') : []), ...blk.filter(b => b.code == 'lossbreak'
            // a level is a point picked on the chart: VWAP stops it only if vwapChart is on
            || (b.code == 'vwap' && g.settings && g.settings.vwapChart === true))];
    if (g && g.settings && g.settings.noRefuse !== false) return cap;
    return [...cap, ...blk.filter(b => LEVEL_HARD.includes(b.code))];
}

// money brakes on a level buy: not a refusal, a warning at 1/4 quantity
function levelMoneyBlockers(g) {
    return (g && g.blocked ? g.blockers : []).filter(b => MONEY_RULES.includes(b.code));
}

const WAIVED_BY_KIND = {
    speedgreen: ['chop', 'wrongway', 'steep', 'redcandle', 'dead', 'thin', 'lunch', 'late', 'open', 'impulse'],
    holdlow:    ['chop', 'wrongway', 'steep', 'redcandle', 'dead', 'thin', 'lunch', 'late', 'open', 'impulse'],
    // 14/12/2026: short covering fires on OI and price, not off a level
    shortcover: ['chop', 'wrongway', 'steep', 'redcandle', 'dead', 'thin', 'lunch', 'late', 'open', 'impulse'],
    /*
    23/12/2026: at a new high there is often no resistance above, so R
    cannot be measured. The empty list waives no gate row; it only lets the
    unmeasured R pass. A measured R must still reach the floor.
    */
    dayhigh:    [],
    hourhigh:   [],
};

/* ---------------------------------------------------------------------
NO VETO. WARNINGS BY GRAVITY. (02/12/2026, asked for in these words:
"no veto gating, but multiple warning only based on the gravity of
situation", "lock also show as overlay but it should not be nver locked",
"all warnings only with real risk explanations", "buy 1/4 quantity 1/2
quantity full also shall be there", "and also exit button".)

A HAND CLICK IS NEVER REFUSED ANY MORE. Every rule that used to veto now
comes back as a warning that carries a gravity and the real money at risk.
The page throws them as an overlay with four buttons: buy 1/4, buy 1/2,
buy full, and exit. So no rule can end the click. It can only say what
this click costs and let you pick the size, or get you out.

THE MACHINES ARE NOT TOUCHED. An armed trigger, the OI auto-buy and the
autopilot all call noTradeChecks() on their own and still skip, because an
overlay on a screen nobody is watching is not a warning at all.

Set noVeto false in noTrade.json to get the old refusals back.

GRAVITY, and why these numbers:
  4  the account itself is bleeding -- day loss, loss streak, a position
     with no resting stop, the pause after a stop-out
  3  this click is the known expensive mistake -- stop too far, trade cap
     passed, the same strike again, seconds after the last entry
  2  the tape is against the trade -- chop, wrong way, no volume, steep
     bar, dead strike
  1  a note: a clock window or a band, nothing that has cost money on its
     own
--------------------------------------------------------------------- */
const GRAVITY = {
    dayloss: 4, streak: 4, guarded: 4, lock: 4, window: 4,
    slwide: 3, cap: 3, same_symbol: 3, impulse: 3, open_count: 3, runup: 3, minprice: 3,
    chop: 2, wrongway: 2, redcandle: 2, steep: 2, dead: 2, slow: 2, thin: 2, premium: 2, voloi: 2,
    open: 1, late: 1, lunch: 1,
};
const GRAVITY_WORD = { 4: 'SEVERE', 3: 'SERIOUS', 2: 'CAUTION', 1: 'NOTE' };
const inr = n => '₹' + Math.round(Math.abs(Number(n) || 0)).toLocaleString('en-IN');

/*
THE REAL COST OF THE CLICK AFTER A LOSS, read out of tradeLog.json itself
instead of being asserted. A row's entry time is its close time minus
heldMin, so it can be compared with the previous row's close. Cached for
ten minutes -- it reads the whole log, and nothing in the log changes in
the middle of a trade.
*/
let reentryCache = null;
function reentryCost() {
    if (reentryCache && Date.now() - reentryCache.at < 10 * 60 * 1000) return reentryCache.v;
    const v = { n: 0, lost: 0, net: 0, ok: false };
    const secOf = x => {
        const m = /^(\d{1,2}):(\d{2}):?(\d{2})?/.exec(String(x || ''));
        return m ? (+m[1]) * 3600 + (+m[2]) * 60 + (+(m[3] || 0)) : null;
    };
    try {
        const log = JSON.parse(fs.readFileSync(TRADE_LOG_FILE, 'utf8'));
        const money = t => (t.net != null ? t.net : (t.pnl || 0));
        /*
        DEDUPE FIRST, and it is not a detail: the log holds 35 repeated
        rows (the same date, time, strike, quantity and amount written
        more than once, from retried writes on the heavy days). Counted
        raw, one tripled -50,753 row turns a 1.2 lakh story into a 16 lakh
        one, and a warning carrying a number like that gets ignored --
        correctly. So identical rows collapse to one before anything here
        is added up.
        */
        const seen = new Set(), rowsAll = [];
        for (const t of log) {
            const k = [t.date, t.time, t.tradingsymbol, t.quantity, Math.round(money(t))].join('|');
            if (seen.has(k)) continue;
            seen.add(k);
            rowsAll.push(t);
        }
        const byDate = {};
        for (const t of rowsAll) (byDate[t.date] = byDate[t.date] || []).push(t);
        for (const d of Object.keys(byDate)) {
            const rows = byDate[d].slice().sort((a, b) => String(a.time).localeCompare(String(b.time)));
            for (let i = 1; i < rows.length; i++) {
                const prev = rows[i - 1], cur = rows[i];
                if (money(prev) >= 0) continue;              // only after a loss
                const pc = secOf(prev.time), cc = secOf(cur.time);
                if (pc == null || cc == null) continue;
                const entry = cc - (cur.heldMin != null ? cur.heldMin * 60 : 0);
                const gap = entry - pc;
                if (gap < 0 || gap > 300) continue;          // inside 5 minutes
                v.n++; v.net += money(cur);
                if (money(cur) < 0) v.lost++;
            }
        }
        v.net = Math.round(v.net);
        v.ok = v.n > 0;
    } catch (e) { }
    reentryCache = { at: Date.now(), v };
    return v;
}

/*
WHAT IT COSTS, NOT WHAT IT FORBIDS.

One line per rule, in rupees wherever rupees are known: the day's own
number, the size on the screen, the stop distance, the log's own record of
the same click. A warning that cannot say the money is only a mood, and a
mood is exactly what gets clicked past.
*/
function riskWords(b, g, o) {
    const s = g.settings || {}, st = g.stats || {}, l = g.lock || {};
    const qty = Number(o.quantity) || 0;
    const px = Number(o.premium) || 0;
    const stake = qty && px ? qty * px : 0;
    const onSize = stake ? `, ${inr(stake)} on this size` : '';
    const re = reentryCost();
    const reLine = re.ok
        ? `your own log: ${re.n} entries made inside 5 minutes of a loss, ${re.lost} of them lost, `
          + `${inr(re.net)} ${re.net < 0 ? 'gone' : 'made'} in that window`
        : 'the click straight after a loss is a reaction, not a decision';

    switch (b.code) {
        case 'dayloss': {
            const past = Math.abs(st.pnl || 0) - Math.abs(s.maxDayLoss || 0);
            return `today is ${inr(st.pnl)} down and the day limit is ${inr(s.maxDayLoss)}`
                + (past > 0 ? ` — already ${inr(past)} past it` : '')
                + `. This click puts ${stake ? inr(stake) : 'more premium'} back on the table on a day that is already losing.`;
        }
        case 'streak':
            return `${st.lossStreak} losses in a row today, ${inr(st.pnl)} on the day. Nothing in your read is paying right now`
                + `${onSize}. ${reLine}.`;
        case 'cap':
            return `${st.trades} trades closed today, limit ${s.maxTradesPerDay}, ${inr(st.pnl)} on the day. `
                + `Every extra click pays full charges both ways, and by this count the edge is gone while the costs are not.`;
        case 'lock':
            return `the last exit was a stop, ${l.secondsLeft || 0}s of the ${l.minutes || 10}-minute pause left. ${reLine}. `
                + `Nothing is locked — this only says the last trade is still bleeding into this one.`;
        case 'guarded':
            return `an open position has NO resting SELL at the exchange. If this process or the line dies now, that position has no stop at all, `
                + `and buying more while the guard is still fixing one is how a stop ends up on the wrong quantity.`;
        case 'slwide': {
            const away = Number(b.away) || 0;
            const money = stake && away ? `, so one breach is about ${inr(stake * away / 100)} on this size` : '';
            return `the stop sits ${away}% under the entry against a ${b.limitPct}% limit${money}. `
                + `A stop that far means the nearest price that proves you wrong is far below: the entry is in open air, not at the edge of a level.`;
        }
        case 'runup':
            return `price already ran ${b.span}% in ${b.bars || 3} green bars. You are paying the top of that move${onSize}; `
                + `the retest is the cheap entry, the run is the expensive one.`;
        case 'same_symbol':
            return `you are already holding this strike. Adding doubles one opinion and one stop level${onSize} — `
                + `one breach now takes both halves in the same tick.`;
        case 'open_count':
            return `${g.openPositions} position(s) open already, limit ${s.maxOpenPositions}. `
                + `Two stops firing in the same minute is the shape of your worst days.`;
        case 'impulse':
            return `${b.detail}. ${reLine}.`;
        case 'minprice':
            return `the option is ₹${px}: one tick of 0.05 is ${px > 0 ? (0.05 / px * 100).toFixed(0) : '?'}% of it, `
                + `so the spread alone can eat a tenth of the stake before the trade does anything.`;
        case 'premium':
            return `premium ₹${px} is outside the ₹${s.minPremium}–₹${s.maxPremium} band. Outside it the book thins out `
                + `and the exit prints worse than the entry${onSize}.`;
        case 'chop':
            return `the index is going nowhere (${b.detail}). In chop the stop is hit by noise, not by being wrong${onSize}.`;
        case 'wrongway':
            return `${b.detail} — this leg needs the index the other way. You are paying for a view the index is not showing${onSize}.`;
        case 'redcandle':
            return `the live 1-minute candle is not red (${b.detail}): you are buying inside a green bar, which is the most expensive tick of it.`;
        case 'steep':
            return `the last bar is ${b.detail}. A bar that size usually gives back half of itself, and the stop under it is far${onSize}.`;
        case 'dead':
        case 'slow':
            return `the strike is not moving (${b.detail}). Theta is paid every minute whether it moves or not${onSize}.`;
        case 'thin':
        case 'voloi':
            return `no flow behind this move (${b.detail}). With no volume the exit fills worse than the entry${onSize}.`;
        default:
            return b.detail || b.label;
    }
}

/*
Every blocker, turned into a warning: gravity first, the money next, the
rule's own detail and theory still attached so the overlay can show the
number and the reasoning side by side. Heaviest first -- the day-loss line
must not sit under a note about lunch.
*/
function gateWarnings(g, o) {
    return g.blockers
        .map(b => {
            const gr = GRAVITY[b.code] || 2;
            return { ...b, gravity: gr, word: GRAVITY_WORD[gr], money: MONEY_RULES.includes(b.code), risk: riskWords(b, g, o) };
        })
        .sort((a, b) => b.gravity - a.gravity);
}

/*
One warning ticket per overlay, and it carries the chosen size back. Same
one-shot, same price band as the wide-stop ticket: a yes given at ₹57 is
not a yes at ₹63, so a drift past maxStopAskBand asks again with the new
numbers instead of letting the old answer through.
*/
const warnTickets = new Map();   // id -> { tradingsymbol, premium, at, codes }
let warnTicketSeq = 1;

function sweepWarnTickets(ttlSec) {
    const cut = Date.now() - ttlSec * 1000;
    for (const [id, t] of warnTickets) if (t.at < cut) warnTickets.delete(id);
}

// 0.25 / 0.5 / 1 only -- the overlay's three buttons, nothing in between
function sizeFracOf(x) {
    const f = Number(x);
    return [0.25, 0.5, 1].includes(f) ? f : 1;
}
function fracWord(f) { return f == 0.25 ? '1/4' : (f == 0.5 ? '1/2' : 'full'); }

function noTradeChecks({ premium, tradingsymbol, waive } = {}) {
    const s = readNoTrade();
    const st = todayStats();
    const l = lockInfo();
    const now = dayjs();
    const mins = now.hour() * 60 + now.minute();
    const open = [...guardPositionByToken.keys()];
    const holdingThis = tradingsymbol
        ? open.some(t => breachSymbolByToken.get(t) == tradingsymbol)
        : false;
    const stTok = tradingsymbol ? tokenBySymbol.get(tradingsymbol) : null;
    const speed = stTok ? calcSpeed(stTok) : null;
    const speedThreshold = s.speedThreshold || 1.2;
    /*
    Two overrides, and the difference matters. `fastMoving` is the old
    direction-blind one: speed alone. `momentum` also wants the last
    momentumBars bars each making a higher high, so a fast COLLAPSE does not
    count. Only momentum is allowed to soften the liquidity gate -- real
    buying flow is the one thing that proves a cheap strike is tradeable.
    */
    const hh = stTok ? higherHighs(stTok, s.momentumBars || 3) : { ok: false, higher: false, why: 'no symbol picked' };
    const momentum = speed != null && speed >= (s.momentumSpeed || 1.5) && hh.higher === true;
    const fastMoving = momentum || (speed && speed > speedThreshold);

    /*
    ABOVE-OPEN RELAX (27/11/2026, user's instruction): when the strike's
    ltp is above its own day open, the slow-mover lock and the red-candle
    veto stop blocking — the line still shows in the checklist with its
    warning, so the alert is never lost.
    */
    const dOpen = stTok ? dayOpenOf(stTok, tradingsymbol) : null;
    const ltpNow = stTok ? lastLtpByToken.get(Number(stTok)) : null;
    const aboveOpen = dOpen != null && ltpNow != null && ltpNow > dOpen;

    const chk = [];
    const add = (code, label, failed, detail, hard = true) =>
        chk.push({ code, label, ok: !failed, blocked: !!failed && hard, hard, detail });

    const before = hhmmToMin(s.noEntryBefore), after = hhmmToMin(s.noEntryAfter);
    const lFrom = hhmmToMin(s.lunchFrom), lTo = hhmmToMin(s.lunchTo);

    add('open', `No entry before ${s.noEntryBefore}`,
        before != null && mins < before,
        `now ${now.format('HH:mm')} — the first minutes are a spread-widening coin flip`);

    /* the clock lock -- see blockWindow in the defaults. Hard, and waived by
       nothing a caller can ask for: only a short covering fire on this same
       token opens it, and that opens every other veto too (SC_OPEN, applied
       at the bottom of this function). */
    const wFrom = hhmmToMin(s.windowFrom), wTo = hhmmToMin(s.windowTo);
    const inLockWindow = s.blockWindow !== false && wFrom != null && wTo != null
        && mins >= wFrom && mins < wTo;
    add('window', `TRADING LOCKED ${s.windowFrom}–${s.windowTo} — do not trade in this window`,
        inLockWindow,
        `now ${now.format('HH:mm')} — the clock lock is on. Entries open again at ${s.windowTo}.`);

    /* ------------------------------------------------------------------
    LUNCH AND LATE, ON VOLUME.

    Both windows ask one question: is anyone still in this strike, or is
    the tape just the market maker breathing. The answer has to be a
    comparison of LIKE WITH LIKE -- one completed minute of volume against
    what a normal minute in this strike has been lately.

    It used to read `secCandles[0].volume` as "opening volume". That was
    wrong twice over. secCandles holds 5-SECOND buckets, not minutes, so
    the last element is 5 seconds of volume. And the FIRST bucket is built
    with secVolBase 0, so its `volume` is the whole day's CUMULATIVE volume
    at the moment we subscribed. The gate was dividing 5 seconds by a day.

    09/11/2026, 12:04, NIFTY26N0924650PE: "volume 0% of opening
    (134030 vs 170191970), need >=60%". 0.08%. It could never pass. Every
    minute of 12:00-13:15 and everything after 15:10 was blocked every
    single day, and a BOUNCE at 7.1 with a 1.51R target was refused by it.

    volFlow() already measures the honest thing -- the last completed
    minute against the median of the previous 20, forming minute excluded
    -- so both windows use it. Too few bars means no opinion, not a block:
    the same way the `thin` gate behaves, because "we only just subscribed"
    is not evidence about participation.

    blockLunch is no longer dead. On, it blocks the window on the clock and
    the volume cannot buy a way out; off, volume alone decides.
    ------------------------------------------------------------------ */
    const volWindowCheck = (code, label, inWindow) => {
        // not na() -- that is declared further down, and this runs before it
        if (!stTok) return chk.push({ code, label, ok: true, blocked: false, hard: true,
            detail: 'n/a until a symbol is picked' });
        if (!inWindow) return add(code, label, false, `now ${now.format('HH:mm')} — outside the window`);
        const f = volFlow(stTok, 20);
        if (!f.ok) return add(code, label, false, `${now.format('HH:mm')} — ${f.why}, so no opinion on participation`);
        const pct = f.median > 0 ? (f.vol / f.median) * 100 : 0;
        const detail = `${now.format('HH:mm')} — last minute ${f.vol} units, `
            + `${pct.toFixed(0)}% of this strike's own ${f.n}-min median (${f.median}), need ≥${s.minVolumePct}%`;
        return add(code, label, f.median > 0 && pct < s.minVolumePct, detail);
    };

    if (s.blockLunch && lFrom != null && lTo != null && mins >= lFrom && mins < lTo) {
        add('lunch', `No entry ${s.lunchFrom}–${s.lunchTo}`, true,
            `now ${now.format('HH:mm')} — lunch is blocked on the clock (blockLunch is on)`);
    } else {
        volWindowCheck('lunch', `No entry ${s.lunchFrom}–${s.lunchTo} (low volume)`,
            lFrom != null && lTo != null && mins >= lFrom && mins < lTo);
    }

    volWindowCheck('late', `No entry after ${s.noEntryAfter} (low volume)`,
        after != null && mins >= after);

    add('lock', `No entry while the exit lockout runs — only an ultra-positive trade (≥${s.ultraPosPct}% net) opens it early`,
        l.locked,
        l.locked
            ? `${l.secondsLeft}s left — ${l.why}${l.canClear ? ' (clearable: ' + l.clearWhy + ')' : (l.clearWhy ? ' — ' + l.clearWhy : '')}`
            : 'no recent exit');

    add('dayloss', `Day loss under ₹${s.maxDayLoss}`,
        st.pnl <= -Math.abs(s.maxDayLoss),
        `today ${st.pnl >= 0 ? '+' : ''}${st.pnl}`);

    add('streak', `Fewer than ${s.maxLossStreak} losses in a row`,
        st.lossStreak >= s.maxLossStreak,
        `current streak ${st.lossStreak}`);

    /*
    THE 10-TRADE HARD LOCK (11/12/2026, the user's words: "10 trades only
    hrd lock").

    While capHard is on the cap is counted over the WHOLE day, not from a
    countFrom reset. A lock that a button on the page can restart is not a
    lock, so the reset still moves the number in the count box and the
    review window, and it no longer moves this row. Set capHard false in
    noTrade.json to go back to a warning that the reset can lift.
    */
    const capHardOn = s.capHard !== false;
    const capUsed = capHardOn ? (st.tradesAllDay != null ? st.tradesAllDay : st.trades) : st.trades;
    add('cap', `Max ${s.maxTradesPerDay} trades a day${capHardOn ? ' \u2014 HARD LOCK' : ''}`,
        capUsed >= s.maxTradesPerDay,
        (capHardOn
            ? `${capUsed} closed today (hard lock: the whole day is counted)`
            : (st.countFrom
                ? `${st.trades} closed since ${st.countFrom} (${st.tradesAllDay} all day)`
                : `${st.trades} closed today`)));

    // the loss break: 10% of starting capital, a wall for the rest of the day
    const lb = lossBreak(s, st);
    add('lossbreak', `Day loss under ${lb.pct}% of starting capital \u2014 HARD LOCK`,
        lb.hit,
        lb.limit > 0
            ? `today ${st.pnl >= 0 ? '+' : ''}${st.pnl}, limit -\u20B9${lb.limit} (${lb.pct}% of \u20B9${lb.capital})`
            : 'starting capital not read yet');

    /*
    UNDER VWAP = NO BUY, HARD LOCK (15/12/2026: "price under vwap is non
    negotiable hard lock"). VWAP is the exchange's own average traded price
    for this strike today. Price under it: the average holder is in profit
    over you and sells into your buy.
    */
    if (stTok && s.vwapHard !== false) {
        const vw = vwapOf(stTok);
        const px = lastLtpByToken.get(Number(stTok)) || Number(premium) || 0;
        add('vwap', 'Price above VWAP \u2014 HARD LOCK',
            px > 0 && !(vw > 0 && px >= vw),
            vw > 0 && px > 0
                ? `LTP ${px} vs VWAP ${+vw.toFixed(2)} (${((px - vw) / vw * 100).toFixed(1)}%)`
                : (px > 0 ? 'VWAP not read yet for this strike \u2014 try again in 2 seconds'
                          : 'n/a \u2014 no price yet'));
    }

    /*
    Regime. Reported even when switched off (as a passing soft row) so the
    checklist on the page never silently loses a line.
    */
    const reg = spotRegime(tradingsymbol);
    const leg = tradingsymbol ? legOfSymbol(tradingsymbol) : null;
    const na = (code, label, detail) =>
        chk.push({ code, label, ok: true, blocked: false, hard: true, detail });

    if (!s.blockChop) {
        chk.push({ code: 'chop', label: 'Index not chopping', ok: true, blocked: false, hard: false, detail: 'chop filter switched off' });
    } else if (!reg.ok) {
        na('chop', `Index not chopping (${s.regimeWin}-min efficiency ≥ ${s.minEff}%)`, `n/a — ${reg.why}`);
    } else {
        /*
        THE BREAKOUT OVERRIDE.

        A coil is chop by construction, and the break out of it is the last
        minute or two of the very window being measured. Judged on the 30
        minutes alone, the better the coil the more certainly the break was
        refused -- see the breakWin note in the noTrade defaults for the
        arithmetic. So the short window gets a say: if the index has run
        one-way in the last breakWin minutes, at an efficiency well above
        what chance produces over that few bars, the 30-minute number is
        describing the cage and not the escape.

        It has to point the right way for the leg. A vertical COLLAPSE is
        exactly as efficient as a vertical rise, and must never be the
        thing that unlocks a CE. With no symbol picked yet, any one-way
        thrust counts -- the wrongway gate is the one that owns direction.

        This is an override with evidence, NOT a waiver. A fake break
        inside a rotting range has a messy short window too, so that one
        is still refused, which is the whole reason the gate exists.
        */
        const wantDir = leg ? (leg == 'ce' ? 'up' : 'down') : null;
        const broke = !!reg.escape && (!wantDir || reg.escape == wantDir);

        const base = `efficiency ${reg.eff}% — ${reg.net >= 0 ? '+' : ''}${reg.net} pts of progress for ${reg.path} pts walked`;
        const boxTxt = reg.boxHi == null ? ''
            : `, box ${reg.boxLo}-${reg.boxHi}` +
              (reg.escape ? ` and price is ${reg.escapePts} pts ${reg.escape == 'up' ? 'above it' : 'below it'}` : ' and price is inside it');

        add('chop', `Index not chopping (${s.regimeWin}-min efficiency ≥ ${s.minEff}%, or out of the range)`,
            reg.chop && !broke,
            base + boxTxt +
            (reg.chop && broke
                ? ` — CHOP over ${reg.win} min but price has LEFT the range: BREAKOUT OVERRIDE, the efficiency number is measuring the box this just escaped`
                : (reg.chop ? ' — this is the day that bleeds you: swings that pay nothing while theta runs' : '')) +
            (reg.chop && reg.escape && !broke
                ? ` — the break is ${reg.escape}, which is the wrong way for a ${leg ? leg.toUpperCase() : 'long'}`
                : '') +
            (reg.chop && !broke
                ? ' — WARNING only (19/11/2026): the entry goes through at HALF quantity'
                : ''),
            false); // 19/11/2026: chop never blocks — it warns, and every entry path halves the quantity
    }

    if (!s.blockWrongWay) {
        chk.push({ code: 'wrongway', label: 'Trading with the index', ok: true, blocked: false, hard: false, detail: 'direction filter switched off' });
    } else if (!leg) {
        na('wrongway', 'Trading with the index', 'n/a until a CE or PE is picked');
    } else if (!reg.ok) {
        na('wrongway', 'Trading with the index', `n/a — ${reg.why}`);
    } else {
        const want = leg == 'ce' ? 'up' : 'down';
        const vGo = reg.bias != want && reg.vturn == want;   // the V points the leg's way
        add('wrongway', `${leg.toUpperCase()} needs the index biased ${want}`,
            reg.bias != want && !vGo,
            `index ${reg.px} vs ${s.emaMin}-min EMA ${reg.ema} (slope ${reg.slope >= 0 ? '+' : ''}${reg.slope}) — bias ${reg.bias}` +
            (vGo
                ? ` — BUT V-REVERSAL ${want.toUpperCase()}: stairs into the extreme, ${reg.vPts} pts snapped back from it (printed ${reg.vAge} min ago), one ${want == 'up' ? 'HH+HL' : 'LH+LL'} candle out — the EMA has not caught up yet. Counter-trend: HALF quantity`
                : (reg.bias != want ? ` — a ${leg.toUpperCase()} here bets against the index` : '')));
        if (vGo) chk[chk.length - 1].vOverride = true;
    }

    /*
    Red candle. The only rule that reads the instrument you are about to buy
    rather than the index, so it needs a symbol before it has an opinion.
    */
    if (!s.blockRedCandle) {
        chk.push({ code: 'redcandle', label: 'Current 1m candle not red', ok: true, blocked: false, hard: false, detail: 'red-candle filter switched off' });
    } else if (!tradingsymbol) {
        na('redcandle', 'Current 1m candle not red', 'n/a until a symbol is picked');
    } else {
        const rcTok = tokenBySymbol.get(tradingsymbol);
        const bar = rcTok ? liveMinCandle(rcTok) : null;
        if (!bar) {
            na('redcandle', 'Current 1m candle not red',
                rcTok ? `n/a — no print yet this minute on ${tradingsymbol}` : `n/a — ${tradingsymbol} is not a known option`);
        } else {
            const red = bar.close < bar.open;
            const pct = bar.open > 0 ? +((bar.close - bar.open) / bar.open * 100).toFixed(1) : 0;
            add('redcandle', 'Current 1m candle not red',
                red,
                `${dayjs.unix(bar.time).format('HH:mm')} bar: open ${bar.open} → ${bar.close} (${pct >= 0 ? '+' : ''}${pct}%)` +
                (red
                    ? ' — this is a falling bar: the fill would land on the worst tick the minute has printed'
                    : (bar.close == bar.open ? ' — flat' : ' — rising')) +
                (red && aboveOpen ? ` — ⚠ but above day open ${dOpen}: veto relaxed, alert only` : ''),
                !fastMoving && !aboveOpen); // soft when speed > 1.2x or the strike is above its day open
        }
    }

    /*
    Steep candle. Same shape as the red-candle rule: it reads the instrument
    you are about to buy, so it needs a symbol first.
    */
    if (!s.blockSteep) {
        chk.push({ code: 'steep', label: 'Last 1m candle not steep', ok: true, blocked: false, hard: false, detail: 'steep-candle filter switched off' });
    } else if (!tradingsymbol) {
        na('steep', 'Last 1m candle not steep', 'n/a until a symbol is picked');
    } else if (!stTok) {
        na('steep', 'Last 1m candle not steep', `n/a — ${tradingsymbol} is not a known option`);
    } else {
        const sb = steepBar(stTok, s);
        if (!sb.ok) {
            na('steep', 'Last 1m candle not steep', `n/a — ${sb.why}`);
        } else {
            add('steep', `Last 1m candle under ${s.steepMult}x its own median body`,
                sb.steep,
                `${dayjs.unix(sb.bar.time).format('HH:mm')} bar: ${sb.bar.open} → ${sb.bar.close} = ${sb.move}% ${sb.dir}, `
                + `median body ${sb.median}% over ${sb.n} bars = ${sb.mult}x`
                + (sb.steep
                    ? ` — buying after a ${sb.move}% bar means paying its last tick, and the ${breachLabel()} is now a long way under you`
                    : ' — normal breath for this strike'),
                !fastMoving); // soft check when speed > 1.2x
        }
    }

    /*
    3-green run-up. Never softened by momentum -- momentum ON is exactly
    the condition this gate exists to slow down.
    */
    if (!s.blockRunup) {
        chk.push({ code: 'runup', label: `No ${s.runupBars || 3}-green-candle run-up`, ok: true, blocked: false, hard: false, detail: 'run-up gate switched off' });
    } else if (!tradingsymbol) {
        na('runup', `No ${s.runupBars}-green-candle run-up over ${s.runupPct}%`, 'n/a until a symbol is picked');
    } else if (!stTok) {
        na('runup', `No ${s.runupBars}-green-candle run-up over ${s.runupPct}%`, `n/a — ${tradingsymbol} is not a known option`);
    } else {
        const ru = greenRunup(stTok, s);
        if (!ru.ok) {
            na('runup', `No ${s.runupBars}-green-candle run-up over ${s.runupPct}%`, `n/a — ${ru.why}`);
        } else {
            add('runup', `Last ${ru.n} green candles ran under ${s.runupPct}%`,
                ru.runup,
                `${dayjs.unix(ru.from).format('HH:mm')}–${dayjs.unix(ru.to).format('HH:mm')}: `
                + (ru.allGreen ? `${ru.n} green bars, ${ru.lo} → ${ru.hi} = ${ru.span}%` : `not ${ru.n} green bars in a row`)
                + (ru.runup
                    ? ` — DON'T BE IN A HURRY. You will get fucked buying this top: wait for the retest. STILL PROCEED takes 1/4 quantity`
                    : ''));
            if (ru.runup) Object.assign(chk[chk.length - 1],
                { span: ru.span, limitPct: s.runupPct, bars: ru.n });
        }
    }

    /*
    Impulse. A speed limit between fills, not an opinion about the setup.
    */
    const sinceEntry = lastEntryAt ? Math.floor((Date.now() - lastEntryAt) / 1000) : null;
    if (!(s.minGapSec > 0)) {
        chk.push({ code: 'impulse', label: 'Gap since the last entry', ok: true, blocked: false, hard: false, detail: 'impulse gate switched off (minGapSec 0)' });
    } else if (sinceEntry == null) {
        na('impulse', `At least ${s.minGapSec}s since the last entry`, 'n/a — no entry filled yet this session');
    } else {
        add('impulse', `At least ${s.minGapSec}s since the last entry`,
            sinceEntry < s.minGapSec,
            sinceEntry < s.minGapSec
                ? `${sinceEntry}s since ${lastEntrySym} filled — ${s.minGapSec - sinceEntry}s left. 37 clicks a day against a cap of 8 is what this is for`
                : `${sinceEntry}s since ${lastEntrySym || 'the last entry'} filled`);
    }

    // Target→SL conversion on breach handles protection; red candle gate prevents red bar entries anyway.
    chk.push({ code: 'nostop', label: 'Target converts to SL on 3-candle breach', ok: true, blocked: false, hard: false, detail: 'automatic on every fill' });

    /*
    Participation. The measured replacement for the lunch clock -- reported
    even when switched off, so the checklist never quietly loses a line.
    */
    const part = participation(tradingsymbol);
    if (!s.blockDead) {
        chk.push({ code: 'dead', label: 'Size still in the tape', ok: true, blocked: false, hard: false, detail: 'participation filter switched off' });
    } else if (!part.ok) {
        na('dead', 'Size still in the tape', `n/a — ${part.why}`);
    } else {
        const bits = part.axes.map(a =>
            `${a.label} ${a.now}${a.at != null ? ` = ${a.at}% of median ${a.base}` : ` (median ${a.base})`}${a.dead ? ' ✗' : ' ✓'}`);
        add('dead', `Size still in the tape (under ${s.deadScore} of 4 dead)`,
            part.dead,
            `${part.score}/4 dead over the last ${part.win} min — ` + bits.join(' · ') +
            (part.dead
                ? ' — this is churn, not flow: nobody is behind the move you are about to pay for'
                : ''));
    }

    /*
    THE SLOW-MOVER LOCK (13/11/2026). If neither the last slowLongMin
    minutes nor the last slowShortMin minutes moved this premium up by
    slowMovePct or more, the strike is crawling: a long option in it pays
    theta every minute and the spread on both doors, and nothing is
    paying back. The user asked for this lock in his own words, so the
    refusal uses them.
    */
    if (!s.blockSlow) {
        chk.push({ code: 'slow', label: 'Strike actually moving', ok: true, blocked: false, hard: false, detail: 'slow-mover lock switched off' });
    } else if (!stTok) {
        na('slow', 'Strike actually moving', 'n/a until a symbol is picked');
    } else {
        const need = s.slowMovePct != null ? s.slowMovePct : 5;
        const shortMin = s.slowShortMin || 2, longMin = s.slowLongMin || 10;
        const mS = movePctOver(stTok, shortMin);
        const mL = movePctOver(stTok, longMin);
        const pf = v => v == null ? 'n/a' : `${v >= 0 ? '+' : ''}${v}%`;
        const noData = mS == null && mL == null;
        // direction-blind on purpose (13/11/2026): a strike DOWN 8% is
        // alive too, and that is exactly where bounce/holdlow buy. The
        // direction gates (redcandle, wrongway, revzone) keep their jobs.
        const slow = noData || !((mS != null && Math.abs(mS) >= need) || (mL != null && Math.abs(mL) >= need));
        add('slow', `Moving ≥ ${need}% in ${shortMin}m or ${longMin}m`,
            slow,
            (noData
                ? 'no tick history on this strike yet — cannot prove it is moving'
                : `${shortMin}m ${pf(mS)}, ${longMin}m ${pf(mL)} — need ±${need}% in one of them`)
            + (slow ? ' — 🔒 NOT taking this, you slow-moving sucker: the strike is crawling and theta is not' : '')
            + (slow && aboveOpen ? ` — ⚠ but above day open ${dOpen}: lock relaxed, alert only` : ''),
            !aboveOpen);   // above its own day open the lock warns, does not block
    }

    const bare = unprotectedList();
    add('guarded', 'Every open position has a resting SELL',
        bare.length > 0,
        bare.length
            ? `${bare.map(b => b.tradingsymbol).join(', ')} has no resting SELL (${bare[0].why}) — fix that before entering anything else`
            : 'all protected');

    add('open_count', `Max ${s.maxOpenPositions} position${s.maxOpenPositions == 1 ? '' : 's'} at a time`,
        open.length >= s.maxOpenPositions,
        `${open.length} open`);

    if (tradingsymbol) {
        add('same_symbol', 'Not already holding this symbol',
            s.oneEntryPerSymbol && holdingThis,
            holdingThis ? `already long ${tradingsymbol} — that is averaging, not a scalp` : 'not held');
    } else {
        chk.push({ code: 'same_symbol', label: 'Not already holding this symbol', ok: true, blocked: false, hard: true, detail: 'n/a until a symbol is picked' });
    }

    if (premium > 0) {
        add('premium', `Premium ₹${s.minPremium}–${s.maxPremium}`,
            premium < s.minPremium || premium > s.maxPremium,
            `₹${premium} — ${premium < s.minPremium
                ? `too cheap: one ${TICK} tick is ${(TICK / premium * 100).toFixed(0)}% of the price, so the spread alone decides the trade`
                : premium > s.maxPremium
                    ? 'too rich: slippage eats the scalp'
                    : `in band, one ${TICK} tick is ${(TICK / premium * 100).toFixed(1)}% of the price`}`);
        add('minprice', `Option price ≥ ₹${s.minPrice}`,
            premium < s.minPrice,
            `₹${premium} — price too low for reliable order placement`);
    } else {
        chk.push({ code: 'premium', label: `Premium ₹${s.minPremium}–${s.maxPremium}`, ok: true, blocked: false, hard: true, detail: 'n/a until a price is picked' });
        chk.push({ code: 'minprice', label: `Option price ≥ ₹${s.minPrice}`, ok: true, blocked: false, hard: true, detail: 'n/a until a price is picked' });
    }

    /*
    STOP TOO WIDE -- REFUSE THE TRADE.

    The user's rule, stated twice and corrected once (09/11/2026): "if the
    stop loss is more than 15% away dont take the trade. not the quantity
    change." That correction is the whole point of this gate, so it is worth
    writing down what it rejects.

    There were already TWO mechanisms that reacted to a far stop, and both
    of them keep the trade alive by changing something else:

      riskPctOfCapital  shrinks the QUANTITY until the rupee loss fits. The
                        trade still happens, just smaller.
      slMaxPct          moves the STOP up to a fixed max width. The trade
                        still happens, with a stop the candles never chose.

    Neither is what was asked for. A stop 30% under entry means the nearest
    honest invalidation level is 30% away, and that is a statement about the
    SETUP, not about sizing: the entry is in the middle of nowhere. Sizing
    down a bad entry does not make it a good one, and tightening the stop to
    a level price has no reason to respect just converts a big loss into a
    likely one. The trade is the thing to refuse.

    MEASURED ON THE RAW STOP, NOT THE CAPPED ONE. plannedStop returns the
    slMaxPct-capped stop in `stop` and the real candle-derived level in
    `rawStop`. This gate reads the raw one deliberately: reading the capped
    one would mean slMaxPct could massage a 40%-wide setup down to exactly
    maxStopPct and walk it straight through the gate -- the same "change
    something else and take it anyway" behaviour, one level down.

    NEVER BLINDLY WAIVED. speedgreen and holdlow waive most of the gate
    because they are defined by what the gate vetoes, but neither of them
    has anything to say about how far the stop is. "Don't take the trade"
    was unconditional, so it is in NO_BLIND_WAIVE -- and it keeps its own
    ask-and-confirm question for a hand click.
    */
    if (premium > 0 && s.maxStopPct > 0) {
        const gset = readGuardSettings();
        const frozen = stTok
            ? (breachLevelByToken.get(Number(stTok)) ?? breachNow(stTok))
            : null;
        const ps = plannedStop(premium, null, gset, frozen);
        // the level the candles actually gave, before slMaxPct touched it
        const raw = ps.capped && ps.rawStop > 0 ? ps.rawStop : ps.stop;
        if (raw > 0 && raw < premium) {
            const away = +(((premium - raw) / premium) * 100).toFixed(1);
            /*
            The near-stop offer (12/11/2026): a 3-candle stop past the limit
            is still refused, but when a NEARER low (2-candle, then the
            forming bar) gives a stop under the limit, the second click may
            take the trade WITH THAT STOP instead of the far one.
            */
            const fb = away > s.maxStopPct
                ? nearStopFallback(stTok, premium, s.maxStopPct, gset.slPct) : null;
            add('slwide', `Stop within ${s.maxStopPct}% of entry`,
                away > s.maxStopPct,
                `stop ${raw} is ${away}% under ₹${premium}`
                    + (ps.capped ? ` (the raw ${breachLabel(gset)}; slMaxPct would have shown ${ps.stop})` : '')
                    + ` — limit ${s.maxStopPct}%`
                    + (away > s.maxStopPct
                        ? '. The entry is too far from its own invalidation level: refused, not resized'
                        : '')
                    + (fb
                        ? `. A nearer level exists: the ${fb.source} ${fb.level} puts the stop at ${fb.stop} (${fb.away}%) — the second click takes the trade with THAT stop`
                        : ''));
            // the double-confirm question quotes these, so they ride on the row
            Object.assign(chk[chk.length - 1],
                { away, rawStop: raw, limitPct: s.maxStopPct, token: stTok || null, fallback: fb });
        } else {
            chk.push({ code: 'slwide', label: `Stop within ${s.maxStopPct}% of entry`,
                ok: true, blocked: false, hard: true,
                detail: `no usable stop to measure yet (${ps.why})` });
        }
    } else {
        chk.push({ code: 'slwide', label: `Stop within ${s.maxStopPct || '—'}% of entry`,
            ok: true, blocked: false, hard: true,
            detail: s.maxStopPct > 0 ? 'n/a until a price is picked' : 'off (maxStopPct 0)' });
    }

    /*
    THIN -- this strike's own traded volume. The real test the premium floor
    was only guessing at. `dead` above reads the whole option tape folded
    together; this one reads the single strike you are about to buy, because a
    busy day can still have a dead strike in it.

    Both conditions must fail together: under the absolute floor AND under its
    own median. One alone is normal -- a quiet minute in a busy strike, or a
    strike whose median is simply small. Both together means nobody is there.
    */
    if (!stTok) {
        na('thin', 'This strike is being traded', 'n/a until a symbol is picked');
    } else {
        const vf = volFlow(stTok, 20);
        if (!vf.ok) {
            na('thin', 'This strike is being traded', `n/a — ${vf.why}`);
        } else {
            const thin = vf.vol < s.minVolUnits && (vf.volX == null || vf.volX < s.minVolX);
            add('thin', `Last 1m volume ≥ ${s.minVolUnits} units or ≥ ${s.minVolX}x its own median`,
                thin,
                `${dayjs.unix(vf.at).format('HH:mm')} bar: ${vf.vol} units`
                + `, median ${vf.median} over ${vf.n} bars`
                + (vf.volX != null ? ` = ${vf.volX}x` : ' (no median yet)')
                + (thin
                    ? ' — no flow in this strike: the exit will be worse than the entry'
                    : ''),
                !momentum);   // soft when speed and higher highs both agree
        }
    }

    /*
    MOMENTUM -- never blocks. It is the reason the soft rows above passed, so
    the page has to show it or the checklist lies about why an entry was let
    through.
    */
    chk.push({
        code: 'momentum', label: `Fast and making higher highs (≥ ${s.momentumSpeed}x, ${s.momentumBars} bars)`,
        ok: true, blocked: false, hard: false,
        detail: !stTok ? 'n/a until a symbol is picked'
            : `speed ${speed == null ? 'n/a' : speed + 'x'}`
              + (hh.ok ? `, highs ${hh.highs.join(' → ')}` : `, ${hh.why}`)
              + (momentum
                  ? ' — momentum ON: liquidity, red-candle and steep gates are soft'
                  : (fastMoving
                      ? ' — fast but not making higher highs: only the old soft gates are soft'
                      : ' — normal pace'))
    });

    /*
    WRITERS BUILDING -- see blockWriters in OI_DEFAULTS. CE buys only:
    a PE under the same tape is the other side of the trade.
    */
    {
        const oc = readOiCfg();
        const wb = oc.blockWriters !== false && stTok && /CE$/.test(tradingsymbol || '')
            ? writersBuilding(stTok, oc) : null;
        if (oc.blockWriters !== false && tradingsymbol && /CE$/.test(tradingsymbol)) {
            add('writers', `No CE buy while writers build (OI up, price down over ${oc.writersLookMin}m)`,
                !!wb, wb ? wb.why : 'OI not rising into a falling price (or no OI history yet)');
        }
    }

    for (const c of chk) if (RULE_THEORY[c.code]) c.theory = RULE_THEORY[c.code];

    /*
    The waiver, applied last so it can only ever turn a block OFF and is
    visible on the row that it changed.
    */
    /*
    waive '*' = every tape-opinion rule, whatever it turns out to be. The B1
    test button uses it: a one-lot test of the order path should not be
    argued with by the tape. NO_BLIND_WAIVE still filters the list, so '*'
    can never reach the money rules -- it is a shorthand for "all the
    waivable ones", not a master key. The money rules can only be overruled
    by a hand click on the warning, never by a setup saying so.
    */
    const waived = waive === '*'
        ? chk.filter(c => !NO_BLIND_WAIVE.includes(c.code)).map(c => c.code)
        : [].concat(waive || []).filter(k => !NO_BLIND_WAIVE.includes(k));
    if (waived.length) {
        for (const c of chk) {
            if (!c.blocked || !waived.includes(c.code)) continue;
            c.blocked = false;
            c.waived = true;
            c.detail = (c.detail || '') + (waive === '*'
                ? ' — WAIVED: one-lot test press, tape rules stand aside'
                : ' — WAIVED: this setup is defined by the thing this rule vetoes');
        }
    }

    /*
    The clear short covering opening, applied after the waiver above so it
    is the last word on the clock rows -- and, like the waiver, it can only
    ever turn a block OFF. See SC_OPEN for which rows and why. The row
    stays in the checklist and says the age of the fire, so the screen
    never shows a clock lock silently missing.
    */
    /*
    With a symbol, the fire has to be on THAT strike. With no symbol the
    caller is a readout (see clearShortCoverAnyNow), so any live fire
    answers -- otherwise the page's own copy of this checklist shows every
    clock row still blocking while the order path would allow it, which is
    exactly the bug the user hit: "u still locked trading on short
    covering".
    */
    /*
    The rule guard row goes in BEFORE the opening below (10/12/2026). It used
    to be pushed after it, so nothing could ever stand it aside -- and that
    is exactly what refused the 09:21 chart order on a stopped day. The
    user's instruction, twice now: on a short covering fire or a range
    breakout with volume, EVERY veto stands aside, the day loss cap with it.
    The row stays in the checklist, marked OPEN, with the fire's own numbers
    on it. See ruleGuard.js and SC_OPEN.
    */
    if (ruleGuard) {
        const rg = ruleGuard.entryBlock();
        chk.push({ code: 'rules', label: 'Rule guard: 2 losing trades / 10 entries / 10% day loss',
                   ok: !rg, blocked: !!rg, hard: true, detail: rg || 'inside the rules' });
    }

    const sc = vetoOpenNow(stTok)
        || (!tradingsymbol ? (clearShortCoverAnyNow() || breakoutOpenAnyNow()) : null);
    if (sc) {
        for (const c of chk) {
            if (!c.blocked) continue;
            if (SC_OPEN && !SC_OPEN.includes(c.code)) continue;
            c.blocked = false;
            c.waived = true;
            c.scOpen = true;
            c.detail = (c.detail || '')
                + ` — OPEN: ${sc.kind || 'short covering'} on ${sc.tradingsymbol || 'this strike'}`
                + ` ${sc.age}m ago (${sc.why}) — every veto stands aside`;
        }
    }

    const blockers = chk.filter(c => c.blocked);
    /*
    19/11/2026: chop is not a veto any more. A failed chop row rides
    through as a warning, and every entry path reads halfQty off this
    result to cut the size in half. A kind that waives chop (speedgreen,
    holdlow) is DEFINED by firing in chop, so it keeps full size.
    */
    const chopRow = chk.find(c => c.code == 'chop');
    const chopHalf = !!(chopRow && !chopRow.ok && !waived.includes('chop'));
    // a V-reversal entry rides against the EMA, so it is half size too
    const vRow = chk.find(c => c.code == 'wrongway' && c.vOverride);
    const halfQty = chopHalf || !!vRow;
    const halfWhy = chopHalf ? 'index is chopping' : (vRow ? 'V-reversal is counter-trend' : null);
    /*
    GRAVITY RIDES ON EVERY ROW (02/12/2026). It used to be stamped only on
    the warnings handed back with a 428, so a screen polling this result
    could not tell a clock note from the account bleeding. The page needs
    that to blink red on a definite danger -- gravity 4 -- "as if buying at
    that time", so every row carries its gravity and its word now.
    */
    const graded = chk.map(c => {
        const gr = GRAVITY[c.code] || 2;
        return { ...c, gravity: gr, word: GRAVITY_WORD[gr] };
    });
    return { checks: graded, blockers: graded.filter(c => c.blocked), blocked: blockers.length > 0, halfQty, halfWhy, settings: s, stats: st, lock: l, openPositions: open.length, regime: reg, part, shortCover: sc || null };
}

/* ---------------------------------------------------------------------
IS AUTO RUN ON?

Asked by the wide-stop log and printed on the page, because "the gate
refused a trade" means two different things depending on the answer. With
auto run OFF the refusal cost nothing -- nobody was going to buy it anyway.
With auto run ON the gate is the only reason the money stayed in the
account. The same line in a log, two different stories, so the state is
written into every row rather than remembered.

Two conditions, not one: the autopilot object has to exist (it only does in
headless mode) AND cfg.enabled has to be true. Armed on the mock book is
said separately -- it decides and fills nothing, so calling it ON would be
a lie in the one place a lie is expensive.
--------------------------------------------------------------------- */
function autoRunState() {
    let enabled = false;
    try { enabled = !!require('./autoPilot.js').readCfg().enabled; } catch (e) { }
    const on = !!autoPilot && enabled;
    return {
        on, mock: !!MOCK, enabled, running: !!autoPilot,
        text: !on ? 'auto run off'
            : (MOCK ? 'auto run is on (MOCK book)' : 'auto run is on'),
    };
}

/* ---------------------------------------------------------------------
THE WIDE-STOP LOG

Every time the 15% rule has an opinion it is written down, not just
printed. A console line is gone the next time PM2 rotates the file, and
this is the one gate that can be overridden by hand -- so the only way to
ever answer "was refusing those right?" is to have the rows.

Three kinds of row:
  refused    the gate said no and that was the end of it
  asked      the gate said no and offered the second confirmation
  taken      you confirmed twice and the order went out

Each row carries the auto-run state at that moment, see autoRunState above.
--------------------------------------------------------------------- */
const SLWIDE_LOG_FILE = dataFile('slwideLog.json');

function readSlwideLog() {
    try { return JSON.parse(fs.readFileSync(SLWIDE_LOG_FILE, 'utf8')); } catch (e) { return []; }
}

function logSlwide(row) {
    const ar = autoRunState();
    const r = {
        at: dayjs().format('YYYY-MM-DD HH:mm:ss'), date: dayjs().format('YYYY-MM-DD'),
        autoRun: ar.on ? 'on' : 'off', autoRunText: ar.text, mock: ar.mock,
        ...row,
    };
    try {
        const rows = readSlwideLog();
        rows.push(r);
        fs.writeFileSync(SLWIDE_LOG_FILE, JSON.stringify(rows.slice(-500), null, 1));
    } catch (e) { console.log('⚠️ slwideLog write failed', e.message); }
    return r;
}

/* ---------------------------------------------------------------------
THE DOUBLE CONFIRMATION FOR A WIDE STOP

Only the slwide gate can be answered, and only by hand. The first click is
refused with the stop distance printed on screen; that refusal hands back a
one-shot ticket. Clicking TAKE IT ANYWAY re-sends the same order carrying
the ticket, and the second attempt goes through.

Why a ticket and not a flag: a flag is a mode, and a mode left on is how a
wide stop gets taken tomorrow by accident. A ticket is one order, one
symbol, 90 seconds, and it is destroyed the moment it is looked at --
whether or not it turned out to be valid.

The price band matters as much as the clock. The question said "the stop is
32% away at 4.15". If the premium is 4.60 by the time the second click
lands, 32% is no longer the truth, so the old yes is thrown away and the
question is asked again with the new number.
--------------------------------------------------------------------- */
const slwideTickets = new Map();     // id -> { tradingsymbol, premium, away, stop, at, token, fallback }
let slwideTicketSeq = 1;

/*
Run-up tickets (26/11/2026): the same one-shot shape, for the 3-green
run-up gate. A confirmed ticket takes the trade at ONE QUARTER quantity.
*/
const runupTickets = new Map();      // id -> { tradingsymbol, premium, at }
let runupTicketSeq = 1;

function sweepRunupTickets(ttlSec) {
    const cut = Date.now() - ttlSec * 1000;
    for (const [id, t] of runupTickets) if (t.at < cut) runupTickets.delete(id);
}

/*
Quarter tickets (27/11/2026, widened 01/12/2026): a veto may be taken by
hand at ONE QUARTER quantity. Same one-shot shape as slwide/runup.

It started as tape opinions only. Since 01/12/2026 the money rules — day
loss, streak, trade cap, lockout, open-position limit, same symbol,
premium ceiling — get this button too, because refusing them did not stop
the trade, it only sent the trade to Kite with no stop on it. The warning
is louder for those rows, and the override is written to the log.

Still no button, ever: an open position with no resting SELL, the price
floor, and the two rules that ask their own question (slwide, runup).
*/
const quarterTickets = new Map();    // id -> { tradingsymbol, premium, at, codes }
let quarterTicketSeq = 1;

function sweepQuarterTickets(ttlSec) {
    const cut = Date.now() - ttlSec * 1000;
    for (const [id, t] of quarterTickets) if (t.at < cut) quarterTickets.delete(id);
}

/*
A confirmed near-stop ticket arms this: the next fill on the token places
its SL under the nearer low the user said yes to, instead of the 3-candle
low. One entry, 3 minutes -- a yes about THIS bar's lows is not a yes about
the lows an hour later. Read once, destroyed at once, like the ticket.
*/
const nearStopByToken = new Map();   // token -> { level, stop, away, source, at }

function takeNearStop(token) {
    const t = Number(token);
    const n = nearStopByToken.get(t);
    if (!n) return null;
    nearStopByToken.delete(t);
    if (Date.now() - n.at > 180 * 1000) {
        console.log(`↻ near-stop override for token ${t} expired unused (${((Date.now() - n.at) / 1000).toFixed(0)}s old)`);
        return null;
    }
    return n;
}

function sweepSlwideTickets(ttlSec) {
    const cut = Date.now() - ttlSec * 1000;
    for (const [id, t] of slwideTickets) if (t.at < cut) slwideTickets.delete(id);
}

// the only blocker that may be answered -- and only when it is the ONLY one
function slwideOnly(blockers) {
    return blockers.length == 1 && blockers[0].code == 'slwide' ? blockers[0] : null;
}

/*
The one call every entry path makes. Returns true (and has already
answered 423) when the order must not be sent.

`confirmable` is what separates a hand click from a machine: only /api/buy
and /api/quick pass it. The autopilot, the OI signal and an armed trigger
never do, so for them a wide stop is a plain refusal with no way past.
`confirm` is the ticket id the second click sends back.
*/
function entryBlocked(res, opts) {
    const o = opts || {};
    const g = noTradeChecks(o);
    o.gate = g;   // the caller reads halfQty (chop warning) off this
    if (!g.blocked) return false;
    /*
    HIGH PROBABILITY = NEVER BLOCKED (16/12/2026: "high probability trade
    shall not be blocked simple"). A live clear short covering fire or a
    range breakout with volume on this strike opens EVERY wall, the VWAP
    lock, the loss break and the 10-trade lock included. Logged.
    */
    const hot = vetoOpenNow(o.token || (o.tradingsymbol ? tokenBySymbol.get(o.tradingsymbol) : null));
    if (hot) {
        const rows = (g.blockers || []).map(b => `${b.label} — ${b.detail}`).join(' | ');
        console.log(`🟢 HIGH PROBABILITY (${hot.kind}, ${hot.age}m ago) — BYPASS ALL: ${o.tradingsymbol || 'entry'}`
            + ` — ${(g.blockers || []).length} rule(s) skipped${rows ? ': ' + rows : ''}`);
        g.hotOpen = hot;
        return false;
    }

    const s = g.settings;

    /*
    THE 10-TRADE HARD LOCK -- ABOVE EVERY OTHER RULE (11/12/2026, the
    user's words: "10 trades only hrd lock").

    This sits at the very top of the gate, above noRefuse and above the
    hand-placed LIMIT order, because those two are what made the cap a
    note in the log instead of a wall. Once the day's trades are done
    NOTHING sends a buy: not a quick button, not a chart LIMIT order, not
    an armed trigger, not the OI auto-buy, not the autopilot. There is no
    ticket, no overlay, no 1/4 button and no second click that gets past
    it.

    EXITS ARE UNTOUCHED. This is an entry gate only -- a position already
    open is still stopped, still targeted, still sold by hand.

    Set capHard false in noTrade.json to put the cap back to a warning.
    */
    /*
    THE LOSS BREAK -- same wall as the cap, checked first (15/12/2026:
    "loss break non negotiable is 10 % of starting capital").
    */
    const vwRow = (g.blockers || []).find(b => b.code == 'vwap');
    // chartPoint: a price picked on the chart (/api/buy). VWAP only warns there unless vwapChart is on
    if (vwRow && !(o.chartPoint && s.vwapChart !== true)) {
        console.log(`\u{1F512} UNDER VWAP \u2014 entry refused: ${o.tradingsymbol || 'entry'} \u2014 ${vwRow.detail}`);
        res.status(423).json({
            error: `\u{1F512} UNDER VWAP \u2014 ${o.tradingsymbol || ''} ${vwRow.detail}. No buy under VWAP, `
                + `from the hand, a trigger or the autopilot. Wait for price to close back over VWAP.`,
            blockers: g.blockers, lock: g.lock, confirm: null, autoRun: autoRunState(),
            vwapLock: true, hardLock: true,
        });
        return true;
    }
    const lossRow = (g.blockers || []).find(b => b.code == 'lossbreak');
    if (lossRow) {
        const ar = autoRunState();
        console.log(`\u{1F512} LOSS BREAK \u2014 entry refused, nothing gets past it: `
            + `${lossRow.detail} \u2014 ${o.tradingsymbol || 'entry'} \u2014 ${ar.text}`);
        res.status(423).json({
            error: `\u{1F512} LOSS BREAK \u2014 ${lossRow.detail}. Trading is over for today `
                + `\u2014 no entry from the hand, a trigger or the autopilot. Exits still work. Protect the capital.`,
            blockers: g.blockers, lock: g.lock, confirm: null, autoRun: ar,
            lossLock: true, capLock: true, hardLock: true,
        });
        return true;
    }

    const capRow = (g.blockers || []).find(b => b.code == 'cap');
    if (capRow && s.capHard !== false) {
        const ar = autoRunState();
        console.log(`\u{1F512} 10-TRADE HARD LOCK \u2014 entry refused, nothing gets past it: `
            + `${capRow.label} \u2014 ${capRow.detail}`
            + ` \u2014 ${o.tradingsymbol || 'entry'}${o.premium > 0 ? ` @ \u20B9${o.premium}` : ''}`
            + ` \u2014 ${ar.text}`);
        res.status(423).json({
            error: `\u{1F512} ${capRow.label} \u2014 ${capRow.detail}. The day is over `
                + `\u2014 no entry from the hand, a trigger or the autopilot. Exits still work.`,
            blockers: g.blockers, lock: g.lock, confirm: null, autoRun: ar,
            capLock: true, hardLock: true,
        });
        return true;
    }

    /*
    NOTHING IS REFUSED, EVERYTHING IS WARNED (10/12/2026, the user's words:
    "dont refuse anything just warn me").

    This is the top of the gate, before the hand block, the clock lock and
    the warning overlay, so it covers EVERY path that calls entryBlocked:
    the quick buttons, a chart LIMIT order, an armed trigger, the OI
    auto-buy. Every blocking row is printed with its real number and the
    order goes as asked, at the asked size.

    Set noRefuse false in noTrade.json to bring the old refusals back.

    The autopilot is NOT covered here -- it reads noTradeChecks() itself
    and still obeys it, because nobody is at the screen to read a warning
    when it fires.
    */
    if (s.noRefuse !== false) {
        const rows = (g.blockers || []).map(b => `[${b.word || 'NOTE'}] ${b.label} — ${b.detail}`).join(' | ');
        console.log(`⚠️ WARNING ONLY, NOTHING REFUSED — ${o.tradingsymbol || 'entry'}`
            + (o.premium > 0 ? ` @ ₹${o.premium}` : '')
            + `: ${(g.blockers || []).length} rule(s) stood aside — ${rows}`);
        g.warnedOnly = true;
        g.warnedRows = (g.blockers || []).map(b => b.label);
        return false;
    }

    /*
    A CHART LIMIT ORDER PLACED BY HAND IS NEVER VETOED (10/12/2026, the
    user's instruction: "when i place a chart order as limit no veto shall
    over ride it").

    Everything under this block -- the clock window, the capital cap, the
    rule guard row, the warning overlay with its 1/4 and 1/2 buttons -- is
    for the machines and for the quick buttons. A price typed or dragged on
    the chart and sent as a LIMIT order is the user's own decision, taken
    with the chart in front of them, so it goes to the exchange as asked.

    Every blocker is still printed, with its numbers, so the record of what
    was standing in the way is complete. The rule guard is skipped in
    placeOrderInFreezeChunks too (see noVeto there) -- it is a second,
    independent check and blocking there would make this block a lie.

    MY CONCERN, STATED ONCE: the day loss cap is the one rule that is about
    the account and not the tape, and today it is already past. The user
    knows the number and wants the order to go anyway. It goes.
    */
    if (o.hand) {
        const rows = (g.blockers || []).map(b => `${b.label} — ${b.detail}`).join(' | ');
        console.log(`✋ HAND LIMIT ORDER — NO VETO: ${o.tradingsymbol} @ ₹${o.premium}`
            + ` — ${(g.blockers || []).length} rule(s) stood aside: ${rows}`);
        g.handOpen = true;
        return false;
    }

    /*
    NO VETO FOR A HAND CLICK (02/12/2026). While noVeto is on, nothing
    below this block is reached by hand. The blockers are graded, the money
    is spelled out, and the page is handed an overlay with four buttons:
    buy 1/4, buy 1/2, buy full, exit. The next click carries the ticket and
    the chosen size, and the order goes -- whatever the rules said.

    The refusal path underneath is left exactly as it was, because the
    machines still use it: an armed trigger, the OI auto-buy and the
    autopilot read noTradeChecks() themselves, and noVeto: false brings the
    old two-click questions back for the hand as well.

    Same one-shot ticket and the same price band as the wide-stop question:
    a yes given at one premium is not a yes at another.
    */
    /*
    NOTHING REFUSES A HAND CLICK ANY MORE (10/12/2026, the user's words:
    "why are u preventing me from trading did i ask"). The clock lock and
    the rule guard used to refuse with no ticket, no overlay and no way
    past. Now every row -- the clock window included -- comes back as a
    warning with the real number on it, and the second click takes the
    trade at the size the user picks. The machines (armed trigger, OI
    auto-buy, autopilot) still read noTradeChecks() and still obey it.
    */
    // the trade cap is refused at the TOP of this function now (the
    // 10-trade hard lock), so it is not listed here any more
    const hardCodes = [];
    const winBlock = (g.blockers || []).find(b => hardCodes.includes(b.code));
    if (winBlock) {
        const ar = autoRunState();
        console.log(`🔒 entry refused, no way past: ${winBlock.label} — ${winBlock.detail} — ${ar.text}`);
        res.status(423).json({
            error: `🔒 ${winBlock.label} — ${winBlock.detail}`,
            blockers: g.blockers, lock: g.lock, confirm: null, autoRun: ar,
            clockLock: winBlock.code == 'window', capLock: winBlock.code == 'cap',
        });
        return true;
    }

    if (o.confirmable && s.noVeto !== false) {
        const warnings = gateWarnings(g, o);
        sweepWarnTickets(s.maxStopAskSec);
        const t = o.confirm ? warnTickets.get(String(o.confirm)) : null;
        if (t) warnTickets.delete(String(o.confirm));   // read once, destroy at once
        const band = s.maxStopAskBand / 100;
        const fits = t && t.tradingsymbol == o.tradingsymbol
            && o.premium > 0 && t.premium > 0
            && Math.abs(o.premium - t.premium) <= t.premium * band;
        if (fits) {
            const frac = sizeFracOf(o.sizeFrac);
            g.sizeFrac = frac;
            g.sizeWhy = `${t.n} warning(s) read on the overlay, taken by hand at ${fracWord(frac)} — ${t.codes}`;
            const money = String(t.codes || '').split(', ').filter(c => MONEY_RULES.includes(c));
            console.log(`⚠️ WARNINGS TAKEN BY HAND AT ${fracWord(frac).toUpperCase()}: `
                + `${o.tradingsymbol} @ ₹${o.premium} — ${t.codes}`);
            if (money.length) console.log(`‼️ MONEY BRAKE OVERRULED BY HAND: ${money.join(', ')} — `
                + `${o.tradingsymbol} @ ₹${o.premium} at ${fracWord(frac)} quantity`);
            if (t.wide) logSlwide({
                event: 'taken', ticket: String(o.confirm), tradingsymbol: o.tradingsymbol,
                premium: o.premium, askedAt: t.premium, stop: t.wide.rawStop,
                away: t.wide.away, limitPct: t.wide.limitPct, sizeFrac: frac,
                waitedSec: +((Date.now() - t.at) / 1000).toFixed(1),
            });
            return false;
        }
        if (t) console.log(`↻ warning ticket ${o.confirm} no longer fits `
            + `(${t.tradingsymbol} @ ₹${t.premium} → ${o.tradingsymbol} @ ₹${o.premium}) — warning again`);
        const id = `wn${warnTicketSeq++}`;
        warnTickets.set(id, {
            tradingsymbol: o.tradingsymbol, premium: o.premium, at: Date.now(),
            codes: warnings.map(w => w.code).join(', '), n: warnings.length,
            wide: warnings.find(w => w.code == 'slwide') || null,
        });
        const top = warnings[0];
        const ar = autoRunState();
        console.log(`⚠️ ${warnings.length} WARNING(S), NOTHING BLOCKED — ${o.tradingsymbol} @ ₹${o.premium}: `
            + warnings.map(w => `[${w.word}] ${w.label} — ${w.risk}`).join(' | ')
            + ` — overlay ${id}, waiting for 1/4, 1/2, full or exit — ${ar.text}`);
        const wr = warnings.find(w => w.code == 'slwide');
        if (wr) logSlwide({
            event: 'warned', ticket: id, byHand: true,
            tradingsymbol: o.tradingsymbol, premium: o.premium,
            stop: wr.rawStop, away: wr.away, limitPct: wr.limitPct,
            alsoBlocked: warnings.filter(w => w.code != 'slwide').map(w => w.code),
        });
        /*
        428, not 423: a refusal and a warning must not look the same to the
        page. 423 still means "the gate said no" (machines, noVeto off);
        428 means "read this, then pick 1/4, 1/2, full or exit".
        */
        res.status(428).json({
            warn: true,
            error: `⚠️ ${warnings.length} WARNING${warnings.length > 1 ? 'S' : ''} (worst: ${top.word}) — `
                + `${warnings.map(w => w.label).join(' | ')} — nothing is blocked, pick a size`,
            warnings, blockers: warnings, lock: g.lock, autoRun: ar,
            confirm: {
                id, kind: 'warn', tradingsymbol: o.tradingsymbol, premium: o.premium,
                sizes: [0.25, 0.5, 1], top: top.word, gravity: top.gravity,
                validSec: s.maxStopAskSec, bandPct: s.maxStopAskBand,
            },
        });
        return true;
    }
    /*
    Two different questions about the same rule, so two variables:
      wideRow  is slwide among the blockers at all? -> it gets logged
      wide     is slwide the ONLY blocker?          -> it may be confirmed
    Logging the first one matters: a wide stop refused on a day that was
    also streak-locked is still a wide stop that was refused, and leaving
    those rows out would make the log read as if the rule rarely fires.
    */
    const wideRow = g.blockers.find(b => b.code == 'slwide') || null;
    const wide = slwideOnly(g.blockers);
    let ask = null;

    // quarterOnly (trigger arming): only the quarter question may be asked —
    // a wide stop or run-up confirmed at arm time would be a yes to a price
    // that no longer exists when the trigger fires
    if (wide && o.confirmable && !o.quarterOnly && s.maxStopAsk) {
        sweepSlwideTickets(s.maxStopAskSec);
        const t = o.confirm ? slwideTickets.get(String(o.confirm)) : null;
        // read once, destroy at once: a ticket never gets a second chance
        if (t) slwideTickets.delete(String(o.confirm));
        const band = s.maxStopAskBand / 100;
        const sameSym = t && t.tradingsymbol == o.tradingsymbol;
        const samePx = t && o.premium > 0 && t.premium > 0
            && Math.abs(o.premium - t.premium) <= t.premium * band;
        if (t && sameSym && samePx) {
            const ar = autoRunState();
            // the yes was given for the NEARER stop when one was offered:
            // arm it so the fill places the SL there, not at the far low
            if (t.fallback && t.token) {
                nearStopByToken.set(Number(t.token), { ...t.fallback, at: Date.now() });
                console.log(`📏 near stop armed for ${o.tradingsymbol}: `
                    + `${t.fallback.source} ${t.fallback.level}, stop ${t.fallback.stop} (${t.fallback.away}% under ₹${o.premium})`);
            }
            console.log(`⚠️ WIDE STOP TAKEN BY HAND: ${o.tradingsymbol} @ ₹${o.premium} — `
                + `stop ${wide.rawStop} is ${wide.away}% away, limit ${wide.limitPct}% — confirmed twice`
                + (t.fallback ? ` — stop moved to the ${t.fallback.source} (${t.fallback.away}%)` : '')
                + ` — ${ar.text}`);
            logSlwide({
                event: 'taken', ticket: String(o.confirm),
                tradingsymbol: o.tradingsymbol, premium: o.premium,
                askedAt: t.premium, stop: wide.rawStop, away: wide.away, limitPct: wide.limitPct,
                waitedSec: +((Date.now() - t.at) / 1000).toFixed(1),
                fallback: t.fallback || null,
            });
            return false;
        }
        if (t) console.log(`↻ wide-stop ticket ${o.confirm} no longer fits `
            + `(${t.tradingsymbol} @ ₹${t.premium} → ${o.tradingsymbol} @ ₹${o.premium}) — asking again`);
        const id = `sw${slwideTicketSeq++}`;
        slwideTickets.set(id, {
            tradingsymbol: o.tradingsymbol, premium: o.premium,
            away: wide.away, stop: wide.rawStop, at: Date.now(),
            token: wide.token || null, fallback: wide.fallback || null
        });
        ask = {
            id, tradingsymbol: o.tradingsymbol, premium: o.premium,
            away: wide.away, stop: wide.rawStop, limitPct: wide.limitPct,
            validSec: s.maxStopAskSec, bandPct: s.maxStopAskBand,
            fallback: wide.fallback || null
        };
    }

    /*
    THE RUN-UP QUESTION (26/11/2026). Same ticket machinery as slwide, by
    hand only, and only when the run-up is the ONLY blocker. The confirmed
    second click does NOT take full size: it sets quarterQty on the gate
    result and the entry paths cut the quantity to 1/4. "if i say still
    proceed go with 1/4 the amount."
    */
    const run = g.blockers.length == 1 && g.blockers[0].code == 'runup' ? g.blockers[0] : null;
    if (run && o.confirmable && !o.quarterOnly) {
        sweepRunupTickets(s.maxStopAskSec);
        const t = o.confirm ? runupTickets.get(String(o.confirm)) : null;
        if (t) runupTickets.delete(String(o.confirm));   // read once, destroy at once
        const band = s.maxStopAskBand / 100;
        const sameSym = t && t.tradingsymbol == o.tradingsymbol;
        const samePx = t && o.premium > 0 && t.premium > 0
            && Math.abs(o.premium - t.premium) <= t.premium * band;
        if (t && sameSym && samePx) {
            g.quarterQty = true;
            g.quarterWhy = `${run.bars || 3}-green run-up of ${run.span}% confirmed by hand — 1/4 quantity`;
            console.log(`⚠️ RUN-UP TAKEN BY HAND: ${o.tradingsymbol} @ ₹${o.premium} — `
                + `${run.span}% in ${run.bars || 3} green bars, limit ${run.limitPct}% — QUARTER quantity`);
            return false;
        }
        if (t) console.log(`↻ run-up ticket ${o.confirm} no longer fits `
            + `(${t.tradingsymbol} @ ₹${t.premium} → ${o.tradingsymbol} @ ₹${o.premium}) — asking again`);
        const id = `ru${runupTicketSeq++}`;
        runupTickets.set(id, { tradingsymbol: o.tradingsymbol, premium: o.premium, at: Date.now() });
        ask = {
            id, kind: 'runup', tradingsymbol: o.tradingsymbol, premium: o.premium,
            span: run.span, limitPct: run.limitPct, bars: run.bars || 3,
            validSec: s.maxStopAskSec, bandPct: s.maxStopAskBand
        };
    }

    /*
    THE QUARTER OPTION (27/11/2026, widened 01/12/2026). Any veto with
    nothing from NEVER_WAIVED in it — tape opinions AND the money rules —
    can still be taken by hand at ONE QUARTER quantity. The modal gets a
    second button; the confirmed click rides the same one-shot ticket
    machinery, and the entry paths cut the quantity to 1/4 exactly like
    the run-up confirm does.

    When a money rule is in the list the wording changes, not the
    mechanism: the page says plainly which brake is being overruled and
    what the number is, and the override is printed in capitals so it
    cannot be missed in the log.
    */
    if (!ask && o.confirmable && g.blockers.length
        && g.blockers.every(b => !NEVER_WAIVED.includes(b.code))) {
        sweepQuarterTickets(s.maxStopAskSec);
        const t = o.confirm ? quarterTickets.get(String(o.confirm)) : null;
        if (t) quarterTickets.delete(String(o.confirm));   // read once, destroy at once
        const band = s.maxStopAskBand / 100;
        const sameSym = t && t.tradingsymbol == o.tradingsymbol;
        const samePx = t && o.premium > 0 && t.premium > 0
            && Math.abs(o.premium - t.premium) <= t.premium * band;
        if (t && sameSym && samePx) {
            g.quarterQty = true;
            g.quarterWhy = `veto (${t.codes}) taken by hand — 1/4 quantity`;
            const moneyTaken = String(t.codes || '').split(', ').filter(c => MONEY_RULES.includes(c));
            console.log(`⚠️ VETO TAKEN BY HAND AT 1/4: ${o.tradingsymbol} @ ₹${o.premium} — ${t.codes}`);
            if (moneyTaken.length) console.log(`‼️ MONEY BRAKE OVERRULED BY HAND: ${moneyTaken.join(', ')}`
                + ` — ${o.tradingsymbol} @ ₹${o.premium}, going in at 1/4 quantity`);
            return false;
        }
        if (t) console.log(`↻ quarter ticket ${o.confirm} no longer fits `
            + `(${t.tradingsymbol} @ ₹${t.premium} → ${o.tradingsymbol} @ ₹${o.premium}) — asking again`);
        const id = `qt${quarterTicketSeq++}`;
        quarterTickets.set(id, {
            tradingsymbol: o.tradingsymbol, premium: o.premium, at: Date.now(),
            codes: g.blockers.map(b => b.code).join(', ')
        });
        ask = {
            id, kind: 'quarter', tradingsymbol: o.tradingsymbol, premium: o.premium,
            codes: g.blockers.map(b => b.label),
            // which of them are money brakes, so the page can warn harder
            money: g.blockers.filter(b => MONEY_RULES.includes(b.code)).map(b => b.label),
            validSec: s.maxStopAskSec, bandPct: s.maxStopAskBand
        };
    }

    const why = g.blockers.map(b => `${b.label} — ${b.detail}`).join(' | ');
    const ar = autoRunState();
    console.log(`⛔ entry refused: ${why}`
        + (ask ? ` — asking for a second confirmation (${ask.id})` : '')
        + ` — ${ar.text}`);
    /*
    Only the wide-stop rows go to slwideLog.json. The other gates are
    written up elsewhere (setupLog, oiLog, the trade review); this file
    exists for the one rule that can be argued with.
    */
    if (wideRow) logSlwide({
        event: ask ? 'asked' : 'refused',
        ticket: ask ? ask.id : null,
        byHand: !!o.confirmable,
        tradingsymbol: o.tradingsymbol, premium: o.premium,
        stop: wideRow.rawStop, away: wideRow.away, limitPct: wideRow.limitPct,
        alsoBlocked: g.blockers.filter(b => b.code != 'slwide').map(b => b.code),
        // why no question was offered, when none was
        noAsk: ask ? null
            : (!o.confirmable ? 'not a hand click'
                : (!s.maxStopAsk ? 'maxStopAsk is off'
                    : (!wide ? 'other rules are also blocking' : null))),
    });
    res.status(423).json({
        error: `⛔ NO TRADE: ${g.blockers.map(b => b.label).join(' | ')}`,
        blockers: g.blockers, lock: g.lock, confirm: ask, autoRun: ar
    });
    return true;
}

/* ---------------------------------------------------------------------
TRADE ANALYSIS, DATE WISE

The per-trade review answers "why did THAT one go wrong?". This answers
the harder one: "what do I keep doing wrong?" -- one abstract per trading
day, built from tradeLog.json alone, so it also works for the days logged
before the review existed (those rows have no MFE/verdict; the day-level
patterns -- count, payoff, churn, re-entry speed, hour of day -- need none
of it).

Nothing here places or blocks an order. It is the paperwork that tells you
which no-trade rule you should be tightening.
--------------------------------------------------------------------- */

// "HH:mm:ss" -> minutes since midnight (log rows store local time strings)
function timeToMin(t) {
    const m = /^(\d{1,2}):(\d{2})/.exec(String(t || ''));
    return m ? (+m[1]) * 60 + (+m[2]) : null;
}

const TAG_LESSON = {
    entry: 'bought into chop or into a move already spent — the trade never went green',
    exit: 'sat through the whole round trip — up double digits, closed red',
    level: 'entered right on top of the stop level, so normal noise took you out',
    risk: 'stop too far for the size — one breach made a big hole',
    timing: 'clicked inside a forming candle and the candle went the other way',
    theta: 'held a long option sideways and paid rent for it',
    normal: 'setup simply failed — unavoidable cost, size is the only lever',
    win: 'worked',
    partial: 'no tick history (app restarted mid-trade)'
};

/*
One day, chewed into the numbers that actually drive the P&L, plus an
abstract that says the thing out loud.
*/
function analyseDay(date, rows) {
    const n = rows.length;
    const pnl = +rows.reduce((s, t) => s + (t.pnl || 0), 0).toFixed(2);
    const wins = rows.filter(t => (t.pnl || 0) > 0);
    const losses = rows.filter(t => (t.pnl || 0) < 0);
    const avgWin = wins.length ? +(wins.reduce((s, t) => s + t.pnl, 0) / wins.length).toFixed(2) : 0;
    const avgLoss = losses.length ? +(losses.reduce((s, t) => s + t.pnl, 0) / losses.length).toFixed(2) : 0;
    const best = rows.reduce((a, t) => (a == null || (t.pnl || 0) > (a.pnl || 0)) ? t : a, null);
    const worst = rows.reduce((a, t) => (a == null || (t.pnl || 0) < (a.pnl || 0)) ? t : a, null);

    const held = rows.map(t => t.heldMin).filter(v => v != null);
    const avgHoldMin = held.length ? +(held.reduce((s, v) => s + v, 0) / held.length).toFixed(1) : null;

    const tags = {}, reasons = {}, bySymbol = {}, byHour = {};
    for (const t of rows) {
        if (t.tag) tags[t.tag] = (tags[t.tag] || 0) + 1;
        const r = t.reasonLabel || t.reason || 'unrecorded';
        reasons[r] = (reasons[r] || 0) + 1;
        if (!bySymbol[t.tradingsymbol]) bySymbol[t.tradingsymbol] = { trades: 0, pnl: 0 };
        bySymbol[t.tradingsymbol].trades++;
        bySymbol[t.tradingsymbol].pnl = +(bySymbol[t.tradingsymbol].pnl + (t.pnl || 0)).toFixed(2);
        const mn = timeToMin(t.time);
        if (mn != null) {
            const h = String(Math.floor(mn / 60)).padStart(2, '0');
            if (!byHour[h]) byHour[h] = { trades: 0, pnl: 0 };
            byHour[h].trades++;
            byHour[h].pnl = +(byHour[h].pnl + (t.pnl || 0)).toFixed(2);
        }
    }

    // worst losing streak of the day, and how fast you went back in after a loss
    let streak = 0, maxStreak = 0, revenge = 0;
    for (let i = 0; i < n; i++) {
        if ((rows[i].pnl || 0) < 0) {
            streak++; maxStreak = Math.max(maxStreak, streak);
            const a = timeToMin(rows[i].time), b = i + 1 < n ? timeToMin(rows[i + 1].time) : null;
            // log rows carry close times only, so this is "in and out again
            // within 2 min of a loss" -- the tilt signature, close to close
            if (a != null && b != null && b - a <= 2) revenge++;
        } else streak = 0;
    }

    // what the day would have been if it had stopped at the trade cap...
    const nt = readNoTrade();
    const cap = nt.maxTradesPerDay;
    const firstN = +rows.slice(0, cap).reduce((s, t) => s + (t.pnl || 0), 0).toFixed(2);
    const afterN = +(pnl - firstN).toFixed(2);

    // ...and at the day-loss limit, which is usually the rule that bites first
    let run = 0, breachAt = -1;
    for (let i = 0; i < n; i++) {
        run += rows[i].pnl || 0;
        if (breachAt < 0 && run <= -Math.abs(nt.maxDayLoss)) breachAt = i;
    }
    const afterBreach = breachAt < 0 ? 0
        : +rows.slice(breachAt + 1).reduce((s, t) => s + (t.pnl || 0), 0).toFixed(2);
    const tradesAfterBreach = breachAt < 0 ? 0 : n - breachAt - 1;

    const topTag = Object.entries(tags).filter(([k]) => k != 'win')
        .sort((a, b) => b[1] - a[1])[0] || null;
    const churn = Object.entries(bySymbol).filter(([, v]) => v.trades >= 4)
        .sort((a, b) => a[1].pnl - b[1].pnl);
    const worstHour = Object.entries(byHour).sort((a, b) => a[1].pnl - b[1].pnl)[0] || null;

    // ---------------- the abstract ----------------
    const money = v => (v >= 0 ? '+₹' : '-₹') + Math.abs(v).toFixed(0);
    const parts = [], lessons = [];

    parts.push(`${n} trade${n == 1 ? '' : 's'}, ${wins.length}W/${losses.length}L, net ${money(pnl)}.`);
    if (wins.length && losses.length) {
        parts.push(`Average win ${money(avgWin)} against average loss ${money(avgLoss)}` +
            (Math.abs(avgLoss) > avgWin
                ? ` — the payoff is upside down, so even a ${Math.round(wins.length / n * 100)}% hit rate loses money.`
                : `, which is the right way round.`));
    }

    // the day-loss limit first: on a bad day it is almost always the rule
    // that would have cost the least to obey
    if (breachAt >= 0 && tradesAfterBreach > 0) {
        parts.push(`Crossed -₹${Math.abs(nt.maxDayLoss)} on trade ${breachAt + 1} of ${n}.`);
        lessons.push(afterBreach < 0
            ? `THE DAY-LOSS LIMIT is the rule that would have saved the most: the day was already past -₹${Math.abs(nt.maxDayLoss)} at trade ${breachAt + 1}, and the ${tradesAfterBreach} trades taken after that added ${money(afterBreach)}.`
            : `Past -₹${Math.abs(nt.maxDayLoss)} at trade ${breachAt + 1}; the ${tradesAfterBreach} trades after it clawed back ${money(afterBreach)} — it ended well, but that is the recovery that teaches the wrong lesson.`);
    }

    if (n > cap) {
        parts.push(`First ${cap} trades: ${money(firstN)}. Everything after: ${money(afterN)}.`);
        // only credit the trade cap when the damage actually came after it
        if (afterN < 0 && firstN >= 0)
            lessons.push(`OVERTRADING is the headline: ${money(firstN)} after ${cap} trades, then ${money(afterN)} over the next ${n - cap}. The trade cap alone would have saved the day.`);
        else if (afterN < 0 && Math.abs(afterN) > Math.abs(firstN))
            lessons.push(`${n} trades, and the bleed is in the tail: ${money(firstN)} over the first ${cap}, ${money(afterN)} over the next ${n - cap}. The trade cap takes out the worse half.`);
        else if (afterN < 0)
            lessons.push(`${n} trades is past the ${cap} cap, but the damage was front-loaded (${money(firstN)} in the first ${cap}, ${money(afterN)} after) — the trade cap is not what was needed here; size and the day-loss limit are.`);
        else
            lessons.push(`${n} trades is past the ${cap} cap and it worked out this time (${money(afterN)} after the cap) — which is exactly how the habit survives.`);
    }

    if (topTag) lessons.push(`Most common failure: ${topTag[0].toUpperCase()} (${topTag[1]}×) — ${TAG_LESSON[topTag[0]] || ''}.`);

    // a breach exit that filled well under the frozen level means the guard
    // had no resting order to modify (rejected target / app down), not that
    // the level was wrong -- worth separating from a sizing mistake
    const slipped = rows.filter(t => t.level != null && t.sell != null && t.sell < t.level * 0.95);
    if (slipped.length) {
        const w = slipped.reduce((a, t) => (a == null || t.pnl < a.pnl) ? t : a, null);
        lessons.push(`${slipped.length} exit${slipped.length == 1 ? '' : 's'} filled more than 5% BELOW the level the guard was watching (worst: ${w.tradingsymbol} ${w.time}, level ${w.level} → sold ${w.sell}). That is a guard failure, not a bad level — check the log for a rejected resting SELL.`);
    }

    if (maxStreak >= 3) lessons.push(`${maxStreak} losses in a row at one point — that is the stretch where a 10-minute lockout pays for itself.`);
    if (revenge >= 2) lessons.push(`${revenge} times you were in and out again within 2 minutes of a loss — re-entry on tilt, not on a setup.`);
    if (churn.length) {
        const [sym, v] = churn[0];
        lessons.push(`Churned ${sym} ${v.trades}× for ${money(v.pnl)} — repeating the same strike is averaging a view, not scalping.`);
    }
    if (worstHour && worstHour[1].pnl < 0 && worstHour[1].trades >= 3) {
        lessons.push(`Worst hour ${worstHour[0]}:00 — ${worstHour[1].trades} trades for ${money(worstHour[1].pnl)}. Consider making it a no-entry window.`);
    }
    if (avgHoldMin != null && avgHoldMin > 15 && pnl < 0) {
        lessons.push(`Average hold ${avgHoldMin} min on a scalping plan — long options bleed while you wait to be proved right.`);
    }
    if (worst && losses.length && Math.abs(worst.pnl) > Math.abs(pnl) * 0.5 && pnl < 0) {
        // don't blame size when the row cannot tell us whether a stop was
        // even resting -- an unprotected position looks exactly like oversizing
        const bare = worst.level == null;
        lessons.push(`One trade (${worst.tradingsymbol} ${worst.time}, ${money(worst.pnl)}${worst.exitPct != null ? ', ' + worst.exitPct + '%' : ''}) is over half the day's damage. `
            + (bare
                ? `This row has no guard data, so check the log for a rejected resting SELL before blaming size — a position with no exchange-side exit looks identical to oversizing.`
                : `The stop was resting and the level held, so this one is sizing.`));
    }
    if (!lessons.length) lessons.push(pnl >= 0 ? `Clean day — nothing in the numbers to fix.` : `Small, ordinary loss with no pattern in it.`);
    if (!rows.some(t => t.tag)) lessons.push(`(These rows predate the per-trade diagnosis, so only day-level patterns are available — no MFE/MAE, hold time or verdict.)`);

    return {
        date, trades: n, wins: wins.length, losses: losses.length, pnl,
        avgWin, avgLoss, avgHoldMin, maxLossStreak: maxStreak, revengeEntries: revenge,
        stopOuts: rows.filter(t => STOP_REASONS.includes(t.reason)).length,
        firstNPnl: firstN, afterNPnl: afterN, cap,
        dayLossLimit: Math.abs(nt.maxDayLoss),
        breachAtTrade: breachAt < 0 ? null : breachAt + 1, tradesAfterBreach, afterBreachPnl: afterBreach,
        best: best ? { tradingsymbol: best.tradingsymbol, time: best.time, pnl: best.pnl } : null,
        worst: worst ? { tradingsymbol: worst.tradingsymbol, time: worst.time, pnl: worst.pnl } : null,
        tags, reasons, bySymbol, byHour,
        abstract: parts.join(' '),
        lessons,
        rows
    };
}

/*
Date-wise analysis, newest day first, plus the across-days view: which
mistake repeats, and what the record looks like day by day.
*/
function analyseAll() {
    let log = [];
    try { log = JSON.parse(fs.readFileSync(TRADE_LOG_FILE, 'utf8')); } catch (e) { }
    const byDate = {};
    for (const t of log) (byDate[t.date] = byDate[t.date] || []).push(t);

    const days = Object.keys(byDate).sort().reverse().map(d => analyseDay(d, byDate[d]));

    const tagTotals = {};
    for (const d of days) for (const [k, v] of Object.entries(d.tags)) tagTotals[k] = (tagTotals[k] || 0) + v;
    const repeat = Object.entries(tagTotals).filter(([k]) => k != 'win').sort((a, b) => b[1] - a[1])[0] || null;
    const green = days.filter(d => d.pnl > 0), red = days.filter(d => d.pnl < 0);
    const total = +days.reduce((s, d) => s + d.pnl, 0).toFixed(2);
    const trades = days.reduce((s, d) => s + d.trades, 0);
    const money = v => (v >= 0 ? '+₹' : '-₹') + Math.abs(v).toFixed(0);

    const overall = {
        days: days.length, trades, pnl: total,
        greenDays: green.length, redDays: red.length,
        bestDay: days.reduce((a, d) => (a == null || d.pnl > a.pnl) ? d : a, null),
        worstDay: days.reduce((a, d) => (a == null || d.pnl < a.pnl) ? d : a, null),
        tagTotals,
        abstract: days.length
            ? `${days.length} trading day${days.length == 1 ? '' : 's'}, ${trades} trades, net ${money(total)} (${green.length} green / ${red.length} red).`
            + (repeat ? ` The mistake that repeats most is ${repeat[0].toUpperCase()} (${repeat[1]}×): ${TAG_LESSON[repeat[0]] || ''}.` : '')
            + (days.some(d => d.trades > d.cap) ? ` Trade count went past the daily cap on ${days.filter(d => d.trades > d.cap).length} of those days.` : '')
            : 'No closed trades logged yet.'
    };

    return { days, overall };
}

/*
The SELL orders of one symbol already booked today: in a logged trade, or as a
partial of the open one. `legacy` = a row from before order ids were kept, so
the ids alone cannot be trusted and the old subtraction is used that day.
*/
function bookedSells(token, tradingsymbol) {
    let log = [];
    try { log = JSON.parse(fs.readFileSync(TRADE_LOG_FILE, 'utf8')); } catch (e) { }
    const today = dayjs().format('YYYY-MM-DD');
    const rows = log.filter(t => t.date == today && t.tradingsymbol == tradingsymbol);
    const ids = new Set(rows.flatMap(t => t.orderIds || []));
    for (const x of partialFillsByToken.get(Number(token)) || []) if (x.id) ids.add(x.id);
    return { ids, legacy: rows.some(t => !t.orderIds) };
}

/*
One record per closed trade (read back by /api/pnl and thrown up as the
full-page review). Entry comes from the BUY fill we tracked (never Kite's
blended average_price); qty = the day's sold qty not yet logged, so chunked
exits and re-entries in the same symbol each log once, correctly. On top of
the money it stores how the trade behaved while it was open -- MFE/MAE, hold
time, the stop distance -- and the verdict built from them.
*/
function logClosedTrade({ tradingsymbol, position, sellPrice, fallbackQty, token, reason, level, ctx, legs }) {
    try {
        let log = [];
        try { log = JSON.parse(fs.readFileSync(TRADE_LOG_FILE, 'utf8')); } catch (e) { }
        const today = dayjs().format('YYYY-MM-DD');
        const already = log.filter(t => t.date == today && t.tradingsymbol == tradingsymbol)
            .reduce((s, t) => s + (t.quantity || 0) + (t.partials || []).reduce((a, x) => a + (Number(x.qty) || 0), 0), 0);
        const partials = partialFillsByToken.get(Number(token)) || [];
        const partialQty = partials.reduce((a, p) => a + (Number(p.qty) || 0), 0);
        // by order id when the caller has the fills (always, for a live close);
        // the old subtraction is only the fallback
        const qty = (legs && legs.qty)
            || Math.max(0, (position ? position.day_sell_quantity : 0) - already - partialQty)
            || Number(fallbackQty) || 0;
        const buy = (ctx && ctx.entry) || actualBuyPriceByToken.get(token);
        const pnl = (buy != null && sellPrice > 0 && qty > 0)
            ? +((sellPrice - buy) * qty).toFixed(2)
            : (position ? position.pnl : null); // entry unknown (restart): symbol's day total is the best we have

        const pct = (a, b) => (a != null && b) ? +(((a - b) / b) * 100).toFixed(2) : null;
        const mfePct = ctx ? pct(ctx.maxLtp, buy) : null;
        const maePct = ctx ? pct(ctx.minLtp, buy) : null;
        const exitPct = pct(sellPrice, buy);
        const heldMin = ctx ? +((Date.now() - ctx.entryAt) / 60000).toFixed(2) : null;
        const levelGapPct = (level != null && buy) ? +(((buy - level) / buy) * 100).toFixed(2) : null;
        const why = (ctx && buy && sellPrice)
            ? diagnoseTrade({ reason, entry: buy, exit: sellPrice, mfePct, maePct, exitPct, heldMin, levelGapPct, qty, pnl })
            : {
                verdict: `Closed ${exitPct != null ? (exitPct >= 0 ? '+' : '') + exitPct + '%' : ''} — no tick history for this entry (the app restarted while it was open), so entry-vs-exit cannot be judged.`,
                points: ['fix: nothing to learn from this one; the review needs the position to have been open while the app was running.'],
                tag: 'partial'
            };

        /*
        What the trade actually made. `pnl` stays gross -- it is what the
        exchange reports, every old row in the log is gross, and changing
        its meaning would silently rewrite the history. `net` is the money
        that reached the account. On a scalp the two can have different
        signs, which is the whole reason this is here.
        */
        const trip = (buy > 0 && sellPrice > 0 && qty > 0)
            ? roundTrip({ buy, sell: sellPrice, quantity: qty, exchange: position ? position.exchange : null })
            : null;

        const rec = {
            date: today, time: dayjs().format('HH:mm:ss'), tradingsymbol,
            orderIds: legs ? [...partials.map(x => x.id).filter(Boolean), ...legs.ids] : null,
            quantity: qty, buy: buy != null ? +Number(buy).toFixed(2) : null,
            sell: sellPrice ? +Number(sellPrice).toFixed(2) : null,
            pnl, symbolDayPnl: position ? position.pnl : null,
            /*
            `pnl` is this leg only -- the runner. `tradePnl` is the whole
            trade, partials included, and is the number to judge the trade by.
            */
            partials: partials.length ? partials.map(x => ({ qty: x.qty, price: x.price, gain: x.gain })) : null,
            tradePnl: pnl != null
                ? +(pnl + partials.reduce((a, x) => a + (Number(x.gain) || 0), 0)).toFixed(2)
                : null,
            net: trip ? trip.net : null,
            charges: trip ? trip.total : null,
            breakEven: trip ? trip.breakEven : null,
            reason: reason || 'unknown', reasonLabel: EXIT_LABELS[reason] || EXIT_LABELS.unknown,
            mfePct, maePct, exitPct, heldMin, level: level != null ? level : null, levelGapPct,
            verdict: why.verdict, points: why.points, tag: why.tag
        };
        log.push(rec);
        fs.writeFileSync(TRADE_LOG_FILE, JSON.stringify(log, null, 2));
        familiar.forget();          // the record this trade is judged against just changed
        console.log(`🧾 Trade logged: ${tradingsymbol} qty ${qty} buy ${buy} sell ${sellPrice} `
            + `gross ${pnl}${trip ? ` − charges ${trip.total} = NET ${trip.net}` : ''} [${rec.reasonLabel}]`
            + (partials.length
                ? `\n   ↳ plus ${partials.length} partial${partials.length == 1 ? '' : 's'} `
                  + `(${partials.map(x => `${x.qty} @ ${x.price}`).join(', ')}) — whole trade gross ${rec.tradePnl}`
                : ''));
        console.log(`   ↳ ${rec.verdict}`);
        return rec;
    } catch (err) { console.log(err, '⚠️ trade log failed'); return null; }
}

/*
Places THE resting SELL on a fill: a LIMIT target or an SL, per
guardSettings.json (or this entry's one-shot override).
*/
/*
One placement at a time per token. A BUY fill and the 15-second guard pass can
land together, and each used to place its own full set of SL chunks -- that is
where the duplicate SL sets (five for one position on 01/12/2026) came from.
*/
const placingFirstByToken = new Set();

/*
Tokens this app has already rested a stop for. The one purpose is speed: the
first leg of a trade must not wait for two REST calls before its stop goes
out, so the book is only re-read when something is already known to be there
(this set, the guard's cached orders, or a position the guard has seen).
*/
const stopRestedByToken = new Set();

async function placeFirstOrder(args) {
    const t = Number(args.instrument_token);
    if (placingFirstByToken.has(t)) {
        console.log(`⏭ ${args.tradingsymbol}: the first order is already going out — not placing a second set`);
        return;
    }
    placingFirstByToken.add(t);
    try {
        /*
        A SECOND LEG JOINS THE STOP THAT IS ALREADY THERE (02/12/2026).
        Every BUY fill used to come here and place its own SL, so an entry
        taken in three legs ended with three SL orders. Now, if a stop is
        already resting for this symbol, the new leg is simply added to it
        -- the one order is resized to cover the whole position -- and no
        second SL goes out. A per-entry target choice on a later leg is
        dropped on purpose: the single stop covers everything held, which
        is the safe side of that trade-off.
        */
        const maybeAlready = stopRestedByToken.has(t)
            || (guardRestingByToken.get(t) || []).some(o => o.order_type == 'SL')
            || guardPositionByToken.has(t);
        const joined = maybeAlready ? await joinRestingStop(args.tradingsymbol, t) : null;
        if (joined) return joined;
        return await placeFirstOrderInner(args);
    } finally {
        placingFirstByToken.delete(t);
    }
}

// returns the order id(s) of the stop the new leg joined, or null if there
// is nothing resting yet and the first order still has to be placed
async function joinRestingStop(tradingsymbol, token) {
    let positions, orders;
    try {
        [positions, orders] = await Promise.all([
            kiteRetry(() => kite.getPositions()),
            kiteRetry(() => kite.getOrders())
        ]);
    } catch (e) {
        console.log(`\u26a0\ufe0f ${tradingsymbol}: could not read the book before the first order (${String(e.message || e).slice(0, 70)}) \u2014 placing as usual`);
        return null;
    }
    const pos = (positions.net || []).find(p => p.tradingsymbol == tradingsymbol && p.quantity > 0);
    const resting = orders.filter(o => o.tradingsymbol == tradingsymbol &&
        o.transaction_type == 'SELL' && RESTING_ORDER_STATUSES.includes(o.status));
    const sls = resting.filter(o => o.order_type == 'SL');
    if (!pos || !sls.length) return null;

    const want = stopCoverQty(pos, resting);
    await mergeStops(token, pos, resting, 'new leg');
    /*
    Read the book again, do not trust the plan. mergeStops can top up or
    cancel chunks, and a refusal must be SAID -- a claim that the leg is
    covered when it is not is how a position ends up bare (10/12/2026).
    */
    let live = (guardRestingByToken.get(Number(token)) || resting)
        .filter(o => !o.gone && o.order_type == 'SL');
    try {
        const fresh = await kiteRetry(() => kite.getOrders());
        const mine = fresh.filter(o => o.tradingsymbol == tradingsymbol &&
            o.transaction_type == 'SELL' && RESTING_ORDER_STATUSES.includes(o.status));
        if (mine.some(o => o.order_type == 'SL')) live = mine.filter(o => o.order_type == 'SL');
    } catch (e) {}
    const covered = live.reduce((a, o) => a + Math.max(0, (o.quantity || 0) - (o.filled_quantity || 0)), 0);
    if (covered < want) {
        /*
        Place ONLY the missing units, at the trigger already being watched.
        Letting placeFirstOrderInner run instead would send a stop for this
        leg's whole quantity on top of what is already resting, and for a
        moment the resting SELL would be more than is held -- a spike in
        that moment sells short.
        */
        const miss = want - covered;
        const lvl = breachLevelByToken.get(Number(token))
            ?? Math.min(...live.map(o => Number(o.trigger_price)).filter(p => p > 0));
        const trigger = roundDownToTick(Number(lvl));
        if (trigger > 0) {
            try {
                const ids = await placeOrderInFreezeChunks(kite, {
                    exchange: pos.exchange || 'NFO', tradingsymbol, instrument_token: Number(token),
                    transaction_type: 'SELL', order_type: 'SL', quantity: miss,
                    product: pos.product || 'NRML', price: roundDownToTick(trigger * 0.99),
                    trigger_price: trigger, validity: 'DAY'
                }, lotSizeByToken.get(Number(token)) || 1);
                console.log(`\ud83c\udfaf ${tradingsymbol}: the resting stop covered ${covered} of ${want} held \u2014 the missing ${miss} rested at ${trigger}, one price, one line`);
                return live.map(o => o.order_id).concat(ids || []);
            } catch (err) {
                console.log(err, `\u274c ${tradingsymbol}: could not rest the missing ${miss} \u2014 those units have NO stop`);
            }
        }
        console.log(`\u26a0\ufe0f ${tradingsymbol}: the resting stop covers ${covered} of ${want} held \u2014 placing a fresh stop`);
        return null;
    }
    console.log(`\ud83d\udccf ${tradingsymbol}: a stop is already resting \u2014 this leg joined it`
        + `, one stop for ${covered} (${live.length} order${live.length == 1 ? '' : 's'}), no second SL placed`);
    return live.map(o => o.order_id);
}

async function placeFirstOrderInner({ instrument_token, tradingsymbol, exchange, quantity, buyPrice }) {
    lastEntryAt = Date.now(); lastEntrySym = tradingsymbol;   // the impulse gate's clock

    const s = readGuardSettings();
    const perEntry = takeFirstOrderOverride(instrument_token);
    let which = perEntry || s.firstOrder;

    /*
    The exchange rejects a SELL LIMIT above the upper circuit band. On
    28/10/2026 a +50% target on a 53.93 premium worked out to ~80.9 against
    an 80.15 band: rejected on every refresh for the whole trade, so the
    position had no resting SELL at all. Clamp the target into the band,
    and if the band is too tight to rest a target above entry, protect the
    position with an SL instead of leaving it bare.
    */
    let upper = null;
    try {
        const key = `${exchange || 'NFO'}:${tradingsymbol}`;
        const q = await kiteRetry(() => kite.getQuote([key]));
        if (q && q[key] && q[key].upper_circuit_limit > 0) upper = q[key].upper_circuit_limit;
    } catch (e) {
        console.log(`⚠️ no quote for ${tradingsymbol} — placing the first order without a circuit clamp`);
    }

    let note = '';
    if (which != 'sl' && upper) {
        const wanted = roundUpToTick(buyPrice * (1 + s.targetPct / 100));
        if (wanted >= upper) {
            const clamped = roundDownToTick(upper * 0.995);
            if (clamped > buyPrice) {
                note = ` [clamped from ${wanted}: upper circuit ${upper}]`;
            } else {
                which = 'sl';
                note = ` [target impossible: +${s.targetPct}% = ${wanted} is above the ${upper} circuit band and the band is at entry — resting an SL instead]`;
            }
        }
    }

    /*
    A per-entry 'target' (the chart's own choice, or a green-candle quick
    scalp) now BEATS the partial split: a scalp wants its exit resting at the
    exchange, not an SL plus an app-side profit-take. Only the per-entry
    choice does this -- the standing firstOrder setting keeps the old
    stop-first behaviour -- and only if the circuit clamp above did not
    already downgrade it to an SL.
    */
    const targetFirst = perEntry == 'target' && which == 'target';

    /*
    Where the money comes off: the immediate resistance on this option's own
    chart, not a round +N%. Part of the lot rests there as a LIMIT, the rest
    keeps a real SL at the exchange, and once price CLEARS that resistance
    the level itself becomes the stop (maybeTrail). A fixed +targetPct%
    ignores where price actually struggled; a swing high is the place it
    already failed to get through once.
    */
    let levels = null;
    try { levels = await computeLevels(instrument_token); }
    catch (e) { console.log(`⚠️ no levels for ${tradingsymbol} — ${String(e.message || e).slice(0, 90)}`); }

    const lot = lotSizeByToken.get(Number(instrument_token)) || quantity;
    const res = pickResistance(levels, buyPrice, s, upper);
    const sup = pickSupport(levels, buyPrice);
    /*
    The level was frozen by freezeBreachLevel() immediately before this call,
    so in 'breach' mode the resting SL and the per-tick watcher are the same
    number by construction. No second Kite call, no chance of drift.
    */
    const frozen = breachLevelByToken.get(Number(instrument_token));
    let planned = plannedStop(buyPrice, levels, s, frozen);
    /*
    A confirmed near stop beats everything: the second click was a yes to
    THIS stop, under the nearer low, not to the 3-candle one. The watched
    line moves onto the same level for the same reason the cap moves it --
    one line, watched and rested at, or it is the 29/10/2026 split brain.
    */
    const near = takeNearStop(instrument_token);
    if (near && near.stop > 0 && near.stop < buyPrice) {
        planned = { stop: near.stop,
            why: `confirmed NEAR STOP — one tick under the ${near.source} ${near.level}`
                + ` (${(((buyPrice - near.stop) / buyPrice) * 100).toFixed(1)}% under ${buyPrice})` };
        const t = Number(instrument_token);
        breachLevelByToken.set(t, near.level);
        breachSymbolByToken.set(t, tradingsymbol);
        saveBreachOverride(t, near.level);
        writeGuardState();
        console.log(`📏 ${tradingsymbol}: near stop confirmed — breach line moved to the ${near.source} ${near.level}, stop ${near.stop}`);
    }
    /*
    The cap bit, so the stop is no longer under the real low. Move the
    watched line up to the capped line as well, or the app would sit there
    waiting for a low the exchange SL will never let the trade reach --
    the 29/10/2026 split brain, in the other direction.
    */
    if (planned.capped && planned.line > 0) {
        const t = Number(instrument_token);
        breachLevelByToken.set(t, planned.line);
        breachSymbolByToken.set(t, tradingsymbol);
        saveBreachOverride(t, planned.line);   // else applyBreachOverrides() puts the raw low back
        writeGuardState();
        console.log(`📏 ${tradingsymbol}: ${breachLabel(s)} ${planned.rawLevel} is too far`
            + ` (stop would be ${planned.rawStop}) — breach line capped to ${planned.line}, stop ${planned.stop}`);
    }

    let partial = null;
    if (res && s.partialPct > 0) {
        const pq = Math.floor((quantity * s.partialPct / 100) / lot) * lot;
        // a split needs something left to hold: a single lot cannot be halved
        if (pq >= lot && pq < quantity) partial = { price: res.price, qty: pq, touches: res.touches };
    }
    if (res && !partial) {
        console.log(`ℹ️ ${tradingsymbol}: resistance ${res.price} found but ${quantity} is one lot — no split, whole lot on the ${which.toUpperCase()}`);
    }

    const build = (kind, price) => {
        if (kind == 'sl') {
            const trigger = planned.stop;
            const limit = roundDownToTick(trigger * 0.99); // marketable once triggered
            return { part: { order_type: "SL", price: limit, trigger_price: trigger },
                desc: `SL trigger ${trigger} @ ${limit} — ${planned.why}, ${(((buyPrice - trigger) / buyPrice) * 100).toFixed(1)}% under ${buyPrice}` };
        }
        if (kind == 'level' || kind == 'scalp') {
            const pct = (((price - buyPrice) / buyPrice) * 100).toFixed(1);
            return { part: { order_type: "LIMIT", price },
                desc: kind == 'scalp'
                    ? `SCALP exit ${price} at the immediate resistance (+${pct}%), whole lot, NO exchange stop`
                    : `partial target ${price} at the immediate resistance (+${pct}%)` };
        }
        let targetPrice = roundUpToTick(buyPrice * (1 + s.targetPct / 100));
        if (upper && targetPrice >= upper) targetPrice = roundDownToTick(upper * 0.995);
        return { part: { order_type: "LIMIT", price: targetPrice },
            desc: `target ${targetPrice} (buy ${buyPrice} + ${s.targetPct}%)` };
    };

    const send = async (kind, qty, price) => {
        const { part, desc } = build(kind, price);
        const ids = await placeOrderInFreezeChunks(kite, {
            exchange: exchange || "NFO",
            tradingsymbol,
            transaction_type: "SELL",
            quantity: qty,
            ...part,
            product: "NRML",
            validity: "DAY",
            tag: TARGET_ORDER_TAG
        }, lotSizeByToken.get(Number(instrument_token)));
        console.log(`🎯 ${tradingsymbol} ×${qty}: ${desc}${note}${perEntry ? ' [per-entry choice from the chart]' : ''}. Order ID(s): ${ids.join(', ')}`);
        // one stop, one price: the watched level IS this trigger, not a tick above it
        if (kind == 'sl' && ids.length) {
            oneStopPrice(instrument_token, tradingsymbol, planned.stop, 'first order');
            stopRestedByToken.add(Number(instrument_token));   // a later leg joins THIS stop
        }
        return ids;
    };

    /*
    Say the money at risk from the orders that actually rested, never from
    the intention. The stop is a real trigger, so the number is real; with
    only a target resting there is no exchange-side stop at all and the
    honest answer is the whole premium, which is what the page then shows.
    */
    const sayRisk = (stop, kind) => {
        const premium = +(buyPrice * quantity).toFixed(0);
        const risk = stop ? +((buyPrice - stop) * quantity).toFixed(0) : null;
        console.log(stop
            ? `💸 risk on this entry: ₹${risk} (${quantity} × ${buyPrice.toFixed(2)} → stop ${stop}), premium at stake ₹${premium}`
            : `💸 NO exchange-side stop on this entry — the whole ₹${premium} premium is at risk until the app's guard line fires`);
        broadcast({
            type: 'entry_risk', tradingsymbol, quantity, kind,
            buy: +buyPrice.toFixed(2), stop, risk, premium,
            riskPct: stop ? +(((buyPrice - stop) / buyPrice) * 100).toFixed(2) : null,
            partial: partial ? { price: partial.price, qty: partial.qty } : null,
            support: sup ? sup.price : null, stopWhy: stop ? planned.why : null,
            // what the partial pays per rupee risked, from the orders that rested
            rr: (stop && partial && stop < buyPrice)
                ? +((partial.price - buyPrice) / (buyPrice - stop)).toFixed(2) : null
        });
    };

    try {

        if (targetFirst) {
            /*
            Whole lot resting at the immediate resistance -- that is the scalp.
            No resistance found means no level to scalp into, so fall back to
            the +targetPct% LIMIT. Either way there is no exchange-side stop:
            the frozen breach line and the per-tick watcher are the exit, and
            sayRisk() reports the whole premium, not a stop distance.
            */
            const ids = res ? await send('scalp', quantity, res.price) : await send('target', quantity);
            console.log(`⚡ ${tradingsymbol}: TARGET FIRST (per-entry) — ${res ? `whole lot at the resistance ${res.price}` : `+${s.targetPct}% LIMIT, no resistance found`}; the ${breachLabel(s)} line is the only stop until the next guard refresh`);
            sayRisk(null, res ? 'scalp' : 'target');
            armTrail(instrument_token, tradingsymbol, { entry: buyPrice, levels, partial: null, support: sup, trail: s.trail, slIds: [] });
            markProtected(instrument_token);
            return ids;
        }

        if (partial && s.partialMode == 'app') {
            /*
            The whole position is stopped at the exchange; the partial is
            this app's job. If the app dies the profit-take is missed --
            and nothing worse than that.
            */
            const ids = await send('sl', quantity);
            const appSide = ids.length == 1;   // the quantity dance in maybePartial needs one order
            if (!appSide) console.log(`⚠️ ${tradingsymbol}: the stop is ${ids.length} freeze chunks — no app-side partial, the trail still runs`);
            sayRisk(planned.stop, 'sl');
            console.log(`✂️ ${tradingsymbol}: ${partial.qty} of ${quantity} will be sold at ${partial.price} (resistance, ${partial.touches} touch${partial.touches > 1 ? 'es' : ''}) by this app; stop ${planned.stop} covers all ${quantity} at the exchange`);
            armTrail(instrument_token, tradingsymbol, { entry: buyPrice, levels, partial, support: sup, trail: s.trail, appSide, slIds: ids });
            markProtected(instrument_token);
            return ids;
        }

        if (partial) {
            const runner = quantity - partial.qty;
            // the stop goes out FIRST: if the second leg fails, what is already
            // placed is the protective one, never the profitable one
            const slIds = await send('sl', runner);
            try {
                const pIds = await send('level', partial.qty, partial.price);
                sayRisk(planned.stop, 'split');
                console.log(`✂️ ${tradingsymbol}: ${partial.qty} resting at ${partial.price} (resistance, ${partial.touches} touch${partial.touches > 1 ? 'es' : ''}), ${runner} held with the stop at ${planned.stop}`);
                armTrail(instrument_token, tradingsymbol, { entry: buyPrice, levels, partial, support: sup, trail: s.trail, slIds });
                markProtected(instrument_token);
                return [...slIds, ...pIds];
            } catch (e) {
                /*
                The LIMIT at the level was refused. Cover the other half with
                an SL too -- a position never waits bare for a profit order --
                and take the partial app-side when price reaches the level.
                One SL order: that keeps the quantity dance in maybePartial
                unambiguous, so only try it when the first leg was one order.
                */
                console.log(e, `⚠️ ${tradingsymbol}: the partial LIMIT at ${partial.price} was refused — covering that half with an SL and taking the partial app-side`);
                const slIds2 = await send('sl', partial.qty);
                const appSide = slIds.length == 1 && slIds2.length == 1;
                if (!appSide) console.log(`⚠️ ${tradingsymbol}: the stop is split across ${slIds.length + slIds2.length} orders — no app-side partial, the trail still runs`);
                sayRisk(planned.stop, 'sl');
                armTrail(instrument_token, tradingsymbol, { entry: buyPrice, levels, partial, support: sup, trail: s.trail, appSide, slIds: [...slIds, ...slIds2] });
                markProtected(instrument_token);
                return [...slIds, ...slIds2];
            }
        }

        const ids = await send(which, quantity);
        sayRisk(which == 'sl' ? planned.stop : null, which);
        armTrail(instrument_token, tradingsymbol, { entry: buyPrice, levels, partial: null, support: sup, trail: s.trail, slIds: which == 'sl' ? ids : [] });
        markProtected(instrument_token);
        return ids;

    } catch (err) {
        console.log(err, `❌ first order rejected for ${tradingsymbol}`);
        // whatever the reason, a long option must not sit with no resting
        // SELL: an SL sits below the market, so no circuit band can refuse it
        if (which != 'sl') {
            try {
                const ids = await send('sl', quantity);
                console.log(`🛟 fell back to an SL for ${tradingsymbol} — the target was refused`);
                sayRisk(planned.stop, 'sl');
                armTrail(instrument_token, tradingsymbol, { entry: buyPrice, levels, partial: null, support: sup, trail: s.trail, slIds: ids });
                markProtected(instrument_token);
                return ids;
            } catch (e2) { console.log(e2, `❌ SL fallback also rejected for ${tradingsymbol}`); }
        }
        markUnprotected(instrument_token, tradingsymbol, String(err.message || err).slice(0, 160));
        throw err;
    }
}

/*
Unprotected = an open long with no resting SELL that the guard could not
fix. It beeps on the page, it is a hard no-trade blocker (you do not add a
second unguarded position), and the per-tick breach exit will now sell
outright instead of waiting for an order to modify.
*/
const unprotectedByToken = new Map();   // token -> { tradingsymbol, since, why }

function markUnprotected(token, tradingsymbol, why) {
    const t = Number(token);
    if (!unprotectedByToken.has(t)) {
        unprotectedByToken.set(t, { tradingsymbol, since: Date.now(), why });
        console.log(`🔴 UNPROTECTED: ${tradingsymbol} has no resting SELL — ${why}`);
    }
    broadcast({ type: 'unprotected', list: unprotectedList() });
}

function markProtected(token) {
    const t = Number(token);
    if (unprotectedByToken.delete(t)) {
        console.log(`🟢 protected again: resting SELL is back on token ${t}`);
        broadcast({ type: 'unprotected', list: unprotectedList() });
    }
}

function unprotectedList() {
    return [...unprotectedByToken.entries()].map(([token, v]) => ({
        token, tradingsymbol: v.tradingsymbol, why: v.why,
        forMin: +((Date.now() - v.since) / 60000).toFixed(1)
    }));
}

/*
What this entry puts at risk, BEFORE it is placed: the stop the guard will
rest, in rupees. SL first -> a real number. Target first -> there is no
exchange-side stop, so the premium is the risk; the caller shows that.
*/
// NFO or BFO for a token: the charges differ between NSE and BSE options
function exchangeOf(token) {
    const inst = instByToken.get(Number(token));
    return inst ? inst.exchange : null;
}

async function riskPreview({ price, quantity, firstOrder, token }) {
    const s = readGuardSettings();
    const which = ['target', 'sl'].includes(firstOrder) ? firstOrder : s.firstOrder;
    const premium = +(price * quantity).toFixed(0);
    if (which != 'sl') {
        // no resting stop: the whole premium is the risk, and it still costs
        // the round trip on top
        const t = roundTrip({ buy: price, quantity, exchange: exchangeOf(token) });
        return { firstOrder: which, stop: null, risk: null, riskPct: null, premium, slMode: s.slMode,
            charges: t.total, breakEven: t.breakEven, breakEvenPct: t.breakEvenPct,
            riskNet: -Math.round(premium + t.total),
            note: 'target first — no exchange-side stop, the app-side guard line is the only exit' };
    }
    /*
    With slMode 'level' the stop is a tick under the immediate support, so
    the honest preview needs that support -- hence the token. Without one
    the exact spot is unknowable in advance, so the reply says so instead of
    quoting a single number it would be wrong about.
    */
    let levels = null, known = true;
    if (Number(token) > 0) {
        // levels are wanted in every mode: the resistance is the partial
        // target and so the R:R, whatever decides the stop
        try { levels = await computeLevels(Number(token)); }
        catch (e) { if (s.slMode == 'level') known = false; }
    } else if (s.slMode == 'level') {
        known = false;
    }
    const breach = Number(token) > 0
        ? (breachLevelByToken.get(Number(token)) != null ? breachLevelByToken.get(Number(token)) : breachNow(token))
        : null;
    if (s.slMode == 'breach' && !(breach > 0)) known = false;
    const { stop, why } = plannedStop(price, levels, s, breach);
    /*
    The partial target is the immediate resistance, so its reward-to-risk is
    knowable at entry -- and worth reporting, because a level only 2% up
    against a 2% stop is a 1:1 partial. Reported, not blocked: where the
    level sits is the market's call, whether 1:1 is worth taking is yours.
    */
    const res = levels ? pickResistance(levels, price, s, null) : null;
    const rr = (res && stop < price) ? +((res.price - price) / (price - stop)).toFixed(2) : null;
    /*
    What the click can actually cost, and what it has to clear to be worth
    anything. `risk` is the price distance to the stop -- the honest answer
    to "how far can it go against me". `riskNet` is the money gone if the
    stop fills: that distance PLUS the round-trip bill, which is charged
    whether the trade works or not. On a one-lot scalp the bill is a real
    part of the loss and leaving it out made every preview flattering.

    The exit leg is costed at the STOP price, because that is the sell this
    number is about.
    */
    const atStop = roundTrip({ buy: price, sell: stop, quantity, exchange: exchangeOf(token) });
    const atEntry = roundTrip({ buy: price, quantity, exchange: exchangeOf(token) });
    const rrNet = (res && stop < price && atEntry.breakEven < res.price)
        ? +((res.price - atEntry.breakEven) / (atEntry.breakEven - stop)).toFixed(2)
        : null;
    return {
        firstOrder: which, stop, premium, slMode: s.slMode, known,
        target: res ? res.price : null, rr,
        risk: +((price - stop) * quantity).toFixed(0),
        riskPct: +(((price - stop) / price) * 100).toFixed(2),
        // the same loss with the bill in it, and the price that gets out whole
        riskNet: atStop.net != null ? -Math.round(Math.abs(atStop.net)) : null,
        charges: atEntry.total,
        breakEven: atEntry.breakEven,
        breakEvenPct: atEntry.breakEvenPct,
        rrNet,
        // no mode is capped any more, so there is no "worst case" to quote:
        // the stop is wherever the level puts it. Kept as nulls so an older
        // cached page that still reads these fields renders nothing, not a lie.
        worstStop: null, worstRisk: null, worstPct: null,
        note: known ? why : (s.slMode == 'breach'
            ? `no completed ${breachLabel(s)} on this token yet — the stop would fall back to a flat ${s.slPct}%`
            : `no support located yet — the stop lands a tick under the immediate support, floor ${s.slPct}%`)
    };
}

/* ---------------------------------------------------------------------
OPEN INTEREST: SHORT COVERING AS AN ENTRY

The read: on a CE, price rising while OI FALLS means the writers are buying
their shorts back. Nobody is selling into the move, so it tends to keep
going. Price rising while OI RISES is the opposite -- fresh writers are
capping it.

Two things to know before trusting this:

1. Kite publishes OI roughly every 3 minutes, not every tick. On 28/10 the
   option's OI changed 143 times across 385 minutes. So the drop is always
   a few minutes stale and no lookback under ~5 minutes means anything.

2. On 28/10's data this signal was a COIN FLIP. Simulated against the real
   exit rules (2% stop, half out at the resistance, trail to breakeven) the
   win rate sat at 10-67% depending on where the thresholds were put, and
   the sign flipped between neighbouring thresholds -- which is noise, not
   an edge. Sample sizes were 3 to 12 trades on one day.

So this ships as an ALERT that logs itself, with `autoBuy` off. Every fire
is written to oiLog.json with the forward price at +5/+10/+15/+30 minutes,
so after a week /api/oiLog can answer "does this pay?" with real numbers
instead of a hunch. Turn autoBuy on when it does.
--------------------------------------------------------------------- */

const OI_FILE = path.join(__dirname, 'oiSignals.json');
const OI_LOG_FILE = dataFile('oiLog.json');

const OI_DEFAULTS = {
    enabled: true,      // detect and log
    autoBuy: true,      // place a real BUY on a fire -- ON from 12/12/2026, user's choice ("auto-buy always on")
    autoBuyClearOnly: true, // ...but only on a CLEAR fire, never on a bare 'maybe'
    lookMin: 5,         // minutes back to measure the OI and price change over
    oiDropPct: 3,       // OI must be at least this much LOWER than lookMin ago
    pxUpPct: 1.5,       // and price at least this much HIGHER
    cooldownMin: 10,    // per symbol, so one unwind is not twenty signals
    minRR: 2,           // skip the fire if the partial at the resistance pays less
    quantity: 0,        // 0 = max whole lots the live cash buys (risk-capped); >0 = fixed qty
    /*
    A CLEAR UNWIND (07/12/2026, user's instruction: "time break hour break
    or number of trade break shall not applicable to clear short covering
    signal").

    EVERY veto stands aside for a short covering signal (see SC_OPEN) --
    but only for a CLEAR one, not for every fire that scrapes past
    oiDropPct/pxUpPct. A bare fire at 3% OI and 1.5% price is the detector
    saying "maybe", and since the opening now switches off the day loss cap
    and the exit lockout as well, a maybe is nowhere near enough to earn
    it. The higher bar is the only thing left standing between a noisy OI
    print and a gate with nothing in it.

    So "clear" is a second, higher bar on the same two numbers, plus the
    plan has to be worth taking: the levels must be known and the partial
    at the resistance must pay at least minRR. No levels = no R = not
    clear, because a signal we cannot plan is not evidence of anything.

    clearOpenMin is how long one clear fire keeps the gate open for that
    strike -- long enough for a hand click to follow the alert, short
    enough that every rule comes back on its own.
    */
    clearOiDropPct: 6,  // a CLEAR unwind: OI down at least this much
    clearPxUpPct: 3,    // and price up at least this much
    clearOpenMin: 15,   // minutes a clear fire keeps every veto off
    /*
    THE SLOW UNWIND (11/12/2026). NIFTY 26250 CE: OI 5.5M -> 3.5M while
    price went 13 -> 50 over ~110 minutes. That is only about -2% OI per
    5 minutes, so the 5-minute window above never saw it. Over 30 minutes
    the same move is about -12% OI and +44% price. So a second, slower
    window: OI down slowOiDropPct AND price up slowPxUpPct over
    slowLookMin. It counts as CLEAR on its own numbers (the R check below
    still applies when clearNeedRR is on).
    */
    slowLookMin: 30,
    slowOiDropPct: 10,
    slowPxUpPct: 10,
    clearNeedRR: true,  // a clear fire also needs rr >= minRR (on 11/12 this vetoed all 4 clear-sized fires)
    /*
    WATCH ATM +-N WITHOUT A CHART. The detector only sees tokens that tick,
    and only charted / held / armed tokens used to tick -- so 26250 CE was
    never checked on 11/12. These indices get CE+PE at ATM +- watchAtm,
    nearest expiry, re-centred every minute.
    */
    watchIndices: ['NIFTY'],
    watchAtm: 5,
    /*
    WRITERS BUILDING: on 11/12 the morning 26200/26250 CE buys (15 trades,
    net -10.5k) were all taken while OI rose and price fell -- writers
    adding, the mirror of short covering. Block a CE BUY while, over
    writersLookMin, OI is up writersOiUpPct AND price is down
    writersPxDownPct. A clear short covering fire still opens it.
    */
    blockWriters: true,
    writersLookMin: 30,
    writersOiUpPct: 5,
    writersPxDownPct: 5,
    /*
    QUICK EXIT for an OI auto-buy: 11/12's log said a fire held 5m paid
    (+28% summed, 8W/11L), held 15m lost (-20%), held 30m lost 12 of 13.
    So an auto-buy is sold exitAfterMin minutes after the fill, unless the
    stop got it first. 0 = no time exit.
    */
    exitAfterMin: 5
};

let oiCfgCache = null, oiCfgAt = 0;
function readOiCfg() {
    // the detector asks once per tick, so the file is read at most once a
    // second and a Save invalidates the cache outright
    if (oiCfgCache && Date.now() - oiCfgAt < 1000) return oiCfgCache;
    try { oiCfgCache = { ...OI_DEFAULTS, ...JSON.parse(fs.readFileSync(OI_FILE, 'utf8')) }; }
    catch (e) { oiCfgCache = { ...OI_DEFAULTS }; }
    oiCfgAt = Date.now();
    return oiCfgCache;
}
function writeOiCfg(s) {
    fs.writeFileSync(OI_FILE, JSON.stringify(s, null, 2));
    oiCfgCache = null;
}

function readOiLog() {
    try { return JSON.parse(fs.readFileSync(OI_LOG_FILE, 'utf8')); } catch (e) { return []; }
}
function writeOiLog(rows) { fs.writeFileSync(OI_LOG_FILE, JSON.stringify(rows, null, 2)); }

/*
One sample per minute per token: enough for a 5-minute lookback, and a
restart only costs the first few minutes rather than the day. Ticks arrive
many times a second, so the minute key is what keeps this small.
*/
const oiSeries = new Map();      // token -> [{ min, ltp, oi }]
const oiLastFire = new Map();    // token -> minute key of the last signal
const OI_SERIES_MAX = 90;

/*
THE CLEAR SHORT COVERING REGISTER.

Why a register and not a flag on the request: the page already spots short
covering in its commentary, and letting the page SAY "this is short
covering" would hand the browser a key to the clock lock -- which is the
one rule nothing is allowed past. A flag any caller can set is not a rule,
it is a checkbox.

So the server keeps its own record. checkOiSignal is the only writer, and
it writes only when its own numbers clear the higher bar
(clearOiDropPct / clearPxUpPct / minRR). Every entry path then reads it
through clearShortCoverNow() by TOKEN, so the same waiver reaches a hand
click, an armed trigger, the autopilot and the OI auto-buy without any of
them asking for it.

Per token, newest fire only: a second clear fire on the same strike simply
restarts the clock.
*/
const oiClearFire = new Map();   // token -> { min, why }

function markClearShortCover(token, why) {
    oiClearFire.set(Number(token), { min: Math.floor(Date.now() / 60000), why });
}

/*
Is there a live clear short covering fire on this token? Returns
{ min, why, age } or null. Age is in minutes, and the row the checklist
shows quotes it, so "why did the clock lock not block this" has an answer
with a number in it.
*/
/*
The newest live clear fire on ANY token, or null.

Needed because the page polls /api/noTrade with NO symbol in the query, so
the token-scoped read above could never find anything and the screen kept
saying "TRADING LOCKED" while the server would in fact have taken the
order. Every no-symbol caller is a display or a settings endpoint -- the
rules tab, the gate strip, the no-trade and countFrom saves -- and none of
them can place an order, because an order needs the symbol. So answering
"a short covering fire is live, on this strike" there is a readout, not a
hole.
*/
function clearShortCoverAnyNow() {
    let best = null;
    for (const tok of oiClearFire.keys()) {
        const f = clearShortCoverNow(tok);
        if (!f) continue;
        if (!best || f.min > best.min) {
            const inst = instByToken.get(Number(tok));
            best = { ...f, token: Number(tok),
                     tradingsymbol: inst ? inst.tradingsymbol : String(tok) };
        }
    }
    return best;
}

/*
A LIVE RANGE BREAKOUT WITH VOLUME, per token -- the twin of
markClearShortCover above, and read the same way by every entry path. Only
checkSetups writes it, and only when its own numbers clear
breakOpenVolMult. Newest fire per token wins and restarts the clock.
*/
const breakFire = new Map();   // token -> { min, why }

function markBreakoutOpen(token, why) {
    breakFire.set(Number(token), { min: Math.floor(Date.now() / 60000), why });
}

function breakoutOpenNow(token) {
    const t = Number(token);
    if (!(t > 0)) return null;
    const f = breakFire.get(t);
    if (!f) return null;
    const open = readSetupCfg().breakOpenMin || 10;
    const age = Math.floor(Date.now() / 60000) - f.min;
    if (age < 0 || age > open) return null;
    return { ...f, age, kind: 'range breakout with volume' };
}

function breakoutOpenAnyNow() {
    let best = null;
    for (const tok of breakFire.keys()) {
        const f = breakoutOpenNow(tok);
        if (!f) continue;
        if (!best || f.min > best.min) {
            const inst = instByToken.get(Number(tok));
            best = { ...f, token: Number(tok),
                     tradingsymbol: inst ? inst.tradingsymbol : String(tok) };
        }
    }
    return best;
}

/*
IS EVERY VETO OPEN ON THIS STRIKE RIGHT NOW?

The two moves the user says must never be argued with: a clear short
covering fire, and a range breakout with volume. Both answer here, so an
entry path asks one question instead of two.
*/
function vetoOpenNow(token) {
    const sc = clearShortCoverNow(token);
    if (sc) return { ...sc, kind: sc.kind || 'short covering' };
    return breakoutOpenNow(token);
}

function clearShortCoverNow(token) {
    const t = Number(token);
    if (!(t > 0)) return null;
    const f = oiClearFire.get(t);
    if (!f) return null;
    const cfg = readOiCfg();
    const open = cfg.clearOpenMin != null ? cfg.clearOpenMin : 15;
    const age = Math.floor(Date.now() / 60000) - f.min;
    if (age < 0 || age > open) return null;
    return { ...f, age };
}

/*
Writers adding on this strike? OI up writersOiUpPct AND price down
writersPxDownPct over writersLookMin, from the detector's own series.
Returns { dOi, dPx, why } or null.
*/
function writersBuilding(token, cfg) {
    const a = oiSeries.get(Number(token));
    if (!a || a.length < 2) return null;
    const now = a[a.length - 1];
    const past = [...a].reverse().find(s => now.min - s.min >= cfg.writersLookMin);
    if (!past || !(past.oi > 0) || !(past.ltp > 0)) return null;
    const dOi = +(((now.oi - past.oi) / past.oi) * 100).toFixed(2);
    const dPx = +(((now.ltp - past.ltp) / past.ltp) * 100).toFixed(2);
    if (dOi >= cfg.writersOiUpPct && dPx <= -cfg.writersPxDownPct)
        return { dOi, dPx, why: `OI +${dOi}%, price ${dPx}% over ${cfg.writersLookMin}m — writers are adding` };
    return null;
}

/*
The ATM +- N watch (see watchAtm in OI_DEFAULTS). Re-centred once a
minute off the index spot tick; tokens that drift out of the band are
unsubscribed unless something else still needs them.
*/
const atmWatchTokens = new Set();
function refreshAtmWatch() {
    if (!ticker) return;
    const cfg = readOiCfg();
    const n = Math.max(0, Number(cfg.watchAtm) || 0);
    const want = new Set();
    for (const key of [].concat(cfg.watchIndices || [])) {
        const idx = INDICES[key];
        if (!idx || !idx.spotToken) continue;
        want.add(Number(idx.spotToken));          // the spot has to tick to find ATM
        const spot = lastLtpByToken.get(Number(idx.spotToken));
        if (!(spot > 0) || !cfg.enabled || n == 0) continue;
        for (let k = -n; k <= n; k++) {
            const r = resolveOptions(key, spot, k);
            if (!r) continue;
            if (r.ce) want.add(Number(r.ce.instrument_token));
            if (r.pe) want.add(Number(r.pe.instrument_token));
        }
    }
    const add = [...want].filter(t => !atmWatchTokens.has(t));
    const keep = new Set([...chartedTokens.map(Number), ...autoWatchTokens(), ...heldTokens, ...guardTokens,
        ...spotTriggers.flatMap(t => [Number(t.spotToken), Number(t.token)])]);
    const drop = [...atmWatchTokens].filter(t => !want.has(t));
    atmWatchTokens.clear();
    for (const t of want) atmWatchTokens.add(t);
    try {
        if (add.length) { ticker.subscribe(add); ticker.setMode(ticker.modeFull, add); }
        const un = drop.filter(t => !keep.has(t));
        if (un.length) ticker.unsubscribe(un);
    } catch (e) { console.log('⚠️ ATM watch subscribe failed', e.message || e); }
}
function resubscribeAtmWatch() {
    const toks = [...atmWatchTokens];
    if (!toks.length) return;
    try { ticker.subscribe(toks); ticker.setMode(ticker.modeFull, toks); }
    catch (e) { console.log('⚠️ ATM watch subscribe failed', e.message || e); }
}

function pushOiSample(token, ltp, oi) {
    if (!(oi > 0)) return null;
    const min = Math.floor(Date.now() / 60000);
    let a = oiSeries.get(token);
    if (!a) { a = []; oiSeries.set(token, a); }
    const last = a[a.length - 1];
    if (last && last.min == min) { last.ltp = ltp; last.oi = oi; return a; }
    a.push({ min, ltp, oi });
    if (a.length > OI_SERIES_MAX) a.shift();
    return a;
}

/*
Fill in what happened AFTER each logged signal. Called off the same minute
tick: every row still missing a forward price gets one once enough minutes
have passed, so the log scores itself without a cron job.
*/
function scoreOiLog(token, ltp) {
    const rows = readOiLog();
    const min = Math.floor(Date.now() / 60000);
    let touched = false;
    for (const r of rows) {
        if (r.token != token || r.min == null) continue;
        for (const h of [5, 10, 15, 30]) {
            const k = 'fwd' + h;
            if (r[k] == null && min - r.min >= h) {
                r[k] = +ltp.toFixed(2);
                r[k + 'Pct'] = +(((ltp - r.ltp) / r.ltp) * 100).toFixed(2);
                touched = true;
            }
        }
    }
    if (touched) writeOiLog(rows);
}

/* ---------------------------------------------------------------------
SETUP ALERTS

Alert only. Nothing here places, modifies or cancels an order -- there is
no order call in this whole block, by design. It watches the charted
option tokens for the two price setups the backtest actually paid for and
tells you, with the plan already worked out: stop, partial, R.

  (bounce, a wick into a support, was removed on 23/12/2026 by the user)
  break  -- the bar closed 0.5% clear of a resistance the previous bar
            was still under

Every alert carries the regime verdict and the no-trade verdict, so a
setup that fires inside chop or against the index arrives marked DO NOT
TAKE rather than silently dropped -- that is how you learn to see the
choppy day yourself instead of trusting the filter blind.

Runs once per completed minute per token, off the back of the tick that
opens a new minute.
--------------------------------------------------------------------- */
const SETUP_FILE = path.join(__dirname, 'setupAlerts.json');
const SETUP_LOG_FILE = dataFile('setupLog.json');
/* every setup kind the detectors can emit -- one list, so the validators agree */
const SETUP_KINDS = ['break', 'coil', 'speedgreen', 'holdlow', 'shortcover', 'dayhigh', 'hourhigh'];

const SETUP_DEFAULTS = {
    enabled: true,
    cooldownMin: 10,     // per token per kind, so one level is not twenty alerts
    minRR: 2,            // below this the partial is not worth the spread (1.5 -> 2 on 09/11/2026)

    /*
    PER-KIND R FLOOR.

    minRR is the floor for a setup that fires off a LEVEL -- bounce, break,
    coil. Those pick their entry, so demanding 2x the risk is fair.

    speedgreen does not pick its entry. It fires because the option is
    already running 2x its own pace, and it reads the minute in progress, so
    by definition it buys into a move that has started. The nearest
    resistance is therefore CLOSE, and a small R is a property of the setup,
    not a sign of a bad trade. Of 10 speedgreen TAKEs in the log, 9 had a
    measured R and none reached 2 -- so a flat 2R does not filter speedgreen,
    it deletes it.

    09/11/2026 is the day that showed the cost. At 13:13 speedgreen fired on
    NIFTY26N0924650PE at 4.15 with 1.0R, went THIN on the new 2R floor, and
    the premium ran to 8.25 inside five minutes (+99%). Nothing else caught
    it: the bounce at 13:12 and the break at 13:15 were both refused by chop,
    because the index was still inside its box until 13:16.

    A kind listed here uses its own floor. Anything not listed uses minRR.
    */
    minRRByKind: { speedgreen: 1.2 },
    minTouches: 1,       // raise to 2 once there is a multi-day sample
    breakClearPct: 0.5,  // how far past the level the close must be
    /*
    THE RANGE BREAKOUT THAT OPENS EVERY VETO (10/12/2026, the user's
    instruction: "when ... range break out with voulume is happening no veto
    shall over ride that").

    A break hit alone is a level crossed. With volume behind it, it is size
    leaving the range -- the same argument as a clear short covering fire, so
    it gets the same waiver: every rule stands aside on THIS strike for
    breakOpenMin minutes, the rule guard included. The bar's volume must beat
    breakOpenVolMult times the average of the completed bars before it.
    */
    breakOpenVolMult: 1.5,
    breakOpenMin: 10,
    wickPct: 0.2,        // how deep into the support the low may poke

    // speedgreen: the option moving this many times its own recent pace
    // while the minute in progress is green
    speedMult: 2,
    /*
    VOLUME AND OI CONFIRMATION (14/12/2026, asked for: "break should have
    volume confirmation, speed green must have oi falling, hold low has oi
    falling and volume rising, now need for short covering also").
      breakVolMult   break: the breaking candle's volume >= this x the average
      oiFallMin      speedgreen / holdlow: OI is compared with this many
                     minutes back
      oiFallPct      ... and must be down by at least this %
    No OI data yet (restart, spot) = not confirmed = no setup.
    */
    breakVolMult: 1.5,
    oiFallMin: 3,
    // 14/12/2026: "oi fall must be 5% at least" for speedgreen, holdlow
    // and short cover. scOiDropPct is the short cover setup's own floor, so
    // the OI signal alert (oiSignals.json oiDropPct) is not changed.
    oiFallPct: 5,
    scOiDropPct: 5,

    // holdlow: this many red candles in a row, whose lowest low then holds
    // for this many completed minutes
    redRun: 3,
    holdMin: 3,

    /*
    THE GREEN CANDLE CHECKLIST -- see greenTicks. Display only: not one of
    these numbers can block an alert or an order, so changing them changes
    what you are told, never what the app does.
    */
    tickNearPct: 0.5,      // how close to a level still counts as touching it
    tickVolMult: 1,        // volume against the strike's own 20-bar median
    tickOiLookMin: 5,      // minutes back for the OI comparison
    tickBigBeat: 0.7,      // body must beat this share of today's red bodies
    tickLlBars: 3,         // lower lows in a row needed before the candle
    tickRangeBars: 20      // the range high the close has to clear
};
function readSetupCfg() {
    try { return { ...SETUP_DEFAULTS, ...JSON.parse(fs.readFileSync(SETUP_FILE, 'utf8')) }; }
    catch { return { ...SETUP_DEFAULTS }; }
}
function readSetupLog() {
    try { return JSON.parse(fs.readFileSync(SETUP_LOG_FILE, 'utf8')); } catch { return []; }
}
function writeSetupLog(rows) {
    try { fs.writeFileSync(SETUP_LOG_FILE, JSON.stringify(rows.slice(-500), null, 1)); }
    catch (e) { console.log('⚠️ setupLog write failed', e.message); }
}

/*
WHAT HAPPENED NEXT.

Every setup row was written and then forgotten. 261 of them on disk and
not one carried its own result, so there was no way to ask the only
question that matters about a setup: when this exact thing happened
before, did it pay? oiLog has had forward prices from the start
(scoreOiLog) and setupLog never did -- that gap is the whole reason
"familiar setup" could not be answered.

Same shape as scoreOiLog: when a row is h minutes old, stamp the current
price on it as fwd<h>. The option's own premium, not the index, because
the premium is what a trade on this row would have been holding.

30 minutes is the longest look, which is also longer than almost every
trade in tradeLog -- a setup that needs more than half an hour to work
was not the setup you took.
*/
function scoreSetupLog(token, ltp) {
    const rows = readSetupLog();
    const min = Math.floor(Date.now() / 60000);
    let touched = false;
    for (const r of rows) {
        if (r.token != token || r.min == null) continue;
        for (const h of [5, 10, 15, 30]) {
            const k = 'fwd' + h;
            if (r[k] == null && min - r.min >= h) {
                r[k] = +ltp.toFixed(2);
                r[k + 'Pct'] = +(((ltp - r.ltp) / r.ltp) * 100).toFixed(2);
                touched = true;
            }
        }
    }
    if (touched) {
        writeSetupLog(rows);
        familiar.forget();      // some setups just learned what they did
    }
}

/* ---------------------------------------------------------------------
THE GREEN CANDLE CHECKLIST (06/12/2026, the user's own list).

Every setup alert already said WHAT fired and whether the gate allows
it. What it never said is whether the green candle in front of you looks
like the ones that actually run. So this reads the signal candle itself
and ticks seven things off, in the user's own words:

  reject  the candle -- or the red one just before it -- was pushed back
          up off a support: a clustered swing low, today's VWAP, or the
          20-bar EMA. "Rejected from" means it TRADED into the level and
          CLOSED back above it. A candle merely floating above a level
          has not been rejected by anything, so it does not tick.
  vol     volume at or above tickVolMult times this strike's own 20-bar
          median volume.
  oi      OI LOWER than it was tickOiLookMin minutes ago.
  big     the green body, as a % of its own open, bigger than
          tickBigBeat of today's red bodies. Compared as percentages,
          because on an option a 2-rupee body means nothing on its own.
  stopll  the bars before it were making a lower low every bar, and this
          candle did not take the last one out. The staircase stopped.
  hh      high above the previous candle's high.
  brk     close above the nearest level it was under -- a clustered
          resistance, or else the high of the last tickRangeBars bars.

TICKS ONLY. NOTHING HERE BLOCKS AN ALERT OR AN ORDER, and that is
deliberate, because two items on the list disagree with this app's own
measurements. volume-oi-first-green-candle-30pct.md measured every first
green candle on 02/12/2026: the starter of a +30% move carried BELOW
median volume (0 of the 108 candles with 2x median volume ran at all)
and RISING OI (+1.31% against +0.40%). So `vol` and `oi` as written tick
on the opposite of what paid. They are shown and counted because the
user asked for the list; they are not enforced for the same reason.
Read the score, do not obey it.

The live (forming) minute has no volume -- speedgreen reads that bar --
so `vol` reports "no volume on the forming minute" instead of faking a
cross. An un-tickable item is never counted as a tick.
--------------------------------------------------------------------- */
function medianOf(a) {
    if (!a || !a.length) return 0;
    const s = a.slice().sort((x, y) => x - y);
    return s[Math.floor(s.length / 2)];
}

function greenTicks(token, bar, hist, lv, cfg) {
    if (!bar || !hist || hist.length < 5) return null;
    if (!(bar.close > bar.open)) return null;          // the list is about a GREEN candle
    const prev = hist[hist.length - 1];
    const ticks = [];
    const add = (code, label, ok, detail) => ticks.push({ code, label, ok: !!ok, detail });
    const touches = (b, price) => b.low <= price * (1 + cfg.tickNearPct / 100);
    const px = v => +Number(v).toFixed(2);          // prices in the detail lines, not float dust

    /* 1. off a rejection point -------------------------------------- */
    let pv = 0, vv = 0;
    for (const b of hist) {
        pv += ((b.high + b.low + b.close) / 3) * (b.volume || 0);
        vv += (b.volume || 0);
    }
    const vwap = vv > 0 ? +(pv / vv).toFixed(2) : null;
    const en = Math.min(20, hist.length), k = 2 / (en + 1);
    let em = hist[hist.length - en].close;
    for (const b of hist.slice(-en)) em = b.close * k + em * (1 - k);
    const ema = +em.toFixed(2);
    const sup = [];
    if (vwap != null) sup.push({ name: `VWAP ${vwap}`, price: vwap });
    sup.push({ name: `${en}-bar EMA ${ema}`, price: ema });
    for (const L of ((lv && lv.supports) || []).slice(0, 4))
        sup.push({ name: `support ${L.price}${L.touches ? ` (${L.touches}t)` : ''}`, price: L.price });
    const rej = sup.filter(L =>
        (touches(bar, L.price) && bar.close > L.price)
        || (prev.close < prev.open && touches(prev, L.price) && prev.close > L.price));
    add('reject', 'off a rejection point', rej.length,
        rej.length ? `pushed back up off ${rej.map(L => L.name).join(', ')}`
                   : `no support within ${cfg.tickNearPct}% of the low ${px(bar.low)}`);

    /* 2. good volume ------------------------------------------------- */
    const vols = hist.slice(-20).map(b => b.volume || 0).filter(v => v > 0);
    const medVol = medianOf(vols);
    const bv = bar.volume || 0;
    const volX = (medVol > 0 && bv > 0) ? +(bv / medVol).toFixed(2) : null;
    add('vol', 'good volume', volX != null && volX >= cfg.tickVolMult,
        volX == null ? 'no volume on the forming minute'
                     : `${volX}x its own 20-bar median (${bv} vs ${medVol})`);

    /* 3. OI falling -------------------------------------------------- */
    const oa = oiSeries.get(Number(token)) || [];
    const oiNow = oa.length ? oa[oa.length - 1] : null;
    const oiThen = oiNow ? oa.find(r => r.min >= oiNow.min - cfg.tickOiLookMin && r.min < oiNow.min) : null;
    const oiPct = (oiNow && oiThen && oiThen.oi > 0)
        ? +(((oiNow.oi - oiThen.oi) / oiThen.oi) * 100).toFixed(2) : null;
    add('oi', 'OI falling', oiPct != null && oiPct < 0,
        oiPct == null ? 'not enough OI samples yet'
                      : `${oiPct >= 0 ? '+' : ''}${oiPct}% over ${oiNow.min - oiThen.min} min`);

    /* 4a. bigger than most red candles ------------------------------- */
    const body = bar.open > 0 ? ((bar.close - bar.open) / bar.open) * 100 : 0;
    const reds = hist.filter(b => b.close < b.open && b.open > 0)
        .map(b => ((b.open - b.close) / b.open) * 100);
    const beat = reds.length ? reds.filter(r => r < body).length / reds.length : 0;
    add('big', 'bigger than most red candles', reds.length >= 3 && beat >= cfg.tickBigBeat,
        reds.length < 3 ? 'not enough red candles yet today'
            : `body +${body.toFixed(2)}% is bigger than ${Math.round(beat * 100)}% of today's ${reds.length} red bodies`);

    /* 4b. it stopped the lower lows ---------------------------------- */
    let ll = 0;
    for (let i = hist.length - 1; i > 0; i--) {
        if (hist[i].low < hist[i - 1].low) ll++; else break;
    }
    add('stopll', 'stopped the lower lows', ll >= cfg.tickLlBars && bar.low >= prev.low,
        ll < cfg.tickLlBars
            ? `only ${ll} lower low${ll == 1 ? '' : 's'} into it, need ${cfg.tickLlBars}`
            : (bar.low >= prev.low
                ? `${ll} lower lows down to ${px(prev.low)}, this candle held at ${px(bar.low)}`
                : `${ll} lower lows and this candle made another at ${px(bar.low)}`));

    /* 5. higher high -------------------------------------------------- */
    add('hh', 'higher high', bar.high > prev.high,
        `high ${px(bar.high)} against the previous high ${px(prev.high)}`);

    /* 6. closed over a resistance, or out of the range ---------------- */
    const rb = hist.slice(-cfg.tickRangeBars);
    const rangeHi = +Math.max(...rb.map(b => b.high)).toFixed(2);
    const cleared = ((lv && lv.resistances) || [])
        .filter(L => prev.close < L.price && bar.close > L.price).pop();
    const outOfRange = bar.close > rangeHi;
    add('brk', 'closed over resistance / out of the range', cleared || outOfRange,
        cleared ? `closed ${px(bar.close)} over ${px(cleared.price)}${cleared.touches ? ` (${cleared.touches}t)` : ''}`
            : (outOfRange ? `closed ${px(bar.close)} over the ${rb.length}-bar high ${rangeHi}`
                          : `still inside the ${rb.length}-bar range, high ${rangeHi}`));

    return {
        score: ticks.filter(t => t.ok).length, of: ticks.length, ticks,
        vwap, ema,
        bar: { open: px(bar.open), high: px(bar.high), low: px(bar.low), close: px(bar.close) },
    };
}

const setupLastMin = new Map();          // token -> last minute scanned
const setupLastFire = new Map();         // token|kind -> minute it last fired

async function checkSetups(token, ltp) {
    const cfg = readSetupCfg();
    if (!cfg.enabled) return;
    if (!scanned(token)) return;   // on screen, or picked by autoWatch with no page open
    const inst = instByToken.get(Number(token));
    if (!inst) return;                                               // spot has no setups

    const min = Math.floor(Date.now() / 60000);

    /*
    WHY SPEEDGREEN GETS ITS OWN WAY IN.

    This function is called on every tick and then gated to one pass per
    minute. For a level setup that is right: the levels and the completed
    bars only change when a bar closes. speedgreen is the opposite -- it
    reads the minute IN PROGRESS, so the once-a-minute gate gave it exactly
    one look, on the first tick of a new minute, when the live bar is zero
    seconds old and its open still equals its close. It would almost never
    have fired, and a burst in the middle of a minute would be over and
    inside calcSpeed's own baseline before the next pass came.

    So the speed test is done first, off in-memory buckets with no API
    call, and a live burst is allowed in mid-minute. computeLevels below
    DOES hit the Kite historical API, which is why that is allowed only
    when the burst is real and the kind's own cooldown has passed -- at
    most one extra pass per cooldownMin per token, not one per tick.

    A mid-minute pass is speed ONLY: the level detectors and the forward
    scoring stay on the minute, where their inputs actually change.
    */
    const sp = calcSpeed(Number(token));
    const liveBar = liveMinCandle(Number(token));
    const burst = sp != null && sp >= cfg.speedMult
        && liveBar && liveBar.close > liveBar.open;

    const newMinute = setupLastMin.get(token) != min;
    const spFired = setupLastFire.get(token + '|speedgreen');
    const spReady = burst && (spFired == null || min - spFired >= cfg.cooldownMin);
    if (!newMinute && !spReady) return;
    const speedOnly = !newMinute;

    if (newMinute) {
        setupLastMin.set(token, min);
        // stamp the result on the older rows first: a setup that fires today is
        // judged against rows that already know what they did
        scoreSetupLog(Number(token), ltp);
    }

    const lv = await computeLevels(token);
    if (!lv || !lv.candles || lv.candles.length < 3) return;
    const c = lv.candles;
    const last = c[c.length - 1], prev = c[c.length - 2];

    /*
    EVERY GREEN CANDLE GETS THE ANALYSIS (10/12/2026, the user's
    instruction: "when each green candle comes need an analysis like is
    volume high, is oi falling , is it breaking any resistance").

    The seven-tick checklist existed already, but it only ever ran on the
    candle that FIRED a setup -- so on a minute with no setup, the green
    candle in front of the user was never read at all. Now every completed
    green minute on a charted strike is read, logged and pushed to the page
    (type: green_candle), whether a setup fired on it or not.

    Still ticks only: nothing here blocks or places an order. See greenTicks
    for why vol and oi are shown but never enforced.
    */
    if (newMinute && last.close > last.open) {
        try {
            const gt = greenTicks(Number(token), last, c.slice(0, -1), lv, cfg);
            if (gt) {
                const yes = gt.ticks.filter(t => t.ok).map(t => t.label);
                const no = gt.ticks.filter(t => !t.ok).map(t => t.label);
                console.log(`\u{1F7E9} GREEN CANDLE ${inst.tradingsymbol} ${last.open} → ${last.close}`
                    + ` — ${gt.score}/${gt.of}: YES ${yes.join(', ') || 'nothing'}`
                    + ` | no ${no.join(', ') || 'nothing'}`);
                broadcast({
                    type: 'green_candle', token: Number(token),
                    tradingsymbol: inst.tradingsymbol,
                    at: dayjs().format('YYYY-MM-DD HH:mm:ss'), min,
                    bar: { open: last.open, high: last.high, low: last.low, close: last.close,
                           volume: last.volume || 0 },
                    pct: last.open > 0 ? +(((last.close - last.open) / last.open) * 100).toFixed(1) : 0,
                    greens: gt,
                });
            }
        } catch (e) {
            // the analysis is a readout: a broken one must not stop the scan
            console.log('green candle analysis failed --', e.message || e);
        }
    }

    const hits = [];
    /*
    OI change in % from `back` minutes before minute `atMin` up to atMin.
    null = not enough OI data, which counts as NOT confirmed.
    */
    const oiRows = oiSeries.get(Number(token)) || [];
    const oiAt = m => { const r = [...oiRows].reverse().find(x => x.min <= m); return r && r.oi > 0 ? r : null; };
    const oiChg = (atMin, back) => {
        const a = oiAt(atMin), b = oiAt(atMin - back);
        if (!a || !b || a.min == b.min) return null;
        return +(((a.oi - b.oi) / b.oi) * 100).toFixed(2);
    };
    const oiFalling = (atMin, back) => { const d = oiChg(atMin, back); return d != null && d <= -cfg.oiFallPct; };
    // average volume of every completed bar before the signal bar
    const avgVol = c.length > 1
        ? c.slice(0, -1).reduce((s, x) => s + (x.volume || 0), 0) / (c.length - 1)
        : 0;
    const below = speedOnly ? [] : lv.resistances.filter(L => L.price < last.close);
    const R = below[below.length - 1];
    const breakVolOk = avgVol > 0 && (last.volume || 0) >= cfg.breakVolMult * avgVol;
    if (R && R.touches >= cfg.minTouches
        && last.close >= R.price * (1 + cfg.breakClearPct / 100)
        && prev.close < R.price && breakVolOk
        && oiFalling(min - 1, cfg.oiFallMin)) {   // 23/12/2026: OI down oiFallPct is a must for break
        hits.push({ kind: 'break', level: R.price, touches: R.touches,
            what: `closed ${last.close} — ${cfg.breakClearPct}% clear of ${R.price} (${R.touches}t)`
                + ` on volume ${(last.volume / avgVol).toFixed(1)}x the average`
                + `, OI ${oiChg(min - 1, cfg.oiFallMin)}% in ${cfg.oiFallMin}m` });
    }

    // 23/12/2026: day high break and previous hour high break -- see breakoutHighs.js
    if (!speedOnly) {
        const oiPct = oiChg(min - 1, cfg.oiFallMin);
        const o = { oiPct, oiFallPct: cfg.oiFallPct, avgVol, volMult: cfg.breakVolMult };
        const dh = dayHighBreak(c, o), hh = hourHighBreak(c, o);
        if (dh) hits.push({ kind: 'dayhigh', level: dh.high, touches: null,
            what: `closed ${last.close} over the day high ${dh.high}, OI ${oiPct}% in ${cfg.oiFallMin}m` });
        if (hh) hits.push({ kind: 'hourhigh', level: hh.high, touches: null,
            what: `closed ${last.close} over the previous hour high ${hh.high} on volume ${hh.volX}x the average`
                + `, OI ${oiPct}% in ${cfg.oiFallMin}m` });
    }

    /*
    RANGE BREAKOUT WITH VOLUME -> EVERY VETO OPENS (10/12/2026, the user's
    instruction). Two ways to be out of the range, and either counts:
    closing clear of a clustered resistance, or closing over the high of the
    last tickRangeBars completed bars. The volume behind it is what turns a
    level crossed into size leaving the box, so breakOpenVolMult decides.

    This only ever turns vetoes OFF on this strike, for breakOpenMin
    minutes -- it never places an order and never arms anything. See
    markBreakoutOpen / vetoOpenNow.
    */
    if (!speedOnly && (last.volume || 0) >= cfg.breakOpenVolMult * avgVol && avgVol > 0) {
        const rb = c.slice(-1 - (cfg.tickRangeBars || 20), -1);
        const rangeHi = rb.length ? Math.max(...rb.map(b => b.high)) : null;
        const overLevel = R && last.close >= R.price * (1 + cfg.breakClearPct / 100) && prev.close < R.price;
        const overRange = rangeHi != null && last.close > rangeHi && prev.close <= rangeHi;
        if (overLevel || overRange) {
            const why = (overLevel
                ? `closed ${last.close} clear of ${R.price} (${R.touches}t)`
                : `closed ${last.close} over the ${rb.length}-bar high ${+rangeHi.toFixed(2)}`)
                + ` on ${Math.round(last.volume)} volume, ${(last.volume / avgVol).toFixed(1)}x the average`;
            markBreakoutOpen(Number(token), why);
            console.log(`\u{1F513} RANGE BREAKOUT WITH VOLUME ${inst.tradingsymbol} — ${why}`
                + ` — EVERY veto is off on this strike for ${cfg.breakOpenMin}m`);
        }
    }
    /*
    SPEEDGREEN -- the option is moving more than speedMult times its own
    recent pace and the minute in progress is green.

    Two halves, and both are needed. calcSpeed is deliberately direction
    blind: it compares the last 15 seconds of range against the previous
    100, so a premium collapsing vertically scores exactly as high as one
    going vertical the other way. The green live candle is what tells the
    two apart. Read off the live bar, not a completed one, because by the
    time a 2x minute has closed the move it was reporting is already paid
    for.
    */
    const spOi = burst ? oiChg(min, cfg.oiFallMin) : null;
    if (burst && oiFalling(min, cfg.oiFallMin)) {
        const pct = liveBar.open > 0 ? +(((liveBar.close - liveBar.open) / liveBar.open) * 100).toFixed(1) : 0;
        hits.push({ kind: 'speedgreen', level: liveBar.open, touches: null,
            what: `moving ${sp}x its own pace and this minute is green: ${liveBar.open} → ${liveBar.close} (+${pct}%)`
                + `, OI ${spOi}% in ${cfg.oiFallMin}m` });
    }

    /*
    HOLDLOW -- at least redRun red candles in a row, and then the lowest low
    of that run holds for holdMin completed minutes.

    The run has to end exactly where the hold window begins, so this fires
    on the minute the hold completes rather than every minute afterwards.
    "Held" means not one of the hold bars TRADED under the low -- the low
    itself, not the close, because a wick through it is the thing being
    tested. Equal to the low counts as held: that is the level being
    retested, which is the whole point.
    */
    const run = (() => {
        if (speedOnly) return null;
        if (c.length < cfg.redRun + cfg.holdMin) return null;
        const holdBars = c.slice(-cfg.holdMin);
        const before = c.slice(0, -cfg.holdMin);
        let n = 0;
        for (let i = before.length - 1; i >= 0; i--) {
            if (before[i].close < before[i].open) n++; else break;
        }
        if (n < cfg.redRun) return null;
        const redBars = before.slice(before.length - n);
        const low = +Math.min(...redBars.map(b => b.low)).toFixed(2);
        if (holdBars.some(b => b.low < low)) return null;      // it broke
        // OI falling across the hold, last completed minute vs before the hold
        const d = oiChg(min - 1, Math.max(cfg.holdMin, cfg.oiFallMin));
        if (!(d != null && d <= -cfg.oiFallPct)) return null;
        // volume rising: the last hold bar trades more than the hold bars before it
        const lastV = holdBars[holdBars.length - 1].volume || 0;
        const restV = holdBars.slice(0, -1).reduce((a, b) => a + (b.volume || 0), 0) / Math.max(1, holdBars.length - 1);
        if (!(lastV > restV)) return null;
        return { n, low, holdBars, d, vx: restV > 0 ? +(lastV / restV).toFixed(1) : null };
    })();
    if (run) {
        hits.push({ kind: 'holdlow', level: run.low, touches: run.n,
            what: `${run.n} red candles down to ${run.low}, held for ${cfg.holdMin} min`
                + ` (lows ${run.holdBars.map(b => b.low).join(', ')})`
                + `, OI ${run.d}%, volume rising${run.vx ? ` ${run.vx}x` : ''}` });
    }

    /*
    SHORT COVERING (14/12/2026): price up and OI down over the last
    lookMin minutes, the same thresholds as the OI signal (oiSignals.json:
    oiDropPct, pxUpPct, lookMin), on the last completed minute. Writers
    buying back their shorts. Goes to the autopilot as kind 'shortcover'.
    */
    if (!speedOnly) {
        const oc = readOiCfg();
        const a = oiAt(min - 1), b = oiAt(min - 1 - oc.lookMin);
        if (a && b && a.min != b.min && b.ltp > 0 && last.close > last.open) {
            const dOi = +(((a.oi - b.oi) / b.oi) * 100).toFixed(2);
            const dPx = +(((a.ltp - b.ltp) / b.ltp) * 100).toFixed(2);
            if (dOi <= -Math.max(oc.oiDropPct, cfg.scOiDropPct || 0) && dPx >= oc.pxUpPct) {
                hits.push({ kind: 'shortcover', level: null, touches: null,
                    what: `short covering: price +${dPx}% while OI ${dOi}% over ${oc.lookMin}m` });
            }
        }
    }

    if (!hits.length) return;

    const gset = readGuardSettings();
    for (const h of hits) {
        const key = token + '|' + h.kind;
        const fired = setupLastFire.get(key);
        if (fired != null && min - fired < cfg.cooldownMin) continue;
        setupLastFire.set(key, min);

        const ps = plannedStop(ltp, lv, gset, breachNow(token));
        const res = pickResistance(lv, ltp, gset, null);
        const target = res ? res.price : null;
        const rr = (target && ps.stop < ltp) ? +((target - ltp) / (ltp - ps.stop)).toFixed(2) : null;
        const risk = +((ltp - ps.stop)).toFixed(2);

        /*
        The waiver travels with the row, so the autopilot's second look at
        the gate -- taken a few seconds later, on the price it is about to
        pay -- applies the same one. Without that the setup would pass here
        and be refused there, which is the worst of both.
        */
        const waive = WAIVED_BY_KIND[h.kind] || null;
        const g = noTradeChecks({ premium: ltp, tradingsymbol: inst.tradingsymbol, waive });

        /*
        R IS A VETO, AND IT APPLIES TO EVERY KIND.

        There are two different reasons an R can fail, and only one of them
        deserves a waiver:

          rr == null   there is no resistance in the band at all, so there
                       is nothing to measure. speedgreen and holdlow fire on
                       MOVEMENT, not off a level, so this is their normal
                       state -- failing them for it would delete the setup
                       for a reason that is not about the trade.

          rr < minRR   the level IS there and it pays less than the stop
                       risks. That is measured, and it is bad on any kind.

        It used to waive both for speedgreen and holdlow. 09/11/2026: the
        floor went to 2R on instruction, so the hole mattered -- of 10
        speedgreen TAKEs in the log, 9 had a measured R and NONE reached 2.
        A waiver that let those through would make the 2R rule decorative.

        So the waiver now covers only the unmeasurable case.

        The floor itself is per kind -- see minRRByKind. speedgreen is held
        to 1.2R, not 2R, because its R is small by construction.
        */
        const rrFloor = rrFloorFor(h.kind, cfg);
        const thin = rr == null ? !waive : (rr < rrFloor);
        /*
        'BLOCKED' was a lie from 10/12/2026 on: with noRefuse the rows are
        warnings, a hand click goes anyway, and only the autopilot obeys
        them. The card says WARNED so the word matches what happens.
        */
        const verdict = g.blocked
            ? (readNoTrade().noRefuse !== false ? 'WARNED' : 'BLOCKED')
            : (thin ? 'THIN' : 'TAKE');

        const row = {
            at: dayjs().format('YYYY-MM-DD HH:mm:ss'), date: dayjs().format('YYYY-MM-DD'),
            min, token: Number(token), tradingsymbol: inst.tradingsymbol,
            exchange: inst.exchange,   // the autopilot orders off this row
            kind: h.kind, level: h.level, touches: h.touches, what: h.what,
            rrFloor,                   // the autopilot re-checks R against THIS, not its own minRR
            ltp: +ltp.toFixed(2), stop: ps.stop, stopWhy: ps.why, riskPerUnit: risk,
            target, rr, verdict, waive,
            waived: g.checks.filter(x => x.waived).map(x => x.code),
            blockers: g.blocked ? g.blockers.map(b => b.label) : [],
            regime: g.regime && g.regime.ok
                ? { eff: g.regime.eff, chop: g.regime.chop, bias: g.regime.bias,
                    // the box and the escape, so a row that passed on a chop
                    // day can be audited later for WHY it was let through
                    boxHi: g.regime.boxHi, boxLo: g.regime.boxLo,
                    escape: g.regime.escape, escapePts: g.regime.escapePts }
                : null
        };

        /*
        THE GREEN CANDLE CHECKLIST on the candle that fired this setup.
        speedgreen reads the minute IN PROGRESS, so its signal bar is the
        live one and every completed bar is history; every other kind
        fires off the last COMPLETED bar, so that one is the signal and
        history stops one bar earlier.
        */
        try {
            const sigBar = h.kind == 'speedgreen' ? liveBar : last;
            const sigHist = h.kind == 'speedgreen' ? c : c.slice(0, -1);
            row.greens = greenTicks(token, sigBar, sigHist, lv, cfg);
        } catch (e) {
            // a broken checklist must not stop a live alert
            console.log('green checklist failed --', e.message || e);
        }

        /*
        HAVE I DONE THIS BEFORE.

        The setup row said what the plan was and never said what the
        same plan did the last nine times. Only the counts and the one
        sentence go on the row -- the matched rows themselves are not
        stored, because setupLog would then carry a copy of its own
        history inside every entry and grow without end. /api/familiar
        serves the full working when it is asked for.
        */
        try {
            const f = familiar.familiarFor(row);
            row.familiar = {
                line: f.line,
                trades: { n: f.trades.n, wins: f.trades.wins, netSum: f.trades.netSum, why: f.trades.why },
                shapes: { n: f.shapes.n, wins: f.shapes.wins, medPct: f.shapes.medPct },
            };
        } catch (e) {
            // a broken history must not stop a live alert
            console.log('⚠️ familiar lookup failed —', e.message || e);
        }

        console.log(`🔔 SETUP ${h.kind.toUpperCase()} ${inst.tradingsymbol} @ ${row.ltp} — ${h.what}`
            + (rr != null ? ` — stop ${ps.stop}, partial ${target}, ${rr}R` : ' — no partial above')
            + ` — ${verdict}` + (g.blocked ? ': ' + row.blockers.join(' | ') : ''));
        if (row.familiar) console.log(`   📖 ${row.familiar.line}`);
        if (row.greens) console.log('   green candle ' + row.greens.score + '/' + row.greens.of + ': '
            + row.greens.ticks.map(t => (t.ok ? 'YES ' : 'no  ') + t.label).join(', '));

        const rows = readSetupLog();
        rows.push(row);
        writeSetupLog(rows);
        familiar.forget();          // the history just gained a row
        broadcast({ type: 'setup_alert', ...row });

        /*
        The phone only ever heard about FILLS -- bought, sold, rejected. So
        the one thing it never reported was the search itself: the app could
        find and refuse opportunities all day and the phone stayed silent,
        which reads exactly like a dead process.

        Only a TAKE goes out. A blocked setup is the gate working and there
        are dozens a day; a phone that buzzes for those gets silenced, and
        then the fills stop being seen too. alertPhone dedups on the key, so
        the same symbol and kind is at most one buzz a minute.
        */
        if (verdict == 'TAKE') {
            alertPhone(`\u{1F514} ${h.kind.toUpperCase()} ${inst.tradingsymbol}`,
                `@ ${row.ltp} \u2014 ${h.what}`
                + (rr != null ? ` \u2014 stop ${ps.stop}, ${rr}R` : '')
                + (row.greens ? ` \u2014 checklist ${row.greens.score}/${row.greens.of}` : '')
                + (row.familiar && row.familiar.line ? `\n\u{1F4D6} ${row.familiar.line}` : ''),
                { key: `setup:${inst.tradingsymbol}:${h.kind}` });
        }

        /*
        This row is the click. The autopilot re-runs the gate and the risk
        sizer itself before anything goes out -- see autoPilot.js for why
        the verdict above is not trusted on its own.

        13/11/2026: HEADLESS is no longer checked here. It used to be --
        "browser open means the human is the click" -- and that rule cost a
        day of TAKE rows that never traded, because the live process runs
        with the page open. Now the ONE switch is `enabled` in
        autoTrade.json (the ARM button / POST /api/autopilot). onSetup
        reads it on every row: off means it still decides and logs
        "would have bought", but sends nothing.
        */
        if (autoPilot) {
            const out = await autoPilot.onSetup(row);
            /*
            Skips are broadcast too now. The page has an AUTOPILOT feed and
            the refusals are what fills it -- "looked at it, said no, here is
            why" is the useful line, and hiding it left the panel empty on
            every day the autopilot correctly did nothing.
            */
            if (out) {
                broadcast({
                    type: 'autopilot', setup: row.kind, tradingsymbol: row.tradingsymbol,
                    ltp: row.ltp, verdict: row.verdict, ...out,
                });

                /*
                The phone gets the two that cost money to miss: an order
                actually sent, and an opportunity that passed every setup
                check and was then refused at the gate or by the risk cap.
                Plain skips stay off the phone -- see the note above.
                */
                if (out.action == 'placed') {
                    alertPhone(`\u{1F916} Autopilot bought ${row.tradingsymbol}`,
                        `${out.qty} @ ${out.price} \u2014 ${row.kind}, stop ${out.stop}`
                        + (out.riskRs != null ? `, risk \u20b9${out.riskRs}` : ''),
                        { key: `auto:placed:${row.tradingsymbol}` });
                } else if (out.action == 'would') {
                    alertPhone(`\u{1F4A4} Autopilot is OFF \u2014 ${row.tradingsymbol}`,
                        `would have bought ${out.qty} @ ${out.price}, stop ${out.stop}`
                        + (out.riskRs != null ? `, risk \u20b9${out.riskRs}` : ''),
                        { key: `auto:would:${row.tradingsymbol}` });
                } else if (out.action == 'blocked') {
                    alertPhone(`\u26d4 Autopilot refused ${row.tradingsymbol}`,
                        `${row.kind} was takeable \u2014 ${out.why}`,
                        { key: `auto:blocked:${row.tradingsymbol}` });
                } else if (out.action == 'error') {
                    alertPhone('\u274c Autopilot error', `${row.tradingsymbol}: ${out.why}`,
                        { key: 'auto:error' });
                }
            }
        }
    }
}

/*
The detector. Runs on the minute boundary only -- OI does not move faster
than that anyway, and it keeps one Kite history call per minute per token
rather than one per tick.
*/
async function checkOiSignal(token, ltp, oi) {
    const cfg = readOiCfg();
    if (!cfg.enabled) return;
    const a = pushOiSample(token, ltp, oi);
    if (!a) return;
    const now = a[a.length - 1];
    // the sample we just pushed is only new once a minute; everything below
    // is per-minute work, so bail unless this tick opened a fresh minute
    if (a.length < 2 || a[a.length - 2].min == now.min) return;

    scoreOiLog(token, ltp);

    const inst = instByToken.get(token);
    if (!inst) return;                                 // spot, or an unknown token
    /*
    Two windows: the fast one (lookMin, usually 5m) and the slow one
    (slowLookMin, usually 30m). Fast is tried first; the slow one only
    speaks when the fast one is quiet, so one unwind is one fire.
    */
    const measure = look => {
        const past = [...a].reverse().find(s => now.min - s.min >= look);
        if (!past || !(past.oi > 0) || !(past.ltp > 0)) return null;
        return {
            past, look,
            dOi: +(((now.oi - past.oi) / past.oi) * 100).toFixed(2),
            dPx: +(((now.ltp - past.ltp) / past.ltp) * 100).toFixed(2)
        };
    };
    let w = measure(cfg.lookMin), slow = false;
    if (!(w && w.dOi <= -cfg.oiDropPct && w.dPx >= cfg.pxUpPct)) {
        w = cfg.slowLookMin > 0 ? measure(cfg.slowLookMin) : null;
        if (!(w && w.dOi <= -cfg.slowOiDropPct && w.dPx >= cfg.slowPxUpPct)) return;
        slow = true;
    }
    const { past, dOi, dPx } = w;
    const lookUsed = w.look;

    const fired = oiLastFire.get(token);
    if (fired != null && now.min - fired < cfg.cooldownMin) return;

    // where the stop and the partial would land, so the fire carries its own R
    let stop = null, target = null, rr = null, why = '';
    try {
        const s = readGuardSettings();
        const lv = await computeLevels(token);
        const ps = plannedStop(ltp, lv, s, breachNow(token));
        stop = ps.stop; why = ps.why;
        const res = pickResistance(lv, ltp, s, null);
        target = res ? res.price : null;
        if (target && stop < ltp) rr = +((target - ltp) / (ltp - stop)).toFixed(2);
    } catch (e) { /* a signal with no levels is still worth logging */ }

    oiLastFire.set(token, now.min);
    const thin = rr != null && rr < cfg.minRR;

    /*
    Is this a CLEAR unwind, or just one that scraped past the thresholds?
    A clear one switches off EVERY veto on this strike for clearOpenMin --
    see SC_OPEN. The higher bar and the reasoning are in OI_DEFAULTS.
    */
    const bigEnough = slow
        || (dOi <= -cfg.clearOiDropPct && dPx >= cfg.clearPxUpPct);
    const rrOk = cfg.clearNeedRR === false || (rr != null && rr >= cfg.minRR);
    const clear = bigEnough && rrOk;
    const clearWhy = `OI ${dOi}%, price +${dPx}% over ${lookUsed}m, ${rr}R`;
    if (clear) {
        markClearShortCover(token, clearWhy);
        console.log(`\u{1F513} CLEAR short covering ${inst.tradingsymbol} — ${clearWhy}`
            + ` — EVERY veto is off on this strike for ${cfg.clearOpenMin}m`);
    }

    const row = {
        at: dayjs().format('YYYY-MM-DD HH:mm:ss'), date: dayjs().format('YYYY-MM-DD'),
        min: now.min, token, tradingsymbol: inst.tradingsymbol,
        ltp: +ltp.toFixed(2), oi: now.oi, oiWas: past.oi, dOi, dPx,
        lookMin: lookUsed, slow, stop, target, rr, stopWhy: why,
        skipped: thin ? `rr ${rr} under ${cfg.minRR}` : null, bought: false, orderIds: [],
        clear, clearWhy: clear ? clearWhy : null
    };

    console.log(`📉 OI SIGNAL ${inst.tradingsymbol}: OI ${dOi}% (${past.oi} → ${now.oi}) `
        + `while price ${dPx > 0 ? '+' : ''}${dPx}% to ${ltp} over ${lookUsed}m${slow ? ' (slow window)' : ''}`
        + (rr != null ? ` — stop ${stop}, partial ${target}, ${rr}R` : ' — no levels yet')
        + (thin ? ` — SKIPPED, ${row.skipped}` : ''));

    if (cfg.autoBuy && !thin && cfg.autoBuyClearOnly !== false && !clear) {
        row.skipped = 'not clear — auto-buy takes clear fires only';
    } else if (cfg.autoBuy && !thin) {
        const g = noTradeChecks({ premium: ltp, tradingsymbol: inst.tradingsymbol });
        // 10/12/2026: nothing refuses. The rows are printed and the buy goes.
        /*
        23/12/2026 ("vwap veto shall be active for auto trades also"): the two
        hard locks, 10 trade cap and VWAP, stop this auto-buy the same way
        they stop the autopilot. Read off `checks` and not `blockers`, so a
        breakout or short covering opening cannot lift them.
        */
        const oiHard = autoHardLocks(g);
        const oiRefuse = oiHard.length > 0 || (g.blocked && g.settings && g.settings.noRefuse === false);
        if (g.blocked && !oiRefuse)
            console.log(`⚠️ OI signal ${inst.tradingsymbol}: ${g.blockers.length} rule(s) stood aside — `
                + g.blockers.map(b => `${b.label} — ${b.detail}`).join(' | '));
        if (oiRefuse) {
            row.skipped = 'NO TRADE: ' + (oiHard.length ? oiHard : g.blockers).map(b => b.label).join(' | ');
            console.log(`⛔ OI signal ${inst.tradingsymbol} not taken — ${row.skipped}`);
        } else {
            try {
                const lot = lotSizeByToken.get(token) || 1;
                /*
                MAX LOTS THE CASH BUYS (12/12/2026, user: "max lot with
                amount"). quantity 0 = as many whole lots as Kite's live
                balance pays for at the order's limit price (ltp +2%), then
                the same riskCappedQty cap a hand click gets. quantity > 0
                still means that fixed size.
                */
                const price = roundToTick(ltp * 1.02);
                let qty = cfg.quantity > 0 ? cfg.quantity : lot;
                if (!(cfg.quantity > 0)) {
                    const m = await kite.getMargins();
                    const cash = (m.equity && m.equity.available && m.equity.available.live_balance != null)
                        ? m.equity.available.live_balance : (m.equity ? m.equity.net : 0);
                    const px = roundToTick(ltp * 1.02);
                    qty = Math.floor(cash / (px * lot)) * lot;
                    const rc = riskCappedQty({ price: px, lot, token, qty, cash });
                    if (rc.capped) console.log(`📐 OI signal ${inst.tradingsymbol}: risk cap — ${rc.why}`);
                    qty = rc.qty;
                    if (!(qty >= lot)) throw new Error(`cash ₹${Math.round(cash)} does not buy one lot at ${px}`);
                    console.log(`💰 OI signal ${inst.tradingsymbol}: cash ₹${Math.round(cash)} → ${qty} qty (${qty / lot} lots)`);
                }
                // warning only, never a cut (10/12/2026)
                if (g.halfQty)
                    console.log(`⚠️ OI signal ${inst.tradingsymbol}: ${g.halfWhy} - warning only, FULL quantity ${qty}`);
                console.log(`\u{1F4CF} OI signal ${inst.tradingsymbol}: quantity ${qty} (${Math.round(qty / lot)} lot(s) of ${lot})`);
                // on disk before the BUY: the fill can land before the next line runs
                setFirstOrderOverride(token, 'sl');
                row.orderIds = await placeOrderInFreezeChunks(kite, {
                    exchange: inst.exchange, tradingsymbol: inst.tradingsymbol,
                    transaction_type: "BUY", quantity: qty, order_type: "LIMIT",
                    price, product: "NRML", validity: "DAY", tag: "OISIG"
                }, lot);
                row.bought = true; row.quantity = qty;
                console.log(`🟩 OI SIGNAL BUY ${qty} ${inst.tradingsymbol} @ ~${ltp} → ${row.orderIds.join(',')}`);
                if (cfg.exitAfterMin > 0) {
                    row.exitAfterMin = cfg.exitAfterMin;
                    const sym = inst.tradingsymbol;
                    // in memory only: a restart inside these minutes loses
                    // the timer, and the stop is left to do the job
                    setTimeout(() => {
                        console.log(`⏱ OI signal ${sym}: ${cfg.exitAfterMin}m up — selling`);
                        exitAllLongs(sym, `OI signal ${cfg.exitAfterMin}m time exit`).catch(e =>
                            console.log(`❌ OI time exit ${sym} failed`, e.message || e));
                    }, cfg.exitAfterMin * 60000);
                }
            } catch (e) {
                row.skipped = 'order failed: ' + String(e.message || e);
                console.log(`❌ OI signal BUY failed ${inst.tradingsymbol}`, e.message || e);
            }
        }
    }

    const rows = readOiLog();
    rows.push(row);
    writeOiLog(rows);
    broadcast({ type: 'oi_signal', ...row, autoBuy: cfg.autoBuy });
}

/* ---------------------------------------------------------------------
PRICE LEVELS ON THE OPTION'S OWN CHART

A swing pivot is a bar whose high is the highest (or low the lowest) of the
PIVOT_WIN bars each side of it -- the places where price actually turned.
Pivots within LEVEL_CLUSTER_PCT of each other are the same level touched
twice, so they are merged: three taps of 46.0/46.2/46.1 is ONE level, not
three. The day's own high and low count as levels too.

These are computed from completed 1-min candles only, for the same reason
the breach level is: a level made by the live forming candle would be
tested against the very bar that made it.
--------------------------------------------------------------------- */
function clusterLevels(vals, asc) {
    const sorted = [...vals].filter(v => v > 0).sort((a, b) => a - b);
    const out = [];
    for (const v of sorted) {
        const last = out[out.length - 1];
        // same level, touched again: keep the group's mean. The second test
        // bounds the GROUP, not just the gap -- without it a slow drift
        // merges step by step into one level spanning half the session.
        if (last && (v - last.max) / last.max * 100 <= LEVEL_CLUSTER_PCT
                 && (v - last.min) / last.min * 100 <= LEVEL_CLUSTER_PCT * 2) {
            last.sum += v; last.n++; last.max = v;
        } else {
            out.push({ sum: v, n: 1, max: v, min: v });
        }
    }
    const levels = out.map(g => ({ price: +roundToTick(g.sum / g.n).toFixed(2), touches: g.n }));
    return asc ? levels : levels.reverse();
}

async function computeLevels(instrument_token) {
    const from = dayjs().format('YYYY-MM-DD') + ' 09:15:00';
    const to = dayjs().format('YYYY-MM-DD HH:mm:ss');
    const candles = await kiteRetry(() => kite.getHistoricalData(Number(instrument_token), 'minute', from, to));
    if (!candles || candles.length == 0) return null;

    const cur = dayjs().startOf('minute');
    const c = candles.filter(x => dayjs(x.date).isBefore(cur));
    if (c.length < PIVOT_WIN * 2 + 1) return null;   // too early in the session to have turned anywhere

    const highs = [], lows = [];
    for (let i = PIVOT_WIN; i < c.length - PIVOT_WIN; i++) {
        const w = c.slice(i - PIVOT_WIN, i + PIVOT_WIN + 1);
        if (c[i].high >= Math.max(...w.map(x => x.high))) highs.push(c[i].high);
        if (c[i].low <= Math.min(...w.map(x => x.low))) lows.push(c[i].low);
    }
    const dayHigh = Math.max(...c.map(x => x.high));
    const dayLow = Math.min(...c.map(x => x.low));
    highs.push(dayHigh); lows.push(dayLow);

    return {
        at: new Date().toISOString(), bars: c.length, dayHigh, dayLow,
        candles: c,                                // the completed bars, for the setup scanner
        resistances: clusterLevels(highs, true),   // ascending: [0] is the closest above
        supports: clusterLevels(lows, false)       // descending: [0] is the closest below
    };
}

/*
The immediate resistance: the nearest clustered swing high that is far
enough above `price` to be worth aiming at, near enough to be reachable,
and inside the upper circuit band (a SELL LIMIT above the band is refused
-- that is what cost INR 7,947 on 28/10).
*/
function pickResistance(levels, price, s, upper) {
    if (!levels) return null;
    const lo = price * (1 + s.levelGapPct / 100);
    const hi = price * (1 + s.levelMaxPct / 100);
    for (const L of levels.resistances) {
        if (L.price < lo || L.price > hi) continue;
        if (upper && L.price >= upper) continue;
        return L;
    }
    return null;
}
// the immediate support: where a stop has somewhere to hide
function pickSupport(levels, price) {
    if (!levels) return null;
    return (levels.supports || []).find(L => L.price < price) || null;
}

/*
Where the stop goes. A flat -2% is a stop placed by arithmetic: it sits
wherever the percentage lands, which on a quiet option is inside the
spread and on a fast one is miles past the level that mattered. So the
LEVEL picks the spot and the PERCENTAGES fence it in:

  slPct     the tightest it may ever be  (closer than this is noise)
  slMaxPct  the widest it may ever be     (further than this is not a stop)

A tick under the level, fenced by both. The size is cut first -- riskCappedQty
takes the stop as given and cuts the QUANTITY -- so the cap is only for the
rare bar whose 3-candle low is so far away that no sane size fits under it.

When the cap bites it returns capped:true and the capped LINE, because the
caller has to move the frozen breach line onto that same line. Otherwise the
app would watch the real low while the exchange SL sits far above it, which
is exactly how the 29/10/2026 trade exited 1.05 above its own level.
*/
/*
The widest the stop may sit: the LINE at slMaxPct under entry, and the stop
one tick under that line -- the same geometry as the breach rule, so the line
can be handed straight to the per-tick watcher. null when the cap is off.
*/
function stopCap(entry, s) {
    const pct = Number(s.slMaxPct);
    if (!(pct > 0) || !(entry > 0)) return null;
    const line = roundDownToTick(entry * (1 - pct / 100));
    const stop = roundDownToTick(line - TICK);
    if (!(stop > 0)) return null;
    return { line, stop, pct };
}

function plannedStop(entry, levels, s, breach) {
    const tight = roundDownToTick(entry * (1 - s.slPct / 100));
    const cap = stopCap(entry, s);
    /*
    'breach' mode: the stop IS the breach level, one tick under it. If the
    level is unknown (no completed candles yet) there is nothing to be one
    tick under, so fall back to the flat slPct rather than invent a number.
    */
    if (s.slMode == 'breach' && breach > 0) {
        const raw = roundDownToTick(breach - TICK);
        if (raw <= 0) return { stop: tight, why: `${breachLabel(s)} ${breach} is one tick off zero — flat ${s.slPct}%` };
        const pct = ((entry - raw) / entry * 100).toFixed(1);
        if (cap && raw < cap.stop) {
            return { stop: cap.stop, line: cap.line, capped: true, rawStop: raw, rawLevel: breach,
                why: `${breachLabel(s)} ${breach} is ${pct}% under entry — capped at ${cap.pct}%,`
                    + ` stop ${cap.stop} (one tick under ${cap.line})` };
        }
        return { stop: raw, why: `one tick under the ${breachLabel(s)} ${breach} (${pct}% under entry)` };
    }
    if (s.slMode == 'breach') return { stop: tight, why: `no ${breachLabel(s)} yet — flat ${s.slPct}%` };
    if (s.slMode != 'level') return { stop: tight, why: `flat ${s.slPct}% under entry` };
    const sup = pickSupport(levels, entry);
    if (!sup) return { stop: tight, why: `no support found below entry — flat ${s.slPct}%` };
    const raw = roundDownToTick(sup.price - TICK);        // a tick UNDER the level, not on it
    if (raw > tight) return { stop: tight, why: `support ${sup.price} is inside the ${s.slPct}% noise band — held at ${s.slPct}%` };
    if (cap && raw < cap.stop) {
        const pct = ((entry - raw) / entry * 100).toFixed(1);
        return { stop: cap.stop, line: cap.line, capped: true, rawStop: raw, rawLevel: sup.price,
            why: `support ${sup.price} is ${pct}% under entry — capped at ${cap.pct}%,`
                + ` stop ${cap.stop} (one tick under ${cap.line})` };
    }
    return { stop: raw, why: `a tick under the immediate support ${sup.price} (${sup.touches} touch${sup.touches > 1 ? 'es' : ''})` };
}

/*
NEAR-STOP FALLBACK (user's rule, 12/11/2026). When the 3-candle stop is
wider than maxStopPct, the entry is normally refused outright. The user's
amendment: before refusing, look at the NEARER candle lows -- first the
2-candle low, then the current (forming) bar's low -- and if one of them
gives a stop that is still a real level AND under maxStopPct, offer THAT
stop instead. Offer, not take: this only ever reaches an order through the
same TAKE IT ANYWAY second click, so a machine still gets a flat refusal.

Both candidates are fenced the same way plannedStop fences a level:
  - tighter than slPct is noise, not a stop -- skipped
  - wider than maxStopPct did not solve anything -- skipped
2-candle first because it is the wider (more structural) of the two; the
forming low is only consulted when the 2-candle low is still too far.
*/
function nearStopFallback(tok, premium, limitPct, minPct) {
    if (!tok || !(premium > 0) || !(limitPct > 0)) return null;
    const cands = [
        { level: breachFromSec(tok, 2), source: '2-candle low' },
        { level: formingLow(tok), source: 'current candle low' },
    ];
    for (const c of cands) {
        if (!(c.level > 0) || c.level >= premium) continue;
        const stop = roundDownToTick(c.level - TICK);
        if (!(stop > 0) || stop >= premium) continue;
        const away = +(((premium - stop) / premium) * 100).toFixed(1);
        if (away > limitPct) continue;              // still too far: try the next
        if (minPct > 0 && away < minPct) continue;  // inside the noise band
        return { level: c.level, stop, away, source: c.source };
    }
    return null;
}

/*
RISK-BASED SIZE CAP

"25% of capital max loss for a trade." The stop is not negotiable -- it is a
tick under the 3-candle low, wherever the candles put it -- so the only thing
left to move is the QUANTITY. This is a CAP, never a floor: B100 still means
"as much as margin allows", it just cannot ask for more than the configured
loss. Returns the original qty untouched when the rule cannot be applied, and
always says why, because a silent resize is worse than no resize.

The 25% figure is the user's explicit choice (29/10/2026) over a 25%-of-
premium reading. It is very aggressive: at a 45% measured loss rate, four
losers in a row is the account. maxDayLoss and maxLossStreak are the only
things standing between that number and ruin -- they are not optional here.

This sizes the trade; it does NOT decide whether to take it. A stop further
than maxStopPct away is refused by the slwide gate before this runs, so the
quantity this returns is always for a trade whose stop was already accepted.
*/
function riskCappedQty({ price, lot, token, qty, cash }) {
    const s = readNoTrade();
    const pct = Number(s.riskPctOfCapital);
    if (!(pct > 0)) return { qty, capped: false, why: 'risk sizing off (riskPctOfCapital 0)' };
    if (!(cash > 0)) return { qty, capped: false, why: 'no cash balance to size against' };
    const g = readGuardSettings();
    const frozen = token ? (breachLevelByToken.get(Number(token)) ?? breachNow(token)) : null;
    const { stop } = plannedStop(price, null, g, frozen);
    if (!(stop > 0) || !(stop < price)) return { qty, capped: false, why: 'no usable stop to size against' };
    const per = price - stop;
    const budget = cash * pct / 100;
    const want = Math.floor(budget / per / lot) * lot;
    const base = `max loss ${pct}% of ₹${Math.round(cash)} = ₹${Math.round(budget)}, stop ${stop} is ₹${per.toFixed(2)} under ${price}`;
    if (want < lot) return { qty: 0, capped: true, lot, stop, per, budget,
        why: `${base} — that is under one lot of ${lot}, so this trade cannot be taken inside your own risk limit` };
    if (want >= qty) return { qty, capped: false, stop, per, budget,
        why: `${base} — allows ${want}, asked ${qty}, no cap needed` };
    return { qty: want, capped: true, stop, per, budget, asked: qty,
        why: `${base} — cut ${qty} → ${want} (risk ₹${Math.round(per * want)})` };
}

/* ---------------------------------------------------------------------
PARTIAL EXIT AT THE LEVEL, THEN THE LEVEL BECOMES THE STOP

A fill rests two orders: a LIMIT for part of the lot at the immediate
resistance, and a real SL at the exchange for the rest. Together they are
exactly the position size, so neither half looks like a naked short.

Then the ratchet: each time price CLEARS one of the resistances above entry
by trailClearPct() -- the option's own median 1-minute range, not a flat
number -- that level becomes the stop: the app-side guard line
and the resting SL order's trigger both move up to it. A level price has
just broken through is where it should hold on the way back; if it does
not, the trade is over and the gain is kept. The stop only moves UP, never
down, and a manual drag still wins until the next level is cleared.
--------------------------------------------------------------------- */
const trailByToken = new Map();     // token -> { tradingsymbol, entry, ladder, stop, partial, support, steps }
const trailInProgress = new Set();

/* THE CANDLE TRAIL -- see candleTrail in GUARD_DEFAULTS. */
const candleTrailState = new Map();   // token -> { entry, lastBar }
async function maybeCandleTrail(token, ltp) {
    const s = readGuardSettings();
    if (s.candleTrail !== true) return;
    const t = Number(token);
    const entry = actualBuyPriceByToken.get(t);
    if (!(entry > 0) || !(ltp > 0)) return;
    if (exitInProgressByToken.has(t) || trailInProgress.has(t)) return;
    let g = candleTrailState.get(t);
    if (!g || g.entry != entry) { g = { entry, lastBar: 0 }; candleTrailState.set(t, g); }
    const bars = minBarsFromSec(t, 1);
    const b = bars[bars.length - 1];
    if (!b || b.time <= g.lastBar) return;
    const want = roundDownToTick(b.low - TICK);
    const now = breachLevelByToken.get(t);
    if (now != null && want <= now) { g.lastBar = b.time; return; }   // never down
    if (!(want < ltp)) return;                                         // retry on a later tick, same bar
    g.lastBar = b.time;
    const inst = instByToken.get(t);
    const sym = (inst && inst.tradingsymbol) || String(t);
    trailInProgress.add(t);
    try {
        const r = await raiseStopTo(t, want, { ltp, tag: 'CANDLE TRAIL', step: { candleTrail: true, low: b.low } });
        if (r.ok) {
            console.log(`\u{1F7E0} CANDLE TRAIL ${sym}: last 1m candle low ${b.low} \u2014 stop ${r.prev == null ? '\u2014' : r.prev} \u2192 ${want} (${r.moved} SL moved)`);
            broadcast({ type: 'green_trail', token: t, tradingsymbol: sym, stage: 'candle', stop: want, ltp });
        }
    } finally { trailInProgress.delete(t); }
}

/*
PROFIT WARNINGS (28/12/2026: "profit lock and book target give as warning").
One open warning per position, kept here so every window shows the same one
and a reload still finds it. WAIT in any window clears it in all of them.
*/
const profitWarnByToken = new Map();    // token -> the warning on the screen
const profitWarnState = new Map();      // token -> { entry, rung, lockTo, fell }
function raiseProfitWarn(token, tradingsymbol, kind, text, ltp) {
    const w = { token, tradingsymbol, kind, text, ltp, at: new Date().toISOString() };
    profitWarnByToken.set(token, w);
    console.log(`\u{1F514} PROFIT WARNING ${tradingsymbol}: ${text} \u2014 alert only, nothing sold`);
    broadcast({ type: 'profit_warn', ...w });
    Promise.resolve(alertPhone(`\u{1F514} ${tradingsymbol}`, text, { key: `pw:${token}:${w.at}` })).catch(() => { });
}
function profitLockWarn(t, entry, ltp, s) {
    const gain = ((ltp - entry) / entry) * 100;
    const inst = instByToken.get(t);
    const sym = (inst && inst.tradingsymbol) || String(t);
    let w = profitWarnState.get(t);
    if (w && w.entry !== entry) w = null;
    if (gain > s.profitLockAt) {
        const step = s.profitLockStep;
        const rung = s.profitLockAt + (step > 0 ? Math.floor((gain - s.profitLockAt) / step + 1e-9) * step : 0);
        if (!w || rung > w.rung) {
            const lockTo = +(rung - (s.profitLockAt - s.profitLockTo)).toFixed(2);
            profitWarnState.set(t, { entry, rung, lockTo, fell: false });
            raiseProfitWarn(t, sym, 'lock', `Profit crossed +${rung}%. The stop is NOT moved. +${lockTo}% is at ${roundDownToTick(entry * (1 + lockTo / 100))}`, ltp);
            return;
        }
    }
    // the price came back to where the old lock would have sold
    if (w && !w.fell && gain <= w.lockTo) {
        w.fell = true;
        raiseProfitWarn(t, sym, 'fell', `Profit fell back to +${w.lockTo}% after crossing +${w.rung}%`, ltp);
    }
}

/* THE PROFIT LOCK -- see profitLock in GUARD_DEFAULTS. */
const profitLockDone = new Map();   // token -> { entry, rung } last step handled
async function maybeProfitLock(token, ltp) {
    const s = readGuardSettings();
    if (!s.profitLock) return;
    const t = Number(token);
    const entry = actualBuyPriceByToken.get(t);
    if (!(entry > 0) || !(ltp > 0)) return;
    if (exitInProgressByToken.has(t) || trailInProgress.has(t)) return;   // next tick tries again
    if (!s.profitLockAuto) return profitLockWarn(t, entry, ltp, s);
    if (!(ltp > entry * (1 + s.profitLockAt / 100))) return;
    const gain = ((ltp - entry) / entry) * 100;
    const step = s.profitLockStep;
    const rung = s.profitLockAt + (step > 0 ? Math.floor((gain - s.profitLockAt) / step + 1e-9) * step : 0);
    const done = profitLockDone.get(t);
    if (done && done.entry === entry && done.rung >= rung) return;
    const lockTo = +(rung - (s.profitLockAt - s.profitLockTo)).toFixed(2);
    const want = roundDownToTick(entry * (1 + lockTo / 100));
    const inst = instByToken.get(t);
    const sym = (inst && inst.tradingsymbol) || String(t);
    profitLockDone.set(t, { entry, rung });
    trailInProgress.add(t);
    try {
        const r = await raiseStopTo(t, want, { ltp, tag: 'PROFIT LOCK', step: { profitLock: lockTo } });
        console.log(`\u{1F512} PROFIT LOCK ${sym}: +${gain.toFixed(1)}% \u2014 stop to entry +${lockTo}% = ${want}`
            + (r.ok ? ` (was ${r.prev == null ? '\u2014' : r.prev}, ${r.moved} SL moved)${r.failed ? ` [exchange refused: ${r.failed}]` : ''}` : ` \u2014 ${r.why}`));
        if (r.ok) broadcast({ type: 'green_trail', token: t, tradingsymbol: sym, stage: 'profitLock', stop: want, ltp });
    } finally { trailInProgress.delete(t); }
}

/* THE GREEN TRAIL -- see greenTrail in GUARD_DEFAULTS. */
const greenTrailState = new Map();   // token -> { entry, armed, lastBar }
async function maybeGreenTrail(token, ltp) {
    const s = readGuardSettings();
    if (s.greenTrail === false) return;
    const t = Number(token);
    const entry = actualBuyPriceByToken.get(t);
    if (!(entry > 0) || !(ltp > 0)) return;
    if (exitInProgressByToken.has(t) || trailInProgress.has(t)) return;
    const pct = Number(s.greenTrailPct) > 0 ? Number(s.greenTrailPct) : 5;
    let g = greenTrailState.get(t);
    if (!g || g.entry != entry) { g = { entry, armed: false, lastBar: 0 }; greenTrailState.set(t, g); }
    const inst = instByToken.get(t);
    const sym = (inst && inst.tradingsymbol) || String(t);

    if (!g.armed) {
        const lockAt = entry * (1 + pct / 100);
        const room = Number(s.greenTrailRoomPct) >= 0 ? Number(s.greenTrailRoomPct) : 2;
        if (!(ltp > lockAt * (1 + room / 100))) return;   // stop must sit with room under the price
        const want = roundDownToTick(lockAt);
        const bars = minBarsFromSec(t, 1);
        g.lastBar = bars.length ? bars[bars.length - 1].time : 0;   // the next closed candle is the first to count
        g.armed = true;
        trailInProgress.add(t);
        try {
            const r = await raiseStopTo(t, want, { ltp, tag: 'GREEN TRAIL', step: { greenTrail: 'lock', pct } });
            console.log(`\u{1F7E2} GREEN TRAIL ${sym}: +${(((ltp - entry) / entry) * 100).toFixed(1)}% \u2014 stop to entry +${pct}% = ${want}`
                + (r.ok ? ` (was ${r.prev == null ? '\u2014' : r.prev}, ${r.moved} SL moved)` : ` \u2014 ${r.why}`));
            if (r.ok) broadcast({ type: 'green_trail', token: t, tradingsymbol: sym, stage: 'lock', stop: want, ltp });
        } finally { trailInProgress.delete(t); }
        return;
    }

    const bars = minBarsFromSec(t, 1);
    const b = bars[bars.length - 1];
    if (!b || b.time <= g.lastBar) return;
    g.lastBar = b.time;
    if (!(b.close > b.open)) return;                     // only a GREEN candle lifts it
    const want = roundDownToTick(b.low - TICK);
    const now = breachLevelByToken.get(t);
    if (now != null && want <= now) return;              // never down
    trailInProgress.add(t);
    try {
        const r = await raiseStopTo(t, want, { ltp, tag: 'GREEN TRAIL', step: { greenTrail: 'candle', low: b.low } });
        if (r.ok) {
            console.log(`\u{1F7E2} GREEN TRAIL ${sym}: green 1m candle low ${b.low} \u2014 stop ${r.prev == null ? '\u2014' : r.prev} \u2192 ${want} (${r.moved} SL moved)`);
            broadcast({ type: 'green_trail', token: t, tradingsymbol: sym, stage: 'candle', stop: want, ltp });
        }
    } finally { trailInProgress.delete(t); }
}

/*
PARTIAL FILLS, REMEMBERED.

A partial is deliberately not a closed trade -- see the SELL branch in
guardOnOrderUpdate. But its QUANTITY still has to be remembered, because
logClosedTrade sizes the closing record as `day_sell_quantity - already
logged`, and an unlogged partial is in day_sell_quantity but not in
`already`. The closing record then books the WHOLE lot at the exit price.

09/11/2026 is the day that showed it: 455 of 975 sold at 4.00 for +Rs 205,
the runner stopped out at 3.10, true day P&L -Rs 29 -- and the log said
-Rs 492, with a verdict blaming the size. The money was fine; the record
was wrong.
*/
const partialFillsByToken = new Map();   // token -> [{ at, qty, price, gain }]

function armTrail(token, tradingsymbol, { entry, levels, partial, support, trail, appSide, slIds }) {
    const t = Number(token);
    const ladder = levels ? levels.resistances.map(L => L.price).filter(p => p > entry) : [];
    const clear = trailClearPct(t);
    trailByToken.set(t, {
        tradingsymbol, entry, trail: trail !== false, ladder, slIds: slIds || [],
        clearPct: clear.pct, clearMedian: clear.median,
        stop: breachLevelByToken.get(t) != null ? breachLevelByToken.get(t) : null,
        partial: partial ? { price: partial.price, qty: partial.qty, appSide: !!appSide, done: false } : null,
        support: support ? support.price : null,
        steps: []
    });
    console.log(`🪜 ${tradingsymbol}: ladder above entry ${ladder.length ? ladder.join(' → ') : '(none)'}`
        + `${support ? `, immediate support ${support.price}` : ''}${trail === false ? ' [trail off]' : ''}`
        + `, trail clear ${clear.pct}%`
        + `${clear.median != null ? ` (1m median range ${clear.median}%)` : ' (too few bars, flat floor)'}`);
    broadcastTrail(t);
}
function trailInfo(t) {
    const st = trailByToken.get(Number(t));
    if (!st) return null;
    return {
        token: Number(t), tradingsymbol: st.tradingsymbol, entry: st.entry, ladder: st.ladder,
        stop: st.stop, support: st.support, trail: st.trail,
        clearPct: st.clearPct != null ? st.clearPct : null,
        clearMedian: st.clearMedian != null ? st.clearMedian : null,
        partial: st.partial ? { ...st.partial } : null, steps: st.steps
    };
}
function broadcastTrail(t) {
    const info = trailInfo(t);
    if (info) broadcast({ type: 'levels', ...info });
}

/* ---------------------------------------------------------------------
MOVING THE STOP UP, IN ONE PLACE

maybeTrail, liftStopAfterPartial and the profit-lock ladder all do the
same five things: set the app-side breach line, persist the override,
write the guard state, raise every resting SL at the exchange, and record
a step. Three copies of that is three chances for them to disagree about
the protocol -- and they share state, so disagreeing means a race.

Returns { ok, moved, prev, why }. Never moves a stop DOWN, and never puts
one at or above the price it is protecting. The caller owns trailInProgress
(it has to, because the caller decides what else is part of its lock).
--------------------------------------------------------------------- */
/*
ONE STOP, ONE PRICE (02/12/2026, the user's rule: "single sl, no split").

The watched level and the resting SL trigger used to be a tick apart -- the
level on the 3-candle low, the order one tick under it. Two numbers meant
two lines on the chart, two separate drags, and either one could be moved
without the other. Now there is ONE price: the moment an SL rests, the
watched level is set to that same trigger, and collapseStops() keeps them
equal for the life of the trade.
*/
function oneStopPrice(token, tradingsymbol, price, why) {
    const t = Number(token);
    const p = +Number(price).toFixed(2);
    if (!(p > 0)) return;
    if (breachLevelByToken.get(t) === p) return;     // already the one price
    breachLevelByToken.set(t, p);
    if (tradingsymbol) breachSymbolByToken.set(t, tradingsymbol);
    saveBreachOverride(t, p);   // else applyBreachOverrides() puts the raw low back
    writeGuardState();
    const st = trailByToken.get(t);
    if (st) st.stop = p;
    console.log(`\ud83d\udccf ${tradingsymbol || t}: one stop ${p} \u2014 the watched level is the resting SL trigger (${why})`);
}

/*
Keeps the promise above true on every guard pass. Freeze chunks are allowed
-- the exchange forces them over the freeze limit -- but they must all rest
on the SAME trigger, and the watched level must be that same number. If
anything has drifted apart, everything is tightened onto the TIGHTEST of
them (the trigger that fires first on a fall, or a hand-tightened level
that is still under the price). Tightening is the only safe direction to
resolve a disagreement automatically.
*/
/*
ONE STOP, ONE ORDER (02/12/2026, the user's words: "u still are putting
multiple lines for sl ... even i have executed in multiple legs sl must be
single line").

collapseStops below only put every SL on the SAME PRICE. That still left
one SL order per leg: buy twice and two SLs rested, buy three times and
three did. Three orders on one price are still three rows to read, three
things to cancel by hand, and three ways to end up half covered.

So now the stop is ONE ORDER as well. The extras are cancelled and the one
that is kept is modified to cover everything held. The only exception is
the exchange's own freeze limit: over it a single order is rejected, so
chunks stay -- they rest on one price and the chart draws them as one line.

Order matters: the extras are cancelled FIRST and the keeper is raised
after. The other way round the resting SELL quantity would add up to more
than is held for a moment, and a spike in that moment sells short.
*/
function freezeCap(tradingsymbol) {
    try { return getFreezeLimit(tradingsymbol) || 0; } catch (e) { return 0; }
}

// what the stop must cover: everything held, less whatever a resting LIMIT
// target has already reserved (the partial split rests that part on purpose)
function stopCoverQty(position, resting) {
    const held = Math.abs(position.quantity);
    const left = o => Math.max(0, (o.quantity || 0) - (o.filled_quantity || 0));
    const tgt = (resting || []).filter(o => o.order_type == 'LIMIT').reduce((a, o) => a + left(o), 0);
    return Math.max(0, held - tgt);
}

/*
`wantOverride` is for a caller that already knows what the stop must cover
-- /api/target shrinking the stop to make room for a target that is about
to be placed. Without it the sum is read off the book, which is right for
every guard pass.
*/
/*
THE CHUNKED STOP MUST COVER EVERYTHING HELD.

Over the exchange freeze limit a stop cannot be one order. So the chunks
are reconciled instead: short of the held quantity, another chunk is
rested at the SAME trigger; over it, the smallest extras are cancelled.
All chunks sit on one price, so the chart still draws one line.
*/
async function coverChunkedStop(token, position, sls, want, have, cap, tag) {
    const t = Number(token);
    const sym = position.tradingsymbol;
    const left = o => Math.max(0, (o.quantity || 0) - (o.filled_quantity || 0));
    if (have == want) {
        if (sls.length > 1)
            console.log(`\u2139\ufe0f ${sym}: ${sls.length} SL orders kept \u2014 ${want} is over the ${cap} freeze limit, so the exchange forces chunks (one price, one line)`);
        return 0;
    }
    // every chunk rests on the tightest trigger -- the one that fires first
    const trigger = roundDownToTick(Math.min(...sls.map(o => Number(o.trigger_price)).filter(p => p > 0)));
    const limit = roundDownToTick(trigger * 0.99);
    if (!(trigger > 0)) return 0;

    if (have < want) {
        const add = want - have;
        try {
            const ids = await placeOrderInFreezeChunks(kite, {
                exchange: position.exchange || 'NFO',
                tradingsymbol: sym,
                instrument_token: t,
                transaction_type: 'SELL',
                order_type: 'SL',
                quantity: add,
                product: position.product || 'NRML',
                price: limit,
                trigger_price: trigger,
                validity: 'DAY'
            }, lotSizeByToken.get(t) || 1);
            console.log(`\ud83c\udfaf ${sym}: the stop covered only ${have} of ${want} held \u2014 ${add} more rested at ${trigger}`
                + ` (${(ids || []).length} chunk${(ids || []).length == 1 ? '' : 's'})`
                + (tag ? ` [${tag}]` : ''));
        } catch (err) {
            console.log(err, `\u274c ${sym}: could not top the stop up from ${have} to ${want} \u2014 ${want - have} units are UNPROTECTED`);
        }
        return 0;
    }

    // more resting than held: drop the smallest chunks until the sum fits
    let over = have - want;
    const smallestFirst = sls.slice().sort((a, b) => left(a) - left(b));
    for (const o of smallestFirst) {
        if (over <= 0) break;
        if (left(o) > over) continue;              // cancelling this one would under-cover
        try {
            await kite.cancelOrder('regular', o.order_id);
            over -= left(o); o.gone = true;
            console.log(`\ud83d\udccf ${sym}: resting stop was ${have} against ${want} held \u2014 chunk ${o.order_id} of ${left(o)} cancelled`);
        } catch (err) {
            console.log(err, `\u274c ${sym}: could not cancel the extra SL chunk ${o.order_id}`);
        }
    }
    guardRestingByToken.set(t, (sls || []).filter(o => !o.gone));
    return 0;
}

async function mergeStops(token, position, resting, tag, wantOverride) {
    const t = Number(token);
    if (exitInProgressByToken.has(t) || trailInProgress.has(t)) return 0;
    const left = o => Math.max(0, (o.quantity || 0) - (o.filled_quantity || 0));
    const sls = (resting || []).filter(o => o.order_type == 'SL');
    if (!sls.length) return 0;
    const want = wantOverride != null ? wantOverride : stopCoverQty(position, resting);
    if (!(want > 0)) return 0;
    const have = sls.reduce((a, o) => a + left(o), 0);
    if (sls.length == 1 && have == want) return 0;          // already one order, right size

    const cap = freezeCap(position.tradingsymbol);
    if (cap && want > cap) {
        /*
        OVER THE FREEZE LIMIT, THE CHUNKS MUST STILL ADD UP (10/12/2026).
        One order is impossible over the freeze limit, so chunks stay. But
        until today this branch just returned: a second leg that pushed the
        position over the limit was told "the leg joined the stop" and
        nothing was actually placed, so that leg had NO stop. Now the
        chunks are topped up to cover every unit held.
        */
        return await coverChunkedStop(t, position, sls, want, have, cap, tag);
    }

    // keep the biggest, drop the rest
    const keep = sls.slice().sort((a, b) => left(b) - left(a))[0];
    let dropped = 0;
    for (const o of sls) {
        if (o.order_id == keep.order_id) continue;
        try {
            await kite.cancelOrder('regular', o.order_id);
            o.gone = true; dropped++;
        } catch (err) {
            console.log(err, `\u274c ${position.tradingsymbol}: could not cancel the extra SL ${o.order_id}`);
        }
    }
    let sized = false;
    if (left(keep) != want) {
        const trigger = roundDownToTick(Number(keep.trigger_price));
        const limit = roundDownToTick(trigger * 0.99);
        try {
            await kite.modifyOrder('regular', keep.order_id, {
                order_type: 'SL', quantity: want, price: limit, trigger_price: trigger
            });
            keep.quantity = want; keep.filled_quantity = 0; keep.price = limit;
            sized = true;
        } catch (err) {
            console.log(err, `\u274c ${position.tradingsymbol}: could not resize the one stop ${keep.order_id} to ${want}`);
        }
    }
    if (dropped || sized) {
        console.log(`\ud83d\udccf ${position.tradingsymbol}: ONE STOP, ONE ORDER \u2014 ${sls.length} SL order${sls.length > 1 ? 's' : ''} \u2192 1 for ${want}`
            + (dropped ? `, ${dropped} cancelled` : '') + (sized ? `, resized` : '')
            + (tag ? ` [${tag}]` : ''));
    }
    // the cache must match the book for the rest of this pass
    const liveList = (resting || []).filter(o => !o.gone);
    guardRestingByToken.set(t, liveList);
    return dropped;
}

async function collapseStops(token, position, resting) {
    const t = Number(token);
    if (exitInProgressByToken.has(t) || trailInProgress.has(t)) return;
    const sls = (resting || []).filter(o => o.order_type == 'SL');
    if (!sls.length) return;
    const prices = sls.map(o => +Number(o.trigger_price).toFixed(2));
    const lvl = breachLevelByToken.get(t);
    const ltp = lastLtpByToken.get(t);
    let want = Math.max(...prices);
    // a hand-tightened level wins, but only while it is still under the price
    if (lvl > 0 && lvl > want && (ltp == null || lvl < ltp)) want = +Number(lvl).toFixed(2);
    const spread = prices.some(p => p != want);
    if (!spread && lvl === want) return;             // already one price
    if (spread) {
        const limit = roundDownToTick(want * 0.99);
        for (const o of sls) {
            if (+Number(o.trigger_price).toFixed(2) == want) continue;
            try {
                await kite.modifyOrder('regular', o.order_id, {
                    order_type: 'SL', price: limit, trigger_price: want
                });
                console.log(`\ud83d\udccf ${position.tradingsymbol}: SL ${o.order_id} was resting at ${o.trigger_price} \u2014 moved onto the one stop ${want}`);
                o.trigger_price = want; o.price = limit;
            } catch (err) {
                console.log(err, `\u274c ${position.tradingsymbol}: could not move SL ${o.order_id} onto the one stop ${want}`);
            }
        }
    }
    oneStopPrice(t, position.tradingsymbol, want, 'kept equal to the resting SL');
}

async function raiseStopTo(token, want, { ltp, tag, step } = {}) {
    const t = Number(token);
    if (!(want > 0)) return { ok: false, moved: 0, why: 'no stop to move to' };

    const prev = breachLevelByToken.get(t);
    if (prev != null && want <= prev) {
        return { ok: false, moved: 0, prev, why: `stop is already at ${prev}` };
    }
    if (ltp != null && !(want < ltp)) {
        return { ok: false, moved: 0, prev, why: `a stop at ${want} is not under the price ${ltp}` };
    }

    breachLevelByToken.set(t, want);
    saveBreachOverride(t, want);     // else applyBreachOverrides() puts the entry level back
    writeGuardState();

    const trigger = roundDownToTick(want);
    const limit = roundDownToTick(trigger * 0.99);
    const sls = (guardRestingByToken.get(t) || []).filter(o => o.order_type == 'SL');
    let moved = 0, failed = null;
    for (const o of sls) {
        if (o.trigger_price >= trigger) continue;    // never move a stop down
        try {
            await kite.modifyOrder('regular', o.order_id, {
                order_type: 'SL', price: limit, trigger_price: trigger
            });
            o.trigger_price = trigger; o.price = limit;   // cache honest until the next refresh
            moved++;
        } catch (err) {
            failed = err;
            console.log(err, `\u274c ${tag || 'stop'}: could not move resting SL ${o.order_id} to ${trigger} for token ${t}`);
        }
    }

    const st = trailByToken.get(t);
    if (st) {
        st.stop = want;
        if (step) st.steps.push({ at: new Date().toISOString(), level: want, ltp, moved, ...step });
    }
    // the app-side line DID move even when the exchange order refused -- it is
    // the tighter of the two, so say so rather than reporting a clean success
    return { ok: true, moved, prev, sls: sls.length, failed: failed ? (failed.message || String(failed)) : null };
}

/* ---------------------------------------------------------------------
THE PROFIT LOCK LADDER -- see lockAsk in GUARD_DEFAULTS for the rule.

Two maps, and the second one is the whole anti-nag mechanism:

  lockAskByToken   the ONE question currently open for a token
  lockRungByToken  the highest rung already answered, lock or dismiss

maybeAskLock runs on every tick, so it must be cheap and it must be silent
unless something actually changed. It never places or modifies anything --
the only thing it can do is raise a question.
--------------------------------------------------------------------- */
const lockAskByToken = new Map();    // token -> { rung, lockPct, stop, ltp, entry, at, tradingsymbol }
/*
TIME STOP (26/11/2026), in the user's own words: "if i take a trade and
even after 1 minute its not in clear positive SQUARE OFF HALF. and after
two minutes if its not green (i mean rest of portion) square off
completely."

Two looks at the clock, each decided on the FIRST tick at or after its
mark, then retired:

  timeStop1Sec (60s)   LTP under entry + timeStop1Pct%  -> sell HALF.
                       The resting SELL is MODIFIED down to half and made
                       marketable (single-resting-order rule, never a
                       second SELL). A 1-lot position cannot be halved, so
                       it waits for the 2-minute look instead.
  timeStop2Sec (120s)  LTP not above entry              -> exit all that
                       is left, through exitAllLongs.

A look that passes retires for good: a dip at 90s is the stop's business,
not this watcher's. Positions rebuilt after a restart (ctx.partial) are
skipped -- their clock started at the restart, not at the fill, and a
stale clock would square off an hours-old position for no reason.
*/
async function maybeTimeStop(token, ltp) {
    const t = Number(token);
    const ctx = tradeCtxByToken.get(t);
    if (!ctx || ctx.partial || ctx.tsDone || !(ctx.entry > 0)) return;
    const age = (Date.now() - ctx.entryAt) / 1000;
    if (age < 30) return;                        // cheap gate before the file read
    const gs = readGuardSettings();
    if (!gs.timeStop) { ctx.tsDone = true; return; }
    const s1 = gs.timeStop1Sec || 60;
    const s2 = gs.timeStop2Sec || 120;

    // the 1-minute look -- only inside its own window, so a tick drought
    // across both marks falls straight to the stricter 2-minute rule
    if (gs.timeStop1On !== false && !ctx.ts1 && age >= s1 && age < s2) {
        ctx.ts1 = 'looking';                     // set before any await: one look, once
        const clear = +(ctx.entry * (1 + (gs.timeStop1Pct != null ? gs.timeStop1Pct : 1) / 100)).toFixed(2);
        if (ltp >= clear) {
            ctx.ts1 = 'passed';
            console.log(`⏱ time stop ${ctx.tradingsymbol}: ${Math.round(age)}s, LTP ${ltp} ≥ ${clear} — clear positive, half kept`);
            return;
        }
        ctx.ts1 = 'half';
        console.log(`⏱ TIME STOP ${ctx.tradingsymbol}: ${Math.round(age)}s in and LTP ${ltp} under ${clear} (entry ${ctx.entry}) — squaring off HALF`);
        try { await timeStopHalf(t, ltp, ctx); }
        catch (e) { console.log(e, `❌ time-stop half failed for ${ctx.tradingsymbol}`); }
        return;
    }

    // the 2-minute look -- whatever is left must be green or it goes
    if (!ctx.ts2 && age >= s2) {
        ctx.ts2 = 'looking';
        if (ltp > ctx.entry) {
            ctx.ts2 = 'passed';
            ctx.tsDone = true;
            console.log(`⏱ time stop ${ctx.tradingsymbol}: ${Math.round(age)}s, LTP ${ltp} > entry ${ctx.entry} — green, position kept`);
            return;
        }
        ctx.ts2 = 'exit';
        ctx.tsDone = true;
        console.log(`⏱ TIME STOP ${ctx.tradingsymbol}: ${Math.round(age)}s in and LTP ${ltp} not above entry ${ctx.entry} — squaring off COMPLETELY`);
        try {
            noteExitReason(t, 'time_stop', `${Math.round(age)}s after entry and LTP ${ltp} not above entry ${ctx.entry}`);
            await exitAllLongs(ctx.tradingsymbol, 'time_stop');
        } catch (e) { console.log(e, `❌ time-stop exit failed for ${ctx.tradingsymbol}`); }
    }
}

/*
BOOK TARGET (27/11/2026). "book if target is 5% or X rs": with bookTarget
on, the first tick that puts the entry bookTargetPct % over its fill, or
bookTargetRs rupees up on the position, books the WHOLE position through
exitAllLongs -- the same marketable-LIMIT exit every other watcher uses.
Watched app-side so the stop stays the only resting order; a number set
to 0 is off, and whichever of the two hits first wins. One shot per
entry: once booked (or once the exit path is running) it never re-fires.
*/
async function maybeBookTarget(token, ltp) {
    const t = Number(token);
    const ctx = tradeCtxByToken.get(t);
    if (!ctx || ctx.booked || !(ctx.entry > 0) || !(ltp > 0)) return;
    const gs = readGuardSettings();
    if (!gs.bookTarget) return;
    /*
    10/12/2026, asked for: "target % shall cover cost also".

    The gain is counted from the BREAK-EVEN, not from the fill. Both legs'
    charges are already inside the break-even, so +5% here means 5% in the
    hand, not 5% minus brokerage and taxes. On one lot of a 100 premium
    that is the difference between booking at 105.00 and at 105.86.
    */
    const trip = roundTrip({ buy: ctx.entry, quantity: ctx.qty, exchange: exchangeOf(t) });
    const be = trip && trip.breakEven > 0 ? trip.breakEven : ctx.entry;
    const gainPct = (ltp - be) / be * 100;
    const gainRs = ctx.qty > 0 ? (ltp - be) * ctx.qty : 0;
    const pctHit = gs.bookTargetPct > 0 && gainPct >= gs.bookTargetPct;
    const rsHit = gs.bookTargetRs > 0 && gainRs >= gs.bookTargetRs;
    if (!pctHit && !rsHit) return;
    const why = pctHit ? `+${gainPct.toFixed(1)}% net of charges ≥ book target ${gs.bookTargetPct}%`
                       : `+₹${Math.round(gainRs)} net of charges ≥ book target ₹${gs.bookTargetRs}`;
    if (!gs.bookTargetAuto) {
        // alert only, once for each target number
        const key = `${gs.bookTargetPct}/${gs.bookTargetRs}`;
        if (ctx.bookWarned === key) return;
        ctx.bookWarned = key;
        raiseProfitWarn(t, ctx.tradingsymbol, 'target', `Target reached: ${why}`, ltp);
        return;
    }
    ctx.booked = true;                       // set before any await: one book, once
    console.log(`🎯 BOOK TARGET ${ctx.tradingsymbol}: LTP ${ltp} vs break-even ${be.toFixed(2)}`
        + ` (fill ${ctx.entry}) — ${why} — booking the lot`);
    try {
        noteExitReason(t, 'book_target', why);
        await exitAllLongs(ctx.tradingsymbol, 'book_target');
        broadcast({ type: 'book_target', tradingsymbol: ctx.tradingsymbol, ltp, entry: ctx.entry, why });
    } catch (e) {
        ctx.booked = false;                  // the exit failed; let the next tick try again
        console.log(e, `❌ book-target exit failed for ${ctx.tradingsymbol}`);
    }
}

/*
The half square-off, S50's mechanics exactly: fresh positions and orders
off the exchange, the resting SELL modified down to half the position and
made marketable -- never a second SELL (Kite margin-checks that as a naked
short). The remainder is briefly without a resting order after the fill;
guardRefresh's safety net re-places the first order, same as after S50.
*/
async function timeStopHalf(token, ltp, ctx) {
    const t = Number(token);
    const [positions, orders] = await Promise.all([
        kiteRetry(() => kite.getPositions()), kiteRetry(() => kite.getOrders())]);
    const pos = (positions.net || []).find(x =>
        Number(x.instrument_token) == t && x.quantity > 0);
    if (!pos) { console.log(`⏱ time stop ${ctx.tradingsymbol}: no open position any more — nothing to halve`); return; }
    const lot = lotSizeByToken.get(t) || 1;
    if (pos.quantity <= lot) {
        console.log(`⏱ time stop ${ctx.tradingsymbol}: one lot only — cannot halve, the 2-minute look decides`);
        return;
    }
    let qty = Math.round(pos.quantity / 2 / lot) * lot;
    qty = Math.min(Math.max(qty, lot), pos.quantity - lot);
    noteExitReason(t, 'time_stop_half', `not clear positive after the 1-minute look — half off`);
    const price = roundToTick((pos.last_price || ltp) * 0.97);
    const resting = orders.filter(o =>
        o.tradingsymbol == pos.tradingsymbol && o.transaction_type == "SELL" &&
        RESTING_ORDER_STATUSES.includes(o.status));
    let ids = [];
    if (resting.length) {
        const othersQty = resting.slice(1).reduce((s, o) => s + (o.quantity - (o.filled_quantity || 0)), 0);
        qty = Math.min(qty, pos.quantity - othersQty);
        if (qty < lot) { console.log(`⏱ time stop ${ctx.tradingsymbol}: resting chunks leave no room to split a half`); return; }
        await kite.modifyOrder("regular", resting[0].order_id, { quantity: qty, order_type: "LIMIT", price, trigger_price: 0 });
        ids = [resting[0].order_id];
    } else {
        ids = await placeOrderInFreezeChunks(kite, {
            exchange: pos.exchange || 'NFO', tradingsymbol: pos.tradingsymbol,
            transaction_type: "SELL", quantity: qty,
            order_type: "LIMIT", price, product: pos.product || "NRML",
            validity: "DAY", tag: "TIMESTOP"
        }, lot);
    }
    console.log(`⏱ TIME STOP HALF: SELL ${qty}/${pos.quantity} ${pos.tradingsymbol} @ ${price} → ${ids.join(',')}`);
    broadcast({ type: "time_stop", stage: 'half', tradingsymbol: pos.tradingsymbol, ltp, qty, price });
}

const lockRungByToken = new Map();   // token -> highest rung answered

/* The rung a given gain has reached, or null below the first one. */
function lockRungFor(gainPct, s) {
    if (!(gainPct >= s.lockFrom)) return null;
    const n = Math.floor((gainPct - s.lockFrom) / s.lockStep + 1e-9);
    return +(s.lockFrom + n * s.lockStep).toFixed(2);
}

function lockAskInfo(t) {
    const a = lockAskByToken.get(Number(t));
    return a ? { ...a } : null;
}

function maybeAskLock(token, ltp) {
    const t = Number(token);
    const s = readGuardSettings();
    if (!s.lockAsk) return;

    const entry = actualBuyPriceByToken.get(t);
    if (!(entry > 0) || !(ltp > 0)) return;
    if (exitInProgressByToken.has(t)) return;

    const gainPct = ((ltp - entry) / entry) * 100;
    const rung = lockRungFor(gainPct, s);
    if (rung == null) return;

    // one ask per rung, ever -- answering retires this rung and all below
    if ((lockRungByToken.get(t) ?? -Infinity) >= rung) return;

    const open = lockAskByToken.get(t);
    if (open && open.rung >= rung) return;            // already asked, still waiting

    const lockPct = +(rung - s.lockBehind).toFixed(2);
    const stop = roundDownToTick(entry * (1 + lockPct / 100));

    // nothing to offer: the stop is already there or better. Retire the rung
    // quietly -- asking the user to move a stop DOWN would be a bug, not a prompt
    const now = breachLevelByToken.get(t);
    if (now != null && stop <= now) { lockRungByToken.set(t, rung); return; }
    if (!(stop < ltp)) { lockRungByToken.set(t, rung); return; }

    const st = trailByToken.get(t);
    const inst = instByToken.get(t);
    const tradingsymbol = (st && st.tradingsymbol) || (inst && inst.tradingsymbol) || String(t);
    const ask = { token: t, tradingsymbol, rung, lockPct, stop, ltp,
        entry, nowStop: now != null ? now : null, at: new Date().toISOString() };
    lockAskByToken.set(t, ask);

    console.log(`\ud83d\udd12 LOCK? ${tradingsymbol}: +${gainPct.toFixed(1)}% (${entry} \u2192 ${ltp}) reached the +${rung}% rung`
        + ` \u2014 offering a stop at ${stop} (+${lockPct}%)`
        + `${now != null ? `, stop is ${now} now` : ', no stop line yet'}`);
    broadcast({ type: 'lock_ask', ...ask });
    alertPhone(`\ud83d\udd12 Lock +${ask.lockPct}%? ${tradingsymbol}`,
        `+${gainPct.toFixed(1)}% at ${ltp}. Move the stop to ${stop}?`,
        { key: `lockask:${t}:${rung}` });
}

/* The answer. action 'lock' moves the stop, 'dismiss' just retires the rung. */
async function answerLockAsk(token, action) {
    const t = Number(token);
    const ask = lockAskByToken.get(t);
    if (!ask) return { ok: false, error: 'no lock question open for that position' };

    lockAskByToken.delete(t);
    lockRungByToken.set(t, ask.rung);

    if (action == 'dismiss') {
        console.log(`\ud83e\udd1a LOCK DISMISSED ${ask.tradingsymbol}: +${ask.rung}% rung passed over,`
            + ` stop left at ${ask.nowStop == null ? '\u2014' : ask.nowStop}`
            + ` \u2014 quiet until +${ask.rung + readGuardSettings().lockStep}%`);
        broadcast({ type: 'lock_answer', token: t, tradingsymbol: ask.tradingsymbol,
            action: 'dismiss', rung: ask.rung });
        return { ok: true, action: 'dismiss', rung: ask.rung };
    }

    if (trailInProgress.has(t)) return { ok: false, error: 'the trail is moving this stop right now, try again' };
    if (exitInProgressByToken.has(t)) return { ok: false, error: 'this position is being exited' };

    trailInProgress.add(t);
    try {
        const r = await raiseStopTo(t, ask.stop, { ltp: ask.ltp, tag: 'LOCK',
            step: { lockRung: ask.rung, lockPct: ask.lockPct } });
        if (!r.ok) {
            console.log(`\u23ed LOCK ${ask.tradingsymbol}: nothing to do \u2014 ${r.why}`);
            broadcast({ type: 'lock_answer', token: t, tradingsymbol: ask.tradingsymbol,
                action: 'noop', rung: ask.rung, why: r.why });
            return { ok: true, action: 'noop', why: r.why };
        }
        console.log(`\ud83d\udd12 LOCKED ${ask.tradingsymbol}: stop ${r.prev == null ? '\u2014' : r.prev} \u2192 ${ask.stop}`
            + ` (+${ask.lockPct}% over entry ${ask.entry}, at the +${ask.rung}% rung)`
            + (r.moved ? `, ${r.moved} SL order${r.moved > 1 ? 's' : ''} modified`
                       : `, app-side line only \u2014 no SL order resting`)
            + (r.failed ? ` [exchange refused: ${r.failed}]` : ''));
        broadcast({ type: 'lock_answer', token: t, tradingsymbol: ask.tradingsymbol,
            action: 'locked', rung: ask.rung, lockPct: ask.lockPct, stop: ask.stop,
            prev: r.prev, moved: r.moved, failed: r.failed });
        broadcastTrail(t);
        return { ok: true, action: 'locked', stop: ask.stop, moved: r.moved, failed: r.failed };
    } finally {
        trailInProgress.delete(t);
    }
}

async function maybeTrail(token, ltp) {
    const t = Number(token);
    const st = trailByToken.get(t);
    if (!st || !st.trail || !st.ladder.length) return;
    if (trailInProgress.has(t) || exitInProgressByToken.has(t)) return;

    // how much this option moves in a normal minute, right now
    const clear = trailClearPct(t);
    st.clearPct = clear.pct;
    st.clearMedian = clear.median;

    // the HIGHEST level price has cleared, not merely the first one
    let lv = null;
    for (const L of st.ladder) {
        if (st.stop != null && L <= st.stop) continue;
        if (ltp >= L * (1 + clear.pct / 100)) lv = L;
    }
    if (lv == null) return;

    trailInProgress.add(t);
    const prev = st.stop;
    try {
        st.stop = lv;
        breachLevelByToken.set(t, lv);
        saveBreachOverride(t, lv);   // else applyBreachOverrides() puts the entry level back
        writeGuardState();

        const trigger = roundDownToTick(lv);
        const limit = roundDownToTick(trigger * 0.99);
        const sls = (guardRestingByToken.get(t) || []).filter(o => o.order_type == 'SL');
        let moved = 0;
        for (const o of sls) {
            if (o.trigger_price >= trigger) continue;          // never move a stop down
            await kite.modifyOrder('regular', o.order_id, {
                order_type: 'SL', price: limit, trigger_price: trigger
            });
            o.trigger_price = trigger; o.price = limit;         // cache honest until the next refresh
            moved++;
        }
        st.steps.push({ at: new Date().toISOString(), level: lv, ltp, moved, clearPct: clear.pct });
        const lockedPct = +(((lv - st.entry) / st.entry) * 100).toFixed(1);
        console.log(`🪜 TRAIL ${st.tradingsymbol}: LTP ${ltp} cleared ${lv} by ${clear.pct}%`
            + `${clear.median != null ? ` (1m median range ${clear.median}%, ${clear.n} bars)` : ' (flat floor, too few bars)'}`
            + ` → stop ${prev == null ? '—' : prev} to ${lv}`
            + ` (${lockedPct >= 0 ? '+' : ''}${lockedPct}% vs entry ${st.entry})`
            + (moved ? `, ${moved} SL order${moved > 1 ? 's' : ''} modified`
                     : `, app-side line only — no SL order resting`));
        broadcast({ type: 'trail', token: t, tradingsymbol: st.tradingsymbol, level: lv, ltp, prev, moved, entry: st.entry, lockedPct });
        broadcastTrail(t);
    } catch (err) {
        // the app-side line is already at the new level, which is the tighter
        // of the two -- say the exchange order did not follow
        console.log(err, `❌ TRAIL ${st.tradingsymbol}: could not move the resting SL to ${lv} (the app-side guard line did move)`);
    } finally {
        trailInProgress.delete(t);
    }
}

/*
Fallback partial: only when the exchange refused the LIMIT at the level.
The resting SL covers the whole position, so its quantity comes DOWN first
and the sale goes out second -- never the other way round, or the remainder
would briefly be short more than it holds.
*/
async function maybePartial(token, ltp) {
    const t = Number(token);
    const st = trailByToken.get(t);
    if (!st || !st.partial || !st.partial.appSide || st.partial.done) return;
    if (ltp < st.partial.price) return;
    const position = guardPositionByToken.get(t);
    if (!position) return;
    const held = Math.abs(position.quantity);
    const pq = st.partial.qty;
    if (!(pq > 0) || pq >= held) return;
    if (trailInProgress.has(t) || exitInProgressByToken.has(t)) return;

    trailInProgress.add(t);
    st.partial.done = true;   // one attempt, whatever happens: no tick-by-tick retry loop
    const sls = (guardRestingByToken.get(t) || []).filter(o => o.order_type == 'SL');
    if (sls.length != 1) {
        console.log(`⏭ ${st.tradingsymbol}: ${sls.length} resting SL orders — not touching quantities, no app-side partial`);
        trailInProgress.delete(t);
        return;
    }
    try {
        for (const o of sls) {
            await kite.modifyOrder('regular', o.order_id, { quantity: held - pq });
            o.quantity = held - pq;
        }
        const ids = await placeOrderInFreezeChunks(kite, {
            exchange: position.exchange || 'NFO',
            tradingsymbol: st.tradingsymbol,
            transaction_type: 'SELL',
            quantity: pq,
            order_type: 'LIMIT',
            price: st.partial.price,
            product: 'NRML',
            validity: 'DAY',
            tag: TARGET_ORDER_TAG
        }, lotSizeByToken.get(t));
        console.log(`✂️ APP-SIDE PARTIAL ${st.tradingsymbol}: LTP ${ltp} reached ${st.partial.price} — sold ${pq} of ${held} → ${ids.join(',')}`);
        broadcast({ type: 'partial_exit', token: t, tradingsymbol: st.tradingsymbol, qty: pq, price: st.partial.price, appSide: true });
    } catch (err) {
        console.log(err, `❌ app-side partial failed for ${st.tradingsymbol} — putting the SL quantity back to ${held}`);
        for (const o of sls) {
            try { await kite.modifyOrder('regular', o.order_id, { quantity: held }); o.quantity = held; }
            catch (e2) { console.log(e2, `❌ could not restore the SL quantity for ${st.tradingsymbol} — check it by hand`); }
        }
    } finally {
        trailInProgress.delete(t);
    }
}

/* ---------------------------------------------------------------------
HALFWAY STOP AFTER A PARTIAL

Once the partial has paid, the runner is riding on money already made, and
leaving its stop at the entry-time breach level means a green trade can
still come back and finish red. 09/11/2026: 455 of 975 out at 4.00, the
other 520 still sitting behind a stop at 3.05 -- 14% under a 3.55 entry --
and it gave the whole thing back.

Break-even is the obvious new stop, but it banks nothing. Halfway between
break-even and the price the partial actually filled at banks half of what
the partial proved, and it scales by itself: a far partial leaves the
runner room, a near one keeps the stop tight.

The ratchet in maybeTrail does NOT cover this. It fires only when price
CLEARS a ladder rung by trailClearPct -- the option's own median 1-minute
range -- and on a sub-5-rupee option one tick is already 1.4%, so that
median came out at 11.22% while the rungs were 6% apart. The clear needed
4.45; the high was exactly 4.00. The trail was never entitled to fire.
This runs on the partial FILL instead, which needs no clearance at all.

Same two guards as the ratchet: the stop only moves UP, and it is never
parked at or above the level that just paid.
--------------------------------------------------------------------- */
const PARTIAL_LIFT_FRAC = 0.5;        // halfway between break-even and the fill

async function liftStopAfterPartial(token, fillPrice, leftQty) {
    const t = Number(token);
    const entry = actualBuyPriceByToken.get(t);
    const fill = Number(fillPrice);
    if (!(entry > 0) || !(fill > 0) || !(leftQty > 0)) return;
    if (exitInProgressByToken.has(t)) return;
    if (trailInProgress.has(t)) return;     // the ratchet has the stop right now

    const trip = roundTrip({ buy: entry, quantity: leftQty, exchange: exchangeOf(t) });
    const be = trip && trip.breakEven > 0 ? trip.breakEven : entry;

    // the partial did not even clear the charges: nothing proved, leave the stop
    if (!(fill > be)) return;

    const want = roundDownToTick(be + (fill - be) * PARTIAL_LIFT_FRAC);
    const now = breachLevelByToken.get(t);
    if (now != null && want <= now) return;     // only ever up
    if (!(want < fill)) return;                 // never at or above the level just paid

    trailInProgress.add(t);
    try {
        breachLevelByToken.set(t, want);
        saveBreachOverride(t, want);            // else applyBreachOverrides() puts the entry level back
        writeGuardState();

        const trigger = roundDownToTick(want);
        const limit = roundDownToTick(trigger * 0.99);
        const sls = (guardRestingByToken.get(t) || []).filter(o => o.order_type == 'SL');
        let moved = 0;
        for (const o of sls) {
            if (o.trigger_price >= trigger) continue;   // never move a stop down
            try {
                await kite.modifyOrder('regular', o.order_id, {
                    order_type: 'SL', price: limit, trigger_price: trigger
                });
                o.trigger_price = trigger; o.price = limit;
                moved++;
            } catch (err) {
                console.log(err, `\u274c could not lift the resting stop for token ${t} after the partial`);
            }
        }

        const st = trailByToken.get(t);
        if (st) {
            st.stop = want;
            st.steps.push({ at: new Date().toISOString(), level: want, ltp: fill, moved, partialLift: true });
        }
        console.log(`\ud83e\ude9c PARTIAL LIFT ${st ? st.tradingsymbol : t}: partial filled ${fill}, `
            + `break-even ${be} \u2192 stop ${now == null ? '\u2014' : now} to ${want} (halfway), `
            + `${moved} resting SL moved`);
        broadcastTrail(t);
    } finally {
        trailInProgress.delete(t);
    }
}

/*
Breach level: min low of the last COMPLETED candles of the configured basis
(slBasis -- 3 one-minute bars, one 3-minute bar, or one hourly bar). The live
forming candle is always excluded -- including it would be self-referential
(a retest of a low the live candle itself just made would read as a breach).

TODAY only. A level off yesterday's bar is meaningless for an option whose
premium gapped overnight, so when the wider basis has no completed bar yet
the 1-minute level is used instead and the log says so.
*/
async function levelFromCandles(instrument_token, b) {

    const FMT = 'YYYY-MM-DD HH:mm:ss';
    const now = dayjs();
    const span = Math.max(30, b.min * (b.count + 2));
    let from = now.subtract(span, 'minute');
    if (from.isBefore(now.startOf('day'))) from = now.startOf('day');

    const candles = await kiteRetry(() => kite.getHistoricalData(
        Number(instrument_token), b.tf, from.format(FMT), now.format(FMT)));
    if (!candles || candles.length == 0) return null;

    // a bar counts only once its whole span is in the past
    const completed = candles.filter(c => !dayjs(c.date).add(b.min, 'minute').isAfter(now));

    // first minutes of the session: nothing completed yet -- no level rather
    // than Math.min() of an empty list (+Infinity would never breach)
    const reference = completed.slice(-b.count);
    if (reference.length == 0) return null;

    return Math.min(...reference.map(c => c.low));
}

async function computeBreachLevel(instrument_token) {

    const b = slBasisOf(readGuardSettings());
    const level = await levelFromCandles(instrument_token, b);
    if (level != null || b.min == 1) return level;

    const fb = await levelFromCandles(instrument_token, SL_BASIS['1m3']);
    if (fb != null) console.log(`📏 no completed ${b.label} today yet — falling back to the ${SL_BASIS['1m3'].label} ${fb}`);
    return fb;
}

async function freezeBreachLevel(token, tradingsymbol) {
    /*
    A LEG DOES NOT MOVE THE STOP (02/12/2026).

    Every BUY fill used to re-freeze the level, so the second leg of an
    entry replaced the stop of the first with its own 3-candle low. On the
    mock book that low sat ABOVE the price (486.75 against an LTP of 481)
    and the guard sold all 280 within the same second -- a stop above the
    price is not a stop, it is an instant exit.

    The level is frozen ONCE per position, at the first entry, and from
    there only the trail or your own drag moves it. If a level is already
    frozen for this token, this call does nothing.
    */
    const tk = Number(token);
    if (breachLevelByToken.has(tk)) {
        console.log(`\ud83d\udccf ${tradingsymbol}: the stop is already frozen at ${breachLevelByToken.get(tk)} \u2014 a new leg does not move it`);
        return;
    }
    try {
        const level = await computeBreachLevel(token);
        if (level != null) {
            breachLevelByToken.set(Number(token), level);
            breachSymbolByToken.set(Number(token), tradingsymbol);
            writeGuardState();
            console.log(`📏 Breach level frozen for ${tradingsymbol}: ${level}`);
        }
    } catch (err) {
        console.log(err, `⚠️ Failed computing breach level for ${tradingsymbol}`);
    }
}

/*
REST refresh: positions, resting SELL orders and the breach level per token.
Also the safety net that places a missing first order (e.g. a buy that
filled while this process was down).
*/
/*
Is this error Kite saying the session is dead, rather than anything else?
A dead session is the one failure where retrying the call is pointless and
getting a new token is the fix.
*/
function isDeadSession(err) {
    if (!err) return false;
    if (err.error_type == 'TokenException') return true;
    const msg = String(err.message || err);
    return /TokenException|Incorrect .?api_key.? or .?access_token.?|Invalid .?access_token.?/i.test(msg);
}

/*
The session died under a running process. Get a new token and re-point the
live connection at it.

This is the state the 15-second guardRefresh used to sit in forever: the
token row was for yesterday, every call threw, and the process kept
logging the same error while holding an unprotected position.

The REST side recovers fully -- getPositions, getOrders, placeOrder and
modifyOrder all go through `kite`, so the guard can protect a position
again as soon as the token is swapped. The ticker keeps the token it was
made with, so tickerSwap.js replaces it with a new one (24/12/2026). If the
new feed does not connect, alert the phone: a guard with no tick stream
cannot see a breach.
*/
let reloginAt = 0;
async function reloginLive(err) {

    // one re-login per cooldown; ensureTodaysAccessToken has its own guard too
    if (Date.now() - reloginAt < 60000) return false;
    reloginAt = Date.now();

    console.log(`🔑 Kite session is dead mid-session (${err && err.message || err}) -- getting a new one`);

    const fresh = await ensureTodaysAccessToken({ force: true });
    if (!fresh || fresh == -1) {
        await alertPhone('🛑 Kite session dead', 'The session expired and the login could not get a new one. No guard.',
            { key: `relogin-failed:${new Date().toISOString().slice(0, 10)}` });
        return false;
    }

    if (fresh === liveToken) {
        console.log('🔑 the saved token is still the same one, nothing to move to');
        return false;
    }

    if (liveKite) liveKite.setAccessToken(fresh);
    liveToken = fresh;
    console.log('✅ orders and positions are back on a fresh token');

    // "connect" subscribes every token again, same as on a normal start
    ticker = await feed.swap(fresh);
    if (await waitConnected(ticker)) {
        console.log('✅ price feed is back on the fresh token');
        await alertPhone('✅ Kite re-login done', 'Orders and price feed both work again.',
            { key: `relogin:${Date.now()}` });
    } else {
        console.log('🛑 price feed did NOT connect on the fresh token -- the breach exit is blind. Run pm2 restart chartApp.');
        await alertPhone('🛑 Price feed not connected', 'Orders work, but there is no price feed. Restart chartApp.',
            { key: `relogin-feed:${Date.now()}` });
    }

    return true;
}

/*
HARD ENFORCEMENT STATE. guardRefresh compares each pass's net quantities
against the last pass. Quantity that GREW while the day-loss wall or an
entry lock was up means someone bought from outside this app (the app's own
buttons and the autopilot both refuse in that state), and that position is
sold at once. The first pass after boot only records what is open -- a
position that predates this process is not punished for it.
*/
const enforceQtyByToken = new Map();   // token -> net qty on the last pass
const enforceFiredByToken = new Map(); // token -> when it was force-exited
let enforceSeeded = false;             // boot pass done, comparisons are live

async function hardEnforceCheck(netLong) {
    if (!enforceSeeded) {
        for (const p of netLong) enforceQtyByToken.set(Number(p.instrument_token), p.quantity);
        enforceSeeded = true;
        return;
    }

    const s = readNoTrade();
    const st = todayStats();
    const dayLossHit = st.pnl <= -Math.abs(s.maxDayLoss);
    const locked = Date.now() < lockUntil;
    // the 10-trade hard lock counts here too: a buy from the Kite app past
    // the day's cap is the one entry this process cannot refuse, so it is
    // sold instead (only while hardEnforce is on)
    const capHit = s.capHard !== false && s.maxTradesPerDay > 0
        && (st.tradesAllDay != null ? st.tradesAllDay : st.trades) >= s.maxTradesPerDay;

    const seen = new Set();
    for (const p of netLong) {
        const token = Number(p.instrument_token);
        seen.add(token);
        const prev = enforceQtyByToken.get(token) || 0;
        const grew = p.quantity > prev;
        enforceQtyByToken.set(token, p.quantity);

        if (!grew || s.hardEnforce === false) continue;
        if (!dayLossHit && !locked && !capHit) continue;

        // one dump per position; the exit takes a few passes to fill
        const last = enforceFiredByToken.get(token) || 0;
        if (Date.now() - last < 60 * 1000) continue;
        enforceFiredByToken.set(token, Date.now());

        const why = dayLossHit
            ? `day loss is past ₹${Math.abs(s.maxDayLoss)} (net ${st.pnl.toFixed(0)})`
            : capHit
            ? `the ${s.maxTradesPerDay}-trade hard lock is on (${st.tradesAllDay} closed today)`
            : `an entry lock is running (${lockWhy || 'lockout'})`;
        console.log(`⛔ HARD ENFORCE: new ${p.tradingsymbol} quantity while ${why} -- squaring off`);

        try { await exitAllLongs(p.tradingsymbol, 'hard_enforce'); }
        catch (e) { console.log(e, `❌ hard enforce exit failed for ${p.tradingsymbol}`); }

        await alertPhone('⛔ Squared off by the guard',
            `${p.tradingsymbol} was bought from outside while ${why}. The guard sold it.`,
            { key: `enforce:${token}:${Date.now()}` });
    }

    for (const t of [...enforceQtyByToken.keys()])
        if (!seen.has(t)) enforceQtyByToken.delete(t);
}

async function guardRefresh() {

    try {

        const positions = await kiteRetry(() => kite.getPositions());
        const netLong = (positions.net || []).filter(
            p => p.quantity > 0 && OPTION_EXCHANGES.includes(p.exchange)
        );

        guardPositionByToken.clear();

        if (netLong.length == 0) {
            buyFilledByToken.clear();   // nothing is held, so nothing may be sold
            sellSentByToken.clear();
            enforceQtyByToken.clear();
            enforceSeeded = true; // flat at this pass: anything later is new by definition
            guardRestingByToken.clear();
            stopRestedByToken.clear();
            trailByToken.clear();
            for (const t of [...unprotectedByToken.keys()]) markProtected(t);
            if (breachLevelByToken.size > 0) {
                breachLevelByToken.clear();
                breachSymbolByToken.clear();
                writeGuardState();
            }
            clearBreachOverride(null); // a leftover drag must never leak into the next trade
            return;
        }

        const orders = await kiteRetry(() => kite.getOrders());

        for (const position of netLong) {

            const token = Number(position.instrument_token);
            guardPositionByToken.set(token, position);
            guardSubscribeToken(token);

            const resting = orders.filter(
                o => o.tradingsymbol == position.tradingsymbol &&
                    o.transaction_type == "SELL" &&
                    RESTING_ORDER_STATUSES.includes(o.status)
            );
            guardRestingByToken.set(token, resting);
            if (resting.length) markProtected(token);

            // one stop, one ORDER: several legs must not leave several SLs
            await mergeStops(token, position, resting, 'guard pass');
            // one stop, one price: every SL chunk and the watched level agree
            await collapseStops(token, position, guardRestingByToken.get(token) || resting);

            // The level is FROZEN at entry -- computed once (at the BUY fill,
            // or here once after a restart) and never recomputed while the
            // position is open.
            if (!breachLevelByToken.has(token)) {
                await freezeBreachLevel(token, position.tradingsymbol);
            } else {
                breachSymbolByToken.set(token, position.tradingsymbol);
            }

            // safety net: position without any resting SELL -> place the first order
            if (resting.length == 0 && !exitInProgressByToken.has(token)) {

                let buyPrice = actualBuyPriceByToken.get(token);
                if (buyPrice == null) {
                    const lastBuy = orders.filter(
                        o => o.tradingsymbol == position.tradingsymbol &&
                            o.transaction_type == "BUY" &&
                            o.status == "COMPLETE" &&
                            o.average_price > 0
                    ).pop();
                    buyPrice = lastBuy ? lastBuy.average_price : position.average_price;
                    actualBuyPriceByToken.set(token, buyPrice);
                }
                if (!tradeCtxByToken.has(token) && buyPrice > 0) {
                    // restarted mid-trade: MFE/MAE only from here on, flagged as partial
                    startTradeCtx(token, {
                        tradingsymbol: position.tradingsymbol, entry: buyPrice,
                        qty: Math.abs(position.quantity)
                    });
                    tradeCtxByToken.get(token).partial = true;
                }

                console.log(`⚠️ No resting SELL for ${position.tradingsymbol}, placing the first order`);

                try {
                    await placeFirstOrder({
                        instrument_token: token,
                        tradingsymbol: position.tradingsymbol,
                        exchange: position.exchange,
                        quantity: Math.abs(position.quantity),
                        buyPrice
                    });
                } catch (err) {
                    console.log(err, `❌ Failed placing the first order for ${position.tradingsymbol}`);
                }
            }
        }

        // a flag for a position that is no longer open is noise
        for (const t of [...unprotectedByToken.keys()])
            if (!guardPositionByToken.has(t)) markProtected(t);

        // squaring off someone else's buy is the guard acting on its own
        if (guardIsOn()) await hardEnforceCheck(netLong);
        else enforceSeeded = false;   // off: forget the sizes, re-seed when it comes back

        applyBreachOverrides();

    } catch (err) {
        console.log(err, "❌ guardRefresh error");
        // a dead session repeats here every 15 seconds until the token is replaced
        if (isDeadSession(err)) await reloginLive(err);
    }
}

/*
Per-tick check: LTP at/below the frozen breach level -> modify the resting
order(s) into a marketable LIMIT, instant exit. Called for every tick from
the one ticker this process runs.
*/
async function guardOnTick(token, ltp) {

    if (!ltp) return;

    touchTradeCtx(token, ltp);   // MFE/MAE for the post-trade review

    const position = guardPositionByToken.get(token);
    if (!position) return;

    // a 1-minute candle closing under the buy price or under the stop arms
    // the compulsory break and the warning box. Above the guard-off return
    // on purpose: it is a reading, not an exit (11/12/2026)
    try { checkCloseBelow(token, position); } catch (e) { /* never break the tick */ }

    /*
    GUARD OFF: nothing below this line runs -- no breach exit, no trail, no
    partial, no lock question, no time stop, no book target. The resting
    exchange SL placed on the fill is still there and still the real stop;
    the MFE/MAE above still records the trade. (04/12/2026)
    */
    if (!guardIsOn()) return;

    // money off at the level, then the level becomes the stop -- both before
    // the breach check, so a stop raised on this tick applies on this tick
    await maybePartial(token, ltp);
    await maybeTrail(token, ltp);
    await maybeGreenTrail(token, ltp);
    await maybeCandleTrail(token, ltp);
    await maybeProfitLock(token, ltp);

    // AFTER maybeTrail on purpose: if the ladder has already carried the stop
    // past the rung, there is nothing left to ask and the rung retires silently
    maybeAskLock(token, ltp);

    // the 1-minute / 2-minute not-green square-off
    await maybeTimeStop(token, ltp);

    // book the lot the moment the +% or +₹ book target is touched
    await maybeBookTarget(token, ltp);

    const level = breachLevelByToken.get(token);
    if (level == null || ltp > level) return;

    if (exitInProgressByToken.has(token)) return;
    exitInProgressByToken.add(token);

    /*
    No resting SELL is a reason to sell NOW, not a reason to do nothing.
    28/10/2026, SENSEX26OCT71400PE: the +50% target was above the upper
    circuit band, so every placement was rejected and this list stayed
    empty -- the old code returned here on every single tick and the
    position ran to -33% (-INR 7,947) with nothing watching it.
    */
    const restingOrders = guardRestingByToken.get(token) || [];

    // the SELL fill will look like any other LIMIT fill, so say now what caused it
    noteExitReason(token, 'guard_breach', `LTP ${ltp} broke the ${breachLabel()} ${level}`);

    const exitPrice = roundDownToTick(ltp * 0.9);

    try {

        if (restingOrders.length) {
            for (const order of restingOrders) {
                await kite.modifyOrder("regular", order.order_id, {
                    order_type: "LIMIT",
                    price: exitPrice,
                    trigger_price: 0, // the resting order may be an SL now
                });
                console.log(`🚨 Exit: modified order ${order.order_id} for ${position.tradingsymbol} into marketable LIMIT at ${exitPrice} (LTP ${ltp} broke the ${breachLabel()} ${level})`);
            }
        } else {
            // nothing resting to modify -> place the exit outright
            const ids = await placeOrderInFreezeChunks(kite, {
                exchange: position.exchange || 'NFO',
                tradingsymbol: position.tradingsymbol,
                transaction_type: "SELL",
                quantity: Math.abs(position.quantity),
                order_type: "LIMIT",
                price: exitPrice,
                product: "NRML",
                validity: "DAY",
                tag: TARGET_ORDER_TAG
            }, lotSizeByToken.get(Number(token)));
            console.log(`🚨 Exit: ${position.tradingsymbol} had NO resting SELL — placed a fresh marketable LIMIT ${Math.abs(position.quantity)} @ ${exitPrice} (LTP ${ltp} broke the ${breachLabel()} ${level}) → ${ids.join(',')}`);
        }

        broadcast({ type: "guard_exit", tradingsymbol: position.tradingsymbol, ltp, level, price: exitPrice });

        // don't re-fire off stale caches; the next refresh rebuilds reality
        guardRestingByToken.delete(token);
        guardPositionByToken.delete(token);

    } catch (err) {
        console.log(err, `❌ Exit modify failed for ${position.tradingsymbol}`);
    } finally {
        exitInProgressByToken.delete(token);
    }
}

/*
Order stream: a BUY fill arms the guard (freeze level + place the one
resting SELL); a SELL that flattens the position logs the trade and cleans
up. Same handler the page's order_update broadcast comes from.
*/
async function guardOnOrderUpdate(u) {

    const { instrument_token, status, transaction_type, tradingsymbol, quantity, exchange } = u;

    if (status != "COMPLETE" || !OPTION_EXCHANGES.includes(exchange)) return;

    const token = Number(instrument_token);

    if (transaction_type == "BUY") {

        actualBuyPriceByToken.set(token, u.average_price);
        noteBuyFilled(token, quantity);   // the SELL gate must know this is held
        guardSubscribeToken(token);
        startTradeCtx(token, { tradingsymbol, entry: u.average_price, qty: quantity });

        // freeze the breach level as of entry: min low of the candles
        // completed just before this fill. Not recomputed afterwards.
        await freezeBreachLevel(token, tradingsymbol);

        try {
            await placeFirstOrder({
                instrument_token: token,
                tradingsymbol,
                exchange,
                quantity,
                buyPrice: u.average_price
            });
        } catch (err) {
            console.log(err, `❌ Failed placing the first order for ${tradingsymbol}`);
        }
        return;
    }

    if (transaction_type == "SELL") {

        /*
        A SELL filled, so the BUY-fill memory the SELL gate uses as a floor is
        stale from here on. Without this a scalp bought and exited inside 25
        seconds would still look "held" to the gate.
        */
        buyFilledByToken.delete(token);

        // position may be flat now -- cancel any leftover resting SELLs (but
        // leave them if quantity remains: freeze chunks still protecting the
        // remainder)
        try {

            /*
            Kite's position row can be a second behind the fill. Read as it
            is, a closed trade looked like a partial: no log, no break. So
            wait (2 s at most) until the positions and the order book agree.
            */
            let positions, book;
            for (let i = 0; i < 5; i++) {
                [positions, book] = await Promise.all([
                    kiteRetry(() => kite.getPositions()), kiteRetry(() => kite.getOrders())]);
                if (tradeLegs.agrees(positions.net, book, u, tradingsymbol)) break;
                if (i == 4) console.log(`⚠️ ${tradingsymbol}: positions and orders still differ after this SELL, using the positions`);
                else await new Promise(ok => setTimeout(ok, 500));
            }
            // from here to the clean-up nothing waits, so two fills of one
            // exit cannot both book it
            const booked = bookedSells(token, tradingsymbol);
            if (booked.ids.has(String(u.order_id))) {
                console.log(`🧾 ${tradingsymbol}: SELL ${u.order_id} is already in the trade log`);
                return;
            }
            const open = (positions.net || []).find(
                p => p.tradingsymbol == tradingsymbol && p.quantity > 0
            );
            /*
            Still open after a SELL = the partial at the resistance paid and
            the runner is live. Not a closed trade: no log, no lockout, and
            the leftover SL below stays exactly where it is -- it covers the
            remainder, because the split sized it that way at entry.
            */
            if (open) {
                const st = trailByToken.get(token);
                if (st && st.partial) st.partial.done = true;
                const gain = actualBuyPriceByToken.get(token)
                    ? +((u.average_price - actualBuyPriceByToken.get(token)) * quantity).toFixed(0) : null;
                console.log(`✂️ PARTIAL ${tradingsymbol}: sold ${quantity} @ ${u.average_price}`
                    + (gain != null ? ` (+₹${gain})` : '') + `, ${open.quantity} still running`);

                // the closing record subtracts this qty -- see partialFillsByToken
                const fills = partialFillsByToken.get(token) || [];
                fills.push({ id: String(u.order_id), at: new Date().toISOString(), qty: quantity,
                    price: +Number(u.average_price).toFixed(2), gain });
                partialFillsByToken.set(token, fills);

                // the runner is riding on money already made: lift its stop
                await liftStopAfterPartial(token, u.average_price, open.quantity);

                broadcast({ type: 'partial_exit', token, tradingsymbol, qty: quantity,
                    price: u.average_price, left: open.quantity, gain });
                return;
            }

            // record the closed trade BEFORE forgetting its entry price, its
            // tick history and the level it was being judged against
            const ctx = tradeCtxByToken.get(token);
            const level = breachLevelByToken.get(token);
            const reason = classifyExit(u, ctx);
            const legs = booked.legacy ? null
                : tradeLegs.closingLegs(tradeLegs.sellFills(book, u, tradingsymbol), booked.ids);
            const rec = logClosedTrade({
                tradingsymbol, legs,
                position: (positions.net || []).find(x => x.tradingsymbol == tradingsymbol),
                sellPrice: (legs && legs.price) || u.average_price,
                fallbackQty: quantity,
                token, reason, level, ctx
            });

            /*
            EVERY exit locks new entries, not only the stop-style ones.

            It used to be sl_hit and guard_breach only, which left the
            commonest impulse trade completely open: hit EXIT by hand or
            S100 on a wobble, watch the next candle, click straight back
            in. Same minute, same symbol, no stop involved, no lock.

            So the lock is now armed by the exit itself. What the exit was
            only decides the words. The way out early is the trade being
            ultra positive -- see ultraPositive().
            */
            /*
            THE BREAK AND THE CHECK (11/12/2026). The break is armed before
            anything else that can fail, so no error path can skip it, and
            the structure read is taken here while the strike is still
            subscribed and its candles are still in memory.
            */
            startBreak(`${EXIT_LABELS[reason] || 'exit'} on ${tradingsymbol}`);
            let after = null;
            try { after = postExitRead(token, tradingsymbol, u.average_price); }
            catch (e) { console.log('⏸️ post-exit check failed —', e.message || e); }

            const lockAll = readNoTrade().lockAllExits;
            if (lockAll || STOP_REASONS.includes(reason)) {
                lockTrading(LOCKOUT_MIN, `${EXIT_LABELS[reason] || 'exit'} on ${tradingsymbol}`);
                // then Claude re-reads it: a breach that filled green is not a
                // stop-out. Never awaited -- the fill handler must not wait on
                // a network call, and a failed call leaves the lock in place.
                reviewLockout(rec, LOCKOUT_MIN)
                    .catch(e => console.log('🔒 lockout review failed —', e.message || e));
            }
            if (rec) {
                rec.after = after;              // the window reads this, the log file does not carry it
                lastClosedTrade = rec;
                broadcast({ type: 'trade_closed', trade: rec, lock: lockInfo(), after });
                /*
                The same warning, held on the server (11/12/2026: "the same
                warning shall come in open in new tab also"). The review
                window only reaches the tabs that were open; this reaches
                the next one too.
                */
                raiseAlert({
                    kind: 'closed', token,
                    head: '⚠ TRADE CLOSED — COMPULSORY BREAK',
                    symbol: tradingsymbol,
                    why: `${EXIT_LABELS[reason] || 'closed'} · P&L ${(rec.pnl || 0) >= 0 ? '+' : '-'}₹${Math.abs(rec.pnl || 0).toFixed(0)} · ${fmtRs(rec.buy)} → ${fmtRs(rec.sell)}`,
                    points: (after && after.points) || [],
                    after
                });
            }

            tradeCtxByToken.delete(token);
            actualBuyPriceByToken.delete(token);
            // a question about a position that no longer exists must not survive,
            // and the next trade on this strike starts its ladder from scratch
            lockAskByToken.delete(token);
            lockRungByToken.delete(token);
            profitLockDone.delete(Number(token));
            profitWarnState.delete(Number(token));
            if (profitWarnByToken.delete(Number(token))) broadcast({ type: 'profit_warn_clear', token: Number(token) });
            breachLevelByToken.delete(token); // the next trade freezes its own level
            breachSymbolByToken.delete(token);
            trailByToken.delete(token);       // the next trade reads its own levels
            guardPositionByToken.delete(token);
            guardRestingByToken.delete(token);
            stopRestedByToken.delete(token);
            guardTokens.delete(token);
            writeGuardState();
            clearBreachOverride(token);
            partialFillsByToken.delete(token);   // must not outlive its trade

            const orders = await kiteRetry(() => kite.getOrders());
            const leftovers = orders.filter(
                o => o.tradingsymbol == tradingsymbol &&
                    o.transaction_type == "SELL" &&
                    RESTING_ORDER_STATUSES.includes(o.status)
            );
            for (const order of leftovers) {
                try {
                    await kite.cancelOrder("regular", order.order_id);
                    console.log(`🧹 Cancelled leftover order ${order.order_id} for ${tradingsymbol} (position closed)`);
                } catch (err) {
                    console.log(err, `⚠️ Failed cancelling leftover ${order.order_id}`);
                }
            }

        } catch (err) {
            console.log(err, `❌ Post-close cleanup failed for ${tradingsymbol}`);
        }
    }
}

/*
The one entry point for a fill, wherever it came from: Kite's order_update
stream for a real order, mockBroker's own callback for a paper one. The
guard, the phone and the page are fed identically either way -- a paper
fill must travel exactly the path a real fill travels, or mock mode is
testing something other than what trades.
*/
function onOrderUpdate(u) {
    phoneAlertForOrder(u);
    const payload = JSON.stringify({ type: "order_update", status: u.status, tradingsymbol: u.tradingsymbol });
    for (const c of wsClients) if (c.readyState == 1) c.send(payload);
    guardOnOrderUpdate(u);   // a BUY fill arms the guard; a flattening SELL closes the trade
}

/*
Two guards on one account both place a target on the same buy -> duplicate
SELL -> margin rejection. The guard now lives here, so a leftover
simpleGuard/stopLossGuard/targetGuard pm2 process is a real hazard: say so
loudly at startup and keep saying it in /api/guard.
*/
const RIVAL_GUARDS = ['simpleGuard', 'stopLossGuard', 'targetGuard'];
let rivalGuardsOnline = [];
function checkRivalGuards() {
    // a mock run holds no real position, so it cannot collide with anything
    // -- and it is itself the second process, so warning about one is wrong
    if (MOCK) return;
    require('child_process').exec('pm2 jlist', { timeout: 10000 }, (err, stdout) => {
        if (err) return;
        try {
            const list = JSON.parse(stdout.slice(stdout.indexOf('[')));
            rivalGuardsOnline = list
                .filter(p => RIVAL_GUARDS.includes(p.name) && p.pm2_env.status == 'online')
                .map(p => p.name);
            if (rivalGuardsOnline.length) {
                console.log(`🛑 DUPLICATE GUARD: ${rivalGuardsOnline.join(', ')} still running under pm2. ` +
                    `The guard is built into chartApp now -- run \`pm2 delete ${rivalGuardsOnline.join(' ')}\` ` +
                    `or both will place a SELL on the same fill (margin rejection).`);
            }
        } catch (e) { /* pm2 not available: nothing to warn about */ }
    });
}


async function main() {

    await connectToDatabase();

    /*
    Get the session here instead of only reading it. The login used to be
    cron's job, and with cron disabled chartApp would start with
    accessToken -1, fail every Kite call and still look alive -- incident 3
    in incidents-2026-11-05.md. Now a start with no token for today does
    the login itself and comes up with a working session.

    A start with no session is not worth continuing: the charts, the guard
    and the entry all need Kite. Exit instead, and let pm2 bring the
    process back once the reason is gone (restart delay covers the rest).
    */
    // the paper copy never logs in by itself: two logins at the same moment can
    // fail one of them and write the login lock. It uses the token the live one saves.
    if (MOCK) process.env.AUTOLOGIN = 'off';

    const accessToken = await ensureTodaysAccessToken();
    // the token is a live key to the account and pm2 keeps these logs on
    // disk for days, so say only that there is one
    console.log(`🔑 access token present (…${String(accessToken).slice(-4)})`);

    if (!accessToken || accessToken == -1) {
        console.log('🛑 No Kite session and the login did not get one. Not starting blind -- exiting.');
        console.log('   run `node login.js` by hand to see the login fail with its own output.');
        process.exit(1);
    }

    kite = await getKiteConnectInstance(accessToken);
    ticker = await feed.start(accessToken);
    liveKite = kite;
    liveToken = accessToken;

    /*
    Paper mode: wrap the live connection. Reads still go to Kite (so the
    prices, candles, circuit bands and levels are the real ones); every
    write is simulated. Everything downstream -- the guard, the gate, the
    review -- is handed this object and cannot tell the difference, which
    is the only way a paper run proves anything about the live one.
    */
    if (MOCK) {
        mock = createMockBroker(kite, {
            cash: MOCK_CASH,
            stateFile: path.join(__dirname, 'mockState.json'),
            ltpOf: tok => lastLtpByToken.get(Number(tok)),
            tokenOf: (exch, sym) => tokenBySymbol.get(sym),
            lotOf: tok => lotSizeByToken.get(Number(tok)),
            onUpdate: u => onOrderUpdate(u),
        });
        kite = mock;
        console.log(`🧪 MOCK MODE: no order will reach the exchange. Opening paper cash ₹${MOCK_CASH}.`);
        console.log(`   paperwork: mock-tradeLog.json, mock-guardState.json, mock-tradeLock.json, mock-setupLog.json, mockState.json`);
    }

    const all = await kite.getInstruments();
    for (const i of all) {
        lotSizeByToken.set(Number(i.instrument_token), i.lot_size);
        if ((i.exchange == "NFO" || i.exchange == "BFO") && (i.instrument_type == "CE" || i.instrument_type == "PE")) {
            optionInstruments.push(i);
            instByToken.set(Number(i.instrument_token), i);
            tokenBySymbol.set(i.tradingsymbol, Number(i.instrument_token));
        }
    }
    console.log(`Loaded ${optionInstruments.length} option instruments`);
    resolveSpotTokens(all);

    loadTriggers();

    // a paper fill buzzing the phone is noise; alertPhone is a no-op unless
    // initAlerts() ran, so not calling it is the whole switch
    if (ALERTS_ON) initAlerts();
    else console.log('📱 phone alerts off in mock mode (CHART_MOCK_ALERTS=1 to keep them)');
    setInterval(checkNakedPositions, 30000);
    fixDayCapital();
    setInterval(fixDayCapital, 5 * 60 * 1000);
    setInterval(refreshAtmWatch, 60000);
    setInterval(() => { for (const t of new Set([...chartedTokens, ...atmWatchTokens, ...autoWatchTokens()].map(Number))) vwapOf(t); }, 30000);   // OI detector: NIFTY ATM +- N, no chart needed

    seedOrderDelta();
    ticker.connect();
    feed.on("connect", () => {
        console.log("🟢 Ticker connected (chartApp)");
        subscribeCharted();
        subscribeTriggerTokens(); // restored triggers must fire even before anyone presses Load
        subscribeHeld();
        subscribeGuard();         // a subscribe sent while the socket was down is lost
        resubscribeAtmWatch();
        refreshAtmWatch();
        if (autoWatch) autoWatch.resubscribe();
    });
    feed.on("ticks", ticks => {
        for (const t of ticks) {
            const tok = Number(t.instrument_token);
            lastLtpByToken.set(tok, t.last_price); lastLtpAt.set(tok, Date.now());
            logTick(tok, t);   // everything on disk first, judgement after
            // paper fills happen against this tick, BEFORE the guard looks at
            // it: a real fill would already have been on the wire by now
            if (mock) mock.onTick(tok);
            pushSecTick(tok, t.last_price, t.volume_traded != null ? t.volume_traded : (t.volume || 0), t.oi || 0);
            checkSpotTriggers(tok, t.last_price);
            guardOnTick(tok, t.last_price);   // breach-level exit
            if (INDEX_SPOT_TOKENS.has(tok)) {
                pushSpotSample(tok, t.last_price);
                seedSpotSeries(tok).catch(() => { });   // once, then a no-op
            } else {
                pushPartSample(tok, t);   // option tape: flow, print size, OI, spread
            }
            checkOiSignal(tok, t.last_price, t.oi || 0).catch(e =>
                console.log('⚠️ OI signal check failed', e.message || e));
            try { smcCheck(tok); } catch (e) { console.log('⚠️ SMC scan failed', e.message || e); }
            checkSetups(tok, t.last_price).catch(e =>
                console.log('⚠️ setup scan failed', e.message || e));
            /*
            The coil watcher. Index ticks only, once per minute -- it does
            its own gating inside. It runs off this tick stream and not off
            the browser, so the alarm and the entry both happen with no
            page open.
            */
            if (coilWatch) coilWatch.onTick(tok, t.last_price).catch(e =>
                console.log('⚠️ coil watch failed', e.message || e));
        }
        if (wsClients.size == 0) return;
        const payload = JSON.stringify({
            type: "ticks",
            ticks: ticks.map(t => {
                // full 5-level book (modeFull) -> the page draws it on the y axis
                const d = t.depth;
                const lvl = l => ({ p: l.price, q: l.quantity });
                return {
                    token: Number(t.instrument_token),
                    ltp: t.last_price,
                    ts: Date.now(),
                    vol: t.volume_traded != null ? t.volume_traded : (t.volume || 0), // cumulative day volume
                    oi: t.oi || 0,
                    ...(t.average_traded_price > 0 ? { ap: t.average_traded_price } : {}),
                    ...(d && (d.buy || d.sell) ? {
                        depth: {
                            buy: (d.buy || []).filter(l => l.quantity > 0).map(lvl),
                            sell: (d.sell || []).filter(l => l.quantity > 0).map(lvl),
                        }
                    } : {})
                };
            })
        });
        for (const c of wsClients) {
            if (c.readyState == 1) c.send(payload);
        }
    });
    /*
    In MOCK mode the ticker is still a connection to the REAL account, so it
    still streams the real order_updates -- including those of a live
    chartApp trading alongside this one. Feeding those to the paper guard
    would have it arm a breach level and try to rest a paper SELL against a
    position it does not hold. Paper fills arrive on mockBroker's own
    callback; the exchange's stream is not this process's business.
    */
    if (MOCK) {
        feed.on("order_update", u =>
            console.log(`🧪 ignoring a REAL order_update in mock mode: ${u.transaction_type} ${u.tradingsymbol} ${u.status}`));
    } else {
        feed.on("order_update", onOrderUpdate);
    }

    const app = express();
    app.use(express.json());

    app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'chartApp.html')));

    /*
    Relay for the page's own alerts (breakout/breakdown, short covering,
    OI crash, moving fast, dead chart, no resting SELL), so they reach the
    phone and not just the browser's beep. Text is capped; dedup is by key.
    */
    app.post('/api/phoneAlert', (req, res) => {
        const { title, body, key } = req.body || {};
        if (typeof title != 'string' || !title.trim()) return res.status(400).json({ error: 'title required' });
        alertPhone(title.slice(0, 120), String(body || '').slice(0, 300),
            { key: key ? String(key).slice(0, 120) : undefined });
        res.json({ ok: true });
    });

    /*
    Is the phone channel actually going to deliver anything. The page shows
    this next to the autopilot state, because "autopilot armed" and "you
    will be told about it" are two separate claims and only one of them was
    ever on screen.
    */
    app.get('/api/alertStatus', async (req, res) => {
        try { res.json(await alertStatus()); }
        catch (e) { res.status(500).json({ error: String(e.message || e) }); }
    });

    // Fire a test alert at every registered phone: curl -X POST localhost:3456/api/testAlert
    app.post('/api/testAlert', async (req, res) => {
        await alertPhone('🔔 chartApp test', `Alerts reach this phone (${new Date().toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata' })})`,
            { key: `test:${Date.now()}` });
        res.json({ ok: true });
    });

    /*
    Today's Zerodha login gate. The home app (server.js) owns the login
    flow; chartApp only reports whether a token for today is already in
    the DB, so the page can let you straight in or send you to /login.
    Date is recomputed per request -- do not reuse getTodaysAccessToken's
    module-level `today`, which goes stale once the process crosses midnight.
    */
    app.get('/api/authStatus', async (req, res) => {
        const date = new Date().toISOString().slice(0, 10);
        try {
            const doc = await AccessTokens.findOne({ date }, 'access_token user_id');
            res.json({
                ok: !!(doc && doc.access_token), date,
                user_id: doc ? doc.user_id : null,
                // chartApp can do the login itself now, so say where that stands
                login: loginStatus(),
            });
        } catch (e) {
            res.json({ ok: false, date, error: e.message, login: loginStatus() });
        }
    });

    /*
    Everything the page needs to (re)build itself for one index+offset.
    Also points the tick stream at the three charted tokens.
    */
    app.get('/api/setup', async (req, res) => {
        try {
            const out = await loadIndex(req.query.index, req.query.offset, {
                ceStrike: req.query.ceStrike, peStrike: req.query.peStrike,
            });
            res.json(out);
        } catch (e) {
            console.log(e, "❌ /api/setup");
            res.status(/index must be|could not resolve/.test(String(e.message)) ? 400 : 500)
                .json({ error: String(e.message || e) });
        }
    });

    /*
    The strike list the chart window's CE/PE pickers are built from: every
    strike listed for this index's nearest expiry, which legs exist on it,
    and the live ATM so the page can mark it. Read-only -- picking a strike
    changes nothing until Load is pressed.
    */
    app.get('/api/strikes', async (req, res) => {
        try {
            const indexKey = String(req.query.index || 'NIFTY').toUpperCase();
            const idx = INDICES[indexKey];
            if (!idx) return res.status(400).json({ error: "index must be one of " + indexKeys().join(', ') });

            const ltpData = await kite.getLTP([idx.spotKey]);
            const spot = ltpData[idx.spotKey].last_price;

            const today = dayjs().startOf('day');
            const chain = optionInstruments.filter(i =>
                i.exchange == idx.optExchange && i.name == idx.optName &&
                dayjs(i.expiry).isAfter(today.subtract(1, 'day'))
            );
            if (chain.length == 0) return res.status(400).json({ error: "no option chain for " + indexKey });

            const expiry = chain.map(i => dayjs(i.expiry).format('YYYY-MM-DD')).sort()[0];
            const atExpiry = chain.filter(i => dayjs(i.expiry).format('YYYY-MM-DD') == expiry);

            const rows = new Map();
            for (const i of atExpiry) {
                const k = Number(i.strike);
                if (!(k > 0)) continue;
                const row = rows.get(k) || { strike: k, ce: false, pe: false };
                if (i.instrument_type == 'CE') row.ce = true;
                if (i.instrument_type == 'PE') row.pe = true;
                rows.set(k, row);
            }

            const atm = Math.round(spot / idx.strikeStep) * idx.strikeStep;
            const D = daysToExpiry(expiry);
            let ivFwd = null;        // the forward the IVs were priced off

            /*
            IV only when asked for, and only near the money: the full chain
            is hundreds of strikes and every one of them is an LTP to fetch.
            span is in strike steps either side of the ATM, capped at 30, so
            the worst case is 61 strikes x 2 sides.
            */
            if (String(req.query.iv || '') == '1') {
                const span = Math.min(30, Math.max(1, parseInt(req.query.span || '20', 10) || 20));
                const near = atExpiry.filter(i =>
                    Math.abs(Number(i.strike) - atm) <= span * idx.strikeStep);
                const keys = near.map(i => `${i.exchange}:${i.tradingsymbol}`);
                const q = {};
                // getQuote, not getLTP: the OI only comes with the full quote
                for (let i = 0; i < keys.length; i += 100) {
                    Object.assign(q, await kiteRetry(() => kite.getQuote(keys.slice(i, i + 100))));
                }
                const T = D / 365;
                for (const i of near) {
                    const row = rows.get(Number(i.strike));
                    if (!row) continue;
                    const r = q[`${i.exchange}:${i.tradingsymbol}`];
                    if (!r) continue;
                    const leg = i.instrument_type == 'CE' ? 'ce' : 'pe';
                    const prem = Number(r.last_price);
                    if (Number(r.oi) > 0) row[leg + 'Oi'] = Number(r.oi);
                    if (prem > 0) row[leg + 'Ltp'] = prem;
                }

                /*
                Price off the FORWARD, not the spot. Options trade off the
                future, which sits above spot by the cost of carry, and on
                SENSEX that is a few hundred points. Using spot pushes every
                call IV up and every put IV down -- the same strike came out
                24% on the call and 13% on the put, which is nonsense: one
                strike has one vol.

                The forward comes from the strikes themselves, by put-call
                parity on the strike nearest the money: F = K + C - P. If
                that lands more than 2% off spot the chain is stale or one
                leg has not traded, so spot is used instead.
                */
                let fwd = spot;
                const withBoth = [...rows.values()]
                    .filter(r => r.ceLtp > 0 && r.peLtp > 0)
                    .sort((a, b) => Math.abs(a.strike - atm) - Math.abs(b.strike - atm));
                if (withBoth.length) {
                    const f = withBoth[0].strike + withBoth[0].ceLtp - withBoth[0].peLtp;
                    if (Math.abs(f - spot) < 0.02 * spot) fwd = +f.toFixed(2);
                }
                ivFwd = fwd;

                for (const row of rows.values()) {
                    for (const leg of ['ce', 'pe']) {
                        if (!(row[leg + 'Ltp'] > 0)) continue;
                        const v = impliedVol(leg == 'ce' ? 'CE' : 'PE', fwd, row.strike, T, row[leg + 'Ltp']);
                        if (v != null) row[leg + 'Iv'] = v;
                    }
                }
            }

            res.json({
                index: indexKey, expiry, step: idx.strikeStep, spot, atm, D, fwd: ivFwd,
                strikes: [...rows.values()].sort((a, b) => a.strike - b.strike),
            });
        } catch (e) {
            console.log(e, "❌ /api/strikes");
            res.status(500).json({ error: String(e.message || e) });
        }
    });

    /*
    MARKET VIEW (15/12/2026, asked for): from the option chain's open interest,
    the put-call ratio and what it says (bullish / sideways / bearish), the
    OI support and resistance, the max pain strike, and an expected range.

      PCR        = total PUT OI / total CALL OI over the strikes read.
                   above 1.2 bullish (puts are written, support below),
                   under 0.8 bearish (calls are written, a cap above),
                   in between sideways.
      MAX PAIN   = the strike at which option BUYERS lose the most, i.e. the
                   one minimising  sum(CE OI x max(K-strike,0)) +
                   sum(PE OI x max(strike-K,0)).
      RANGE (OI) = highest PUT OI strike (support) to highest CALL OI strike
                   (resistance).
      RANGE (EM) = spot +/- the ATM straddle (expected move to expiry), and
                   the same scaled to one day by sqrt(1/days to expiry).
    Reads +/- 40 strike steps round the ATM, so the numbers are for that band.
    */
    app.get('/api/marketView', async (req, res) => {
        try {
            const indexKey = String(req.query.index || 'NIFTY').toUpperCase();
            const idx = INDICES[indexKey];
            if (!idx) return res.status(400).json({ error: "index must be one of " + indexKeys().join(', ') });
            const ltpData = await kite.getLTP([idx.spotKey]);
            const spot = ltpData[idx.spotKey].last_price;
            const today = dayjs().startOf('day');
            const chain = optionInstruments.filter(i =>
                i.exchange == idx.optExchange && i.name == idx.optName &&
                dayjs(i.expiry).isAfter(today.subtract(1, 'day')));
            if (!chain.length) return res.status(400).json({ error: "no option chain for " + indexKey });
            const expiry = chain.map(i => dayjs(i.expiry).format('YYYY-MM-DD')).sort()[0];
            const atm = Math.round(spot / idx.strikeStep) * idx.strikeStep;
            const near = chain.filter(i => dayjs(i.expiry).format('YYYY-MM-DD') == expiry
                && Math.abs(Number(i.strike) - atm) <= 40 * idx.strikeStep);
            const keys = near.map(i => `${i.exchange}:${i.tradingsymbol}`);
            const q = {};
            for (let i = 0; i < keys.length; i += 100) {
                Object.assign(q, await kiteRetry(() => kite.getQuote(keys.slice(i, i + 100))));
            }
            const rows = new Map();
            for (const i of near) {
                const r = q[`${i.exchange}:${i.tradingsymbol}`];
                if (!r) continue;
                const k = Number(i.strike);
                const row = rows.get(k) || { strike: k, ceOi: 0, peOi: 0, ceLtp: 0, peLtp: 0 };
                if (i.instrument_type == 'CE') { row.ceOi = Number(r.oi) || 0; row.ceLtp = Number(r.last_price) || 0; }
                if (i.instrument_type == 'PE') { row.peOi = Number(r.oi) || 0; row.peLtp = Number(r.last_price) || 0; }
                rows.set(k, row);
            }
            const list = [...rows.values()].sort((a, b) => a.strike - b.strike);
            const ceTot = list.reduce((a, r) => a + r.ceOi, 0);
            const peTot = list.reduce((a, r) => a + r.peOi, 0);
            if (!(ceTot > 0) || !(peTot > 0)) return res.status(503).json({ error: 'no open interest read yet (market closed or quotes empty)' });
            const pcr = peTot / ceTot;
            let bias = 'SIDEWAYS', why = 'PCR between 0.8 and 1.2: puts and calls are balanced';
            if (pcr > 1.2) { bias = 'BULLISH'; why = 'PCR above 1.2: more puts than calls are open, put writers are defending the downside'; }
            else if (pcr < 0.8) { bias = 'BEARISH'; why = 'PCR under 0.8: more calls than puts are open, call writers are capping the upside'; }

            let pain = null, painVal = Infinity;
            for (const c of list) {
                let tot = 0;
                for (const r of list) tot += r.ceOi * Math.max(c.strike - r.strike, 0) + r.peOi * Math.max(r.strike - c.strike, 0);
                if (tot < painVal) { painVal = tot; pain = c.strike; }
            }
            const sup = list.reduce((a, r) => r.peOi > a.peOi ? r : a, list[0]);
            const res_ = list.reduce((a, r) => r.ceOi > a.ceOi ? r : a, list[0]);
            const atmRow = list.reduce((a, r) => Math.abs(r.strike - atm) < Math.abs(a.strike - atm) ? r : a, list[0]);
            const straddle = (atmRow.ceLtp || 0) + (atmRow.peLtp || 0);
            const D = Math.max(daysToExpiry(expiry), 1);
            const day = straddle > 0 ? straddle * Math.sqrt(1 / D) : null;
            res.json({
                index: indexKey, expiry, spot, atm, band: '+/-40 strikes',
                pcr: +pcr.toFixed(2), ceOi: ceTot, peOi: peTot, bias, why,
                maxPain: pain, maxPainDist: pain != null ? +(pain - spot).toFixed(0) : null,
                support: sup.strike, supportOi: sup.peOi, resistance: res_.strike, resistanceOi: res_.ceOi,
                oiRange: [Math.min(sup.strike, res_.strike), Math.max(sup.strike, res_.strike)],
                straddle: +straddle.toFixed(1),
                emExpiry: straddle > 0 ? [Math.round(spot - straddle), Math.round(spot + straddle)] : null,
                emDay: day ? [Math.round(spot - day), Math.round(spot + day)] : null,
                daysToExpiry: D,
            });
        } catch (e) {
            console.log(e, "❌ /api/marketView");
            res.status(500).json({ error: String(e.message || e) });
        }
    });

    /*
    What the index picker is allowed to show. Served from INDICES after
    resolveSpotTokens has pruned it, so an index this account cannot trade
    never reaches the dropdown.
    */
    app.get('/api/indices', (req, res) => {
        res.json(Object.entries(INDICES).map(([key, i]) => ({
            key, step: i.strikeStep, exchange: i.optExchange, spotKey: i.spotKey,
        })));
    });

    /*
    Symbol -> token, for charting a symbol clicked in trade analysis.
    Only contracts in the current instrument list resolve -- an expired
    one has no chart, and saying "expired" beats a silently blank chart.
    */
    app.get('/api/resolve', (req, res) => {
        const sym = String(req.query.symbol || '').trim().toUpperCase();
        if (!sym) return res.status(400).json({ error: 'symbol required' });
        const token = tokenBySymbol.get(sym);
        if (!token) return res.status(404).json({ error: `${sym} is not listed any more — an expired contract cannot be charted` });
        const i = instByToken.get(token) || {};
        res.json({ token, tradingsymbol: sym, exchange: i.exchange,
                   strike: Number(i.strike) || null, type: i.instrument_type, lot_size: i.lot_size });
    });

    // net delta of order flow for the charts, see orderDelta.js
    // sec=5 or 60 adds the net delta per time slot, from= sends only the newer slots
    app.get('/api/delta', (req, res) => {
        const sec = [5, 60].includes(Number(req.query.sec)) ? Number(req.query.sec) : 0;
        const out = {};
        for (const tok of String(req.query.tokens || '').split(',').map(Number).filter(t => t > 0).slice(0, 5)) {
            out[tok] = orderDelta.view(tok);
            if (out[tok] && sec) out[tok].bars = orderDelta.barsOf(tok, sec, Number(req.query.from) || 0);
        }
        res.json(out);
    });

    /*
    Re-register the tokens a page is charting, without re-running the strike
    pick. A server restart forgets chartedTokens, so an open browser would sit
    there with dead option charts until someone pressed Load; the page calls
    this on every websocket (re)connect instead.
    */
    app.post('/api/watch', (req, res) => {
        const tokens = (req.body && req.body.tokens || []).map(Number).filter(t => t > 0);
        if (tokens.length == 0) return res.status(400).json({ error: "tokens required" });
        setChartedTokens(tokens);
        console.log(`👀 re-watching ${tokens.join(', ')}`);
        res.json({ ok: true, tokens });
    });

    /*
    tf: 5s/15s/30s served from the live tick buffer (no Kite history below
    1min — sub-minute charts fill from when the token was first charted);
    1m/5m/15m from today via Kite; 1h last 10 days; day last 180 days.
    */
    app.get('/api/candles', async (req, res) => {
        try {
            const token = Number(req.query.token);
            const tf = req.query.tf || '1m';

            if (tf == '5s' || tf == '15s' || tf == '30s') {
                const n = parseInt(tf, 10);
                const base = secCandles.get(token) || [];
                if (n == SEC_BUCKET) return res.json(base);
                const out = [];
                for (const c of base) {
                    const t = Math.floor(c.time / n) * n;
                    const last = out[out.length - 1];
                    if (!last || t > last.time) {
                        out.push({ ...c, time: t });
                    } else {
                        last.high = Math.max(last.high, c.high);
                        last.low = Math.min(last.low, c.low);
                        last.close = c.close;
                        last.volume += c.volume || 0;
                        last.oi = c.oi || last.oi;
                    }
                }
                return res.json(out);
            }

            const KITE_TF = { '1m': 'minute', '5m': '5minute', '15m': '15minute', '1h': '60minute', 'day': 'day' };
            const interval = KITE_TF[tf] || 'minute';
            /*
            Intraday tfs show ONE session: today once the market has opened,
            otherwise the last trading day. Asking for "today from 09:00" only
            left the charts blank after midnight, before 09:15, on weekends and
            on holidays -- so look back a week and keep the latest date present.
            */
            const intraday = tf != 'day' && tf != '1h';
            const daysBack = tf == 'day' ? 180 : (tf == '1h' ? 10 : 7);
            const from = dayjs().subtract(daysBack, 'day').hour(9).minute(0).second(0).format('YYYY-MM-DD HH:mm:ss');
            const to = dayjs().format('YYYY-MM-DD HH:mm:ss');
            let data;
            try {
                data = await kite.getHistoricalData(token, interval, from, to, false, true); // with OI (F&O)
            } catch (e) {
                data = await kite.getHistoricalData(token, interval, from, to); // index spot has no OI
            }
            /*
            ?date=YYYY-MM-DD picks THAT session instead of the latest one, so
            today's per-minute behaviour can be compared against a prior day
            without a second data source. Read-only; an unknown date returns
            an empty array rather than silently falling back to today, which
            would make a comparison quietly compare today with itself.
            */
            const wantDate = String(req.query.date || '').trim();
            if (intraday) {
                if (/^\d{4}-\d{2}-\d{2}$/.test(wantDate)) {
                    data = data.filter(c => dayjs(c.date).format('YYYY-MM-DD') == wantDate);
                } else {
                    data = lastSession(data);
                }
            }
            res.json(data.map(c => ({
                time: Math.floor(new Date(c.date).getTime() / 1000),
                open: c.open, high: c.high, low: c.low, close: c.close,
                volume: c.volume || 0, oi: c.oi || 0
            })));
        } catch (e) {
            res.status(500).json({ error: String(e.message || e) });
        }
    });

    /*
    SCANNER (27/11/2026). One read over the strikes around the ATM --
    nearest expiry, CE and PE, SCAN_STEPS strike steps each side -- so the
    scanner tab can list which contracts are above their day open, above
    their MA20, and whose MA20 sits above their MA50. Everything is
    computed off today's 1-minute candles; Kite's historical API is rate
    limited (~3 req/s), so candles are cached per token for SCAN_TTL_MS
    and fetched 3 at a time. First call of a fresh minute takes a few
    seconds; the page shows "scanning…" while it waits.
    */
    const SCAN_STEPS = 6;
    const SCAN_TTL_MS = 55 * 1000;
    const scanCandleCache = new Map();   // token -> { at, candles }
    async function scanCandles(token) {
        const hit = scanCandleCache.get(token);
        if (hit && Date.now() - hit.at < SCAN_TTL_MS) return hit.candles;
        const from = dayjs().subtract(7, 'day').hour(9).minute(0).second(0).format('YYYY-MM-DD HH:mm:ss');
        const to = dayjs().format('YYYY-MM-DD HH:mm:ss');
        const data = lastSession(await kite.getHistoricalData(token, 'minute', from, to));
        scanCandleCache.set(token, { at: Date.now(), candles: data });
        return data;
    }
    function scanRow(inst, candles) {
        if (!candles || candles.length == 0) return null;
        const closes = candles.map(c => c.close);
        const n = closes.length;
        const ma = k => n >= k ? +(closes.slice(n - k).reduce((s, v) => s + v, 0) / k).toFixed(2) : null;
        const ma20 = ma(20), ma50 = ma(50);
        const open = candles[0].open, ltp = closes[n - 1];
        // last 2 completed-ish minutes vs the 10 minutes in front of them
        let volX = null;
        if (n >= 12) {
            const vol = candles.map(c => c.volume || 0);
            const recent = (vol[n - 1] + vol[n - 2]) / 2;
            const base = vol.slice(n - 12, n - 2).reduce((s, v) => s + v, 0) / 10;
            if (base > 0) volX = +(recent / base).toFixed(2);
        }
        return {
            tradingsymbol: inst.tradingsymbol, strike: Number(inst.strike),
            type: inst.instrument_type, token: Number(inst.instrument_token),
            ltp, open, ma20, ma50, volX,
            aboveOpen: ltp > open,
            aboveMa20: ma20 != null ? ltp > ma20 : null,
            ma20AboveMa50: (ma20 != null && ma50 != null) ? ma20 > ma50 : null
        };
    }
    app.get('/api/scan', async (req, res) => {
        try {
            const indexKey = String(req.query.index || 'NIFTY').toUpperCase();
            const idx = INDICES[indexKey];
            if (!idx) return res.status(400).json({ error: 'index must be one of ' + indexKeys().join(', ') });
            const ltpData = await kite.getLTP([idx.spotKey]);
            const spot = ltpData[idx.spotKey].last_price;
            const atm = Math.round(spot / idx.strikeStep) * idx.strikeStep;
            const today = dayjs().startOf('day');
            const chain = optionInstruments.filter(i =>
                i.exchange == idx.optExchange && i.name == idx.optName &&
                dayjs(i.expiry).isAfter(today.subtract(1, 'day')));
            if (chain.length == 0) return res.status(500).json({ error: 'no option chain loaded' });
            const expiry = chain.map(i => dayjs(i.expiry).format('YYYY-MM-DD')).sort()[0];
            const picks = chain.filter(i =>
                dayjs(i.expiry).format('YYYY-MM-DD') == expiry &&
                Math.abs(Number(i.strike) - atm) <= SCAN_STEPS * idx.strikeStep)
                .sort((a, b) => Number(a.strike) - Number(b.strike) || (a.instrument_type < b.instrument_type ? -1 : 1));
            const rows = [];
            for (let i = 0; i < picks.length; i += 3) {      // 3 at a time under the rate limit
                const part = await Promise.all(picks.slice(i, i + 3).map(async inst => {
                    try { return scanRow(inst, await scanCandles(Number(inst.instrument_token))); }
                    catch (e) { return null; }
                }));
                rows.push(...part.filter(Boolean));
            }
            res.json({ index: indexKey, spot, atm, expiry, steps: SCAN_STEPS, at: Date.now(), rows });
        } catch (e) {
            res.status(500).json({ error: String(e.message || e) });
        }
    });

    /*
    Positions + resting orders + P&L.
    - total: Kite's day P&L summed over all F&O positions (realised included)
    - per open long position: entry = last COMPLETE BUY fill of the day
      (NOT Kite's blended average_price), entryPnl = (ltp - entry) * qty
    */
    /*
    Every BUY this app sends carries a tag. A position whose own BUY has
    none of them was taken somewhere else -- the Kite app, the web
    terminal, a phone -- so the page can say "manual" next to it and offer
    to put it on a chart. A position with no COMPLETE BUY in today's order
    book at all (carried over, or filled before a restart of the terminal)
    is counted manual too: it did not come from here today either.
    */
    const APP_BUY_TAGS = ['CHARTAPP', 'SPOTTRIG', 'QUICKB', 'OISIG'];

    app.get('/api/position', async (req, res) => {
        try {
            const [positions, orders] = await kiteRetry(() =>
                Promise.all([kite.getPositions(), kite.getOrders()]));
            const fno = (positions.net || []).filter(p => p.exchange == "NFO" || p.exchange == "BFO");
            const totalPnl = fno.reduce((s, p) => s + (p.pnl || 0), 0);

            const open = fno.filter(p => p.quantity != 0);

            // keep every held instrument ticking, charted or not (live entry P&L)
            const before = heldTokens.size;
            heldTokens.clear();
            for (const p of open) heldTokens.add(Number(p.instrument_token));
            if (heldTokens.size && (heldTokens.size != before || [...heldTokens].some(t => !chartedTokens.includes(t)))) subscribeHeld();

            const out = [];
            for (const p of open) {
                const lastBuy = orders.filter(o =>
                    o.tradingsymbol == p.tradingsymbol && o.transaction_type == "BUY" &&
                    o.status == "COMPLETE" && o.average_price > 0
                ).pop();
                const entry = lastBuy ? lastBuy.average_price : p.average_price;
                const ltp = p.last_price;
                const trip = roundTrip({
                    buy: entry, sell: ltp, quantity: Math.abs(p.quantity), exchange: p.exchange
                });
                const resting = orders.filter(o =>
                    o.tradingsymbol == p.tradingsymbol && o.transaction_type == "SELL" &&
                    RESTING_ORDER_STATUSES.includes(o.status)
                ).map(o => ({
                    order_id: o.order_id, order_type: o.order_type, price: o.price,
                    trigger_price: o.trigger_price, quantity: o.quantity, status: o.status, tag: o.tag
                }));
                out.push({
                    tradingsymbol: p.tradingsymbol, exchange: p.exchange, token: Number(p.instrument_token),
                    quantity: p.quantity, entry, ltp,
                    // where it came from: the app's own tag, or a hand trade elsewhere
                    tag: lastBuy ? (lastBuy.tag || '') : '',
                    manual: !(lastBuy && APP_BUY_TAGS.includes(lastBuy.tag)),
                    instrument_type: (instByToken.get(Number(p.instrument_token)) || {}).instrument_type || '',
                    strike: Number((instByToken.get(Number(p.instrument_token)) || {}).strike) || null,
                    // When that BUY filled -- the page anchors its OI-since-entry
                    // baseline here, so a reload does not re-baseline to "now".
                    // The SDK hands back a Date, so normalise to ISO rather than
                    // leaning on how JSON happens to serialise it.
                    entryAt: isoOrNull(lastBuy && lastBuy.order_timestamp),
                    entryPnl: (ltp - entry) * p.quantity,
                    dayPnl: p.pnl,
                    /*
                    The same position after the bill. `entryPnl` above is
                    gross and always will be -- it is what the exchange
                    says. `net` is the money that would reach the account
                    if this closed at the LTP right now, and `breakEven`
                    is the price that gets out whole. On a one-lot scalp
                    the gap between the two is the whole trade.
                    */
                    charges: trip.total,
                    netEntryPnl: trip.net,
                    breakEven: trip.breakEven,
                    breakEvenPct: trip.breakEvenPct,
                    resting
                });
            }
            res.json({ totalPnl, positions: out });
        } catch (e) {
            res.status(500).json({ error: String(e.message || e) });
        }
    });

    /*
    Emergency exit: dump long option positions NOW at a deep marketable
    LIMIT (ltp × 0.97 — Kite rejects plain MARKET). Resting SELLs are
    MODIFIED to that price (single-resting-order rule); any uncovered
    remainder gets fresh SELL chunks. Optional body.tradingsymbol exits
    just that one position; empty body exits everything.
    */
    app.post('/api/exit', async (req, res) => {
        try {
            const done = await exitAllLongs(req.body && req.body.tradingsymbol,
                PAGE_EXIT_REASONS.includes(req.body && req.body.reason) ? req.body.reason : 'manual_exit');
            if (done.length == 0) return res.json({ done: [], message: "no long positions to exit" });
            res.json({ done });
        } catch (e) {
            res.status(500).json({ error: String(e.message || e) });
        }
    });

    /*
    Available cash, for the max-quantity-by-margin display. Long options
    are premium-paid: max qty = cash / premium, lot-aligned (client-side).
    */
    /*
    SAVE A WHOLE DAY (15/12/2026: "log todays whole tick, i want to trade
    this type of market"). Ticks are already on disk in ticks/; this adds
    Kite's 1-minute bars WITH OI from 09:15 for the spot and ATM +-10 CE/PE,
    so the minutes before the app came up are not lost.
    */
    app.get('/api/saveDayBars', async (req, res) => {
        try {
            const key = String(req.query.index || 'NIFTY');
            const idx = INDICES[key];
            const spot = lastLtpByToken.get(Number(idx && idx.spotToken));
            if (!idx || !(spot > 0)) return res.status(400).json({ error: 'no spot price yet' });
            const day = dayjs().format('YYYY-MM-DD');
            const from = `${day} 09:15:00`, to = dayjs().format('YYYY-MM-DD HH:mm:ss');
            const toks = [{ sym: key + '_SPOT', tok: Number(idx.spotToken) }];
            for (let k = -10; k <= 10; k++) {
                const r = resolveOptions(key, spot, k);
                if (r && r.ce) toks.push({ sym: r.ce.tradingsymbol, tok: Number(r.ce.instrument_token) });
                if (r && r.pe) toks.push({ sym: r.pe.tradingsymbol, tok: Number(r.pe.instrument_token) });
            }
            const out = { day, index: key, spotAtSave: spot, savedAt: new Date().toISOString(), bars: {} };
            for (const t of toks) {
                try {
                    const bars = await kiteRetry(() => kite.getHistoricalData(t.tok, 'minute', from, to, false, true));
                    out.bars[t.sym] = (bars || []).map(b => [dayjs(b.date).format('HH:mm'), b.open, b.high, b.low, b.close, b.volume, b.oi || 0]);
                } catch (e) { out.bars[t.sym] = { error: String(e.message || e) }; }
                await new Promise(r => setTimeout(r, 350));   // Kite: 3 historical calls a second
            }
            fs.mkdirSync(TICKS_DIR, { recursive: true });
            const file = path.join(TICKS_DIR, `${day}-bars.json`);
            fs.writeFileSync(file, JSON.stringify(out));
            res.json({ ok: true, file, symbols: toks.length });
        } catch (e) { res.status(500).json({ error: String(e.message || e) }); }
    });

    app.get('/api/margin', async (req, res) => {
        try {
            const m = await kite.getMargins();
            const cash = (m.equity && m.equity.available && m.equity.available.live_balance != null)
                ? m.equity.available.live_balance
                : (m.equity ? m.equity.net : 0);
            res.json({ cash });
        } catch (e) {
            res.status(500).json({ error: String(e.message || e) });
        }
    });

    /*
    BUY entry from the chart: LIMIT at the clicked price. The built-in guard
    sees the fill via order_update and rests the target/SL automatically.
    */
    app.post('/api/buy', async (req, res) => {
        try {
            const { tradingsymbol, exchange, token, quantity, price, firstOrder, confirmSlwide, sizeFrac } = req.body;
            let qty = parseInt(quantity, 10);
            const px = Number(price);
            if (!tradingsymbol || !exchange || !qty || qty <= 0 || !px || px <= 0) {
                return res.status(400).json({ error: "tradingsymbol, exchange, quantity, price required" });
            }
            // confirmable: a hand click, so a wide stop may be confirmed twice
            // quantity goes in too: a warning that cannot say the rupees is only a mood
            // hand: true -- a price picked on the chart and sent as a LIMIT
            // order. entryBlocked() prints every rule and blocks none of them.
            const gateOpts = { premium: px, tradingsymbol, quantity: qty, confirmable: true, confirm: confirmSlwide, sizeFrac, hand: true, chartPoint: true };
            if (entryBlocked(res, gateOpts)) return;
            /*
            The clicked quantity is a request, not a licence. Cap it at the
            configured max loss before anything reaches the exchange.
            */
            try {
                const m = await kite.getMargins();
                const cash = (m.equity && m.equity.available && m.equity.available.live_balance != null)
                    ? m.equity.available.live_balance : (m.equity ? m.equity.net : 0);
                const lot = lotSizeByToken.get(Number(token)) || qty;
                const rc = riskCappedQty({ price: roundToTick(px), lot, token, qty, cash });
                /*
                10/12/2026: the risk cap may make this order SMALLER, it may
                not refuse it. It used to answer 400 when the capped size came
                under one lot, which is a veto -- and a hand LIMIT order is
                never vetoed. One lot goes instead.
                */
                if (rc.capped) console.log(`📐 ${tradingsymbol}: risk cap — ${rc.why}`
                    + (rc.qty < lot ? ` — under one lot, sending one lot (${lot})` : ''));
                qty = Math.max(lot, rc.qty);
            } catch (e) {
                // a margin call that fails must not silently drop the cap
                console.log(`⚠️ ${tradingsymbol}: risk cap skipped — ${e.message || e}`);
            }
            /*
            10/12/2026: the chop half and the run-up quarter are gone from
            this path. They are the gate cutting the size the user asked for,
            which is a veto wearing a smaller hat. A size picked by hand on
            the overlay (sizeFrac, just below) still works.
            */
            if (gateOpts.gate && (gateOpts.gate.halfQty || gateOpts.gate.quarterQty)) {
                console.log(`✋ ${tradingsymbol}: hand LIMIT order — size NOT cut`
                    + (gateOpts.gate.halfWhy ? ` (${gateOpts.gate.halfWhy})` : ''));
            }
            /*
            The size picked on the overlay: 1/4, 1/2 or full. Read off the
            gate when a warning ticket carried it, and off the request
            otherwise -- the PROCEED ANYWAY buttons (vol/OI caution, and
            the old refusal modal) send the same three sizes, and a plain
            "buy a quarter" with nothing wrong is a fair thing to ask for.
            */
            {
                const frac = (gateOpts.gate && gateOpts.gate.sizeFrac) || sizeFracOf(sizeFrac);
                if (frac < 1) {
                    const lot = lotSizeByToken.get(Number(token)) || 1;
                    const was = qty;
                    qty = Math.max(lot, Math.floor(qty * frac / lot) * lot);
                    console.log(`⚠️ ${tradingsymbol}: ${(gateOpts.gate && gateOpts.gate.sizeWhy) || `${fracWord(frac)} size asked for by hand`} — ${was} → ${qty}`);
                }
            }
            // before the BUY: the guard sees the fill the moment it lands
            if (['target', 'sl'].includes(firstOrder)) setFirstOrderOverride(token, firstOrder);
            const orderIds = await placeOrderInFreezeChunks(kite, {
                exchange,
                tradingsymbol,
                transaction_type: "BUY",
                quantity: qty,
                order_type: "LIMIT",
                price: roundToTick(px),
                product: "NRML",
                validity: "DAY",
                tag: "CHARTAPP"
            }, lotSizeByToken.get(Number(token)), { noVeto: true });
            const risk = await riskPreview({ price: roundToTick(px), quantity: qty, firstOrder, token });
            console.log(`🛒 chartApp BUY ${qty} ${tradingsymbol} LIMIT @ ${roundToTick(px)}: ${orderIds.join(',')}`
                + (risk.risk != null ? ` — risk ₹${risk.risk} (stop ${risk.stop})` : ` — NO stop: ₹${risk.premium} premium at risk`));
            res.json({ action: "placed", order_ids: orderIds, risk });
        } catch (e) {
            console.log(e, "❌ /api/buy");
            res.status(500).json({ error: String(e.message || e) });
        }
    });

    /*
    Quick emergency buttons on each option chart: B100/B50 = BUY with that
    % of available margin at a marketable LIMIT (ltp×1.02). S100 = dump the
    whole position (same path as EXIT: resting SELL modified, never
    stacked). S50 = shrink THE resting SELL to half the position and make
    it marketable — the fill leaves the remainder briefly naked until
    the guard's safety net re-places its target (within 15s).

    B1 = BUY exactly ONE LOT, for a live test of the whole path (order →
    fill → guard → resting SELL) at the smallest size the exchange allows.
    It is sized by `lots`, NOT by `pct`, on purpose: a percent and a lot
    count are different units and a sentinel pct (1 meaning "one lot")
    would be read as 1% of margin by the next person. Everything else is
    the same order as B50/B100 — same gates, same risk cap, same guard.
    */
    app.post('/api/quick', async (req, res) => {
        try {
            const { tradingsymbol, exchange, token, side, pct, lots, firstOrder, confirmSlwide, confirmVolOi, sizeFrac, dipBypass } = req.body;
            const p = Number(pct);
            // lot-sized buys only: there is no "sell N lots" button to serve
            const nLots = parseInt(lots, 10);
            const byLots = side == 'buy' && nLots > 0;
            if (!tradingsymbol || !exchange || !token || !['buy', 'sell'].includes(side)
                || (!byLots && ![50, 100].includes(p))) {
                return res.status(400).json({ error: "tradingsymbol, exchange, token, side buy|sell, and pct 50|100 or lots>=1 (buy only) required" });
            }
            // what the logs and the 423 tickets call this press
            const sizeLabel = byLots ? `B${nLots}LOT` : `${side == 'buy' ? 'B' : 'S'}${p}`;
            const lot = lotSizeByToken.get(Number(token)) || 1;
            let ltp = lastLtpByToken.get(Number(token));
            if (!ltp) {
                const key = `${exchange}:${tradingsymbol}`;
                const q = await kite.getLTP([key]);
                ltp = q[key] && q[key].last_price;
            }
            if (!(ltp > 0)) return res.status(400).json({ error: "no LTP for " + tradingsymbol });

            if (side == 'buy') {
                // confirmable: a hand click, so a wide stop may be confirmed twice
                // hand: true (10/12/2026) -- a button pressed on the chart that
                // sends a LIMIT order. Same rule as a dragged level: every
                // blocker is printed, none of them stops it.
                const gateOpts = { premium: ltp, tradingsymbol, confirmable: true, confirm: confirmSlwide, sizeFrac, hand: true };
                /*
                B1 is a test of the path, not an opinion about the tape, so
                it waives every tape-opinion rule. The money rules
                (NO_BLIND_WAIVE) are not waived by the press: they still
                stop B1 and ask their one-quarter question, and slwide/runup
                still ask their two-click one -- a one-lot test is not a
                reason to stop counting the day's losses.
                */
                if (byLots) gateOpts.waive = '*';
                /*
                REJECTED DIP BYPASSES EVERYTHING (16/12/2026, the user's
                words: "rejected dip shall bypass every thing"). A buy sent
                from the green BUY ALERT box skips the whole gate: the VWAP
                lock, the 10-trade hard lock, the loss break, the 5 min
                break, every warning and the vol/OI caution. Only the margin
                check stays, because the exchange would refuse it anyway.
                MY CONCERN, SAID ONCE: this is the one door past the loss
                break and the 10-trade lock. Every bypass is logged.
                */
                const dip = !!dipBypass;
                if (dip) {
                    const g = noTradeChecks(gateOpts);
                    const rows = (g.blockers || []).map(b => `${b.label} — ${b.detail}`).join(' | ');
                    console.log(`🟢 HIGH PROBABILITY (${typeof dipBypass == 'string' ? dipBypass : 'rejected dip'}) — BYPASS ALL: ${tradingsymbol} @ ₹${ltp}`
                        + ` — ${(g.blockers || []).length} rule(s) skipped${rows ? ': ' + rows : ''}`);
                } else if (entryBlocked(res, gateOpts)) return;
                /*
                Volume + OI agreement (19/11/2026). A caution, not a gate
                rule: answered 423 ONCE with the numbers, and the page's
                PROCEED ANYWAY resends the same order with confirmVolOi.
                */
                if (!confirmVolOi && !byLots && !dip) {
                    const vo = volOiAgree(token);
                    if (vo.caution) {
                        /*
                        10/12/2026: this used to answer 423 and ask for a
                        second click. Under noRefuse it only prints. One
                        press, one order -- the caution is still said out
                        loud, it just does not hold the order back.
                        */
                        if (readNoTrade().noRefuse !== false) {
                            console.log(`⚠️ QUICK ${sizeLabel} ${tradingsymbol}: CAUTION, warning only, order going — ${vo.why}`);
                        } else {
                            console.log(`⚠️ QUICK ${sizeLabel} ${tradingsymbol}: CAUTION — ${vo.why}`);
                            return res.status(423).json({
                                error: `⚠️ CAUTION on ${tradingsymbol}: volume/OI not confirming`,
                                blockers: [{ code: 'voloi', label: 'Volume + OI not confirming the move', detail: vo.why }],
                                confirm: { kind: 'voloi', why: vo.why },
                                autoRun: autoRunState(),
                            });
                        }
                    }
                    console.log(`✅ QUICK ${sizeLabel} ${tradingsymbol}: ${vo.why}`);
                } else if (byLots) {
                    const vo = volOiAgree(token);
                    console.log(`🧪 QUICK ${sizeLabel} ${tradingsymbol}: one-lot test — vol/OI not asked (${vo.why})`);
                } else {
                    console.log(`⚠️ QUICK ${sizeLabel} ${tradingsymbol}: vol/OI caution CONFIRMED by hand — proceeding`);
                }
                const m = await kite.getMargins();
                const cash = (m.equity && m.equity.available && m.equity.available.live_balance != null)
                    ? m.equity.available.live_balance : (m.equity ? m.equity.net : 0);
                /*
                THE QUICK BUY PRICE IS A SETTING NOW (11/12/2026, the
                user's words: "btw when we clik b100 .99% of ltp must be
                shot . this is settble").

                B100 / B50 go in at quickBuyPct percent of the LTP --- 99
                by default, so the order is a rupee under the last trade
                instead of 2% over it. Change quickBuyPct in noTrade.json:
                102 is the old marketable limit, 100 is at the LTP.

                MY CONCERN, SAID ONCE: under 100 the order is a BID, not a
                marketable limit. It can sit unfilled, and in a fast move
                it can miss the entry altogether. That is the trade-off the
                number buys --- a better price, not a sure fill. The order
                book shows it resting, and nothing in the guard chases it.

                B1 is untouched: it is the press that tests the whole path
                (order, fill, guard, resting SELL), so it stays marketable
                at LTP + 2%, where it fills.
                */
                const qbPct = byLots ? 102 : quickBuyPct();
                const price = roundToTick(ltp * qbPct / 100);
                console.log(`\u{1F4B0} QUICK ${sizeLabel} ${tradingsymbol}: LIMIT ${price} `
                    + `= ${qbPct}% of LTP ${ltp}`
                    + (qbPct < 100 ? ` \u2014 a BID under the market, it may not fill` : ''));
                let qty;
                if (byLots) {
                    // an exact lot count: no margin maths, just check it fits
                    qty = nLots * lot;
                    const need = price * qty;
                    if (need > cash) return res.status(400).json({ error: `margin too low for ${nLots} lot (need ~${Math.round(need)}, cash ${Math.round(cash)})` });
                } else {
                    qty = Math.floor((cash * p / 100) / price / lot) * lot;
                    if (qty < lot) return res.status(400).json({ error: `margin too low for 1 lot (cash ${Math.round(cash)}, lot ~${Math.round(price * lot)})` });
                }
                /*
                The margin buttons say how much you CAN buy. The risk cap is
                OFF (riskPctOfCapital 0), so the button quantity stands as asked.
                */
                const rc = riskCappedQty({ price, lot, token, qty, cash });
                // the risk cap sizes a hand press, it does not refuse it
                if (rc.capped && rc.qty < lot) console.log(`📐 ${tradingsymbol}: risk cap under one lot — sending one lot (${lot})`);
                if (rc.capped) console.log(`📐 ${tradingsymbol}: risk cap — ${rc.why}`);
                qty = rc.qty;
                // 10/12/2026: the size is the user's. A warning is PRINTED,
                // the quantity is never cut. The user never asked for a size rule.
                if (gateOpts.gate && gateOpts.gate.halfQty)
                    console.log(`⚠️ ${tradingsymbol}: ${gateOpts.gate.halfWhy} — warning only, FULL quantity ${qty}`);
                if (gateOpts.gate && gateOpts.gate.quarterQty)
                    console.log(`⚠️ ${tradingsymbol}: ${gateOpts.gate.quarterWhy} — warning only, FULL quantity ${qty}`);
                // the size picked on the overlay or on a PROCEED ANYWAY button
                {
                    const frac = (gateOpts.gate && gateOpts.gate.sizeFrac) || sizeFracOf(sizeFrac);
                    if (frac < 1) {
                        const was = qty;
                        qty = Math.max(lot, Math.floor(qty * frac / lot) * lot);
                        console.log(`⚠️ ${tradingsymbol}: ${(gateOpts.gate && gateOpts.gate.sizeWhy) || `${fracWord(frac)} size asked for by hand`} — ${was} → ${qty}`);
                    }
                }
                /*
                Use the firstOrder setting from guardSettings (target or SL).
                An explicit choice from the chart menu always wins over this default.
                */
                let effFirst = firstOrder;
                if (['target', 'sl'].includes(firstOrder)) {
                    setFirstOrderOverride(token, firstOrder);
                }
                const ids = await placeOrderInFreezeChunks(kite, {
                    exchange, tradingsymbol, transaction_type: "BUY", quantity: qty,
                    order_type: "LIMIT", price, product: "NRML", validity: "DAY", tag: "QUICKB"
                }, lot, { noVeto: true });
                const risk = await riskPreview({ price, quantity: qty, firstOrder: effFirst, token });
                console.log(`⚡ QUICK ${sizeLabel}: BUY ${qty} ${tradingsymbol} @ ${price} → ${ids.join(',')}`
                    + (risk.risk != null ? ` — risk ₹${risk.risk} (stop ${risk.stop})` : ` — NO stop: ₹${risk.premium} premium at risk`));
                return res.json({ side, pct: byLots ? null : p, lots: byLots ? nLots : null, label: sizeLabel, qty, price, ltp, pctOfLtp: qbPct, order_ids: ids, risk });
            }

            if (p == 100) {
                const done = await exitAllLongs(tradingsymbol, 'quick_sell');
                if (done.length == 0) return res.status(400).json({ error: `no long position in ${tradingsymbol}` });
                return res.json({ side, pct: p, qty: done[0].quantity, price: done[0].price, order_ids: done[0].order_ids });
            }

            // S50: sell half the position at a marketable LIMIT
            const [positions, orders] = await Promise.all([kite.getPositions(), kite.getOrders()]);
            const pos = (positions.net || []).find(x => x.tradingsymbol == tradingsymbol && x.quantity > 0);
            if (!pos) return res.status(400).json({ error: `no long position in ${tradingsymbol}` });
            noteExitReason(Number(token), 'quick_sell', `S${p} on ${tradingsymbol}`);
            const price = roundToTick((pos.last_price || ltp) * 0.97);
            const resting = orders.filter(o =>
                o.tradingsymbol == tradingsymbol && o.transaction_type == "SELL" &&
                RESTING_ORDER_STATUSES.includes(o.status));
            let qty = Math.round(pos.quantity * p / 100 / lot) * lot;
            qty = Math.min(Math.max(qty, lot), pos.quantity);
            let ids = [];
            if (resting.length) {
                // total resting must never exceed the position (naked-short margin check)
                const othersQty = resting.slice(1).reduce((s, o) => s + (o.quantity - (o.filled_quantity || 0)), 0);
                qty = Math.min(qty, pos.quantity - othersQty);
                if (qty < lot) return res.status(400).json({ error: "position too small to split a sell from the resting chunks" });
                await kite.modifyOrder("regular", resting[0].order_id, { quantity: qty, order_type: "LIMIT", price, trigger_price: 0 });
                ids = [resting[0].order_id];
            } else {
                ids = await placeOrderInFreezeChunks(kite, {
                    exchange, tradingsymbol, transaction_type: "SELL", quantity: qty,
                    order_type: "LIMIT", price, product: pos.product || "NRML", validity: "DAY", tag: "QUICKS"
                }, lot);
            }
            console.log(`⚡ QUICK S${p}: SELL ${qty}/${pos.quantity} ${tradingsymbol} @ ${price} → ${ids.join(',')}`);
            res.json({ side, pct: p, qty, price, order_ids: ids });
        } catch (e) {
            console.log(e, "❌ /api/quick");
            res.status(500).json({ error: brokerSaid(e) });
        }
    });

    /*
    WHOSE REFUSAL IS IT (10/12/2026). When an order dies it matters whether
    this app stopped it or the broker did, and Zerodha's own wording is not
    always plain. This app blocks nothing -- so anything arriving here came
    back from Kite, and the message says so in words.
    */
    function brokerSaid(e) {
        const raw = String((e && e.message) || e);
        if (/disabled for your account/i.test(raw)) {
            return 'Zerodha refused the order, not champ: the BSE F&O segment (BFO) is not active on your account. '
                + 'SENSEX and BANKEX options need it. Activate it in Kite console, or trade NIFTY (NFO) meanwhile. '
                + '[Kite said: ' + raw + ']';
        }
        if (/Insufficient funds/i.test(raw)) {
            return 'Zerodha refused the order, not champ: not enough margin for this quantity. [Kite said: ' + raw + ']';
        }
        return raw;
    }

    /*
    The built-in guard's on-fill behavior (guardSettings.json): which SELL
    it places first on a BUY fill — target LIMIT or SL — and the %s. The
    guard re-reads the file at every placement, so a change applies to the
    next fill with no restart.
    */
    // candleCount is not a setting (it is a code constant) but the page has to
    // name the level correctly in the risk line, so it ships with the reply
    app.get('/api/guardSettings', (req, res) => { const gs = readGuardSettings(); res.json({ ...gs, candleCount: CANDLE_COUNT, basisLabel: breachLabel(gs) }); });

    /*
    Where the stop would hide right now, on EVERY basis, off the same Kite
    candles the frozen level is cut from. Read-only -- it is how to check a
    basis before switching the setting to it.
    */
    app.get('/api/breach', async (req, res) => {
        const token = Number(req.query.token);
        if (!(token > 0)) return res.status(400).json({ error: 'token required' });
        try {
            const out = {};
            for (const [k, b] of Object.entries(SL_BASIS)) {
                out[k] = { label: b.label, level: await levelFromCandles(token, b) };
            }
            res.json({ token, using: readGuardSettings().slBasis, kite: out, ticks: breachNow(token) });
        } catch (e) { res.status(500).json({ error: String(e.message || e) }); }
    });
    app.post('/api/guardSettings', (req, res) => {
        const { firstOrder, targetPct, slPct } = req.body || {};
        const s = readGuardSettings();
        const wasOn = s.guardOn !== false;
        // the guard's own on/off switch (the page's GUARD button)
        if (req.body && req.body.guardOn != null) s.guardOn = !!req.body.guardOn;
        if (firstOrder != null) {
            if (!['target', 'sl'].includes(firstOrder)) return res.status(400).json({ error: "firstOrder must be 'target' or 'sl'" });
            s.firstOrder = firstOrder;
        }
        if (targetPct != null) {
            const v = Number(targetPct);
            if (!(v > 0 && v <= 50)) return res.status(400).json({ error: "targetPct must be 0–50" });
            s.targetPct = v;
        }
        if (slPct != null) {
            const v = Number(slPct);
            if (!(v > 0 && v <= 50)) return res.status(400).json({ error: "slPct must be 0–50" });
            s.slPct = v;
        }
        const { partialPct, trail, slMode, levelGapPct, levelMaxPct } = req.body || {};
        if (partialPct != null) {
            const v = Number(partialPct);
            if (!(v >= 0 && v < 100)) return res.status(400).json({ error: "partialPct must be 0–99" });
            s.partialPct = v;
        }
        if (trail != null) s.trail = !!trail;
        if (req.body && req.body.partialMode != null) {
            if (!['app', 'exchange'].includes(req.body.partialMode)) return res.status(400).json({ error: "partialMode must be 'app' or 'exchange'" });
            s.partialMode = req.body.partialMode;
        }
        if (slMode != null) {
            if (!['level', 'pct', 'breach'].includes(slMode)) return res.status(400).json({ error: "slMode must be 'breach', 'level' or 'pct'" });
            s.slMode = slMode;
        }
        if (req.body && req.body.slBasis != null) {
            if (!SL_BASIS[req.body.slBasis]) return res.status(400).json({ error: `slBasis must be one of ${Object.keys(SL_BASIS).join(', ')}` });
            s.slBasis = req.body.slBasis;
        }
        if (levelGapPct != null) {
            const v = Number(levelGapPct);
            if (!(v >= 0 && v <= 50)) return res.status(400).json({ error: "levelGapPct must be 0–50" });
            s.levelGapPct = v;
        }
        if (levelMaxPct != null) {
            const v = Number(levelMaxPct);
            if (!(v > 0 && v <= 300)) return res.status(400).json({ error: "levelMaxPct must be 0–300" });
            s.levelMaxPct = v;
        }
        if (req.body && req.body.slMaxPct != null) {
            const v = Number(req.body.slMaxPct);
            if (!(v === 0 || (v > s.slPct && v <= 100))) {
                return res.status(400).json({ error: `slMaxPct must be 0 (off) or wider than slPct (${s.slPct}) up to 100` });
            }
            s.slMaxPct = v;
        }
        if (req.body && req.body.lockAsk != null) s.lockAsk = !!req.body.lockAsk;
        if (req.body && req.body.greenTrail != null) s.greenTrail = !!req.body.greenTrail;
        if (req.body && req.body.candleTrail != null) s.candleTrail = !!req.body.candleTrail;
        for (const k of ['greenTrailPct', 'greenTrailRoomPct']) {
            if (!(req.body && req.body[k] != null)) continue;
            const v = Number(req.body[k]), lo = k == 'greenTrailPct' ? 0.5 : 0;
            if (!(v >= lo && v <= 100)) return res.status(400).json({ error: `${k} must be ${lo} to 100` });
            s[k] = v;
        }
        if (req.body && req.body.stayAsk != null) s.stayAsk = !!req.body.stayAsk;
        if (req.body && req.body.autoExit != null) s.autoExit = !!req.body.autoExit;
        for (const [k, [lo, hi]] of Object.entries(STAY_LIMITS)) {
            if (!(req.body && req.body[k] != null)) continue;
            const v = Number(req.body[k]);
            if (!(v >= lo && v <= hi)) return res.status(400).json({ error: `${k} must be ${lo} to ${hi}` });
            s[k] = v;
        }
        for (const k of ['profitLock', 'profitLockAuto', 'bookTargetAuto']) if (req.body && req.body[k] != null) s[k] = !!req.body[k];
        for (const k of ['profitLockAt', 'profitLockTo', 'profitLockStep']) if (req.body && req.body[k] != null) s[k] = Number(req.body[k]);
        if (!(s.profitLockTo > 0 && s.profitLockTo < s.profitLockAt && s.profitLockAt <= 500)) {
            return res.status(400).json({ error: `profitLockTo (${s.profitLockTo}) must be above 0 and under profitLockAt (${s.profitLockAt}, max 500)` });
        }
        if (!(s.profitLockStep >= 0 && s.profitLockStep <= 500)) {
            return res.status(400).json({ error: 'profitLockStep must be 0 (first move only) to 500' });
        }
        for (const k of ['lockFrom', 'lockStep', 'lockBehind']) {
            if (!(req.body && req.body[k] != null)) continue;
            const v = Number(req.body[k]);
            if (!(v > 0)) return res.status(400).json({ error: `${k} must be a positive number` });
            s[k] = v;
        }
        // the offered stop has to sit under the rung, or "lock" would mean
        // putting the stop at the price that triggered the question
        if (!(s.lockBehind < s.lockFrom)) {
            return res.status(400).json({ error: `lockBehind (${s.lockBehind}) must be under lockFrom (${s.lockFrom})` });
        }
        if (req.body && req.body.timeStop != null) s.timeStop = !!req.body.timeStop;
        if (req.body && req.body.timeStop1On != null) s.timeStop1On = !!req.body.timeStop1On;
        for (const k of ['timeStop1Sec', 'timeStop2Sec', 'timeStop1Pct']) {
            if (!(req.body && req.body[k] != null)) continue;
            const v = Number(req.body[k]);
            if (!(v >= 0) || !isFinite(v)) return res.status(400).json({ error: `${k} must be a number ≥ 0` });
            s[k] = v;
        }
        if (!(s.timeStop1Sec < s.timeStop2Sec)) {
            return res.status(400).json({ error: `timeStop1Sec (${s.timeStop1Sec}) must be under timeStop2Sec (${s.timeStop2Sec})` });
        }
        if (req.body && req.body.bookTarget != null) s.bookTarget = !!req.body.bookTarget;
        if (req.body && req.body.bookTargetPct != null) {
            const v = Number(req.body.bookTargetPct);
            if (!(v >= 0 && v <= 200)) return res.status(400).json({ error: "bookTargetPct must be 0 (off) to 200" });
            s.bookTargetPct = v;
        }
        if (req.body && req.body.bookTargetRs != null) {
            const v = Number(req.body.bookTargetRs);
            if (!(v >= 0)) return res.status(400).json({ error: "bookTargetRs must be 0 (off) or a positive rupee amount" });
            s.bookTargetRs = v;
        }

        try { fs.writeFileSync(GUARD_SETTINGS_FILE, JSON.stringify(s, null, 2)); }
        catch (e) { return res.status(500).json({ error: String(e.message || e) }); }
        if (wasOn !== (s.guardOn !== false)) {
            console.log(s.guardOn === false
                ? '🛑 GUARD OFF — it will not exit, trail, partial, time-stop or square off anything. '
                  + 'The resting exchange SL is still placed on every fill and is now the only stop.'
                : '✅ GUARD ON — breach exit, trail, partial, lock, time stop and book target are live again.');
            broadcast({ type: 'guard_mode', on: s.guardOn !== false });
        }
        broadcast({ type: 'guard_settings' });   // every open window re-reads them now
        console.log(`⚙️ guardSettings: guard ${s.guardOn === false ? 'OFF (resting SL only)' : 'on'}`
            + `, on fill → ${s.firstOrder}`
            + `, stop ${s.slMode == 'breach' ? `one tick under the ${breachLabel(s)}` : s.slMode == 'level' ? `a tick under the support (floor ${s.slPct}%)` : `${s.slPct}% flat`}`
            + `${s.slMaxPct > 0 ? ` — capped at ${s.slMaxPct}% wide` : ' — uncapped'}`
            + `, partial ${s.partialPct}% at the resistance (${s.partialMode == 'app' ? 'app-side, stop covers the full lot' : 'resting LIMIT, stop covers the remainder only'})`
            + `, trail ${s.trail ? 'on' : 'off'}`
            + `, stay/exit popup ${s.stayAsk ? `on, waits ${s.stayAskSec}s` : 'off'}`
            + `, auto exit on warnings ${s.autoExit ? `on, ${s.autoExitSec}s` : 'off'}`
            + `, lock ${s.lockAsk ? `ask from +${s.lockFrom}% every ${s.lockStep}%, stop ${s.lockBehind}% behind` : 'off'}`
            + `, time stop ${s.timeStop ? `${s.timeStop1On !== false ? `half at ${s.timeStop1Sec}s under +${s.timeStop1Pct}%, ` : 'half off, '}all at ${s.timeStop2Sec}s if not green` : 'off'}`
            + `, profit lock ${s.profitLock ? (s.profitLockAuto ? 'moves the stop' : 'alert only') : 'off'}`
            + `, book target ${s.bookTarget ? `${s.bookTargetAuto ? 'sells' : 'alert only'} at +${s.bookTargetPct}%${s.bookTargetRs > 0 ? ` or +₹${s.bookTargetRs}` : ''}` : 'off'}`);
        res.json({ ...s, basisLabel: breachLabel(s) });
    });

    /*
    TARGET MODE or SL MODE (10/12/2026, asked for: "need a settings as
    target mode or sl mode . in target mode first sl is placed and when
    entered target comes it fires").

    One switch with two names, sitting on top of settings that already
    exist. It adds nothing new to the engine.

      target mode -> the STOP is still the order that goes to the exchange
                     on the fill (firstOrder 'sl'), because that is the only
                     exit that survives this app dying. The target is then
                     watched here tick by tick and the sell FIRES the moment
                     price touches it (bookTarget). The guard has to be ON
                     for that -- nothing else is reading the ticks -- so this
                     switch turns it on and says so.
      sl mode     -> the resting stop and nothing else. No target is fired;
                     the trade runs until the stop, a trail, or your click.

    The target % is counted from the break-even, so it is money in hand.
    */
    function exitModeOf(s) {
        return (s.bookTarget === true && (s.bookTargetPct > 0 || s.bookTargetRs > 0)) ? 'target' : 'sl';
    }
    app.get('/api/profitWarn', (req, res) => res.json({ warns: [...profitWarnByToken.values()] }));
    app.post('/api/profitWarn', (req, res) => {      // WAIT: off the screen in every window
        const token = Number(req.body && req.body.token);
        profitWarnByToken.delete(token);
        broadcast({ type: 'profit_warn_clear', token });
        res.json({ ok: true });
    });
    app.get('/api/exitMode', (req, res) => {
        const s = readGuardSettings();
        res.json({
            mode: exitModeOf(s), auto: s.bookTargetAuto, pct: s.bookTargetPct, rs: s.bookTargetRs,
            firstOrder: s.firstOrder, guardOn: s.guardOn !== false, netOfCharges: true
        });
    });
    app.post('/api/exitMode', (req, res) => {
        const { mode, pct } = req.body || {};
        // 10/12/2026, asked for: "need option to enter target %". The % can
        // be sent on its own, and it is kept even in sl mode, so the number
        // is ready the moment target mode is switched back on.
        if (mode != null && !['target', 'sl'].includes(mode)) {
            return res.status(400).json({ error: "mode must be 'target' or 'sl'" });
        }
        if (mode == null && pct == null) {
            return res.status(400).json({ error: 'send a mode, a pct, or both' });
        }
        const s = readGuardSettings();
        s.firstOrder = 'sl';                 // the stop is always the order that rests
        if (pct != null) {
            const v = Number(pct);
            if (!(v > 0 && v <= 200)) return res.status(400).json({ error: 'pct must be 1 to 200' });
            s.bookTargetPct = v;
        }
        const want = mode == null ? exitModeOf(s) : mode;
        if (want == 'target') {
            if (!(s.bookTargetPct > 0)) s.bookTargetPct = 10;
            s.bookTarget = true;
            s.guardOn = true;                // without the guard nothing fires the target
        } else {
            s.bookTarget = false;
        }
        try { fs.writeFileSync(GUARD_SETTINGS_FILE, JSON.stringify(s, null, 2)); }
        catch (e) { return res.status(500).json({ error: String(e.message || e) }); }
        console.log(want == 'target'
            ? `🎯 TARGET MODE: the stop rests at the exchange on every fill, and the app ${s.bookTargetAuto ? 'fires the sell' : 'only ALERTS (no sell)'} at`
              + ` +${s.bookTargetPct}% over the BREAK-EVEN, so the charges are covered. Guard switched on.`
            : `🛡 SL MODE: resting stop only. No target is fired; the trade runs until the stop,`
              + ` a trail or your own click.`);
        broadcast({ type: 'exit_mode', mode: want, auto: s.bookTargetAuto, pct: s.bookTargetPct, guardOn: s.guardOn !== false });
        res.json({ mode: exitModeOf(s), auto: s.bookTargetAuto, pct: s.bookTargetPct, rs: s.bookTargetRs,
            firstOrder: s.firstOrder, guardOn: s.guardOn !== false });
    });

    /*
    THE EXIT BOARD.

    Every way an open position can be closed, in ONE list, with the switch
    that governs each one. It exists because the exits were spread over
    guardSettings.json, noTrade.json and plain code constants, and there was
    no single screen that said what would sell a position and what would
    not. 30/11/2026: a 26250CE breakout ran +86% and was booked at +4%
    because bookTarget was on and trail was off -- two settings, two files,
    neither of them visible next to the other.

    `order` is the order they are actually checked in on a tick
    (onTick -> maybeTrail -> maybeTimeStop -> maybeBookTarget -> breach);
    the ones past that run outside the tick path. `where` says which POST
    edits it, and `fixed: true` means there is no switch on purpose -- the
    breach stop and the resting SL are the guard itself.
    */
    app.get('/api/exits', (req, res) => {
        const s = readGuardSettings();
        const nt = readNoTrade();
        const row = (o) => ({ fixed: false, where: 'guardSettings', ...o });
        /* With the guard switched off, every exit it drives is dead -- the
           board has to say so or it is a list of things that will not
           happen. Only the resting exchange SL, the trigger lines and your
           own hands are left. (04/12/2026) */
        const gOn = s.guardOn !== false;
        const GUARD_DRIVEN = new Set(['partial', 'trail', 'greenTrail', 'candleTrail', 'profitLock', 'profitLockAuto', 'lockAsk', 'timeStop1On', 'timeStop', 'bookTarget', 'bookTargetAuto', 'breach', 'hardEnforce']);
        // these rows are shown in the page's SL tab, the rest in its exits tab
        const SL_TAB = new Set(['stayAsk', 'autoExit', 'trail', 'greenTrail', 'candleTrail', 'profitLock', 'profitLockAuto', 'lockAsk', 'timeStop1On', 'timeStop', 'breach', 'restingSl']);
        const exits = [
                row({
                    id: 'stayAsk', order: 0, name: 'STAY or EXIT popup',
                    on: s.stayAsk,
                    num: [{ k: 'stayAskSec', v: s.stayAskSec, unit: 's waiting for STAY', min: 1, max: 60 },
                          { k: 'stayAskPct', v: s.stayAskPct, unit: '% fall in 4s', min: 1, max: 50 },
                          { k: 'stayRedSec', v: s.stayRedSec, unit: 's red after entry', min: 1, max: 60 }],
                    sells: 'everything, if you do not press STAY',
                    when: `price falls ${s.stayAskPct}% in 4s, or is still red ${s.stayRedSec}s after entry, and no STAY comes in ${s.stayAskSec}s`,
                    note: 'OFF = no popup and no exit by it. Runs in the open page, so it works even with the guard off',
                }),
                row({
                    id: 'autoExit', order: 0.5, name: 'auto exit on sell warnings',
                    on: s.autoExit,
                    num: [{ k: 'autoExitSec', v: s.autoExitSec, unit: 's of warnings', min: 5, max: 300 }],
                    sells: 'everything, if you do not press WAIT',
                    when: `3 or more sell warnings stay for ${s.autoExitSec}s in a row`,
                    note: 'OFF = the red box still shows, but nothing sells by itself. Runs in the open page',
                }),
                row({
                    id: 'partial', order: 1, name: 'partial at the resistance',
                    on: s.partialPct > 0, num: [{ k: 'partialPct', v: s.partialPct, unit: '%', max: 99 }],
                    sells: s.partialPct > 0 ? `${s.partialPct}% of the lot` : '—',
                    when: 'price reaches the immediate resistance above entry',
                    note: s.partialMode == 'app'
                        ? 'app-side: the exchange SL still covers the whole lot'
                        : 'rests as a real LIMIT; that half has no exchange-side stop',
                }),
                row({
                    id: 'trail', order: 2, name: 'trail the stop up the ladder',
                    on: s.trail === true, sells: 'nothing — moves the stop',
                    when: 'price clears a resistance rung by the option\'s own 1-minute median range',
                    note: 'the only exit that lets a winner run. Must be ON whenever book target is OFF, or nothing books the win. OFF = the stop stays put until you press TRAIL ↑ on the position',
                }),
                row({
                    id: 'greenTrail', order: 2.2, name: 'G-TRAIL — green candle trail',
                    on: s.greenTrail !== false,
                    num: [{ k: 'greenTrailPct', v: s.greenTrailPct, unit: '% locked', min: 0.5, max: 100 },
                          { k: 'greenTrailRoomPct', v: s.greenTrailRoomPct, unit: '% room', max: 100 }],
                    sells: 'nothing — moves the stop',
                    when: `profit passes +${s.greenTrailPct + s.greenTrailRoomPct}%: stop goes to entry +${s.greenTrailPct}%, then under each green 1m candle`,
                    note: 'only up. Same switch as the G-TRAIL chip at the bottom right',
                }),
                row({
                    id: 'candleTrail', order: 2.3, name: 'C-TRAIL — candle trail',
                    on: s.candleTrail === true,
                    sells: 'nothing — moves the stop',
                    when: 'each 1m candle closes: stop goes one tick under its low',
                    note: 'any colour of candle, only up. Same switch as the C-TRAIL chip at the bottom right',
                }),
                row({
                    id: 'profitLock', order: 2.5, name: s.profitLockAuto ? 'profit lock' : 'profit lock — alert only',
                    on: s.profitLock === true,
                    num: [{ k: 'profitLockAt', v: s.profitLockAt, unit: '% reached', max: 500 },
                          { k: 'profitLockTo', v: s.profitLockTo, unit: '% locked', max: 499 },
                          { k: 'profitLockStep', v: s.profitLockStep, unit: '% step', max: 500 }],
                    sells: s.profitLockAuto ? 'nothing — moves the stop' : 'nothing — only an alert',
                    when: `profit passes +${s.profitLockAt}%: ${s.profitLockAuto ? 'stop goes to' : 'alert, and one more alert if it falls back to'} entry +${s.profitLockTo}%${s.profitLockStep > 0 ? `, then again every +${s.profitLockStep}%, ${s.profitLockAt - s.profitLockTo}% behind` : ''}`,
                    note: s.profitLockAuto ? 'by itself, once per step, only up' : 'the stop is not moved. Box with SELL NOW and WAIT',
                }),
                row({
                    id: 'profitLockAuto', order: 2.6, name: 'profit lock moves the stop by itself',
                    on: s.profitLockAuto === true, num: [],
                    sells: 'nothing — moves the stop',
                    when: 'the profit lock level above is reached',
                    note: 'OFF = the profit lock is only an alert',
                }),
                row({
                    id: 'lockAsk', order: 3, name: 'ask me to lock profit',
                    on: s.lockAsk === true,
                    num: [{ k: 'lockFrom', v: s.lockFrom, unit: '% from', max: 200 },
                          { k: 'lockStep', v: s.lockStep, unit: '% step', max: 100 },
                          { k: 'lockBehind', v: s.lockBehind, unit: '% behind', max: 100 }],
                    sells: 'nothing by itself — needs your click',
                    when: `profit passes +${s.lockFrom}%, then every ${s.lockStep}%`,
                    note: 'asked 28 times on 30/11/2026 and was ignored 28 times',
                }),
                row({
                    id: 'timeStop1On', order: 4, name: 'time stop — half off',
                    on: s.timeStop !== false && s.timeStop1On !== false,
                    num: [{ k: 'timeStop1Sec', v: s.timeStop1Sec, unit: 's', max: 3600 },
                          { k: 'timeStop1Pct', v: s.timeStop1Pct, unit: '%', max: 100 }],
                    sells: 'half the position',
                    when: `${s.timeStop1Sec}s after entry and price is under entry +${s.timeStop1Pct}%`,
                    note: s.timeStop === false ? 'the time-stop master switch is off' : 'turn this off for breakouts: the first minute is often still red while the move builds',
                }),
                row({
                    id: 'timeStop', order: 5, name: 'time stop — all off',
                    on: s.timeStop !== false,
                    num: [{ k: 'timeStop2Sec', v: s.timeStop2Sec, unit: 's', max: 3600 }],
                    sells: 'everything left',
                    when: `${s.timeStop2Sec}s after entry and price is not above entry`,
                    note: 'master switch for both time stops. It passed the correct 15:08 entry on 30/11 and killed the one-minute-late entry — keep it on',
                }),
                row({
                    id: 'bookTarget', order: 6, name: s.bookTargetAuto ? 'book target' : 'book target — alert only',
                    on: s.bookTarget === true,
                    num: [{ k: 'bookTargetPct', v: s.bookTargetPct, unit: '%', max: 200 },
                          { k: 'bookTargetRs', v: s.bookTargetRs, unit: '₹', max: 1000000 }],
                    sells: s.bookTargetAuto ? 'everything' : 'nothing — only an alert',
                    when: `price touches +${s.bookTargetPct}%${s.bookTargetRs > 0 ? ` or the position is +₹${s.bookTargetRs}` : ''}, whichever first`,
                    note: 'made +₹15,843 on 30/11 scalps — and capped the 26250CE breakout at +4% of an +86% move. On for scalping, off for breakouts',
                }),
                row({
                    id: 'bookTargetAuto', order: 6.1, name: 'book target sells by itself',
                    on: s.bookTargetAuto === true, num: [],
                    sells: 'everything',
                    when: 'the book target above is reached',
                    note: 'OFF = the book target is only an alert',
                }),
                row({
                    id: 'breach', order: 7, name: `breach of the ${breachLabel(s)}`,
                    on: true, fixed: true,
                    sells: 'everything',
                    when: `price touches the level (${s.slMode} mode)`,
                    note: 'no switch, by design — this is the guard. Where it sits is set in the on fill box above',
                }),
                row({
                    id: 'restingSl', order: 8, where: null, fixed: true, on: s.firstOrder == 'sl',
                    name: 'resting SL at the exchange',
                    sells: 'everything',
                    when: 'the trigger is touched — works even if this app is dead',
                    note: s.firstOrder == 'sl'
                        ? 'the only real safety net. The on fill box above decides where it sits'
                        : `on-fill choice is "target", so the resting order is a +${s.targetPct}% LIMIT and there is NO exchange-side stop`,
                }),
                row({
                    id: 'hardEnforce', order: 9, where: 'noTrade', on: nt.hardEnforce !== false,
                    name: 'hard enforce',
                    num: [{ k: 'maxDayLoss', v: nt.maxDayLoss, unit: '₹ day loss', max: 1000000 }],
                    sells: 'the whole symbol',
                    when: `a position grows while the day loss is past ₹${Math.abs(nt.maxDayLoss)} or a lock is running`,
                    note: 'catches buys made from the Kite app directly. 9 of these on 30/11, average hold 7 seconds',
                }),
                row({
                    id: 'triggerSell', order: 10, where: null, fixed: true, on: true,
                    name: 'price trigger lines', sells: 'what the line says',
                    when: 'price crosses a trigger you drew on the chart',
                    note: 'per line, on the chart — not a global switch',
                }),
                row({
                    id: 'quickSell', order: 11, where: null, fixed: true, on: true,
                    name: 'your own hands', sells: 'S25 / S50 / S100, or exit all',
                    when: 'you click',
                    note: 'always available and never blocked',
                }),
        ];
        for (const e of exits) e.tab = SL_TAB.has(e.id) ? 'sl' : 'exits';
        res.json({
            at: new Date().toISOString(),
            settings: s,
            guardOn: gOn,
            exits: gOn ? exits : exits.map(e => GUARD_DRIVEN.has(e.id)
                ? { ...e, on: false, note: 'GUARD IS OFF — this cannot fire. ' + e.note }
                : e),
        });
    });

    /*
    The guard's breach level ("proposed SL") per token, for the orange guard
    line on the chart. Served straight from the guard's live state — same
    process now — and a dragged line is applied to the guard IMMEDIATELY
    (it used to wait up to one 15s refresh). Still persisted to
    breachOverride.json so a restart mid-trade keeps the dragged level
    instead of re-freezing it.
    */
    app.get('/api/breach', (req, res) => {
        const levels = {};
        for (const [t, lvl] of breachLevelByToken) {
            levels[t] = { level: lvl, tradingsymbol: breachSymbolByToken.get(t) || '' };
        }
        res.json({ levels });
    });
    app.post('/api/breach', (req, res) => {
        const token = Number(req.body && req.body.token), level = Number(req.body && req.body.level);
        if (!(token > 0) || !(level > 0)) return res.status(400).json({ error: "token and level required" });
        const lvl = +roundToTick(level).toFixed(2);
        let ov = {};
        try { ov = JSON.parse(fs.readFileSync(BREACH_OVERRIDE_FILE, 'utf8')); } catch (e) { }
        ov[token] = lvl;
        try { fs.writeFileSync(BREACH_OVERRIDE_FILE, JSON.stringify(ov, null, 2)); }
        catch (e) { return res.status(500).json({ error: String(e.message || e) }); }
        // live effect, not on the next refresh: the next tick is checked against it
        breachLevelByToken.set(token, lvl);
        writeGuardState();
        console.log(`✏️ breach level for ${breachSymbolByToken.get(token) || token} → ${lvl} (live)`);
        res.json({ token, level: lvl, applied: true });
    });

    /*
    ONE STOP, ONE DRAG (02/12/2026). The chart draws a single stop line, so a
    drag has to move the whole stop: the watched level AND every resting SL
    order onto the same price, in one call, so the two can never disagree.
    POST /api/breach still moves the level alone (it is the older API); this
    is what the chart posts to.

    Down is allowed here. raiseStopTo refuses a down-move on purpose -- the
    trail must never loosen by itself -- but a hand drag is a decision, and
    the only hard rule kept is that a stop must sit under the price.
    */
    app.post('/api/stop', async (req, res) => {
        const b = req.body || {};
        const token = Number(b.token);
        const price = Number(b.stop || b.level);
        if (!(token > 0) || !(price > 0)) return res.status(400).json({ error: 'token and stop required' });
        const want = +roundDownToTick(price).toFixed(2);
        if (!(want > 0)) return res.status(400).json({ error: 'that stop rounds to zero' });
        if (exitInProgressByToken.has(token)) return res.status(409).json({ error: 'this position is being exited' });
        if (trailInProgress.has(token)) return res.status(409).json({ error: 'the trail is moving this stop right now, try again' });
        const ltp = lastLtpByToken.get(token);
        if (ltp != null && !(want < ltp)) return res.status(400).json({ error: `a stop at ${want} is not under the price ${ltp}` });

        const sls = (guardRestingByToken.get(token) || []).filter(o => o.order_type == 'SL');
        const limit = roundDownToTick(want * 0.99);
        let moved = 0, failed = null;
        trailInProgress.add(token);   // keep the trail and collapseStops off this token
        try {
            for (const o of sls) {
                try {
                    await kite.modifyOrder('regular', o.order_id, {
                        order_type: 'SL', price: limit, trigger_price: want
                    });
                    o.trigger_price = want; o.price = limit;   // cache honest until the next refresh
                    moved++;
                } catch (err) {
                    failed = String(err.message || err);
                    console.log(err, `❌ /api/stop: SL ${o.order_id} refused`);
                }
            }
        } finally { trailInProgress.delete(token); }
        oneStopPrice(token, breachSymbolByToken.get(token) || '', want, 'dragged on the chart');
        const sym = breachSymbolByToken.get(token) || token;
        console.log(`✏️ one stop for ${sym} → ${want} (watched level + ${moved}/${sls.length} SL order${sls.length == 1 ? '' : 's'})`
            + (failed ? ` [exchange refused: ${failed}]` : ''));
        res.json({ token, stop: want, level: want, moved, orders: sls.length, failed, applied: true });
    });

    /*
    MANUAL TRAIL -- the same move maybeTrail makes, but on the user's click,
    and it works with the automatic trail ON or OFF. One difference on
    purpose: no clearance buffer. The automatic trail waits for price to
    clear a level by trailClearPct before trusting it; a click IS the trust,
    so the stop snaps to the highest ladder level under the current price
    (or to an explicit `stop` the caller sends). raiseStopTo keeps the two
    invariants either way: never down, never at or above the price.
    */
    app.post('/api/trail', async (req, res) => {
        const t = Number(req.body && req.body.token);
        if (!(t > 0)) return res.status(400).json({ error: 'token required' });
        const st = trailByToken.get(t);
        if (!st) return res.status(400).json({ error: 'no trail state for that position (was it bought before the app started?)' });
        if (trailInProgress.has(t)) return res.status(409).json({ error: 'the trail is moving this stop right now, try again' });
        if (exitInProgressByToken.has(t)) return res.status(409).json({ error: 'this position is being exited' });

        const ltp = lastLtpByToken.get(t);
        let want = Number(req.body && req.body.stop) || 0;
        if (!(want > 0)) {
            for (const L of st.ladder) {
                if (st.stop != null && L <= st.stop) continue;
                if (ltp != null && L < ltp) want = L;   // ladder is ascending: keep the highest
            }
            if (!(want > 0)) return res.status(400).json({ error: `no ladder level between the stop${st.stop != null ? ` ${st.stop}` : ''} and the price${ltp != null ? ` ${ltp}` : ''} yet` });
        }
        want = roundToTick(want);

        trailInProgress.add(t);
        try {
            const r = await raiseStopTo(t, want, { ltp, tag: 'MANUAL TRAIL', step: { manual: true } });
            if (!r.ok) return res.status(400).json({ error: r.why });
            const lockedPct = +(((want - st.entry) / st.entry) * 100).toFixed(1);
            console.log(`🪜 MANUAL TRAIL ${st.tradingsymbol}: stop ${r.prev == null ? '—' : r.prev} → ${want}`
                + ` (${lockedPct >= 0 ? '+' : ''}${lockedPct}% vs entry ${st.entry})`
                + (r.moved ? `, ${r.moved} SL order${r.moved > 1 ? 's' : ''} modified`
                           : `, app-side line only — no SL order resting`)
                + (r.failed ? ` [exchange refused: ${r.failed}]` : ''));
            broadcast({ type: 'trail', token: t, tradingsymbol: st.tradingsymbol, level: want, ltp,
                prev: r.prev, moved: r.moved, entry: st.entry, lockedPct, manual: true });
            broadcastTrail(t);
            res.json({ ok: true, stop: want, prev: r.prev, moved: r.moved, failed: r.failed, lockedPct });
        } finally {
            trailInProgress.delete(t);
        }
    });

    /*
    P&L history from tradeLog.json (the guard appends one record per closed
    trade): today's trades, per-symbol totals today, per-day totals.
    */
    app.get('/api/pnl', (req, res) => {
        let log = [];
        try { log = JSON.parse(fs.readFileSync(TRADE_LOG_FILE, 'utf8')); } catch (e) { }
        const today = dayjs().format('YYYY-MM-DD');
        const byDay = {};
        for (const t of log) {
            if (!byDay[t.date]) byDay[t.date] = { date: t.date, pnl: 0, trades: 0 };
            byDay[t.date].pnl += t.pnl || 0;
            byDay[t.date].trades++;
        }
        const todays = log.filter(t => t.date == today);
        const bySymbol = {};
        for (const t of todays) bySymbol[t.tradingsymbol] = (bySymbol[t.tradingsymbol] || 0) + (t.pnl || 0);
        res.json({
            today: todays,
            todayTotal: todays.reduce((s, t) => s + (t.pnl || 0), 0),
            bySymbol,
            days: Object.values(byDay).sort((a, b) => a.date < b.date ? 1 : -1),
            lock: lockInfo(),
            lastTrade: lastClosedTrade || (todays.length ? todays[todays.length - 1] : null)
        });
    });

    /*
    The full-page review the page throws up after every close: the trade
    itself (with its verdict) plus the day's trades and totals, so one
    request paints the whole thing. ?trade=last replays the last one.
    */
    app.get('/api/review', (req, res) => {
        let log = [];
        try { log = JSON.parse(fs.readFileSync(TRADE_LOG_FILE, 'utf8')); } catch (e) { }
        const today = dayjs().format('YYYY-MM-DD');
        const todays = log.filter(t => t.date == today);
        const trade = lastClosedTrade || (todays.length ? todays[todays.length - 1] : null);
        const bySymbol = {};
        for (const t of todays) bySymbol[t.tradingsymbol] = (bySymbol[t.tradingsymbol] || 0) + (t.pnl || 0);
        res.json({
            trade,
            today: todays,
            todayTotal: todays.reduce((s, t) => s + (t.pnl || 0), 0),
            bySymbol,
            wins: todays.filter(t => (t.pnl || 0) > 0).length,
            losses: todays.filter(t => (t.pnl || 0) < 0).length,
            // trades done against the day's cap (11/12/2026: "alos show
            // against decison of 10 trades how much i traded")
            count: tradeCount(),
            lock: lockInfo()
        });
    });

    /*
    The lockout. GET to poll it; POST {action:'clear'} to override it by
    hand (logged, because overriding it is the mistake it exists to stop),
    POST {minutes:n} to lock yourself out deliberately.
    */
    /*
    The no-trade checklist, as the page paints it on load: every rule with
    pass/fail and the number behind it. Optional ?premium= &tradingsymbol=
    also evaluate the two instrument-specific rules for what you are about
    to buy.
    */
    app.get('/api/regime', (req, res) => res.json({ ...spotRegime(), part: participation() }));

    /*
    Setup alerts: today's fires newest first, plus the live settings. Alert
    only -- there is no buy route for these on purpose.
    */
    app.get('/api/setupAlerts', (req, res) => {
        const today = dayjs().format('YYYY-MM-DD');
        const rows = readSetupLog().filter(r => !req.query.today || r.date == today);
        res.json({ settings: readSetupCfg(), fires: rows.length, alerts: rows.slice(-40).reverse() });
    });

    app.post('/api/setupAlerts', (req, res) => {
        const cur = readSetupCfg(), next = { ...cur };
        const RANGE = { cooldownMin: [0, 240], minRR: [0, 10], minTouches: [1, 5],
                        breakClearPct: [0, 5], wickPct: [0, 5] };
        for (const k of Object.keys(SETUP_DEFAULTS)) {
            if (!(k in req.body)) continue;
            if (typeof SETUP_DEFAULTS[k] == 'boolean') { next[k] = !!req.body[k]; continue; }
            // minRRByKind is a map, not a number -- Number({}) is NaN, which would 400
            if (SETUP_DEFAULTS[k] && typeof SETUP_DEFAULTS[k] == 'object') {
                const body = req.body[k];
                if (!body || typeof body != 'object') return res.status(400).json({ error: `${k} must be an object` });
                const map = {};
                for (const [kind, raw] of Object.entries(body)) {
                    if (!SETUP_KINDS.includes(kind)) return res.status(400).json({ error: `${k}: unknown kind ${kind}` });
                    const n = Number(raw);
                    if (!Number.isFinite(n) || n < 0 || n > 10) return res.status(400).json({ error: `${k}.${kind} must be 0-10` });
                    map[kind] = n;
                }
                next[k] = map;
                continue;
            }
            const v = Number(req.body[k]);
            if (!Number.isFinite(v)) return res.status(400).json({ error: `${k} must be a number` });
            const [lo, hi] = RANGE[k] || [-Infinity, Infinity];
            if (v < lo || v > hi) return res.status(400).json({ error: `${k} must be ${lo}-${hi}` });
            next[k] = v;
        }
        try { fs.writeFileSync(SETUP_FILE, JSON.stringify(next, null, 2)); }
        catch (e) { return res.status(500).json({ error: String(e.message || e) }); }
        console.log(`🔔 setup alerts: ${next.enabled ? 'on' : 'off'}, min ${next.minRR}R, `
            + `cooldown ${next.cooldownMin}m, ≥${next.minTouches} touches`);
        res.json(next);
    });

    /*
    The open profit-lock questions. The page polls this on boot, because a
    reload loses the WebSocket 'lock_ask' that first raised them -- and an
    unanswered question is exactly the thing that must survive a refresh.
    */
    app.get('/api/lockProfit', (req, res) => {
        const g = readGuardSettings();
        res.json({
            enabled: g.lockAsk, from: g.lockFrom, step: g.lockStep, behind: g.lockBehind,
            asks: [...lockAskByToken.keys()].map(t => lockAskInfo(t)).filter(Boolean),
            answered: [...lockRungByToken.entries()].map(([token, rung]) => ({ token, rung }))
        });
    });

    app.post('/api/lockProfit', async (req, res) => {
        const token = Number(req.body && req.body.token);
        const action = String((req.body && req.body.action) || '');
        if (!(token > 0)) return res.status(400).json({ error: 'token required' });
        if (!['lock', 'dismiss'].includes(action)) {
            return res.status(400).json({ error: "action must be 'lock' or 'dismiss'" });
        }
        try {
            const r = await answerLockAsk(token, action);
            if (!r.ok) return res.status(409).json(r);
            res.json(r);
        } catch (e) {
            console.log(e, '\u274c /api/lockProfit failed');
            res.status(500).json({ error: String(e.message || e) });
        }
    });

    app.get('/api/ruleGuard', (req, res) => {
        res.json(ruleGuard ? ruleGuard.status() : { enabled: false, why: 'not started' });
    });

    app.get('/api/noTrade', (req, res) => {
        const premium = req.query.premium != null ? Number(req.query.premium) : undefined;
        // autoRun rides along: the page polls this every 15s, so the chip
        // that says whether anything is actually buying stays honest
        res.json({ ...noTradeChecks({ premium, tradingsymbol: req.query.tradingsymbol }), autoRun: autoRunState() });
    });

    /*
    EVERY RULE, IN ONE PLACE -- what the RULES tab on the chart page prints.

    The rules were spread over four files (noTrade.json, guardSettings.json,
    autoTrade.json and confidence.js) and three of them had no screen at all,
    so the only way to read a rule was to open the file. Each block below is
    read LIVE from the same function the live path uses, never from a copy, so
    the tab cannot show a rule that is not the one being enforced.
    */
    app.get('/api/rules', (req, res) => {
        try {
            const g = readGuardSettings();
            const autoRun = autoRunState();
            const nt = readNoTrade();
            const gate = noTradeChecks({});
            const ap = require('./autoPilot.js');
            const apCfg = ap.readCfg();
            const conf = require('./confidence.js');

            const gates = gate.checks.map(c => ({
                code: c.code, label: c.label,
                // hard = the gate refuses the order; soft = it only colours the row
                hard: !!c.hard,
                never: NEVER_WAIVED.includes(c.code),
                // a money brake: warns and offers 1/4, never silently waived
                money: MONEY_RULES.includes(c.code),
                blindWaive: !NO_BLIND_WAIVE.includes(c.code),
                waivedFor: Object.keys(WAIVED_BY_KIND).filter(k => WAIVED_BY_KIND[k].includes(c.code)),
                theory: RULE_THEORY[c.code] || null,
            }));

            res.json({
                asOf: dayjs().format('YYYY-MM-DD HH:mm:ss'),
                candleCount: CANDLE_COUNT,
                basisLabel: breachLabel(g),
                autoRun,
                stop: {
                    mode: g.slMode, slPct: g.slPct, slMaxPct: g.slMaxPct,
                    partialPct: g.partialPct, partialMode: g.partialMode,
                    trail: g.trail, levelGapPct: g.levelGapPct, levelMaxPct: g.levelMaxPct,
                    firstOrder: g.firstOrder, targetPct: g.targetPct,
                    bookTarget: g.bookTarget, bookTargetPct: g.bookTargetPct, bookTargetRs: g.bookTargetRs,
                    riskPctOfCapital: nt.riskPctOfCapital,
                    // the ask-to-lock ladder: rungs and the stop offered at each
                    lockAsk: g.lockAsk, lockFrom: g.lockFrom,
                    lockStep: g.lockStep, lockBehind: g.lockBehind,
                    lockRungs: g.lockAsk
                        ? [0, 1, 2, 3, 4].map(i => {
                            const rung = +(g.lockFrom + i * g.lockStep).toFixed(2);
                            return { at: rung, lock: +(rung - g.lockBehind).toFixed(2) };
                        })
                        : [],
                },
                gates, noTrade: nt,
                waivers: WAIVED_BY_KIND, neverWaived: NEVER_WAIVED,
                moneyRules: MONEY_RULES, noBlindWaive: NO_BLIND_WAIVE,
                autopilot: apCfg,
                confidence: {
                    live: false,        // built and measured, not wired into the gate yet
                    base: conf.BASE, factors: conf.FACTORS, grades: conf.GRADES,
                    breakable: conf.BREAKABLE, unbreakable: conf.UNBREAKABLE,
                },
            });
        } catch (e) { res.status(500).json({ error: String(e.message || e) }); }
    });

    /*
    Tune the thresholds (noTrade.json). Every key is optional; what you send
    is merged over the current file and applies to the very next check -- no
    restart. Deliberately permissive about values: they are your rules, the
    point is only that they exist and are enforced.
    */
    /*
    Restart the trade cap from now (or from an explicit HH:MM:SS), without
    touching the day-loss or streak brakes. `{ clear: true }` puts the count
    back on the whole day.
    */
    app.post('/api/countFrom', (req, res) => {
        const sIn = readNoTrade();
        const body = req.body || {};
        if (body.clear) {
            delete sIn.countFrom; delete sIn.countFromDate;
            writeNoTrade(sIn);
            console.log('↩ trade count back to the full day');
            return res.json(noTradeChecks());
        }
        let at = String(body.at || '').trim();
        if (at) {
            if (!/^\d{1,2}:\d{2}(:\d{2})?$/.test(at)) return res.status(400).json({ error: 'at must be HH:MM or HH:MM:SS' });
            if (at.length <= 5) at += ':00';
            at = at.padStart(8, '0');
        } else {
            at = dayjs().format('HH:mm:ss');
        }
        sIn.countFrom = at;
        sIn.countFromDate = dayjs().format('YYYY-MM-DD');
        writeNoTrade(sIn);
        console.log(`🔄 trade cap restarted: ${sIn.maxTradesPerDay} trades counting from ${at} (day-loss and streak brakes untouched)`);
        res.json(noTradeChecks());
    });

    app.post('/api/noTrade', (req, res) => {
        const s = readNoTrade();
        const body = req.body || {};
        for (const k of Object.keys(NO_TRADE_DEFAULTS)) {
            if (body[k] == null) continue;
            if (typeof NO_TRADE_DEFAULTS[k] == 'boolean') s[k] = !!body[k];
            else if (typeof NO_TRADE_DEFAULTS[k] == 'number') {
                const v = Number(body[k]);
                if (!isFinite(v) || v < 0) return res.status(400).json({ error: `${k} must be a number ≥ 0` });
                s[k] = v;
            } else {
                if (hhmmToMin(body[k]) == null) return res.status(400).json({ error: `${k} must be HH:MM` });
                s[k] = String(body[k]).trim();
            }
        }
        writeNoTrade(s);
        console.log('⛔ no-trade rules updated:', JSON.stringify(s));
        res.json(noTradeChecks());
    });

    /*
    Date-wise trade analysis: one abstract per day saying what went wrong
    and why, the lessons ranked by what they cost, and the across-days view
    of which mistake repeats. Reads tradeLog.json only -- safe to hit any
    time, including while a position is open.
    */
    app.get('/api/analysis', (req, res) => {
        try { res.json(analyseAll()); }
        catch (e) { res.status(500).json({ error: String(e.message || e) }); }
    });

    /*
    THE CHATS TAB: the Claude chats of this folder, saved by chatLog.js in a
    child process. Saved every 15 min so none is lost, and at most every 15 s
    while someone is reading. The paper app only reads.
    */
    const chatLog = require('./chatLog.js');
    let chatSaving = null, chatSavedAt = 0;
    function saveChats() {
        if (MOCK || chatSaving || Date.now() - chatSavedAt < 15000) return chatSaving || Promise.resolve();
        chatSaving = new Promise(done => require('child_process').execFile(process.execPath,
            [path.join(__dirname, 'chatLog.js')], { timeout: 60000 }, (e, out, err) => {
                if (e || err) console.log('⚠️ chats not saved —', String((e && e.message) || err).slice(0, 200));
                chatSavedAt = Date.now(); chatSaving = null; done();
            }));
        return chatSaving;
    }
    setTimeout(saveChats, 60000).unref();
    setInterval(saveChats, 15 * 60000).unref();
    const chatFile = async (req, res, name, empty) => {
        res.set('Cache-Control', 'no-store');
        if (!chatLog.mayRead(req)) return res.status(403).json({ error: 'chats open only on this computer, your home network or Tailscale' });
        await saveChats();
        try { return JSON.parse(await fs.promises.readFile(path.join(chatLog.OUT, name), 'utf8')); }
        catch (e) {
            if (e.code != 'ENOENT') return void res.status(500).json({ error: 'the saved chat could not be read' });
            if (empty) return empty;
            res.status(404).json({ error: 'no such chat' });
        }
    };
    app.get('/api/chats', async (req, res) => {
        const list = await chatFile(req, res, 'index.json', []);
        if (list) res.json(list);
    });
    // ?have=N: the page already shows N messages, send nothing if there are no more
    app.get('/api/chats/:id', async (req, res) => {
        if (!chatLog.ID_RE.test(req.params.id)) return res.status(400).json({ error: 'bad chat id' });
        const c = await chatFile(req, res, `${req.params.id}.json`);
        if (!c) return;
        res.json({ id: c.id, title: c.title, count: c.msgs.length,
            msgs: Number(req.query.have) == c.msgs.length ? null : c.msgs });
    });

    /*
    THE WIDE-STOP LOG, AND WHETHER AUTO RUN WAS ON.

    `autoRun` here is the state right now; every row carries the state at
    the time it was written, so an old refusal cannot be re-read as if auto
    run had always been in today's position. `?date=YYYY-MM-DD` narrows it.
    */
    app.get('/api/slwideLog', (req, res) => {
        const nt = readNoTrade();
        let rows = readSlwideLog();
        if (req.query.date) rows = rows.filter(r => r.date == req.query.date);
        const count = k => rows.filter(r => r.event == k).length;
        res.json({
            autoRun: autoRunState(),
            maxStopPct: nt.maxStopPct, maxStopAsk: nt.maxStopAsk,
            maxStopAskSec: nt.maxStopAskSec, maxStopAskBand: nt.maxStopAskBand,
            total: rows.length,
            refused: count('refused'), asked: count('asked'), taken: count('taken'),
            rows: rows.slice(-200).reverse(),
        });
    });

    /*
    THE WARNING AND ALERT LOG.

    Everything the app shouted, kept on disk instead of in a console that
    gets rotated away. `?date=YYYY-MM-DD` for one day, `?level=alert|warn|
    reject|lock|alert-dropped` for one severity, `?q=26400CE` to search the
    text, `?limit=n` for how many (newest last, same order as the file).
    `totals` counts the whole day, not only the rows shown.
    */
    app.get('/api/warnLog', async (req, res) => {
        const out = warnLog.readWarn({
            date: req.query.date, level: req.query.level, q: req.query.q,
            limit: Math.min(Number(req.query.limit) || 200, 2000),
        });
        /* channel state alongside the rows: an empty alert list means one of
           two very different things, and this says which. */
        let channel = null;
        try { channel = await alertStatus(); } catch (e) { channel = { why: String(e.message || e) }; }
        res.json({ autoRun: autoRunState(), channel, ...out });
    });

    /* every sound the page makes, with its reason (21/12/2026: "why sound
       reason?? its not logged properly"). One line per beep in beepLog.jsonl. */
    const BEEP_FILE = dataFile('beepLog.jsonl');
    app.post('/api/beepLog', (req, res) => {
        const b = req.body || {};
        const row = { at: new Date().toISOString(), t: dayjs().format('HH:mm:ss'),
                      why: String(b.why || 'no reason').slice(0, 300),
                      off: b.off || null, silent: !!b.silent };
        try { fs.appendFileSync(BEEP_FILE, JSON.stringify(row) + '\n'); } catch (e) { }
        res.json({ ok: true });
    });
    app.get('/api/beepLog', (req, res) => {
        let rows = [];
        try { rows = fs.readFileSync(BEEP_FILE, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch (e) { }
        const day = req.query.date || dayjs().format('YYYY-MM-DD');
        rows = rows.filter(r => r.at && dayjs(r.at).format('YYYY-MM-DD') == day).reverse();
        res.json({ date: day, count: rows.length, rows: rows.slice(0, Math.min(Number(req.query.limit) || 200, 2000)) });
    });

    app.get('/api/lock', (req, res) => res.json(lockInfo()));

    app.get('/api/sounds', (req, res) => res.json(readSounds()));
    app.post('/api/sounds', (req, res) => {
        try { res.json(writeSounds(req.body || {})); }
        catch (e) { res.status(500).json({ error: String(e.message || e) }); }
    });

    // OI short-covering signal: settings, the log, and whether it actually pays
    app.get('/api/oiSignals', (req, res) => res.json(readOiCfg()));
    app.post('/api/oiSignals', (req, res) => {
        const body = req.body || {};
        const s = readOiCfg();
        const num = { lookMin: [1, 60], oiDropPct: [0.1, 50], pxUpPct: [0.1, 50],
                      cooldownMin: [0, 240], minRR: [0, 10], quantity: [0, 10000],
                      clearOiDropPct: [0.1, 90], clearPxUpPct: [0.1, 90],
                      clearOpenMin: [0, 120],
                      slowLookMin: [0, 85], slowOiDropPct: [0.1, 90], slowPxUpPct: [0.1, 500],
                      watchAtm: [0, 10], writersLookMin: [1, 85], writersOiUpPct: [0.1, 500],
                      writersPxDownPct: [0.1, 90], exitAfterMin: [0, 120] };
        for (const k of Object.keys(OI_DEFAULTS)) {
            if (!(k in body)) continue;
            if (k == 'enabled' || k == 'autoBuy' || k == 'clearNeedRR' || k == 'blockWriters' || k == 'autoBuyClearOnly') { s[k] = !!body[k]; continue; }
            if (k == 'watchIndices') {
                const v = [].concat(body[k] || []).map(String).filter(x => INDICES[x]);
                s[k] = v; continue;
            }
            if (!num[k]) continue;
            const v = Number(body[k]);
            const [lo, hi] = num[k];
            if (!(v >= lo && v <= hi)) return res.status(400).json({ error: `${k} must be ${lo}-${hi}` });
            s[k] = v;
        }
        writeOiCfg(s);
        console.log(`📉 OI signal settings: ${s.enabled ? 'on' : 'off'}, autoBuy ${s.autoBuy ? 'ON — real orders' : 'off (alert only)'}, `
            + `OI ≤ -${s.oiDropPct}% with price ≥ +${s.pxUpPct}% over ${s.lookMin}m, cooldown ${s.cooldownMin}m, min ${s.minRR}R, qty ${s.quantity || 'one lot'}`);
        res.json(s);
    });
    /*
    The point of the log: answer "does OI-drop-and-price-up pay?" from this
    account's own fires rather than from one day of backtest. Grouped by
    horizon because a signal can be right at +10 minutes and wrong at +30.
    */
    app.get('/api/oiLog', (req, res) => {
        const rows = readOiLog();
        const date = req.query.date;
        const use = date ? rows.filter(r => r.date == date) : rows;
        const stats = {};
        for (const h of [5, 10, 15, 30]) {
            const v = use.map(r => r['fwd' + h + 'Pct']).filter(x => x != null);
            stats['h' + h] = v.length ? {
                n: v.length,
                avgPct: +(v.reduce((a, b) => a + b, 0) / v.length).toFixed(2),
                winPct: +((v.filter(x => x > 0).length / v.length) * 100).toFixed(0)
            } : { n: 0, avgPct: null, winPct: null };
        }
        res.json({
            rows: use.slice(-200).reverse(),
            fires: use.length,
            taken: use.filter(r => r.bought).length,
            skipped: use.filter(r => r.skipped).length,
            avgRR: (() => { const v = use.map(r => r.rr).filter(x => x != null);
                return v.length ? +(v.reduce((a, b) => a + b, 0) / v.length).toFixed(2) : null; })(),
            stats, settings: readOiCfg()
        });
    });

    // "is anything open right now with no resting SELL?"
    app.get('/api/unprotected', (req, res) => res.json({ list: unprotectedList() }));

    /*
    The level ladder per open position: what is resting at the resistance,
    where the stop is now, and every step it has already taken. The chart
    draws these, so "the stop moved" is visible rather than inferred.
    */
    app.get('/api/levels', async (req, res) => {
        const token = Number(req.query.token);
        if (token > 0 && !trailByToken.has(token)) {
            // not in a trade on this token: show the levels as they stand now
            try {
                const lv = await computeLevels(token);
                const s = readGuardSettings();
                const px = Number(req.query.price) || null;
                const r = px ? pickResistance(lv, px, s, null) : null;
                const st = px ? plannedStop(px, lv, s, breachNow(token)) : null;
                return res.json({ token, live: false, levels: lv,
                    resistance: r, support: px ? pickSupport(lv, px) : null,
                    plannedStop: st,
                    rr: (r && st && st.stop < px) ? +((r.price - px) / (px - st.stop)).toFixed(2) : null });
            } catch (e) { return res.status(500).json({ error: String(e.message || e) }); }
        }
        if (token > 0) return res.json({ token, live: true, ...trailInfo(token) });
        res.json({ live: true, positions: [...trailByToken.keys()].map(t => trailInfo(t)) });
    });

    // risk preview for a prospective entry: ?price=&quantity=[&firstOrder=]
    app.get('/api/risk', async (req, res) => {
        const price = Number(req.query.price), quantity = parseInt(req.query.quantity, 10);
        if (!(price > 0) || !(quantity > 0)) return res.status(400).json({ error: 'price and quantity required' });
        try {
            res.json(await riskPreview({ price, quantity, firstOrder: req.query.firstOrder, token: req.query.token }));
        } catch (e) { res.status(500).json({ error: String(e.message || e) }); }
    });
    app.post('/api/lock', (req, res) => {
        const { action, minutes, why } = req.body || {};
        /*
        The clear button was the hole in the whole scheme: one click, no
        condition, no record, and the lock was gone -- which is the
        impulse itself, just with a confirmation step. It now needs the
        last closed trade to have been ultra positive, and says the number
        when it refuses so the answer is arguable with data, not with
        feeling. 423 (locked) so the page can show it as a refusal rather
        than a bug.
        */
        if (action == 'clear') {
            if (!lockInfo().locked) return res.json(lockInfo());
            if (breakIsOn()) {
                const why = `compulsory ${BREAK_MIN} min break — ${Math.ceil(breakLeftMs() / 1000)}s left`;
                console.log(`⏸️ dashboard tried to clear the lock — refused, ${why}`);
                return res.status(423).json({ ...lockInfo(), error: why });
            }
            const ultra = ultraPositive(lastClosedTrade);
            if (!ultra.ultra) {
                console.log(`🔒 dashboard tried to clear the lock — refused, ${ultra.why}`);
                return res.status(423).json({ ...lockInfo(), error: ultra.why, ultra });
            }
            unlockTrading(`dashboard — ${ultra.why}`);
            return res.json({ ...lockInfo(), ultra });
        }
        const m = Number(minutes) || LOCKOUT_MIN;
        if (!(m > 0 && m <= 240)) return res.status(400).json({ error: "minutes must be 1-240" });
        lockTrading(m, why || 'locked by hand');
        res.json(lockInfo());
    });

    /*
    Guard status for the dashboard header. The guard is part of this process
    now, so it is online whenever the page can reach this endpoint at all --
    what is worth reporting is how many positions it is watching, and whether
    an old standalone guard is still running and would double up on the next
    fill.
    */
    app.get('/api/guard', (req, res) => {
        const watching = [...guardPositionByToken.keys()].map(t => ({
            token: t,
            tradingsymbol: breachSymbolByToken.get(t) || '',
            level: breachLevelByToken.get(t) != null ? breachLevelByToken.get(t) : null,
            resting: (guardRestingByToken.get(t) || []).length
        }));
        res.json({
            builtIn: true,
            on: guardIsOn(),          // false = resting SL only, nothing acts on its own
            simpleGuard: { status: 'online', builtIn: true, restarts: 0, since: guardStartedAt },
            watching,
            settings: readGuardSettings(),
            duplicates: rivalGuardsOnline   // non-empty = a rival guard process is still up
        });
    });

    /*
    Spot-level conditional BUY/SELL triggers.
    */
    app.get('/api/triggers', (req, res) => res.json({ triggers: spotTriggers }));

    app.post('/api/trigger', (req, res) => {
        const { direction, level, tradingsymbol, exchange, token, quantity, index, action, watch, firstOrder } = req.body;
        const act = action || 'buy';
        const wat = watch == 'option' ? 'option' : 'spot';   // default keeps the old spot behaviour
        // only a BUY produces a fill, so only a BUY can say what to rest on it
        const fo = act == 'buy' && ['target', 'sl'].includes(firstOrder) ? firstOrder : null;
        const lvl = Number(level), qty = parseInt(quantity, 10) || 0;
        const idx = INDICES[index];
        if (!['above', 'below'].includes(direction) || !['buy', 'sell', 'exitall'].includes(act) || !lvl || !idx) {
            return res.status(400).json({ error: "index, action, direction, level required" });
        }
        // 'exitall' needs no instrument — it dumps every long at fire time
        if (act != 'exitall' && (!tradingsymbol || !exchange || !token)) {
            return res.status(400).json({ error: "tradingsymbol, exchange, token required" });
        }
        if (act == 'buy' && qty <= 0) return res.status(400).json({ error: "quantity required for buy trigger" });
        /*
        Arming a BUY is an entry decision too -- gated now and again at fire
        time. The wide-stop question is NOT asked here: the second gate runs
        minutes later with nobody watching, so a wide stop confirmed at arm
        time would be a yes to a price that no longer exists.

        Nothing is asked on this path any more. A tape-opinion veto is only
        a warning on a level buy, and since 01/12/2026 a money brake is a
        warning too -- it arms the trigger at QUARTER quantity instead of
        refusing it. Only a naked position or the price floor (LEVEL_HARD)
        stops the arm.
        */
        let armWarn = null;
        let quarterArmed = false;
        if (act == 'buy') {
            const g = noTradeChecks({ premium: wat == 'option' ? lvl : undefined, tradingsymbol });
            const hard = levelHardBlockers(g);
            if (hard.length) {
                console.log(`⛔ level BUY trigger refused: ${hard.map(b => `${b.label} — ${b.detail}`).join(' | ')}`);
                return res.status(423).json({
                    error: `⛔ NO TRADE: ${hard.map(b => b.label).join(' | ')}`,
                    blockers: hard, lock: g.lock, autoRun: autoRunState()
                });
            }
            if (g.blocked) {
                armWarn = g.blockers.map(b => b.label).join(' | ');
                console.log(`⚠️ level BUY trigger armed OVER A WARNING — `
                    + g.blockers.map(b => `${b.label} — ${b.detail}`).join(' | '));
                const money = levelMoneyBlockers(g);
                if (money.length) {
                    quarterArmed = true;
                    console.log(`‼️ level BUY trigger: MONEY BRAKE OVERRULED — `
                        + money.map(b => b.label).join(' | ')
                        + ` — arming at FULL quantity: the size is yours, not the gate's`);
                }
            }
        }
        // 'exitall' spans every long, so there is no single option price to watch
        if (wat == 'option' && act == 'exitall') {
            return res.status(400).json({ error: "exitall can only be watched on the spot" });
        }
        const trig = {
            id: trigSeq++, index, spotToken: idx.spotToken, action: act, direction, level: lvl,
            watch: wat,
            watchToken: wat == 'option' ? Number(token) : Number(idx.spotToken),
            tradingsymbol: act == 'exitall' ? 'ALL LONGS' : tradingsymbol,
            exchange: act == 'exitall' ? '' : exchange,
            token: act == 'exitall' ? 0 : Number(token),
            quantity: qty, // sell/exitall use live position qty at fire time
            firstOrder: fo, // null = whatever guardSettings.json says at fill time
            quarter: quarterArmed, // true = a money brake was overruled; size is NOT cut, only logged
            warn: armWarn, // rules that said no at arm time -- warning only, it still armed
            created: new Date().toISOString()
        };
        spotTriggers.push(trig);
        saveTriggers();
        subscribeTriggerTokens();
        const onWhat = wat == 'option' ? `${trig.tradingsymbol} price` : `${index} spot`;
        console.log(`🎯 trigger #${trig.id}: ${act.toUpperCase()} ${act == 'buy' ? qty + ' ' : ''}${trig.tradingsymbol} if ${onWhat} ${direction} ${lvl}` +
            (fo ? ` → ${fo.toUpperCase()} first on fill` : '') +
            (trig.quarter ? ' — veto overruled at arm: fires at FULL quantity, nothing is cut' : '')
            + (armWarn ? ` — ⚠ over a warning: ${armWarn}` : ''));
        res.json({ id: trig.id, trigger: trig, warn: armWarn });
    });

    app.delete('/api/trigger/:id', (req, res) => {
        const id = Number(req.params.id);
        const before = spotTriggers.length;
        spotTriggers = spotTriggers.filter(t => t.id != id);
        if (before != spotTriggers.length) { saveTriggers(); console.log(`🗑 trigger #${id} cancelled`); }
        res.json({ removed: before - spotTriggers.length });
    });

    /*
    Move an armed trigger's level. Nothing else about it changes.

    03/12/2026 ("buy at a position in chart cant be draged or canclled").
    The chart drew every armed trigger as a line, but that line was only a
    picture: the level was fixed when the trigger was armed, and the only
    way to change it was to cancel and arm again. That loses the id, and it
    re-runs the entry gates -- so a level the gates once passed could come
    back refused. Dragging the line now calls this instead.

    The arm-time gates are NOT re-run here on purpose. They passed when the
    trigger was armed, a level move is not a fresh entry decision, and the
    real decision is taken again at fire time anyway.
    */
    app.patch('/api/trigger/:id', (req, res) => {
        const id = Number(req.params.id);
        const t = spotTriggers.find(x => x.id == id);
        if (!t) return res.status(404).json({ error: `trigger #${id} is gone — it fired or was cancelled` });
        const lvl = Number(req.body && req.body.level);
        if (!(lvl > 0)) return res.status(400).json({ error: "level must be a price above 0" });
        const was = t.level;
        t.level = lvl;
        saveTriggers();
        console.log(`✏️ trigger #${id}: level ${was} → ${lvl} (dragged on the chart)`);
        res.json({ id, trigger: t, was });
    });

    /*
    Place or modify THE resting SELL order for a symbol.
    mode 'target' -> SELL LIMIT at price
    mode 'sl'     -> SELL SL with trigger_price (+ limit price, default 1% under trigger)
    If a resting SELL already exists it is MODIFIED (never a second order).
    */
    app.post('/api/order', async (req, res) => {
        try {
            const { tradingsymbol, exchange, mode, price, trigger_price } = req.body;
            if (!tradingsymbol || !mode) return res.status(400).json({ error: "tradingsymbol and mode required" });

            const [positions, orders] = await Promise.all([kite.getPositions(), kite.getOrders()]);
            const pos = (positions.net || []).find(p => p.tradingsymbol == tradingsymbol && p.quantity > 0);
            if (!pos) return res.status(400).json({ error: `no open long position in ${tradingsymbol}` });

            const restingAll = orders.filter(o =>
                o.tradingsymbol == tradingsymbol && o.transaction_type == "SELL" &&
                RESTING_ORDER_STATUSES.includes(o.status)
            );
            /*
            NEVER CROSS THE TWO (02/12/2026). This used to modify EVERY
            resting SELL into whatever mode was asked, so setting a target
            on a position whose stop was resting turned the SL itself into
            a plain LIMIT -- the stop silently stopped existing. A target
            now only ever touches resting LIMIT orders, and a stop only
            ever touches resting SL orders.
            */
            const resting = restingAll.filter(o =>
                mode == 'target' ? o.order_type == 'LIMIT' : o.order_type == 'SL');

            let params;
            if (mode == 'target') {
                if (!price) return res.status(400).json({ error: "price required for target" });
                params = { order_type: "LIMIT", price: roundToTick(Number(price)), trigger_price: 0 };
            } else if (mode == 'sl') {
                if (!trigger_price) return res.status(400).json({ error: "trigger_price required for sl" });
                const trig = roundToTick(Number(trigger_price));
                const lim = roundToTick(price ? Number(price) : trig * 0.99);
                params = { order_type: "SL", trigger_price: trig, price: lim };
            } else {
                return res.status(400).json({ error: "mode must be target or sl" });
            }

            if (resting.length > 0) {
                const results = [];
                for (const o of resting) {
                    await kite.modifyOrder("regular", o.order_id, params);
                    results.push(o.order_id);
                }
                console.log(`✏️ chartApp modified ${results.join(',')} for ${tradingsymbol} -> ${mode} ${JSON.stringify(params)}`);
                return res.json({ action: "modified", order_ids: results, params });
            }

            const orderIds = await placeOrderInFreezeChunks(kite, {
                exchange: exchange || pos.exchange,
                tradingsymbol,
                transaction_type: "SELL",
                quantity: Math.abs(pos.quantity),
                product: "NRML",
                validity: "DAY",
                tag: "CHARTAPP",
                ...params
            }, lotSizeByToken.get(Number(pos.instrument_token)));

            console.log(`🆕 chartApp placed ${mode} for ${tradingsymbol}: ${orderIds.join(',')}`);
            res.json({ action: "placed", order_ids: orderIds, params });

        } catch (e) {
            console.log(e, "❌ /api/order");
            res.status(500).json({ error: String(e.message || e) });
        }
    });

    /*
    THE FREE TARGET LINE (02/12/2026, asked for in these words: "i need a
    resting target line of freely available and could be placed. deffault
    at 1.5x", "draggable and settable").

    The page draws a teal target line on every open position whether a
    target is resting or not -- at 1.5x the fill price by default -- and
    drops it here with a price and a fraction of the quantity.

    Two things this has to get right, because the exchange will not:
      1. ONE TARGET, ONE ORDER. Same rule as the stop. Extra LIMIT orders
         are cancelled, the biggest is modified to the asked price.
      2. THE RESTING SELL CAN NEVER BE MORE THAN WHAT IS HELD. A stop for
         the whole lot plus a target for the whole lot is a naked short at
         the exchange. So a target on part of the lot shrinks the stop to
         the rest (mergeStops does that sum), and a target on the WHOLE lot
         cancels the resting stop -- which leaves the app-side breach level
         as the only stop, exactly like the "on fill -> Target" mode. The
         answer says so, and so does the log.
    */
    app.post('/api/target', async (req, res) => {
        try {
            const b = req.body || {};
            const price = Number(b.price);
            const frac = b.frac != null ? Number(b.frac) : 1;
            if (!(price > 0)) return res.status(400).json({ error: 'price required' });
            if (!(frac > 0 && frac <= 1)) return res.status(400).json({ error: 'frac must be between 0 and 1' });

            const [positions, orders] = await Promise.all([kite.getPositions(), kite.getOrders()]);
            const pos = (positions.net || []).find(p => p.quantity > 0 && (b.tradingsymbol
                ? p.tradingsymbol == b.tradingsymbol
                : Number(p.instrument_token) == Number(b.token)));
            if (!pos) return res.status(400).json({ error: `no open long position in ${b.tradingsymbol || b.token}` });

            const token = Number(pos.instrument_token);
            if (exitInProgressByToken.has(token)) return res.status(409).json({ error: 'this position is being exited' });

            const want = roundUpToTick(price);
            const ltp = lastLtpByToken.get(token);
            if (ltp != null && !(want > ltp))
                return res.status(400).json({ error: `a target at ${want} is not above the price ${ltp} — it would sell at market` });

            const held = Math.abs(pos.quantity);
            const lot = lotSizeByToken.get(token) || held;
            // floored, so "1/4" can never come out as a third of the lot
            let qty = Math.floor(held * frac / lot) * lot;
            if (!(qty > 0)) qty = Math.min(lot, held);
            if (qty > held || frac >= 1) qty = held;

            const resting = orders.filter(o => o.tradingsymbol == pos.tradingsymbol &&
                o.transaction_type == 'SELL' && RESTING_ORDER_STATUSES.includes(o.status));
            const tgts = resting.filter(o => o.order_type == 'LIMIT');
            const sls = resting.filter(o => o.order_type == 'SL');

            /*
            MAKE ROOM FIRST. Held quantity is the only thing a resting SELL
            may cover, and the reverse-SL guard rightly blocks any SELL
            beyond it. So the stop is shrunk to held - qty (or cancelled
            when the target takes the whole lot) BEFORE the target is sent,
            never after.
            */
            const coverAfter = Math.max(0, held - qty);
            let stopGone = 0, stopNow = null;
            if (sls.length) {
                if (coverAfter <= 0) {
                    for (const o of sls) {
                        try { await kite.cancelOrder('regular', o.order_id); o.gone = true; stopGone++; }
                        catch (err) { console.log(err, `❌ /api/target: could not cancel the SL ${o.order_id}`); }
                    }
                } else {
                    await mergeStops(token, pos, resting, 'making room for a target', coverAfter);
                    stopNow = coverAfter;
                }
            }

            let action, ids = [];
            if (tgts.length) {
                const keep = tgts.slice().sort((a, b) => Math.abs(b.quantity) - Math.abs(a.quantity))[0];
                for (const o of tgts) {
                    if (o.order_id == keep.order_id) continue;
                    try { await kite.cancelOrder('regular', o.order_id); o.gone = true; }
                    catch (err) { console.log(err, `❌ /api/target: could not cancel the extra target ${o.order_id}`); }
                }
                await kite.modifyOrder('regular', keep.order_id, { order_type: 'LIMIT', price: want, quantity: qty, trigger_price: 0 });
                keep.price = want; keep.quantity = qty;
                action = 'modified'; ids = [keep.order_id];
            } else {
                ids = await placeOrderInFreezeChunks(kite, {
                    exchange: pos.exchange, tradingsymbol: pos.tradingsymbol,
                    transaction_type: 'SELL', quantity: qty, order_type: 'LIMIT',
                    price: want, product: 'NRML', validity: 'DAY', tag: 'CHARTAPP'
                }, lot);
                action = 'placed';
            }

            console.log(`🎯 ${pos.tradingsymbol}: target ${action} at ${want} for ${qty}/${held}`
                + (stopGone ? ` — ${stopGone} resting SL cancelled, the ${breachLabel(readGuardSettings())} line is the only stop now`
                            : (stopNow ? ` — the resting stop now covers ${stopNow}` : ''))
                + ` [free target line]`);
            res.json({
                token, tradingsymbol: pos.tradingsymbol, action, order_ids: ids,
                price: want, qty, held, stopCancelled: stopGone, stopQty: stopNow,
                note: stopGone
                    ? 'the whole lot is on the target, so the resting stop was cancelled — the app-side breach level is the only stop now'
                    : (stopNow ? `the resting stop keeps the other ${stopNow}` : null)
            });
        } catch (e) {
            console.log(e, '❌ /api/target');
            res.status(500).json({ error: String(e.message || e) });
        }
    });

    // the guard: warm immediately, then refresh positions/orders/levels on a timer
    checkRivalGuards();
    setInterval(() => {
        // ticks are the normal feed; seeding here too covers a restart with a
        // quiet socket, which would otherwise leave the readout blank all day
        const t = activeSpotToken();
        if (t) seedSpotSeries(t).catch(() => { });
        broadcast({ type: 'regime', regime: spotRegime(), part: participation() });
    }, 30000);

    setInterval(checkRivalGuards, 60000);
    loadLock();
    guardRefresh();
    setInterval(guardRefresh, GUARD_REFRESH_MS);

    ruleGuard = createRuleGuard({
        getKite: () => kite,
        notify: (title, body) => alertPhone(title, body, { key: `rg:${title}:${Date.now()}` }),
        exitAll: (symbol, why) => exitAllLongs(symbol, why),
        killSwitch: (segs, dryRun) => killSwitch.run({ action: 'off', segs, dryRun, debug: true }),
        isMock: () => !!mock,
    });
    ruleGuard.start();

    // F&O switched off at Zerodha on an earlier day is switched back on after login
    if (!MOCK) createSegmentCheck({
        getKite: () => liveKite,
        enable: segs => killSwitch.run({ action: 'on', segs, debug: true }),
        notify: (title, body) => alertPhone(title, body, { key: `seg:${title}:${Date.now()}` }),
    }).start();
    const gsb = readGuardSettings();
    if (gsb.guardOn === false)
      console.log(`🛑 GUARD IS OFF (guardOn: false in guardSettings.json) — nothing exits by itself: no breach exit, no trail, no partial, no time stop, no book target, no hard enforce.`
        + ` The resting SELL is still placed on every fill and is the only stop. Click "GUARD OFF" in the page header to switch it back on.`);
    console.log(`🛡 built-in guard armed (refresh ${GUARD_REFRESH_MS / 1000}s, breach = ${breachLabel(gsb)}, on fill → ${gsb.firstOrder}`
        + `, resting SL = ${gsb.slMode == 'breach' ? `the breach level − 1 tick (ONE stop)` : gsb.slMode == 'level' ? `a tick under the support (floor ${gsb.slPct}%)` : `flat ${gsb.slPct}%`}${gsb.slMaxPct > 0 ? `, max width ${gsb.slMaxPct}%` : ', NO max-width cap'})`);

    /*
    The autopilot and the mock book, for whoever is watching -- a terminal
    with curl, or the page. GET is always available (it is a read-out);
    POST /api/autopilot edits autoTrade.json the way /api/noTrade edits the
    gate, so a running headless session can be retuned or switched off
    without a restart.
    */
    // the SMC zones for one token (for the chart) and the recent SMC alerts
    app.get('/api/smc', (req, res) => {
        const tok = Number(req.query.token);
        res.json({ zones: smcZonesByTok.get(tok) || { fvg: [], ob: [] },
            events: tok ? smcLog.filter(e => e.token == tok) : smcLog });
    });
    app.get('/api/autopilot', (req, res) => {
        res.json({
            headless: HEADLESS, mock: MOCK,
            running: !!autoPilot,
            autoWatch: autoWatch ? autoWatch.status() : [],
            ...(autoPilot ? autoPilot.status() : { cfg: require('./autoPilot.js').readCfg() }),
            book: mock ? mock.snapshot() : null,
        });
    });

    /*
    Today's buy signals and sells, for the chart markers (B/S) and the
    SIGNALS tab. Buys come from autoLog.jsonl -- every 'placed' (real
    order) and 'would' (shadow entry while disarmed) row, with the why.
    Sells come from tradeLog.json -- each one is the exit of a buy, so
    the pairing the user asked for ("S only after a B") is already true
    by construction. Hand exits are included on purpose: the chart has
    to show every exit that closed an entry, however it was triggered.
    */
    app.get('/api/signals', (req, res) => {
        const today = dayjs().format('YYYY-MM-DD');
        const buys = [];
        try {
            const todayStr = new Date().toDateString();
            for (const line of fs.readFileSync(path.join(__dirname, 'autoLog.jsonl'), 'utf8').split('\n')) {
                if (!line) continue;
                let r; try { r = JSON.parse(line); } catch (e) { continue; }
                if (r.action != 'placed' && r.action != 'would') continue;
                if (new Date(r.at).toDateString() != todayStr) continue;
                buys.push({
                    at: r.at, tradingsymbol: r.tradingsymbol, kind: r.kind,
                    action: r.action, price: r.price != null ? r.price : r.ltp,
                    qty: r.qty, why: r.why, confidence: r.confidence,
                    stop: r.stop, exit: r.exit,
                });
            }
        } catch (e) { /* no journal yet is a normal empty day */ }
        let sells = [];
        try {
            const log = JSON.parse(fs.readFileSync(TRADE_LOG_FILE, 'utf8'));
            sells = log.filter(t => t.date == today).map(t => ({
                date: t.date, time: t.time, tradingsymbol: t.tradingsymbol,
                price: t.sell, buy: t.buy, reason: t.reasonLabel || t.reason,
                pnl: t.tradePnl != null ? t.tradePnl : t.pnl,
            }));
        } catch (e) { /* no trades yet */ }
        res.json({ buys, sells });
    });

    app.post('/api/autopilot', (req, res) => {
        const ap = require('./autoPilot.js');
        const cur = ap.readCfg();
        const b = req.body || {};
        const next = { ...cur };
        for (const k of Object.keys(ap.AUTO_DEFAULTS)) {
            if (b[k] === undefined) continue;
            if (k == 'kinds') next.kinds = [].concat(b.kinds).filter(v => SETUP_KINDS.includes(v));
            else if (k == 'levelKinds') next.levelKinds = [].concat(b.levelKinds).filter(v => SETUP_KINDS.includes(v));
            else if (k == 'enabled') next.enabled = !!b.enabled;
            else if (k == 'index') next.index = String(b.index).toUpperCase();
            else if (k == 'watchIndices') next.watchIndices = [].concat(b.watchIndices).map(v => String(v).toUpperCase()).filter(v => INDICES[v]);
            else if (k == 'offset') next.offset = b.offset == 'auto' ? 'auto' : (parseInt(b.offset, 10) || 0);
            else if (k == 'firstOrder') next.firstOrder = ['target', 'sl'].includes(b.firstOrder) ? b.firstOrder : null;
            else if (Number.isFinite(Number(b[k]))) next[k] = Number(b[k]);
        }
        if (!next.kinds.length) return res.status(400).json({ error: 'kinds must include at least one known setup' });
        ap.writeCfg(next);
        console.log(`🤖 autopilot settings updated: ${JSON.stringify(next)}`);
        res.json({ ok: true, cfg: next });
    });

    /*
    The coil watcher, read-out and retune. GET recomputes both sides from
    scratch, so it is the honest way to ask "what does it see right now"
    and the way to check a threshold before changing it. POST writes
    coilWatch.json; `trade: false` leaves the alarm on and the orders off,
    which is how to run it for a few days before letting it buy.
    */
    app.get('/api/coil', (req, res) => {
        if (!coilWatch) return res.status(400).json({ error: 'coil watch is not armed' });
        try { res.json(coilWatch.status()); }
        catch (e) { res.status(500).json({ error: String(e.message || e) }); }
    });

    app.post('/api/coil', (req, res) => {
        const cw = require('./coilWatch.js');
        const cur = cw.readCfg();
        const b = req.body || {};
        const next = { ...cur };
        for (const k of Object.keys(cw.COIL_DEFAULTS)) {
            if (b[k] === undefined) continue;
            if (k == 'enabled' || k == 'trade') next[k] = !!b[k];
            else if (Number.isFinite(Number(b[k]))) next[k] = Number(b[k]);
        }
        cw.writeCfg(next);
        console.log(`🧭 coil watch settings updated: ${JSON.stringify(next)}`);
        res.json({ ok: true, cfg: next });
    });

    /*
    "Have I done this before, and did it pay?"

    With no query it is the standing record: every closed trade priced
    through charges.js, and how many setups have a result stamped on them
    yet. With a symbol and a price it is the same question about one
    setup, and then `shapes.nearest` carries the actual matches so the
    answer can be checked rather than believed.

    Read-only, and reads nothing but the two log files -- safe to hit at
    any time, including from a phone during market hours.
    */
    app.get('/api/familiar', (req, res) => {
        try {
            const q = req.query || {};
            if (!q.tradingsymbol && !q.symbol) return res.json(familiar.overall());

            const live = {
                tradingsymbol: q.tradingsymbol || q.symbol,
                ltp: Number(q.ltp || q.price) || 0,
                kind: q.kind || null,
                at: q.at || null,
                level: q.level != null ? Number(q.level) : null,
                riskPerUnit: q.riskPerUnit != null ? Number(q.riskPerUnit) : null,
                rr: q.rr != null ? Number(q.rr) : null,
                touches: q.touches != null ? Number(q.touches) : null,
            };
            res.json({ ...familiar.familiarFor(live), overall: familiar.overall() });
        } catch (e) {
            res.status(500).json({ error: String(e.message || e) });
        }
    });

    app.get('/api/coilLog', (req, res) => {
        try { res.json(JSON.parse(fs.readFileSync(path.join(__dirname, 'coilLog.json'), 'utf8'))); }
        catch { res.json([]); }
    });

    app.get('/api/mock', (req, res) => {
        if (!mock) return res.status(400).json({ error: 'not running in mock mode' });
        res.json(mock.snapshot());
    });

    const server = app.listen(PORT, () => console.log(`🌐 chartApp on http://localhost:${PORT}`));

    const wss = new WebSocketServer({ server, path: '/ws' });
    wss.on('connection', ws => {
        wsClients.add(ws);
        if (autoWatch) autoWatch.clear();   // a page is here, its strikes rule
        ws.on('close', () => wsClients.delete(ws));
    });

    /*
    The autopilot and the coil watcher are armed in BOTH modes on purpose.
    The user's rule is "whether the chart is on or not, the auto trade must
    happen", and a coil release at 13:37 does not care whether a browser
    tab happens to be open. The autopilot itself still only acts on what is
    handed to it: break rows are handed over only when HEADLESS (see
    checkSetups), while a coil release is handed over always.
    */
    armAutoPilot();
    armCoilWatch();
    startAutoWatch();

    if (HEADLESS) await startHeadless();
}

/*
No page open = nobody pressed Load. Pick NIFTY and SENSEX strikes here so
the armed autopilot has something to read. See autoWatch.js.
*/
function startAutoWatch() {
    const ap = require('./autoPilot.js');
    autoWatch = createAutoWatch({
        readCfg: ap.readCfg,
        pageOpen: () => wsClients.size > 0,
        holding: () => guardPositionByToken.size > 0,
        now: () => {
            // paper only: CHART_ANYTIME=1 lets the pick be tested after hours
            if (MOCK && process.env.CHART_ANYTIME == '1') return { dow: 3, hhmm: '10:00', ms: Date.now() };
            const d = dayjs(); return { dow: d.day(), hhmm: d.format('HH:mm'), ms: Date.now() };
        },
        subscribe: toks => {
            try { ticker.subscribe(toks); ticker.setMode(ticker.modeFull, toks); }
            catch (e) { console.log('⚠️ auto watch subscribe failed', e.message || e); }
        },
        unsubscribe: toks => {
            const keep = new Set([...chartedTokens, ...heldTokens, ...guardTokens, ...atmWatchTokens,
                ...spotTriggers.flatMap(t => [t.spotToken, t.token])].map(Number));
            const un = toks.filter(t => !keep.has(Number(t)));
            try { if (un.length) ticker.unsubscribe(un); } catch (e) { /* ignore */ }
        },
        pickStrikes: async (key, cfg) => {
            const idx = INDICES[key];
            if (!idx) throw new Error(`${key} is not an index this account has`);
            const q = await kiteRetry(() => kite.getLTP([idx.spotKey]));
            const spot = q[idx.spotKey].last_price;
            const near = resolveOptions(key, spot, 0);
            if (!near) throw new Error('no option chain');
            const lo = Number(cfg.premLo) > 0 ? Number(cfg.premLo) : 15;
            const hi = Number(cfg.premHi) > lo ? Number(cfg.premHi) : lo + 10;
            const best = await premiumStrikes(key, spot, near.expiry, lo, hi);
            const o = best ? resolveOptions(key, spot, 0, best) : null;
            if (!o || !o.ce || !o.pe) throw new Error('no priced CE/PE found');
            return { spot: idx.spotToken, ce: o.ce.instrument_token, pe: o.pe.instrument_token,
                names: `${o.ce.tradingsymbol} @ ${best.cePrem} / ${o.pe.tradingsymbol} @ ${best.pePrem}` };
        },
    });
    const run = () => autoWatch.refresh().catch(e => console.log('⚠️ auto watch failed', e.message || e));
    run();
    setInterval(run, 15000);
}

/*
Build the one autopilot instance. Both callers must share it: two
instances would keep two separate trade counters and the maxTradesPerDay,
maxOpen and minGapMin caps would quietly double.
*/
function armAutoPilot() {
    if (autoPilot) return autoPilot;
    autoPilot = createAutoPilot({
        kite,
        lotOf: tok => lotSizeByToken.get(Number(tok)),
        ltpOf: tok => lastLtpByToken.get(Number(tok)),
        noTradeChecks, riskCappedQty, setFirstOrderOverride,
        placeOrderInFreezeChunks, roundToTick,
        openCount: () => guardPositionByToken.size,
        isMock: MOCK,
    });
    return autoPilot;
}

/*
The coil watcher -- the signs that came before the 05/11/2026 move. See
coilWatch.js for what each sign is and why it is measured that way. All it
gets here is read access to series chartApp already keeps; it owns no
state of its own except its score history.
*/
function armCoilWatch() {
    coilWatch = createCoilWatch({
        kite, dayjs,
        instByToken,
        // legs of the index the coil is measured on, page or no page
        chartedTokens: () => {
            const idx = Object.values(INDICES).find(i => Number(i.spotToken) == activeSpotToken());
            const auto = autoWatchTokens().filter(t => {
                const i = instByToken.get(Number(t));
                return i && idx && i.name == idx.optName;
            });
            return auto.length ? auto : chartedTokens;
        },
        spotToken: () => activeSpotToken(),
        minBarsFromSec,
        partSeriesOf: tok => partSeries.get(Number(tok)),
        oiSeriesOf: tok => oiSeries.get(Number(tok)),
        ltpOf: tok => lastLtpByToken.get(Number(tok)),
        breachFromSec, plannedStop, readGuardSettings,
        noTradeChecks, computeLevels, pickResistance,
        alertPhone, broadcast,
        autoPilot: armAutoPilot(),
        openCount: () => guardPositionByToken.size,
        logFile: path.join(__dirname, 'coilLog.json'),
    });
    const c = coilWatch.readCfg();
    console.log(`🧭 COIL WATCH ${c.enabled ? 'ON' : 'OFF'}`
        + (c.enabled && c.trade ? (MOCK ? ' (MOCK orders)' : ' ⚠️  LIVE — REAL ORDERS on release') : ' — alarm only')
        + `: alarm at ${c.armScore}/12 signs, trade on a ${c.expandMult}x expansion bar`
        + ` closing in the top ${100 - c.closeTopPct}% within ${c.armWindowMin} min.`
        + ` Edit coilWatch.json or POST /api/coil.`);
    return coilWatch;
}

/* ---------------------------------------------------------------------
HEADLESS BOOTSTRAP

Everything the browser does on load, done by the process itself:

1. Pick the index and its strikes (what Load does) and keep them picked --
   re-run while FLAT every reloadMin, because spot walks away from the
   09:20 strike and the setup detector only scans what is charted. NEVER
   re-picked while a position is open: that would swap the charted tokens
   out from under an armed guard.
2. Arm the autopilot, which takes it from there -- see autoPilot.js.
3. Print a book summary on a timer, so `pm2 logs` is the dashboard.
--------------------------------------------------------------------- */
async function startHeadless() {
    const ap = require('./autoPilot.js');
    const cfg = ap.readCfg();

    armAutoPilot();   // already built in main(); this is only a safety net

    const load = async () => {
        if (guardPositionByToken.size > 0) return;   // never while holding
        try {
            const s = await loadIndex(cfg.index, cfg.offset);
            console.log(`🤖 headless watching ${s.index} ${s.spot.ltp} (${s.expiry}): `
                + `CE ${s.ce.tradingsymbol} / PE ${s.pe.tradingsymbol}`);
        } catch (e) {
            console.log(`⚠️ headless strike pick failed, retrying in ${cfg.reloadMin} min — ${e.message || e}`);
        }
    };
    await load();
    setInterval(load, Math.max(1, cfg.reloadMin) * 60000);

    const s = ap.readCfg();
    console.log(`🤖 AUTOPILOT ${s.enabled ? 'ARMED' : 'DISARMED'}${MOCK ? ' (MOCK — nothing reaches the exchange)' : ' ⚠️  LIVE — REAL ORDERS'}: `
        + `${s.kinds.join('/')} setups, ≥${s.minTouches} touch(es), `
        + `max ${s.maxLots} lots asked (${Number(readNoTrade().riskPctOfCapital) > 0 ? 'risk cap decides' : 'no risk cap, full size'}), ${s.maxOpen} open, `
        + `${s.maxTradesPerDay}/day, ${s.minGapMin} min between entries. Edit autoTrade.json or POST /api/autopilot.`);

    setInterval(() => {
        const st = autoPilot.status();
        const b = mock ? mock.snapshot() : null;
        const day = todayStats(), lock = lockInfo();
        /*
        Entry comes off the guard's own trail state, never off Kite's
        position.average_price -- after a partial exit Kite re-averages that
        number and it stops being the price this trade was entered at.
        */
        const open = [...guardPositionByToken.entries()].map(([tok, p]) => {
            const t = trailByToken.get(Number(tok));
            return `${p.tradingsymbol} ×${p.quantity}`
                + (t && t.entry ? ` @ ${t.entry}` : '')
                + (t && t.stop ? ` stop ${t.stop}` : '');
        });
        console.log(`📋 ${MOCK ? 'MOCK ' : ''}book: ${open.length ? open.join(' | ') : 'flat'}`
            + ` — ${st.tradesToday} autopilot trade(s) today, ${st.left} left`
            + (b ? `, paper cash ₹${Math.round(b.cash)} (realised ${b.realised >= 0 ? '+' : ''}₹${Math.round(b.realised)})` : '')
            + `, day ${day.pnl >= 0 ? '+' : ''}₹${day.pnl}`
            + (lock.locked ? `, LOCKED ${lock.secondsLeft}s` : ''));
    }, 300000);
}

main();
