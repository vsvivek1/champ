/*
KILL SWITCH (08/12/2026)

Kite Connect has no kill-switch API. The kill switch lives only on
console.zerodha.com > Account > Segment activation > "Kill switch". This file
logs in there headless (same .env as login.js: USER_ID, PASSWORD, TOTP_SECRET)
and turns segments off. Node + puppeteer port of the Python zkill.py.

Zerodha: "Before you disable a segment, ensure you have no open orders or
positions." ruleGuard.js only calls this once F&O is flat and resting F&O
orders are cancelled. Re-enabling is only possible after 12 hours.

CLI (run these on the ThinkPad first; the selectors are untested on the real
page):
  node killSwitch.js --status --debug            log in, print ON/OFF, change nothing
  node killSwitch.js --off nse_fo --dry-run --debug   toggle, skip Continue, reload
  node killSwitch.js --off nse_fo bse_fo         the real thing
  node killSwitch.js --on nse_fo                 back on (only 12h after a kill)
  add --headed to watch it in a window

Debug screenshots + HTML go to ./killSwitchDebug/<time>/.

No retries on a login rejection: a few wrong logins lock the account.
*/

const fs = require('fs');
const path = require('path');
try { require('dotenv').config({ path: path.join(__dirname, '.env') }); } catch { }

const START_URL = 'https://console.zerodha.com/account/segment-activation';
const DEBUG_ROOT = path.join(__dirname, 'killSwitchDebug');
const { refuseIfLocked, lockLogin } = require('./loginLock.js');

// Label text on the page for each segment, matched against a row's text.
const SEGMENTS = {
    nse_eq: 'NSE.*(Equity|EQ)',
    bse_eq: 'BSE.*(Equity|EQ)',
    nse_fo: 'NSE.*(F\\s*&\\s*O|F\\s*and\\s*O|Futures)',
    bse_fo: 'BSE.*(F\\s*&\\s*O|F\\s*and\\s*O|Futures)',
};
// tried in order; the first container that holds the label and exactly one toggle wins
const TOGGLE_SELECTORS = ["input[type='checkbox']", "[role='switch']", '.su-switch', '.switch', '.toggle'];
const ROW_CONTAINERS = ['tr', 'li', 'label', 'div.row', 'div'];
// On the Kill switch tab, does a CHECKED toggle mean "segment active"? Flip if --status reads backwards.
const CHECKED_MEANS_ACTIVE = true;

const sleep = ms => new Promise(r => setTimeout(r, ms));

function creds() {
    const e = process.env;
    // same names as login.js; trimmed so a stray space or \r in .env can't break it
    const c = {
        user: String(e.USER_ID || e.user_id || '').trim(),
        pass: String(e.PASSWORD || e.password || '').trim(),
        secret: String(e.TOTP_SECRET || e.totp_secret || '').replace(/\s+/g, ''),
    };
    if (!c.user || !c.pass || !c.secret) throw new Error('Missing USER_ID / PASSWORD / TOTP_SECRET in .env');
    return c;
}

function chromePath(puppeteer) {
    const fromEnv = process.env.PUPPETEER_EXECUTABLE_PATH;
    if (fromEnv && fs.existsSync(fromEnv)) return fromEnv;
    const system = ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser']
        .find(p => fs.existsSync(p));
    if (system) return system;
    return puppeteer.executablePath();
}

function makeDebug(enabled) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const dir = path.join(DEBUG_ROOT, stamp);
    let n = 0;
    return async (page, name, force = false) => {
        if (!enabled && !force) return;
        try {
            fs.mkdirSync(dir, { recursive: true });
            n++;
            const base = path.join(dir, `${String(n).padStart(2, '0')}-${name}`);
            await page.screenshot({ path: `${base}.png`, fullPage: true });
            fs.writeFileSync(`${base}.html`, await page.content());
            console.log(`📸 ${base}.png`);
        } catch (e) { console.log('⚠️ killSwitch screenshot failed', e.message); }
    };
}

