/*

autoPilot.js -- the entry decision chartApp's browser page normally makes.

The page is the hand on the BUY button: a human reads the chart, reads the
NO-TRADE panel, and clicks. Headless, something has to do that, and the
honest answer is to use the signal the app already computes and already
logs rather than to invent a second opinion: checkSetups() publishes a
bounce/break row per minute per charted option with a stop, a partial
target, an R multiple and a verdict from the real no-trade gate. The
autopilot takes the rows that say TAKE.

What it does NOT do:

- It does not decide the stop, the target, the partial or the trail. The
  guard owns all of those the moment the BUY fills, exactly as it does for
  a clicked entry (placeFirstOrder / maybePartial / maybeTrail).
- It does not decide the size. riskCappedQty does, off riskPctOfCapital --
  the autopilot only asks for an upper bound.
- It does not override the no-trade gate. The gate is re-run at the instant
  of entry, not trusted from the setup row: the row may be seconds old and
  the lock, the streak or the clock can have turned in between.

So the only new judgement here is WHICH setups are worth taking and HOW
OFTEN, which is what autoTrade.json configures.

*/

const fs = require('fs');
const path = require('path');

const CFG_FILE = path.join(__dirname, 'autoTrade.json');

const DEFAULTS = {
    enabled: true,
    index: 'NIFTY',          // NIFTY | SENSEX -- which chain to watch
    offset: 'auto',
    // watched by the server itself when no chart page is open -- autoWatch.js
    watchIndices: ['NIFTY', 'SENSEX'],

    /*
    The premium band the auto strike pick aims for, in rupees.

    Not a taste: measured over the 157 closed trades in tradeLog.json,
    bucketed by entry premium and judged on the money put in, 15-25 is
    the only band with a positive median net (+0.89%, 61% green) and it
    buys about three times the quantity the old IV-distance pick was
    buying. The two cheapest bands are the two WORST, so "cheaper strike,
    more lots" is not the way to more money. Why, and the whole table,
    is in the comment over premiumStrikes() in chartApp.js.
    */
    premLo: 15,
    premHi: 25,          // strike offset, or 'auto' for the IV-based pick
    reloadMin: 15,           // re-pick the strikes this often while FLAT (spot drifts)
    /*
    speedgreen and holdlow are in here because they were asked for as auto
    entries. They are NOT in levelKinds: neither is built on a level with a
    measured target above it, so the R and touch-count rules below would
    refuse all of them. Their vetoes are waived in chartApp.js --
    WAIVED_BY_KIND says exactly which ones and what is never waived.
    */
    kinds: ['bounce', 'break', 'coil', 'speedgreen', 'holdlow', 'shortcover', 'dayhigh', 'hourhigh'],
    /*
    minRR and minTouches are measured against a horizontal level, so they
    only mean something for a setup that HAS one. A coil release has no
    level and no touch count -- it is a range expansion off the index, not
    a bounce off a price. Those two checks are applied to levelKinds only.
    The honest alternative was to put fake numbers on the coil row so it
    passes; that would have lied to the log as well as to the gate.
    */
    levelKinds: ['bounce', 'break'],
    minRR: 2,                // on top of the setup detector's own minRR

    /*
    PER-KIND R FLOOR, same idea as the detector's minRRByKind.

    speedgreen buys a move that is ALREADY running, so the nearest
    resistance is close and its R is small by construction -- a flat 2R
    deletes the setup instead of filtering it. 09/11/2026: 13:13 on
    NIFTY26N0924650PE fired at 4.15 with 1.0R and ran to 8.25 (+99%).

    A row arrives carrying rrFloor -- the floor the DETECTOR applied. That
    one wins, so the two gates can never disagree about the same row; this
    map is only the fallback for an older row with no rrFloor on it.
    */
    minRRByKind: { speedgreen: 1.2 },
    minTouches: 2,           // a level with one touch is a line, not a level
    maxTradesPerDay: 6,      // after this, the day is over whatever the tape says
    maxOpen: 1,              // positions held at once. 1 = one trade at a time
    minGapMin: 3,            // cooling-off between autopilot entries
    maxLots: 4,              // the ASK; riskCappedQty still cuts it
    firstOrder: null,        // null = follow guardSettings.json; 'target' | 'sl' to force
    slipPct: 2,              // marketable BUY limit = ltp × (1 + this/100)
};

