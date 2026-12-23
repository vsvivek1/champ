/*

warnLog.js -- every warning and every alert, written to disk the moment it happens.

Why this file exists: warnings only ever existed as console lines. PM2 rotates
those away, so by the next morning there was no way to ask "what did the app
warn me about before that trade". Two things write here now:

  1. a tap on console.log -- any line carrying a warning marker is appended
  2. a sink inside alertPhone -- every phone alert, title AND body, whether it
     reached a device or not

Format is JSON lines (one object per line), not a JSON array. An append is one
syscall, nothing is rewritten, and a crash halfway through cannot eat the rows
already on disk. The file rotates to .prev.jsonl past ROTATE_BYTES.

Nothing in here may throw and nothing in here may call the tapped console,
or a logging failure would take trading code down with it.

*/

const fs = require('fs');

const ROTATE_BYTES = 8 * 1024 * 1024;

/* The markers, most severe first. First match wins, so 🔴 beats ⚠️ on a line
   carrying both. */
const MARKERS = [
    { re: /🔴/, level: 'alert', word: 'unprotected' },
    { re: /‼️|‼/, level: 'alert', word: 'overruled' },
    { re: /🚨/, level: 'alert', word: 'emergency' },
    { re: /🚫/, level: 'reject', word: 'rejected' },
    { re: /❌/, level: 'reject', word: 'failed' },
    { re: /🔒/, level: 'lock', word: 'locked' },
    { re: /⚠️|⚠/, level: 'warn', word: 'warning' },
];

const SYMBOL_RE = /\b(?:NIFTY|BANKNIFTY|SENSEX|FINNIFTY|MIDCPNIFTY)[0-9A-Z]{4,}(?:CE|PE|FUT)\b/;

let FILE = null;
let raw = console.log;          // the real console.log, kept before any tap
let tapped = false;
let inside = false;             // recursion guard
let dropped = 0;
let rowSink = null;             // the phone app keeps the last few rows in memory
function setRowSink(fn) { rowSink = fn; }

function stamp() {
    const d = new Date(Date.now() + (5.5 * 60 + new Date().getTimezoneOffset()) * 60000);
    const p = n => String(n).padStart(2, '0');
    return {
        at: `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} `
            + `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`,
        date: `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`,
    };
}

function rotate() {
    try {
        const st = fs.statSync(FILE);
        if (st.size > ROTATE_BYTES) fs.renameSync(FILE, FILE.replace(/\.jsonl$/, '.prev.jsonl'));
    } catch (e) { /* no file yet, or rename refused -- keep appending */ }
}

/* The only writer. Never throws. */
function write(row) {
    if (!FILE) return null;
    const r = { ...stamp(), ...row };
    if (rowSink) { try { rowSink(r); } catch (e) { /* never break logging */ } }
    try {
        rotate();
        fs.appendFileSync(FILE, JSON.stringify(r) + '\n');
    } catch (e) {
        dropped++;
        if (dropped == 1 || dropped % 100 == 0) {
            try { raw(`⚠️ warnLog write failed (${dropped} dropped): ${e.message}`); } catch (e2) { }
        }
    }
    return r;
}

/* An explicit row from app code -- a gate verdict, a brake, a refusal. */
function logWarn(row) {
    const text = String(row.text || '');
    const m = MARKERS.find(x => x.re.test(text));
    return write({
        level: row.level || (m ? m.level : 'warn'),
        kind: row.kind || (m ? m.word : null),
        source: row.source || 'app',
        ...row,
        text,
    });
}

/* Every alertPhone call, whatever became of it. */
function logAlert({ title, body, key, outcome, detail }) {
    const text = `${title || ''} — ${body || ''}`;
    return write({
        level: outcome == 'sent' ? 'alert' : 'alert-dropped',
        kind: 'phone', source: 'alertPhone',
        title: title || null, body: body == null ? null : String(body),
        key: key || null, outcome: outcome || null, detail: detail || null,
        symbol: (text.match(SYMBOL_RE) || [null])[0],
        text,
    });
}

/*
The console tap. Every console.log still prints exactly as before; lines
carrying a warning marker also land on disk. Kept narrow on purpose -- the
boot chatter and the ordinary fill lines are not warnings and would bury
the rows that matter.
*/
function tapConsole(file) {
    FILE = file;
    if (tapped) return;
    tapped = true;
    raw = console.log.bind(console);
    const util = require('util');
    console.log = function (...args) {
        raw(...args);
        if (inside) return;
        inside = true;
        try {
            const text = util.format(...args);
            const m = MARKERS.find(x => x.re.test(text));
            if (m && !/warnLog write failed/.test(text)) {
                write({
                    level: m.level, kind: m.word, source: 'console',
                    symbol: (text.match(SYMBOL_RE) || [null])[0],
                    text: text.length > 4000 ? text.slice(0, 4000) + ' …[cut]' : text,
                });
            }
        } catch (e) { /* a logging bug must never reach trading code */ }
        finally { inside = false; }
    };
    write({ level: 'info', kind: 'boot', source: 'warnLog', text: '📒 warnLog on — every warning and alert is written here' });
}

/*
Read back. Newest last, same as the file. `date` narrows to one day,
`level` to one severity, `q` is a plain substring match on the text.
*/
function readWarn({ date, level, q, limit = 200 } = {}) {
    if (!FILE) return { rows: [], totals: {} };
    let lines = [];
    for (const f of [FILE.replace(/\.jsonl$/, '.prev.jsonl'), FILE]) {
        try { lines = lines.concat(fs.readFileSync(f, 'utf8').split('\n')); } catch (e) { }
    }
    const rows = [];
    const totals = { alert: 0, 'alert-dropped': 0, warn: 0, reject: 0, lock: 0, info: 0 };
    for (const ln of lines) {
        if (!ln.trim()) continue;
        let r; try { r = JSON.parse(ln); } catch (e) { continue; }
        if (date && r.date != date) continue;
        totals[r.level] = (totals[r.level] || 0) + 1;
        if (level && r.level != level) continue;
        if (q && !String(r.text || '').toLowerCase().includes(String(q).toLowerCase())) continue;
        rows.push(r);
    }
    return { rows: rows.slice(-limit), shown: Math.min(rows.length, limit), matched: rows.length, totals };
}

module.exports = { setRowSink, tapConsole, logWarn, logAlert, readWarn };