async function bodyText(page) {
    try { return await page.evaluate(() => (document.body ? document.body.innerText : '')); }
    catch { return ''; }
}

async function clickByText(page, re, { tags = 'button, a, [role="tab"], [role="button"], li, span, div' } = {}) {
    return page.evaluate((src, flags, tags) => {
        const rx = new RegExp(src, flags);
        const els = [...document.querySelectorAll(tags)]
            .filter(el => el.offsetParent !== null && rx.test((el.innerText || '').trim()));
        // the smallest matching element is the real control, not a wrapper
        els.sort((a, b) => (a.innerText || '').length - (b.innerText || '').length);
        if (!els.length) return false;
        els[0].click();
        return true;
    }, re.source, re.flags, tags);
}

// Same field list and the same type-then-read-back as login.js. #userid /
// bare password inputs are left out on purpose: typing the OTP into the user
// id box burns a login attempt.
/*
Kite's External TOTP box (10/12/2026 screenshot) draws six dots over the real
<input>, which can be zero-size or transparent. A mouse click on it throws
"Node is either not clickable", and a "must be visible" check skips it for
ever ("TOTP field not found"). So: focus it through the DOM; if focus does not
land, click the nearest ancestor that has a size; type with the keyboard; read
the value back; and as a last resort set it the way React/Vue notice.
*/
async function typeVerified(page, node, value) {
    for (let i = 0; i < 3; i++) {
        try {
            await node.evaluate(el => { el.scrollIntoView({ block: 'center' }); el.focus(); });
            let focused = await node.evaluate(el => document.activeElement === el);
            if (!focused) {
                const pt = await node.evaluate(el => {
                    let p = el;
                    while (p && p.getBoundingClientRect().width === 0) p = p.parentElement;
                    if (!p) return null;
                    const r = p.getBoundingClientRect();
                    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
                });
                if (pt) await page.mouse.click(pt.x, pt.y);
                focused = await node.evaluate(el => document.activeElement === el);
                if (!focused) await node.evaluate(el => el.focus());
            }
            await node.evaluate(el => {
                const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
                set.call(el, '');
                el.dispatchEvent(new Event('input', { bubbles: true }));
            });
            await page.keyboard.type(value, { delay: 100 });
            if ((await node.evaluate(el => el.value)) === value) return true;
            // keystrokes did not stick: set it directly and tell the framework
            await node.evaluate((el, v) => {
                const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
                set.call(el, v);
                el.dispatchEvent(new Event('input', { bubbles: true }));
                el.dispatchEvent(new Event('change', { bubbles: true }));
            }, value);
            if ((await node.evaluate(el => el.value)) === value) return true;
        } catch (e) {
            await sleep(400);
        }
    }
    return false;
}

// click the submit button without the mouse-hit check; Enter as the fallback
async function submitForm(page, field) {
    const ok = await page.evaluate(() => {
        const b = [...document.querySelectorAll("button[type='submit']")]
            .find(x => { const r = x.getBoundingClientRect(); return r.width > 0 && r.height > 0 && !x.disabled; });
        if (b) { b.click(); return true; }
        return false;
    }).catch(() => false);
    if (!ok && field) await field.press('Enter').catch(() => {});
}

async function typeTotp(page, otp) {
    const selectors = ['#pin', 'input[name="twofa-value"]', 'input[autocomplete="one-time-code"]', 'input[type="number"]'];
    // Kite's 2FA box can reuse id="userid" (label "External TOTP"). Only look at
    // those once the password box is gone, so an OTP can never land in the user id field.
    if (!(await page.$('input[type="password"], #password')))
        selectors.push('input[label="External TOTP" i]', 'input[placeholder*="TOTP" i]', 'input#userid[maxlength="6"]', 'input[maxlength="6"]');
    for (const sel of selectors) {
        const nodes = await page.$$(sel);
        if (nodes.length === 1) return typeVerified(page, nodes[0], otp);
        if (nodes.length >= 6 && otp.length === 6) {
            let ok = true;
            for (let i = 0; i < 6; i++) if (!(await typeVerified(page, nodes[i], otp[i]))) ok = false;
            return ok;
        }
    }
    return false;
}