function readCfg() {
    try { return { ...DEFAULTS, ...JSON.parse(fs.readFileSync(CFG_FILE, 'utf8')) }; }
    catch { return { ...DEFAULTS }; }
}

function writeCfg(s) {
    fs.writeFileSync(CFG_FILE, JSON.stringify(s, null, 2));
}

/*
deps are chartApp's own internals, injected rather than re-implemented --
there must be exactly one copy of the gate, the sizing and the order path.
*/
function createAutoPilot(deps) {

    const {
        kite,                      // real or mock, the autopilot cannot tell
        lotOf,                     // (token) => lot size
        ltpOf,                     // (token) => last price
        noTradeChecks,             // the gate
        riskCappedQty,             // the sizer
        setFirstOrderOverride,
        placeOrderInFreezeChunks,
        roundToTick,
        openCount,                 // () => number of open guard positions
        isMock,
    } = deps;

    const taken = [];              // this session's autopilot entries
    let lastEntryAt = 0;

    /*
    The shadow book: what it WOULD have bought while switched off.

    `enabled: false` used to return { action: 'off' } on the first line and
    stop. So the one thing you could never find out was whether arming it
    was a good idea -- switched off it said nothing at all, and switched on
    it was already spending money.

    Now a disarmed autopilot runs the whole decision and stops at the order.
    The caps count against this book instead of the real one, so the
    simulation is faithful: six would-be trades a day really is the sixth
    one refused, not an unbounded list.
    */
    const shadow = [];
    let lastShadowAt = 0;
    let skipLog = new Map();       // reason -> last time it was logged (keep the log readable)

    /*
    Every decision, kept so somebody can see what the script is DOING.

    Until now the only account of the autopilot's work was stdout, and
    stdout is behind pm2 on a machine nobody is looking at. From the
    outside a flat, quiet day looked the same whether the autopilot had
    examined 200 setups and refused them all, or had been dead since 09:15.
    Those are completely different situations.

    Skips are kept as well as entries, and that is the point: the refusals
    ARE the work. 60 is about two hours of three charted tokens.
    */
    const journal = [];
    const JOURNAL_MAX = 60;

    /*
    13/11/2026: the journal also goes to disk, one JSON line per decision,
    because stdout dies with pm2 flush and the in-memory copy dies with
    every restart. autoLog.jsonl is append-only and never trimmed by the
    code -- it IS the history the user asked to keep.

    The same file seeds the books at boot: today's placed rows refill
    `taken`, today's would rows refill `shadow`. Before this a restart
    reset the daily counters, so maxTradesPerDay could be walked past by
    restarting -- the one cap that must not have that hole.
    */
    const JOURNAL_FILE = path.join(__dirname, 'autoLog.jsonl');
    function appendJournal(rec) {
        try { fs.appendFileSync(JOURNAL_FILE, JSON.stringify(rec) + '\n'); }
        catch (e) { console.log('⚠️ autoLog write failed —', e.message || e); }
    }
    try {
        if (fs.existsSync(JOURNAL_FILE)) {
            const today = new Date().toDateString();
            for (const line of fs.readFileSync(JOURNAL_FILE, 'utf8').split('\n')) {
                if (!line) continue;
                let r; try { r = JSON.parse(line); } catch (e) { continue; }
                if (new Date(r.at).toDateString() != today) continue;
                if (r.action == 'placed') { taken.push(r); lastEntryAt = Math.max(lastEntryAt, new Date(r.at).getTime()); }
                if (r.action == 'would') { shadow.push(r); lastShadowAt = Math.max(lastShadowAt, new Date(r.at).getTime()); }
            }
            if (taken.length || shadow.length) console.log(
                `⏪ autopilot books reloaded: ${taken.length} placed, ${shadow.length} would-be today`);
        }
    } catch (e) { console.log('⚠️ autoLog reload failed —', e.message || e); }

    /*
    13/11/2026: every entry carries its own explanation -- what the setup
    saw, a confidence %, and the exit plan. The confidence is not a model
    score: it is the plain history rate off row.familiar -- "this shape
    before, how often did it go up". When the shape sample is thin it
    falls back to the closed-trades rate, and says which one it used.
    */
    function explain(row) {
        const f = row.familiar || {};
        const sh = f.shapes || {}, tr = f.trades || {};
        let confidence = null, confWhy = 'no history on file yet';
        if (sh.n >= 5) {
            confidence = Math.round(sh.wins / sh.n * 100);
            confWhy = `${sh.wins}/${sh.n} of the same shape went up in 15 min`;
        } else if (tr.n) {
            confidence = Math.round(tr.wins / tr.n * 100);
            confWhy = `${tr.wins}/${tr.n} closed trades green (${tr.why || 'history'})`;
        }
        return {
            why: `${row.kind}: ${row.what || 'setup fired'}`
                + (row.rr != null ? ` — ${row.rr}R to the first level above` : ''),
            confidence, confWhy,
            exit: `SL ${row.stop}` + (row.stopWhy ? ` (${row.stopWhy})` : '')
                + (row.target != null ? `, partial at ${row.target}` : '')
                + ', then the guard trails the 3-candle low',
        };
    }

    // verb: 'skip' when the row is dropped, 'warn' when it only prints and goes on.
    function note(reason, msg, verb = 'skip') {
        const now = Date.now();
        if (now - (skipLog.get(reason) || 0) < 60000) return;
        skipLog.set(reason, now);
        console.log(`\u{1F916} autopilot ${verb} (${reason}): ${msg}`);
    }

    function todayCount(book = taken) {
        const d = new Date().toDateString();
        return book.filter(t => new Date(t.at).toDateString() == d).length;
    }

    /*
    Free cash, for the sizing.

    The live path reads it fresh every time: it is about to spend the money
    and a stale balance oversizes. The shadow run reads it at most once a
    minute, because it now evaluates every setup of every charted token and
    a margin call per row for a decision nobody acts on is waste.
    */
    let cashCache = 0, cashAt = 0;
    async function cashAvailable(dry) {
        if (dry && Date.now() - cashAt < 60000) return cashCache;
        const m = await kite.getMargins();
        const c = (m.equity && m.equity.available && m.equity.available.live_balance != null)
            ? m.equity.available.live_balance : (m.equity ? m.equity.net : 0);
        cashCache = c; cashAt = Date.now();
        return c;
    }

    /*
    One setup row in, at most one BUY out. Returns what it decided, so the
    caller can log or broadcast it; never throws.
    */
    async function decide(row) {
        const cfg = readCfg();
        /*
        Switched off means "do not send the order", not "do not think". Every
        check below runs either way; only the last step changes.
        */
        const dry = !cfg.enabled;
        const book = dry ? shadow : taken;
        try {

            if (!cfg.kinds.includes(row.kind)) {
                note('kind', `${row.kind} is not in [${cfg.kinds.join(', ')}]`);
                return { action: 'skip', why: `kind ${row.kind} not enabled` };
            }
            /*
            WARNED is not a skip (10/12/2026, "remobve all blocks all vetos
            only warnings"). A row whose gate rows only warn carries the
            verdict WARNED; it goes on, and the live gate re-check below
            prints every row again on the price actually being paid.

            THIN still skips. That is not a veto -- it is the autopilot's own
            reward-to-risk floor (minRR in autoTrade.json), the thing that
            decides whether the setup is worth taking at all.
            */
            if (row.verdict == 'WARNED') {
                note('verdict', `${row.tradingsymbol} ${row.kind} is WARNED, taking it anyway`
                    + (row.blockers && row.blockers.length ? ` — ${row.blockers.join(' | ')}` : ''), 'warn');
            } else if (row.verdict != 'TAKE') {
                note('verdict', `${row.tradingsymbol} ${row.kind} is ${row.verdict}`
                    + (row.blockers && row.blockers.length ? ` — ${row.blockers.join(' | ')}` : ''));
                return { action: 'skip', why: `verdict ${row.verdict}` };
            }
            const levelKinds = cfg.levelKinds || DEFAULTS.levelKinds;
            /*
            The R is checked on ANY row that carries one, not only on
            levelKinds. A speedgreen that did find a resistance above it has
            a real, measured R, and "it was not a bounce" is no reason to
            stop reading it. A row with rr == null has nothing to measure
            and is left to the kind rules below.

            minTouches stays levelKinds-only, because a touch count is
            genuinely meaningless without a horizontal level.
            */
            /*
            Trust the row's own rrFloor first: that is the number the
            detector judged it on. Falling back to our own map would let the
            two gates disagree about one row, which is the failure the
            waiver comment below warns about.
            */
            const byKind = cfg.minRRByKind || DEFAULTS.minRRByKind || {};
            const floor = Number(row.rrFloor) > 0 ? Number(row.rrFloor)
                : (Number(byKind[row.kind]) > 0 ? Number(byKind[row.kind]) : cfg.minRR);

            if (row.rr != null && !(row.rr >= floor)) {
                note('rr', `${row.tradingsymbol} ${row.rr}R is under the autopilot's ${floor}R`);
                return { action: 'skip', why: `${row.rr}R < ${floor}R` };
            }
            if (levelKinds.includes(row.kind)) {
                if (!(row.rr >= floor)) {
                    note('rr', `${row.tradingsymbol} ${row.rr}R is under the autopilot's ${floor}R`);
                    return { action: 'skip', why: `${row.rr}R < ${floor}R` };
                }
                if (!(row.touches >= cfg.minTouches)) {
                    note('touches', `${row.tradingsymbol} level ${row.level} has ${row.touches} touch(es), autopilot wants ${cfg.minTouches}`);
                    return { action: 'skip', why: `${row.touches} touches < ${cfg.minTouches}` };
                }
            }
            if (!(row.stop > 0) || !(row.stop < row.ltp)) {
                note('nostop', `${row.tradingsymbol} has no usable stop under ${row.ltp} — nothing to size against`);
                return { action: 'skip', why: 'no usable stop' };
            }

            /*
            The open-position cap is read off the real guard either way. A
            shadow run cannot pretend the desk is free while a real trade is
            on -- the whole point is to simulate what WOULD have happened,
            and what would have happened is that it waited.
            */
            const open = openCount();
            if (open >= cfg.maxOpen) {
                note('open', `${open} position(s) already open, max ${cfg.maxOpen}`);
                return { action: 'skip', why: `${open} open >= max ${cfg.maxOpen}` };
            }
            const n = todayCount(book);
            if (n >= cfg.maxTradesPerDay) {
                note('count', `${n}${dry ? ' would-be' : ''} autopilot trades today, max ${cfg.maxTradesPerDay} — done for the day`);
                return { action: 'skip', why: `${n} trades today >= max ${cfg.maxTradesPerDay}` };
            }
            const sinceLast = dry ? lastShadowAt : lastEntryAt;
            const gapMin = (Date.now() - sinceLast) / 60000;
            if (sinceLast && gapMin < cfg.minGapMin) {
                note('gap', `last entry was ${gapMin.toFixed(1)} min ago, waiting ${cfg.minGapMin}`);
                return { action: 'skip', why: `only ${gapMin.toFixed(1)} min since the last entry` };
            }

            const token = Number(row.token);
            const ltp = ltpOf(token) || row.ltp;
            if (!(ltp > 0)) return { action: 'skip', why: 'no live price' };

            /*
            The gate again, now, on the price we are actually about to pay.
            The row's verdict was computed when the minute closed; a stop-out
            lock or the day-loss cap can have landed since.
            */
            /*
            row.waive carries the setup's waiver list from the scan, so this
            second look applies the same rules the first one did. A setup
            that passed the gate at the minute close and is then refused here
            by a rule its own kind waives is the worst of both ends.
            */
            const g = noTradeChecks({ premium: ltp, tradingsymbol: row.tradingsymbol, waive: row.waive });
            /*
            10/12/2026, the user's words: "remobve all blocks all vetos only
            warnings". The gate rows are printed in full and the buy goes.
            Set noRefuse false in noTrade.json to bring the refusal back.

            HARD LOCKS (23/12/2026: "total 10 trades", "no buys below vwap").
            noRefuse turns the other rows into warnings, but these two always
            stop the autopilot. The cap counts hand and auto trades together.
            Read from `checks` by !ok, not from `blockers`: a volume breakout or a
            short cover opening clears `blocked`, and must not lift these two.
            */
            const st = g.settings || {};
            const hard = (g.checks || g.blockers || []).filter(b => !b.ok && (
                (b.code == 'cap' && st.capHard !== false) || (b.code == 'vwap' && st.vwapHard !== false)));
            if (hard.length) {
                const why = hard.map(b => `${b.label} — ${b.detail}`).join(' | ');
                console.log(`⛔ autopilot BUY ${row.tradingsymbol} refused, hard lock — ${why}`);
                return { action: 'blocked', why };
            }
            if (g.blocked) {
                const why = g.blockers.map(b => `${b.label} — ${b.detail}`).join(' | ');
                if (g.settings && g.settings.noRefuse === false) {
                    console.log(`⛔ autopilot BUY ${row.tradingsymbol} refused at the gate — ${why}`);
                    return { action: 'blocked', why };
                }
                console.log(`⚠️ autopilot BUY ${row.tradingsymbol}: ${g.blockers.length} rule(s) stood aside — ${why}`);
            }

            const lot = lotOf(token) || 1;
            const price = roundToTick(ltp * (1 + cfg.slipPct / 100));

            const cash = await cashAvailable(dry);

            // the ask: the configured lot ceiling, or whatever the cash buys,
            // whichever is smaller. The risk cap decides the real number.
            const byCash = Math.floor(cash / price / lot) * lot;
            let qty = Math.min(cfg.maxLots * lot, byCash);
            if (qty < lot) {
                note('cash', `₹${Math.round(cash)} will not buy one lot of ${row.tradingsymbol} at ${price} (~₹${Math.round(price * lot)})`);
                return { action: 'skip', why: `cash ₹${Math.round(cash)} under one lot` };
            }

            // the risk cap is off (riskPctOfCapital 0); if it is ever turned
            // back on it still only reports here, it does not refuse
            const rc = riskCappedQty({ price, lot, token, qty, cash });
            if (rc.capped && rc.qty >= lot) {
                console.log(`📐 autopilot ${row.tradingsymbol}: risk cap — ${rc.why}`);
                qty = rc.qty;
            } else if (rc.capped) {
                console.log(`⚠️ autopilot ${row.tradingsymbol}: risk cap says under one lot — ${rc.why} — going with ${qty}`);
            } else {
                qty = rc.qty;
            }

            /*
            19/11/2026: chop is a warning, not a veto. 10/12/2026: it does
            not cut the size either -- halfQty is kept on the row only so
            the log and the review still show that chop was on.
            */
            // 10/12/2026: a warning is printed, the quantity is never cut
            const half = !!g.halfQty;
            if (half) console.log(`⚠️ autopilot ${row.tradingsymbol}: index is chopping — warning only, FULL quantity ${qty}`);

            /*
            Disarmed, this is where it stops. Everything above has already
            happened -- the gate, the sizing, the risk cap -- so the line in
            the feed is the real decision with the real quantity, just
            without an order behind it.
            */
            if (dry) {
                lastShadowAt = Date.now();
                const would = {
                    at: new Date().toISOString(), tradingsymbol: row.tradingsymbol, token,
                    kind: row.kind, level: row.level, touches: row.touches,
                    qty, price, stop: row.stop, target: row.target, rr: row.rr,
                    halfQty: half,
                    riskRs: rc.per ? Math.round(rc.per * qty) : null,
                    order_ids: [], mock: false, dry: true,
                    ...explain(row),
                };
                shadow.push(would);
                console.log(`\u{1F4A4} autopilot is OFF \u2014 would have bought ${qty} ${row.tradingsymbol} @ ${price}`
                    + ` (${row.kind}, stop ${row.stop}`
                    + (would.riskRs != null ? `, risk \u20b9${would.riskRs}` : '')
                    + `) [${n + 1}/${cfg.maxTradesPerDay} would-be today]`);
                console.log(`   \u{1F4A1} why: ${would.why}`);
                console.log(`   \u{1F4CA} confidence ${would.confidence != null ? would.confidence + '%' : 'unknown'} \u2014 ${would.confWhy}`);
                console.log(`   \u{1F6AA} exit: ${would.exit}`);
                return { action: 'would', ...would };
            }

            // on disk before the BUY: a mock fill can land on the next tick
            const first = cfg.firstOrder || row.firstOrder;
            if (['target', 'sl'].includes(first)) setFirstOrderOverride(token, first);

            const ids = await placeOrderInFreezeChunks(kite, {
                exchange: row.exchange || (String(row.tradingsymbol).startsWith('SENSEX') ? 'BFO' : 'NFO'),
                tradingsymbol: row.tradingsymbol,
                transaction_type: 'BUY',
                quantity: qty,
                order_type: 'LIMIT',
                price,
                product: 'NRML',
                validity: 'DAY',
                tag: isMock ? 'AUTOMOCK' : 'AUTOPILOT',
            }, lot);

            lastEntryAt = Date.now();
            const rec = {
                at: new Date().toISOString(), tradingsymbol: row.tradingsymbol, token,
                kind: row.kind, level: row.level, touches: row.touches,
                qty, price, stop: row.stop, target: row.target, rr: row.rr,
                halfQty: half,
                riskRs: rc.per ? Math.round(rc.per * qty) : null,
                order_ids: ids, mock: !!isMock,
                ...explain(row),
            };
            taken.push(rec);
            console.log(`🤖 AUTOPILOT${isMock ? ' (MOCK)' : ''} BUY ${qty} ${row.tradingsymbol} @ ${price}`
                + ` — ${row.kind}`
                + (row.level != null ? ` off ${row.level} (${row.touches}t)` : ` — ${row.what || ''}`)
                + `, stop ${row.stop}${row.rr != null ? `, ${row.rr}R` : ''}`
                + (rec.riskRs != null ? `, risk ₹${rec.riskRs}` : '')
                + ` → ${ids.join(',')} [${n + 1}/${cfg.maxTradesPerDay} today]`);
            console.log(`   \u{1F4A1} why: ${rec.why}`);
            console.log(`   \u{1F4CA} confidence ${rec.confidence != null ? rec.confidence + '%' : 'unknown'} — ${rec.confWhy}`);
            console.log(`   \u{1F6AA} exit: ${rec.exit}`);
            return { action: 'placed', ...rec };

        } catch (e) {
            console.log(e, `❌ autopilot BUY ${row && row.tradingsymbol} failed`);
            return { action: 'error', why: String(e.message || e) };
        }
    }

    /*
    One entry point so there is exactly one place the journal is written.
    Recording at each of the dozen early returns would have meant a dozen
    chances to forget one.
    */
    async function onSetup(row) {
        const out = await decide(row);
        const rec = {
            at: new Date().toISOString(),
            tradingsymbol: row && row.tradingsymbol,
            kind: row && row.kind,
            ltp: row && row.ltp,
            rr: row && row.rr,
            touches: row && row.touches,
            verdict: row && row.verdict,
            blockers: (row && row.blockers) || [],
            action: (out && out.action) || 'error',
            why: (out && out.why) || null,
            qty: out && out.qty != null ? out.qty : null,
            price: out && out.price != null ? out.price : null,
            riskRs: out && out.riskRs != null ? out.riskRs : null,
            // the explanation, when there was an entry (real or shadow)
            stop: out && out.stop != null ? out.stop : null,
            confidence: out && out.confidence != null ? out.confidence : null,
            confWhy: (out && out.confWhy) || null,
            exit: (out && out.exit) || null,
        };
        journal.push(rec);
        appendJournal(rec);
        while (journal.length > JOURNAL_MAX) journal.shift();
        return out;
    }

    function status() {
        const cfg = readCfg();
        return {
            cfg, mock: !!isMock,
            armed: !!cfg.enabled,
            tradesToday: todayCount(),
            left: Math.max(0, cfg.maxTradesPerDay - todayCount(cfg.enabled ? taken : shadow)),
            lastEntryAt: lastEntryAt || null,
            taken: taken.slice(-20),
            /*
            What it would have done while switched off, and what that risk
            added up to. This is the number that answers "is arming this a
            good idea", which switched off used to be unanswerable.
            */
            wouldToday: todayCount(shadow),
            would: shadow.slice(-20),
            wouldRiskRs: shadow
                .filter(t => new Date(t.at).toDateString() == new Date().toDateString())
                .reduce((a, t) => a + (t.riskRs || 0), 0),
            /*
            Newest first: the page reads top-down and the last decision is
            the one that matters.
            */
            journal: journal.slice(-30).reverse(),
            scanned: journal.length,
            nextEntryInSec: (() => {
                const last = cfg.enabled ? lastEntryAt : lastShadowAt;
                return last
                    ? Math.max(0, Math.round(cfg.minGapMin * 60 - (Date.now() - last) / 1000))
                    : 0;
            })(),
        };
    }

    return { onSetup, status, readCfg, writeCfg, DEFAULTS };
}

module.exports = { createAutoPilot, readCfg, writeCfg, AUTO_DEFAULTS: DEFAULTS, CFG_FILE };
