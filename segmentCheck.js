/*
DAILY SEGMENT CHECK (23/12/2026, user: "daily after login check kill switch
status ... if disabled for trade enable for trade").

On 21/12/2026 the rule guard switched F&O off at Zerodha. Nothing switched it
back on, and on 23/12/2026 every SENSEX order was rejected with "BFO is
disabled for your account".

The status is read from Kite's own profile (`exchanges`), the same list the
order desk uses. The Console page is opened only when a segment is really off,
because each visit is a fresh login.

Rules:
  - once a day, trading days, after login; "done" once Kite lists NFO and BFO.
    Switched off later the same day (by hand or by the rule guard) stays off.
  - never undoes a rule guard stop or kill of the same day.
  - at most 2 tries a day; an OTP or a locked login is not tried again.
*/
const fs = require('fs');
const path = require('path');

const STATE_FILE = path.join(__dirname, 'segmentCheckState.json');
const RULE_STATE_FILE = path.join(__dirname, 'ruleGuardState.json');
const EXCHANGE_OF = { nse_fo: 'NFO', bse_fo: 'BFO' };
const MAX_TRIES = 2;
const FROM = '08:30', TO = '15:30';

function readJson(file) {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return {}; }
}

function istNow(d = new Date()) {
    const ist = new Date(d.getTime() + 330 * 60000);
    return { date: ist.toISOString().slice(0, 10), hhmm: ist.toISOString().slice(11, 16), dow: ist.getUTCDay() };
}

/*
deps: getKite(), enable(segs) -> killSwitch.run result, notify(title, body),
      now(), stateFile, ruleStateFile, log
*/
function createSegmentCheck(deps) {
    const stateFile = deps.stateFile || STATE_FILE;
    const ruleStateFile = deps.ruleStateFile || RULE_STATE_FILE;
    const now = deps.now || istNow;
    const log = deps.log || console.log;
    let busy = false;

    const missing = async () => {
        const p = await deps.getKite().getProfile();
        // no list at all is an odd reply, not proof that a segment is off
        if (!p || !Array.isArray(p.exchanges) || !p.exchanges.length) throw new Error('Kite profile has no exchange list');
        return Object.keys(EXCHANGE_OF).filter(s => !p.exchanges.includes(EXCHANGE_OF[s]));
    };
    const tell = (title, body) => {
        log(`${title}: ${body}`);
        try { Promise.resolve(deps.notify && deps.notify(title, body)).catch(() => { }); } catch (e) { /* alert only */ }
    };

    async function check() {
        const t = now();
        if (busy || t.dow === 0 || t.dow === 6 || t.hhmm < FROM || t.hhmm > TO) return 'idle';
        let st = readJson(stateFile);
        if (st.date !== t.date) st = { date: t.date, done: false, tries: 0, result: null };
        if (st.done) return 'done';
        const save = patch => { Object.assign(st, patch); fs.writeFileSync(stateFile, JSON.stringify(st, null, 2)); };

        busy = true;
        try {
            const off = await missing();
            if (!off.length) {
                save({ done: true, result: 'NFO and BFO enabled' });
                log('🔌 segment check: NFO and BFO are enabled for trading');
                return 'enabled';
            }
            const names = off.map(s => EXCHANGE_OF[s]).join(' + ');

            const day = readJson(ruleStateFile).day || {};
            if (day.date === t.date && (day.stopped || day.killed)) {
                save({ done: true, result: `${names} off, rule guard stopped today` });
                log(`🔌 segment check: ${names} is off, but the rule guard stopped trading today -- leaving it off`);
                return 'guard-stopped';
            }

            if (st.tries >= MAX_TRIES) {
                save({ done: true, result: `${names} still off after ${st.tries} tries` });
                tell('❌ F&O still disabled', `${names} is off at Zerodha. Enable by hand: https://console.zerodha.com/account/segment-activation`);
                return 'gave-up';
            }

            // counted before the click: a crash midway must not give endless logins
            save({ tries: st.tries + 1 });
            log(`🔌 segment check: ${names} is DISABLED -- enabling at Zerodha, try ${st.tries}`);
            try {
                await deps.enable(off);
            } catch (e) {
                save({ result: String(e.message || e), ...(e.noRetry ? { tries: MAX_TRIES } : {}) });
                log(`❌ segment check: enable failed: ${st.result}`);
                return 'failed';
            }
            // Kite's list is the proof, not the Console page
            if ((await missing()).length) return 'pending';
            save({ done: true, result: `${names} enabled` });
            tell('✅ F&O enabled', `${names} was off at Zerodha and is on again. Orders can go.`);
            return 'turned-on';
        } catch (e) {
            log('⚠️ segment check failed', e.message || e);
            return 'error';
        } finally { busy = false; }
    }

    return {
        check,
        start(everyMs = 5 * 60000) {
            check();
            const t = setInterval(check, everyMs);
            if (t.unref) t.unref();
        },
    };
}

module.exports = { createSegmentCheck, istNow };