async function login(page, dbg) {
    // authenticator, not totp: otplib's totp reads the secret as plain ASCII, but
    // Zerodha's TOTP key is base32 (what authenticator apps use) -> "Invalid TOTP"
    const { authenticator: totp } = require('otplib');
    totp.options = { step: 30, window: 1 };
    const c = creds();

    const resp = await page.goto(START_URL, { waitUntil: 'networkidle2' });
    await dbg(page, 'start');
    // TOTP codes are time-based: a laptop clock off by 30s+ gives wrong codes
    try {
        const served = Date.parse(resp.headers().date);
        if (served) {
            const drift = Math.round((Date.now() - served) / 1000);
            console.log(`🕒 laptop clock vs Zerodha: ${drift >= 0 ? '+' : ''}${drift}s`);
            if (Math.abs(drift) > 15) console.log('⚠️ clock is off; TOTP codes may be refused. Run: sudo timedatectl set-ntp true');
        }
    } catch { }
    if (/console\.zerodha\.com/.test(page.url()) && !/login/.test(page.url())) {
        if (!(await page.$('#userid'))) { console.log('🔑 console: already logged in'); return; }
    }
    // Console may show its own "Login with Kite" button first
    if (!/kite\.zerodha\.com/.test(page.url()) && !(await page.$('#userid'))) {
        await clickByText(page, /login/i, { tags: 'button, a' });
        await page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 20000 }).catch(() => {});
    }

    await page.waitForSelector('#userid', { timeout: 20000 });
    // console -> kite is a redirect into a single-page app; let it settle so
    // keystrokes are not lost to a re-render
    await page.waitForNetworkIdle({ idleTime: 800, timeout: 15000 }).catch(() => {});
    await sleep(800);
    console.log(`🔑 console login via ${new URL(page.url()).host}; .env USER_ID ${c.user.length} chars, PASSWORD ${c.pass.length} chars, TOTP_SECRET ${c.secret.length} chars`);

    const rejected = async () => {
        const m = (await bodyText(page)).match(/Invalid username or password|User is blocked|account is locked[^.]*/i);
        return m ? m[0] : null;
    };
    const stale = await rejected();   // text already on the page before we submit is not our rejection

    // type, read back, retype: a dropped key is a wrong password and a burned login attempt
    for (const [sel, val, name] of [['#userid', c.user, 'user id'], ['#password', c.pass, 'password']]) {
        const el = await page.waitForSelector(sel, { timeout: 10000 });
        const ok = await typeVerified(page, el, val);
        if (!ok) { await dbg(page, 'type-failed', true); throw Object.assign(new Error(`could not type the ${name} reliably; not submitting`), { noRetry: true }); }
    }
    await dbg(page, 'login-filled');
    await submitForm(page, await page.$('#password'));
    await sleep(2500);

    let why = await rejected();
    if (why && why !== stale) throw Object.assign(new Error(`Zerodha rejected the login: "${why}"`), { noRetry: true });

    // Kite sometimes skips 2FA and lands straight on console: that IS a login
    const onConsole = async () => /console\.zerodha\.com/.test(page.url()) && !(await page.$('#userid'));
    const start = Date.now();
    let done = false;
    while (Date.now() - start < 35000 && !done) {
        if (await onConsole()) {
            await page.waitForNetworkIdle({ idleTime: 800, timeout: 20000 }).catch(() => {});
            console.log('🔑 console: logged in (Kite asked no TOTP)');
            return;
        }
        // don't use a code about to expire
        if (30 - (Date.now() / 1000) % 30 < 5) await sleep(6000);
        done = await typeTotp(page, totp.generate(c.secret)).catch(() => false);
        if (!done) {
            why = await rejected();
            if (why) throw Object.assign(new Error(`Zerodha rejected the login: "${why}"`), { noRetry: true });
            await sleep(300);
        }
    }
    if (!done) {
        await dbg(page, 'no-totp-field', true);
        // say what IS on the page, so the next fix needs no guessing (no values, only field names)
        const info = await page.evaluate(() => ({
            url: location.host + location.pathname,
            inputs: [...document.querySelectorAll('input')].map(i =>
                `${i.tagName.toLowerCase()}#${i.id || '-'}[name=${i.name || '-'} type=${i.type} ph=${i.placeholder || '-'} vis=${i.offsetParent !== null}]`),
            text: (document.body ? document.body.innerText : '').replace(/\s+/g, ' ').slice(0, 400),
        })).catch(() => ({}));
        throw Object.assign(new Error(`TOTP field not found at ${info.url}. Inputs: ${(info.inputs || []).join(' ')} | Page says: ${info.text}`), { noRetry: true });
    }
    await dbg(page, 'totp-filled');
    // Kite usually auto-submits after 6 digits; only press submit if still on kite
    await sleep(1500);
    if (!/console\.zerodha\.com/.test(page.url())) await submitForm(page, null);
    const deadline = Date.now() + 45000;
    const clickedSteps = new Set();
    while (Date.now() < deadline && !/console\.zerodha\.com/.test(page.url())) {
        const txt = await bodyText(page);
        const bad = txt.match(/(invalid|incorrect|wrong)[^.\n]*(totp|otp|code|pin)[^.\n]*/i);
        if (bad) {
            await dbg(page, 'totp-refused', true);
            throw Object.assign(new Error(`Zerodha refused the TOTP: "${bad[0].trim()}" (check the laptop clock and TOTP_SECRET)`), { noRetry: true });
        }
        // an extra "Continue / Authorize" screen for the console app
        const step = await page.evaluate(() => {
            const b = [...document.querySelectorAll('button, a')]
                .find(x => x.offsetParent !== null && /^\s*(continue|authori[sz]e|allow|proceed|accept)\s*$/i.test(x.innerText || ''));
            return b ? b.innerText.trim() : null;
        });
        if (step && !clickedSteps.has(step)) {
            clickedSteps.add(step);
            console.log(`🔑 kite shows "${step}", clicking it`);
            await page.evaluate(t => {
                const b = [...document.querySelectorAll('button, a')].find(x => x.offsetParent !== null && (x.innerText || '').trim() === t);
                if (b) b.click();
            }, step);
            await dbg(page, 'clicked-' + step.toLowerCase());
        }
        await sleep(500);
    }
    if (!/console\.zerodha\.com/.test(page.url())) {
        await dbg(page, 'no-redirect', true);
        const txt = (await bodyText(page)).replace(/\s+/g, ' ').slice(0, 300);
        throw Object.assign(new Error(`login did not land on console (at ${page.url().split('?')[0]}). Page says: ${txt}`), { noRetry: true });
    }
    await page.waitForNetworkIdle({ idleTime: 800, timeout: 20000 }).catch(() => {});
    console.log('🔑 console: logged in');
}

