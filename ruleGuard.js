/*
RULE GUARD (08/12/2026)

Why this exists. The FY26 tradebook says the losses come from behaviour, not
from setups: panic exits, a bigger size straight after a loss, overtrading,
and the day after a green day. In the moment the rules get forgotten, so
they have to be enforced by the machine. The existing brakes in noTrade.json
were not doing it:
  - noVeto made day-loss and streak a warning a hand click could pass;
  - they counted only champ's own tradeLog.json, so Kite-app trades were invisible;
  - the outside-buy square-off only runs while guardOn is true.

This guard reads the truth from Kite (today's orders, positions, margins), so
trades placed from the Kite app count exactly like champ's own. Rules
(ruleGuard.json):

  1. Stop after 2 LOSING trades in the day (any 2, not only in a row).
  2. Max 10 ENTRY orders a day (an entry = a fill that opens or adds; freeze
     chunks of one click inside entryGroupSec count as one).
  3. Never a bigger quantity right after a losing trade: the next position can
     be at most the size of the trade that just lost.
  4. Daily loss limit = 10% of capital. Capital = Kite's opening balance,
     read once at the start of the day and frozen, so the limit does not
     shrink as the day goes red. P&L is Kite's position P&L (realised +
     open), before charges.
  5. Half size the day after a green day (champ's own entries are halved).

On a stop the day is over:
  - champ refuses every new entry (hand, trigger, OI auto-buy, autopilot).
    No overlay, no 1/4 button. Exits are never blocked.
  - Day loss: open F&O longs are squared off at once.
  - An entry from outside that breaks a rule (11th entry, oversize after a
    loss) is squared off at once.
  - Once F&O is flat, resting F&O orders are cancelled and the Console kill
    switch turns NSE + BSE F&O off (killSwitch.js). Zerodha only lets you
    turn it back on after 12 hours.

State lives in ruleGuardState.json: the frozen capital, the stop, and each
day's final P&L (that is how "yesterday was green" is known).
*/

const fs = require('fs');
const path = require('path');

const CONFIG_FILE = path.join(__dirname, 'ruleGuard.json');
const STATE_FILE = path.join(__dirname, 'ruleGuardState.json');
const FO_EXCHANGES = ['NFO', 'BFO'];

const DEFAULTS = {
    enabled: true,
    maxLosingTrades: 2,
    maxLossStreak: 3,            // 3 losing trades IN A ROW: square off everything, kill F&O now
    maxEntries: 10,
    dayLossPctOfCapital: 10,
    givebackFromPeak: 10000,     // 16/12/2026: once the day peaked >= givebackArmAt, kill when P&L falls this far below the peak (0 = off)
    givebackArmAt: 5000,
    maxTradesKill: 6,            // 29/12/2026, user: kill after the 6th closed round trip of the day (was 10) -> square off + kill F&O (0 = off)
    // 25/12/2026, user: "from monday onwards activate kill switch at 10 am if i traded between 9 and 10"
    morningKillFrom: '09:00',    // an F&O entry from this time ...
    morningKillAt: '',           // ... and before this time -> kill F&O at this time. OFF 29/12/2026 by the user ('' = off, was '10:00')
    morningKillSince: '2026-12-28',   // first day the rule is active
    capitalOverride: 0,          // > 0 uses this instead of Kite's opening balance
    noBiggerAfterLoss: false,       // OFF 10/12/2026 -- the size is the user's
    halfSizeAfterGreenDay: false,   // OFF 10/12/2026 -- no size cut, ever
    unknownPrevDayIsGreen: true,
    squareOffOnDayLoss: false,      // OFF -- nothing closes the user's position
    squareOffOutsideBreach: false,  // OFF -- nothing closes the user's position
    killSwitch: true,
    killSwitchDryRun: true,      // set false once `node killSwitch.js --status` reads the page right
    killSegments: ['nse_fo', 'bse_fo'],
    pollSec: 15,
    entryGroupSec: 10,
    marketFrom: '09:00',
    marketTo: '15:35',
};

// ---------------------------------------------------------------- time (IST)