async function openKillTab(page, dbg) {
    if (!/segment-activation/.test(page.url())) {
        await page.goto(START_URL, { waitUntil: 'networkidle2' });
    }
    const deadline = Date.now() + 20000;
    let ok = false;
    while (!ok && Date.now() < deadline) {
        ok = await clickByText(page, /^\s*kill\s*switch\s*$/i);
        if (!ok) await sleep(500);
    }
    if (!ok) { await dbg(page, 'no-kill-tab', true); throw new Error('"Kill switch" tab not found'); }
    await sleep(1500);
    await dbg(page, 'kill-switch-tab');
}

/*
Runs in the page. Finds each segment's row by its label and reads (or clicks)
its toggle. Returns { seg: true|false|null } -- true = checked.
*/
function pageToggles(arg) {
    const { segs, toggleSels, containers, clickSeg } = arg;
    const out = {};
    const checkedOf = t => {
        if (t.matches("input[type='checkbox']")) return t.checked;
        const aria = t.getAttribute('aria-checked');
        if (aria != null) return aria === 'true';
        const inner = t.querySelector("input[type='checkbox']");
        if (inner) return inner.checked;
        return /\b(on|active|checked)\b/.test(t.className || '');
    };
    for (const [seg, src] of Object.entries(segs)) {
        const rx = new RegExp(src, 'is');
        let found = null;
        outer: for (const tsel of toggleSels) {
            for (const c of containers) {
                // only rows on screen: the "Manage segments" tab keeps its own
                // (always ticked) checkboxes in the DOM while the Kill switch tab shows
                const rows = [...document.querySelectorAll(c)]
                    .filter(r => r.offsetParent !== null && rx.test(r.innerText || ''))
                    // one segment per row: a box around several rows could hold the
                    // label of a killed (toggle-less) segment plus one other toggle
                    .filter(r => ((r.innerText || '').match(/\b(NSE|BSE)\b/g) || []).length <= 1)
                    .sort((a, b) => (a.innerText || '').length - (b.innerText || '').length);
                for (const r of rows.slice(0, 50)) {
                    const ts = r.querySelectorAll(tsel);
                    if (ts.length === 1) { found = ts[0]; break outer; }
                }
            }
        }
        if (!found) {
            // 16/12 live: once a segment is killed, its row stays on the Kill switch
            // tab but the toggle is gone (re-enable locked for 12h) -> 'gone' = OFF
            const labelled = [...document.querySelectorAll('div, li, tr, label, p, span')]
                .some(e => e.offsetParent !== null && e.children.length < 8 && rx.test(e.innerText || ''));
            out[seg] = labelled ? 'gone' : null;
            continue;
        }
        if (seg === clickSeg) {
            // a hidden checkbox inside a styled switch: click its label/parent
            const target = found.offsetParent === null && found.parentElement ? found.parentElement : found;
            target.click();
        }
        out[seg] = checkedOf(found);
    }
    return out;
}

async function readStates(page) {
    const raw = await page.evaluate(pageToggles, {
        segs: SEGMENTS, toggleSels: TOGGLE_SELECTORS, containers: ROW_CONTAINERS, clickSeg: null,
    });
    const out = {};
    for (const [k, v] of Object.entries(raw)) out[k] = v == null ? null : v === 'gone' ? false : (CHECKED_MEANS_ACTIVE ? v : !v);
    return out;
}

async function clickToggle(page, seg) {
    await page.evaluate(pageToggles, {
        segs: { [seg]: SEGMENTS[seg] }, toggleSels: TOGGLE_SELECTORS, containers: ROW_CONTAINERS, clickSeg: seg,
    });
}

async function clickContinues(page, dbg, max = 3) {
    let n = 0;
    for (let i = 0; i < max; i++) {
        await sleep(1200);
        const txt = await bodyText(page);
        if (/\bOTP\b/i.test(txt) && (await page.$("input[type='number'], input[type='tel']"))) {
            await dbg(page, 'otp-prompt', true);
            throw Object.assign(new Error('Zerodha asked for an OTP; do this step by hand'), { noRetry: true });
        }
        const clicked = await page.evaluate(() => {
            const btns = [...document.querySelectorAll('button')]
                .filter(b => b.offsetParent !== null && !b.disabled && /^\s*(continue|confirm|proceed)\s*$/i.test(b.innerText || ''));
            if (!btns.length) return false;
            btns[btns.length - 1].click();   // last = topmost modal
            return true;
        });
        if (!clicked) break;
        n++;
        await dbg(page, `continue-${n}`);
    }
    return n;
}

const fmt = st => Object.entries(st).map(([k, v]) => `${k}=${v == null ? '?' : (v ? 'ON' : 'OFF')}`).join(', ');