function istParts(d = new Date()) {
    const ist = new Date(d.getTime() + (330 + d.getTimezoneOffset()) * 60000);
    const pad = n => String(n).padStart(2, '0');
    return {
        date: `${ist.getFullYear()}-${pad(ist.getMonth() + 1)}-${pad(ist.getDate())}`,
        hhmm: `${pad(ist.getHours())}:${pad(ist.getMinutes())}`,
        dow: ist.getDay(),
    };
}

// Kite gives "2026-12-08 09:20:01" (IST, no zone) or a Date
function orderTime(o) {
    const t = o.exchange_timestamp || o.order_timestamp;
    if (!t) return 0;
    if (t instanceof Date) return t.getTime();
    const s = String(t);
    if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}$/.test(s)) return Date.parse(s.replace(' ', 'T') + '+05:30');
    const ms = Date.parse(s);
    return Number.isFinite(ms) ? ms : 0;
}

// ---------------------------------------------------------------- config / state

function readJson(file, fallback) {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

function readConfig(file = CONFIG_FILE) {
    return { ...DEFAULTS, ...readJson(file, {}) };
}

function freshDay(date) {
    return { date, capital: null, capitalSource: null, stopped: false, reasons: [], stoppedAt: null,
             killed: false, killAttempts: 0, killError: null, squaredOff: [] };
}

function readState(file = STATE_FILE) {
    const s = readJson(file, {});
    return { history: s.history || {}, day: s.day || null };
}

function writeState(state, file = STATE_FILE) {
    try { fs.writeFileSync(file, JSON.stringify(state, null, 2)); }
    catch (e) { console.log('⚠️ ruleGuard state write failed', e.message); }
}

// ---------------------------------------------------------------- the day, from Kite orders

/*
Walks today's F&O fills in time order, per symbol, starting from the overnight
quantity. Returns
  entries: [{ symbol, side, qty, at, sizeAfter }]   opens/adds, chunks merged
  trades:  [{ symbol, size, pnl, closedAt }]        flat-to-flat round trips opened today
  pos:     { symbol: net qty now }
Closing a carried (overnight) position is not a trade of today.
*/
function buildDay(orders, positions, { entryGroupSec = 10 } = {}) {
    const fills = (orders || [])
        .filter(o => FO_EXCHANGES.includes(o.exchange) && Number(o.filled_quantity) > 0)
        .map(o => ({
            symbol: o.tradingsymbol,
            signed: (o.transaction_type === 'BUY' ? 1 : -1) * Number(o.filled_quantity),
            price: Number(o.average_price) || 0,
            at: orderTime(o),
            id: o.order_id,
        }))
        .sort((a, b) => a.at - b.at || String(a.id).localeCompare(String(b.id)));

    const carried = {};
    for (const p of (positions && positions.net) || []) {
        if (!FO_EXCHANGES.includes(p.exchange)) continue;
        const q = Number(p.overnight_quantity) || 0;
        if (q) carried[p.tradingsymbol] = q;
    }

    const pos = {};        // symbol -> net qty
    const carry = {};      // symbol -> carried qty still open
    const open = {};       // symbol -> { cash, size } of today's round trip
    const entries = [];
    const trades = [];

    for (const f of fills) {
        const s = f.symbol;
        if (pos[s] == null) { pos[s] = carried[s] || 0; carry[s] = carried[s] || 0; }
        let q = f.signed;

        // first eat into a carried position (not today's trade)
        if (carry[s] && Math.sign(q) !== Math.sign(carry[s])) {
            const used = Math.sign(carry[s]) * Math.min(Math.abs(q), Math.abs(carry[s]));
            carry[s] -= used;
            pos[s] -= used;
            q += used;
            if (!q) continue;
        }

        while (q) {
            const cur = pos[s] - carry[s];   // today's part of the position
            if (cur === 0 || Math.sign(cur) === Math.sign(q)) {
                // opens or adds
                const t = open[s] || (open[s] = { cash: 0, size: 0 });
                t.cash -= q * f.price;
                pos[s] += q;
                t.size = Math.max(t.size, Math.abs(pos[s] - carry[s]));
                const last = entries[entries.length - 1];
                const side = q > 0 ? 'BUY' : 'SELL';
                if (last && last.symbol === s && last.side === side && f.at - last.lastAt <= entryGroupSec * 1000) {
                    last.qty += Math.abs(q);
                    last.lastAt = f.at;
                    last.sizeAfter = Math.abs(pos[s] - carry[s]);
                } else {
                    entries.push({ symbol: s, side, qty: Math.abs(q), at: f.at, lastAt: f.at,
                                   sizeAfter: Math.abs(pos[s] - carry[s]), sizeBefore: Math.abs(cur) });
                }
                q = 0;
            } else {
                // reduces / closes (may flip)
                const take = Math.sign(q) * Math.min(Math.abs(q), Math.abs(cur));
                const t = open[s] || (open[s] = { cash: 0, size: Math.abs(cur) });
                t.cash -= take * f.price;
                pos[s] += take;
                q -= take;
                if (pos[s] - carry[s] === 0) {
                    trades.push({ symbol: s, size: t.size, pnl: +t.cash.toFixed(2), closedAt: f.at });
                    delete open[s];
                }
            }
        }
    }
    for (const e of entries) delete e.lastAt;
    return { entries, trades, pos };
}

function dayPnl(positions) {
    return +(((positions && positions.net) || []).reduce((s, p) => s + (Number(p.pnl) || 0), 0)).toFixed(2);
}

// ---------------------------------------------------------------- rules

/*
Pure. Everything the gate and the monitor need, from one snapshot.
`prevGreen`: true/false/null (null = unknown).
`now`: { date, hhmm } in IST, needed only for the 10 am rule.
*/
function evaluate({ day, pnl, capital, prevGreen, cfg, peak = null, now = null }) {
    const losses = day.trades.filter(t => t.pnl < 0);
    const limit = capital > 0 && cfg.dayLossPctOfCapital > 0 ? +(capital * cfg.dayLossPctOfCapital / 100).toFixed(0) : null;
    const lastTrade = day.trades[day.trades.length - 1] || null;
    const lastLoss = lastTrade && lastTrade.pnl < 0 ? lastTrade : null;
    const halfSize = cfg.halfSizeAfterGreenDay && (prevGreen === true || (prevGreen == null && cfg.unknownPrevDayIsGreen));

    // losing streak across all symbols, in the order the trades closed
    let streak = 0;
    for (let i = day.trades.length - 1; i >= 0 && day.trades[i].pnl < 0; i--) streak++;
    let worstStreak = 0;
    for (let i = 0, run = 0; i < day.trades.length; i++) {
        run = day.trades[i].pnl < 0 ? run + 1 : 0;
        worstStreak = Math.max(worstStreak, run);
    }

    const breaches = [];
    /*
    3 IN A ROW (10/12/2026, user's own rule: "when three consecutive losses
    occur ... then i am totally wrong on that day for sure. disable all fno").
    Not a stop that waits for you to get flat: everything open is squared off
    and the kill switch goes straight after. No veto, no short covering waiver.
    */
    if (cfg.maxLossStreak > 0 && worstStreak >= cfg.maxLossStreak)
        breaches.push({ code: 'streak', text: `${worstStreak} losing trades in a row (limit ${cfg.maxLossStreak}): you are wrong on the market today`, squareOffAll: true });
    if (losses.length >= cfg.maxLosingTrades)
        breaches.push({ code: 'losses', text: `${losses.length} losing trades today (limit ${cfg.maxLosingTrades})` });
    if (limit != null && pnl <= -limit)
        breaches.push({ code: 'dayloss', text: `day P&L ₹${pnl} is past -₹${limit} (${cfg.dayLossPctOfCapital}% of ₹${capital})`, squareOffAll: true });
    // MAX TRADES (16/12/2026: "max 10 trades"): closed round trips, Kite-app trades included
    if (cfg.maxTradesKill > 0 && day.trades.length >= cfg.maxTradesKill)
        breaches.push({ code: 'trades', text: `${day.trades.length} trades closed today (limit ${cfg.maxTradesKill})`, squareOffAll: true });
    // GIVE-BACK FROM PEAK (16/12/2026: +30.2k at 09:53, ended -15.0k)
    if (cfg.givebackFromPeak > 0 && peak != null && peak >= cfg.givebackArmAt && pnl <= peak - cfg.givebackFromPeak)
        breaches.push({ code: 'giveback', text: `day P&L ₹${pnl} is ₹${Math.round(peak - pnl)} below today's peak ₹${Math.round(peak)} (limit ₹${cfg.givebackFromPeak})`, squareOffAll: true });
    /*
    MORNING TRADE (25/12/2026): any entry between 09:00 and 10:00 -> F&O off at
    10:00. No square-off: an open position is left alone, new entries stop, and
    the kill goes once F&O is flat (see maybeKill).
    */
    if (cfg.morningKillAt && now && now.date >= cfg.morningKillSince && now.hhmm >= cfg.morningKillAt) {
        const early = day.entries.filter(e => {
            const t = istParts(new Date(e.at)).hhmm;
            return t >= cfg.morningKillFrom && t < cfg.morningKillAt;
        });
        if (early.length)
            breaches.push({ code: 'morning', text: `traded between ${cfg.morningKillFrom} and ${cfg.morningKillAt} (${early.length} entries): F&O goes off at ${cfg.morningKillAt}` });
    }
    if (day.entries.length >= cfg.maxEntries)
        breaches.push({ code: 'entries', text: `${day.entries.length} entries today (limit ${cfg.maxEntries})` });

    // outside entries that broke a rule: the 11th+, and oversize after a loss
    const outside = [];
    day.entries.slice(cfg.maxEntries).forEach(e =>
        outside.push({ code: 'entries', symbol: e.symbol, text: `entry ${day.entries.indexOf(e) + 1} (${e.qty} ${e.symbol}) is past the ${cfg.maxEntries}-entry limit` }));
    if (cfg.noBiggerAfterLoss) {
        for (const e of day.entries) {
            const before = day.trades.filter(t => t.closedAt <= e.at);
            const prev = before[before.length - 1];
            if (prev && prev.pnl < 0 && e.sizeAfter > prev.size)
                outside.push({ code: 'size', symbol: e.symbol,
                    text: `${e.symbol}: ${e.sizeAfter} qty right after a losing trade of ${prev.size}` });
        }
    }
    for (const o of outside) if (!breaches.some(b => b.code === o.code && b.symbol === o.symbol))
        breaches.push({ ...o, squareOffSymbol: o.symbol });

    return {
        trades: day.trades.length, losses: losses.length, lossStreak: streak, worstStreak, entries: day.entries.length,
        pnl, peak, capital, limit, halfSize, prevGreen,
        maxSizeNow: cfg.noBiggerAfterLoss && lastLoss ? lastLoss.size : null,
        breaches,
    };
}

/*
Pure. The gate for one entry champ is about to send.
Returns { allow, qty, reason, notes[] }.
*/
function gateEntry({ status, stopped, reasons, cfg, qty, lotSize, sizeNow = 0, pendingEntries = 0 }) {
    const lot = lotSize > 0 ? lotSize : 1;
    const notes = [];
    if (stopped) return { allow: false, qty: 0, reason: `stopped for the day: ${reasons.join('; ')}` };
    const ent = status.entries + pendingEntries;
    if (ent >= cfg.maxEntries) return { allow: false, qty: 0, reason: `${ent} entries today, limit ${cfg.maxEntries}` };
    if (cfg.maxLossStreak > 0 && status.worstStreak >= cfg.maxLossStreak) return { allow: false, qty: 0, reason: `${status.worstStreak} losing trades in a row today` };
    if (status.losses >= cfg.maxLosingTrades) return { allow: false, qty: 0, reason: `${status.losses} losing trades today, limit ${cfg.maxLosingTrades}` };
    if (status.limit != null && status.pnl <= -status.limit) return { allow: false, qty: 0, reason: `day loss limit hit (₹${status.pnl} vs -₹${status.limit})` };

    let q = Number(qty) || 0;
    if (status.halfSize) {
        const half = Math.max(lot, Math.floor(q / 2 / lot) * lot);
        if (half < q) { notes.push(`half size after a green day: ${q} → ${half}`); q = half; }
    }
    if (status.maxSizeNow != null) {
        const room = Math.floor((status.maxSizeNow - sizeNow) / lot) * lot;
        if (room <= 0) return { allow: false, qty: 0, reason: `last trade lost at ${status.maxSizeNow} qty and you already hold ${sizeNow}; no bigger size after a loss` };
        if (q > room) { notes.push(`no bigger size after a loss: ${q} → ${room}`); q = room; }
    }
    if (q <= 0) return { allow: false, qty: 0, reason: 'quantity rounds to zero' };
    return { allow: true, qty: q, notes };
}

// ---------------------------------------------------------------- the live guard

/*
createRuleGuard({ getKite, notify, exitAll, cancelOrder, killSwitch, isMock, log })
  getKite()            -> the KiteConnect in use
  notify(title, body)  -> phone alert
  exitAll(symbol|null) -> square off F&O longs (champ's exitAllLongs)
  killSwitch(segs, dryRun) -> Promise (killSwitch.run)
*/
function createRuleGuard(deps) {
    const log = deps.log || console.log;
    const CFG = deps.configFile || CONFIG_FILE, STATE = deps.stateFile || STATE_FILE;
    let cfg = readConfig(CFG);
    let state = readState(STATE);
    let snap = null;           // { at, status, pos, day }
    let busy = false;
    let timer = null;
    const localEntries = [];   // { at } entries champ sent since the last snapshot

    function today() { return istParts().date; }

    function safeNotify(title, body) {
        if (!deps.notify) return;
        try { Promise.resolve(deps.notify(title, body)).catch(() => {}); } catch { }
    }

    function ensureDay() {
        const d = today();
        if (!state.day || state.day.date !== d) {
            state.day = freshDay(d);
            snap = null;
            writeState(state, STATE);
        }
        return state.day;
    }

    function prevGreen() {
        const d = today();
        const prior = Object.keys(state.history).filter(k => k < d).sort();
        if (cfg.prevDayGreenOverride === true || cfg.prevDayGreenOverride === false) return cfg.prevDayGreenOverride;
        if (!prior.length) return null;
        return state.history[prior[prior.length - 1]] > 0;
    }

    async function ensureCapital(kite) {
        const day = ensureDay();
        if (day.capital > 0) return day.capital;
        if (cfg.capitalOverride > 0) { day.capital = cfg.capitalOverride; day.capitalSource = 'capitalOverride'; }
        else {
            const m = await kite.getMargins('equity');
            const ob = Number(m && m.available && m.available.opening_balance) || 0;
            const net = Number(m && m.net) || 0;
            day.capital = ob > 0 ? ob : net;
            day.capitalSource = ob > 0 ? 'opening_balance' : 'net';
        }
        log(`🧮 ruleGuard: capital for ${day.date} fixed at ₹${day.capital} (${day.capitalSource}); `
            + `day loss limit ₹${(day.capital * cfg.dayLossPctOfCapital / 100).toFixed(0)}`);
        writeState(state, STATE);
        return day.capital;
    }

    // breaches are keyed by code (+ symbol): the text carries live numbers and changes every pass
    function stop(breaches) {
        const day = ensureDay();
        day.keys = day.keys || [];
        const news = breaches.filter(b => !day.keys.includes(`${b.code}:${b.symbol || ''}`));
        if (!news.length) return;
        day.keys.push(...news.map(b => `${b.code}:${b.symbol || ''}`));
        const fresh = news.map(b => b.text);
        day.reasons.push(...fresh);
        const first = !day.stopped;
        day.stopped = true;
        day.stoppedAt = day.stoppedAt || new Date().toISOString();
        writeState(state, STATE);
        log(`⛔ RULE GUARD STOP: ${fresh.join('; ')}`);
        safeNotify(first ? '⛔ Trading stopped for today' : '⛔ Rule guard',
            `${fresh.join('; ')}. No new entries. ${cfg.killSwitch ? 'F&O kill switch goes on once you are flat.' : ''}`);
    }

    async function refresh() {
        cfg = readConfig(CFG);
        if (!cfg.enabled || busy) return;
        const now = istParts();
        if (now.dow === 0 || now.dow === 6 || now.hhmm < cfg.marketFrom || now.hhmm > cfg.marketTo) return;
        busy = true;
        try {
            const kite = deps.getKite();
            if (!kite) return;
            const day = ensureDay();
            const [orders, positions] = await Promise.all([kite.getOrders(), kite.getPositions()]);
            const capital = await ensureCapital(kite).catch(e => { log('⚠️ ruleGuard: margins failed', e.message); return day.capital; });
            const built = buildDay(orders, positions, cfg);
            const pnl = dayPnl(positions);
            if (day.peakPnl == null || pnl > day.peakPnl) { day.peakPnl = pnl; day.peakAt = new Date().toISOString(); }
            const status = evaluate({ day: built, pnl, capital, prevGreen: prevGreen(), cfg, peak: day.peakPnl, now });
            const at = Date.now();
            snap = { at, status, pos: built.pos, entries: built.entries };
            // entries champ sent that the order book now shows
            while (localEntries.length && localEntries[0].at < at - 5000) localEntries.shift();

            state.history[day.date] = pnl;   // the last value of the day is the day's result
            const keep = Object.keys(state.history).sort().slice(-30);
            state.history = Object.fromEntries(keep.map(k => [k, state.history[k]]));
            writeState(state, STATE);

            if (status.breaches.length) stop(status.breaches);

            // square-offs
            for (const b of status.breaches) {
                const target = b.squareOffAll ? ((b.code !== 'dayloss' || cfg.squareOffOnDayLoss) ? null : undefined)
                    : (b.squareOffSymbol && cfg.squareOffOutsideBreach ? b.squareOffSymbol : undefined);
                if (target === undefined) continue;
                const key = `${b.code}:${target || 'ALL'}`;
                const held = target == null
                    ? Object.values(built.pos).some(q => q > 0)
                    : (built.pos[target] || 0) > 0;
                if (!held) continue;
                const last = squaredAt.get(key) || 0;
                if (Date.now() - last < 60000) continue;
                squaredAt.set(key, Date.now());
                log(`⛔ ruleGuard: squaring off ${target || 'all F&O longs'} — ${b.text}`);
                try { await deps.exitAll(target, 'rule_guard'); }
                catch (e) { log('❌ ruleGuard square-off failed', e.message || e); }
            }

            if (day.stopped) await maybeKill(kite, orders, built.pos);
        } catch (e) {
            log('⚠️ ruleGuard refresh failed', e.message || e);
        } finally { busy = false; }
    }
    const squaredAt = new Map();

    async function maybeKill(kite, orders, pos) {
        const day = state.day;
        if (!cfg.killSwitch || day.killed || deps.isMock?.()) return;
        if (day.killAttempts >= 3) return;
        if (Object.values(pos).some(q => q !== 0)) return;   // wait until F&O is flat
        // cancel resting F&O orders (Zerodha: no open orders before a kill)
        const resting = orders.filter(o => FO_EXCHANGES.includes(o.exchange)
            && ['OPEN', 'TRIGGER PENDING', 'AMO REQ RECEIVED', 'MODIFIED'].includes(o.status));
        for (const o of resting) {
            try { await kite.cancelOrder(o.variety || 'regular', o.order_id); log(`🧹 ruleGuard: cancelled ${o.tradingsymbol} ${o.order_id}`); }
            catch (e) { log(`⚠️ ruleGuard: cancel ${o.order_id} failed`, e.message || e); }
        }
        if (resting.length) return;   // next pass, once the cancels show
        day.killAttempts++;
        writeState(state, STATE);
        log(`🔌 ruleGuard: kill switch ${cfg.killSegments.join(' + ')} OFF${cfg.killSwitchDryRun ? ' (DRY RUN)' : ''}, attempt ${day.killAttempts}`);
        try {
            const res = await deps.killSwitch(cfg.killSegments, cfg.killSwitchDryRun);
            day.killed = true;
            const unverified = res && res.verified === false;
            day.killError = null;
            writeState(state, STATE);
            safeNotify(cfg.killSwitchDryRun ? '🔌 Kill switch DRY RUN ok' : '🔌 F&O kill switch ON',
                cfg.killSwitchDryRun
                    ? 'Dry run: the page was reached and toggled, Continue not clicked. Set killSwitchDryRun false in ruleGuard.json to make it real.'
                    : `${cfg.killSegments.join(', ')} disabled at Zerodha. Re-enable is possible after 12 hours.`
                      + (unverified ? ' (Continue pressed, but the page could not be re-read: check Console.)' : ''));
        } catch (e) {
            day.killError = String(e.message || e);
            if (e.noRetry) day.killAttempts = 99;
            writeState(state, STATE);
            log('❌ ruleGuard: kill switch failed', day.killError);
            safeNotify('❌ Kill switch FAILED', `${day.killError}. Turn F&O off by hand at console.zerodha.com.`);
        }
    }

    /*
    Called by champ's order door before any F&O entry.
    { tradingsymbol, quantity, lotSize } -> { allow, qty, reason, notes }
    */
    function checkEntry({ tradingsymbol, quantity, lotSize }) {
        cfg = readConfig(CFG);
        if (!cfg.enabled || deps.isMock?.()) return { allow: true, qty: quantity, notes: [] };
        const day = ensureDay();
        // a BUY against a short is an exit, never blocked
        if (snap && (snap.pos[tradingsymbol] || 0) < 0) return { allow: true, qty: quantity, notes: [] };
        if (!snap) {
            if (day.stopped) return { allow: false, qty: 0, reason: `stopped for the day: ${day.reasons.join('; ')}` };
            return { allow: false, qty: 0, reason: 'rule guard has not read today\'s orders yet (wait a few seconds)' };
        }
        const sizeNow = Math.max(0, snap.pos[tradingsymbol] || 0);
        const g = gateEntry({ status: snap.status, stopped: day.stopped, reasons: day.reasons, cfg,
                              qty: quantity, lotSize, sizeNow, pendingEntries: localEntries.length });
        if (g.allow) localEntries.push({ at: Date.now() });
        return g;
    }

    /*
    The same answer without a quantity, for champ's checklist row: a reason
    string when no entry may go now, else null.
    */
    function entryBlock() {
        cfg = readConfig(CFG);
        if (!cfg.enabled || deps.isMock?.()) return null;
        const day = ensureDay();
        if (day.stopped) return `stopped for the day: ${day.reasons.join('; ')}`;
        if (!snap) return null;   // the order door still checks
        const g = gateEntry({ status: snap.status, stopped: false, reasons: [], cfg, qty: 1, lotSize: 1,
                              pendingEntries: localEntries.length });
        return g.allow ? null : g.reason;
    }

    function status() {
        cfg = readConfig(CFG);
        const day = ensureDay();
        return { enabled: cfg.enabled, ...(snap ? snap.status : {}), stopped: day.stopped, reasons: day.reasons,
                 capital: day.capital, killed: day.killed, killError: day.killError,
                 killSwitchDryRun: cfg.killSwitchDryRun, readAt: snap ? new Date(snap.at).toISOString() : null };
    }

    function start() {
        if (timer) return;
        refresh();
        timer = setInterval(refresh, Math.max(5, cfg.pollSec) * 1000);
        // the banner prints the flags as they are, not as they were written:
        // on 10/12/2026 it still said "no bigger after a loss" after that
        // rule had been switched off, which is worse than saying nothing
        if (!cfg.enabled) {
            log('🛡️ ruleGuard OFF (enabled: false in ruleGuard.json) — it refuses nothing and clamps nothing. It still watches and logs.');
            return;
        }
        log(`🛡️ ruleGuard on: ${cfg.maxLosingTrades} losses / ${cfg.maxEntries} entries / ${cfg.dayLossPctOfCapital}% day loss`
            + (cfg.noBiggerAfterLoss ? ' / no bigger after a loss' : '')
            + (cfg.halfSizeAfterGreenDay ? ' / half size after a green day' : '')
            + ` / square-off on day loss ${cfg.squareOffOnDayLoss ? 'ON' : 'OFF'}`
            + ` / square-off outside breach ${cfg.squareOffOutsideBreach ? 'ON' : 'OFF'}`
            + (cfg.morningKillAt ? ` / kill at ${cfg.morningKillAt} if traded from ${cfg.morningKillFrom} (since ${cfg.morningKillSince})` : '')
            + `; kill switch ${cfg.killSwitch ? (cfg.killSwitchDryRun ? 'DRY RUN' : 'LIVE') : 'off'}`);
    }

    return { start, refresh, checkEntry, entryBlock, status };
}

module.exports = { createRuleGuard, buildDay, evaluate, gateEntry, dayPnl, readConfig, DEFAULTS, istParts };