/*
run({ action: 'status'|'off'|'on', segs: ['nse_fo','bse_fo'], dryRun, debug, headed })
Resolves { ok, states, changed } or throws.
*/
async function run({ action = 'status', segs = [], dryRun = false, debug = false, headed = false } = {}) {
    for (const s of segs) if (!SEGMENTS[s]) throw new Error(`unknown segment ${s}; use ${Object.keys(SEGMENTS).join(', ')}`);
    refuseIfLocked('killSwitch');   // a failed login earlier: never try again by itself
    creds();   // fail before launching a browser
    const puppeteer = require('puppeteer');
    const dbg = makeDebug(debug);
    const browser = await puppeteer.launch({
        headless: headed ? false : 'new',
        executablePath: chromePath(puppeteer),
        args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--window-size=1366,900'],
        protocolTimeout: 120000,
    });
    const page = await browser.newPage();
    page.setDefaultTimeout(30000);
    await page.setViewport({ width: 1366, height: 900 });
    await page.setUserAgent('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36');
    try {
        try { await login(page, dbg); }
        catch (e) { lockLogin('killSwitch', e.message); throw e; }
        await openKillTab(page, dbg);
        let states = await readStates(page);
        console.log(`🔌 kill switch page: ${fmt(states)}`);
        if (action === 'status') return { ok: true, states, changed: [] };

        const want = action === 'on';
        const todo = [];
        for (const s of segs) {
            if (states[s] == null) throw new Error(`toggle for ${s} not found (run --status --debug and adjust SEGMENTS)`);
            if (states[s] === want) { console.log(`🔌 ${s} already ${want ? 'ON' : 'OFF'}`); continue; }
            await clickToggle(page, s);
            await sleep(500);
            todo.push(s);
        }
        if (!todo.length) return { ok: true, states, changed: [] };
        await dbg(page, 'toggled');
        if (dryRun) {
            console.log(`🔌 DRY RUN: toggled ${todo.join(', ')} but not clicking Continue; reloading to discard`);
            await page.reload({ waitUntil: 'networkidle2' });
            return { ok: true, states, changed: [], dryRun: true };
        }
        const n = await clickContinues(page, dbg);
        if (!n) { await dbg(page, 'no-continue', true); throw new Error('no Continue button appeared after toggling'); }
        await sleep(2500);
        await dbg(page, 'after-continue');

        await page.goto(START_URL, { waitUntil: 'networkidle2' });
        await openKillTab(page, dbg);
        states = await readStates(page);
        console.log(`🔌 after: ${fmt(states)}`);
        const bad = segs.filter(s => states[s] !== want);
        if (bad.length) {
            // 16/12 live test: BSE eq WAS deactivated, but the re-read still said ON.
            // Continue was pressed, so report done-but-unverified; never retry (a
            // second click could flip things back).
            await dbg(page, 'verify-unclear', true);
            console.log(`⚠️ Continue pressed but the page still reads ${fmt(states)}; check Console by hand`);
            return { ok: true, states, changed: todo, verified: false };
        }
        return { ok: true, states, changed: todo, verified: true };
    } catch (e) {
        await dbg(page, 'error', true);
        throw e;
    } finally {
        await browser.close().catch(() => {});
    }
}

module.exports = { run, SEGMENTS, _test: { typeTotp, typeVerified } };

if (require.main === module) {
    const argv = process.argv.slice(2);
    const flag = f => argv.includes(f);
    const listAfter = f => {
        const i = argv.indexOf(f);
        if (i < 0) return null;
        const out = [];
        for (let j = i + 1; j < argv.length && !argv[j].startsWith('--'); j++) out.push(argv[j]);
        return out;
    };
    const off = listAfter('--off'), on = listAfter('--on');
    const action = off ? 'off' : on ? 'on' : flag('--status') ? 'status' : null;
    if (!action) {
        console.log('usage: node killSwitch.js --status | --off nse_fo [bse_fo] | --on nse_fo  [--dry-run] [--debug] [--headed]');
        process.exit(2);
    }
    run({ action, segs: off || on || [], dryRun: flag('--dry-run'), debug: flag('--debug'), headed: flag('--headed') })
        .then(r => { console.log(JSON.stringify(r.states)); process.exit(0); })
        .catch(e => { console.error('❌ killSwitch:', e.message); process.exit(1); });
}
