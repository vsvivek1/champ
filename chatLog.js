/*
THE CHAT LOG: every Claude chat of this folder, readable in chartApp's
"chats" tab.

Claude Code keeps each chat as a .jsonl in ~/.claude/projects/<folder>.
Those files are huge (tool output, system text) and Claude Code removes old
ones by itself, so this saves only the talk, one small file per chat, in
chats/ (git-ignored -- never commit it).

It runs as a CHILD PROCESS (node chatLog.js). The live server never parses a
transcript: some are 25 MB and it has orders to watch. Each run reads only
what was added since the last one.
*/
const fs = require('fs');
const os = require('os');
const path = require('path');

const SRC = process.env.CHAT_SRC || path.join(os.homedir(), '.claude', 'projects',
    __dirname.replace(/[^a-zA-Z0-9]/g, '-'));
const OUT = process.env.CHAT_OUT || path.join(__dirname, 'chats');
const VERSION = 1;   // raise it to make every chat be read again from the start

const ID_RE = /^[0-9a-f-]{8,64}$/i;

// keys and tokens someone pasted or printed must not reach a phone screen
const SECRETS = [
    [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g, '[key hidden]'],
    [/\b(sk-[\w-]{16,}|gh[pousr]_\w{20,}|github_pat_\w{20,}|xox[abprs]-[\w-]{10,}|AKIA[0-9A-Z]{16}|AIza[\w-]{30,}|eyJ[\w-]{10,}\.[\w-]{10,}(\.[\w-]*)?)/g, '[key hidden]'],
    [/(mongodb(?:\+srv)?|postgres(?:ql)?|mysql|rediss?|https?):\/\/[^\s/:@]+:[^\s/@]+@/gi, '$1://[hidden]@'],
    [/\b((?:access|request|refresh|enc|public|auth|bearer)[_-]?token|api[_-]?(?:key|secret)|client[_-]?secret|secret|password|passwd|pwd|totp(?:[_-]?secret)?)(["'`]?\s*[:=]\s*["'`]?)(?=[^\s"'`,;]*\d)[^\s"'`,;]{6,}/gi, '$1$2[hidden]'],
];
function redact(s) {
    for (const [re, to] of SECRETS) s = s.replace(re, to);
    return s;
}

const SYSTEM_START = ['This session is being continued', '<local-command', '<command-', '<task-notification', '<bash-', 'Caveat:', '[Request interrupted'];

function textOf(c) {
    if (Array.isArray(c)) c = c.filter(b => b && b.type == 'text').map(b => b.text || '').join('\n\n');
    return typeof c == 'string' ? c : '';
}

// one transcript record -> { id, who, at, text }, or null when it is not talk
function messageOf(r) {
    let who, c, id = r.uuid, origin = r.origin;
    if (r.isMeta || r.isCompactSummary || r.isSidechain) return null;
    if (r.type == 'attachment') {
        // typed while Claude was still working
        const a = r.attachment || {};
        if (a.type != 'queued_command') return null;
        who = 'you'; c = a.prompt; origin = a.origin; id = a.source_uuid || id;
    } else if (r.type == 'user' || r.type == 'assistant') {
        who = r.type == 'user' ? 'you' : 'claude';
        c = (r.message || {}).content;
    } else return null;
    if (who == 'you' && origin && origin.kind && origin.kind != 'human') return null;
    const text = textOf(c)
        .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '')
        .replace(/<\/?pasted_content[^>]*>/g, '').trim();
    if (!text || SYSTEM_START.some(s => text.startsWith(s))) return null;
    return { id, who, at: r.timestamp, text: redact(text) };
}

function writeJson(file, data) {
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data), { mode: 0o600 });
    fs.renameSync(tmp, file);
}
function readJson(file) {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return null; }
}

// read what was added to one transcript; true when the saved chat changed
function saveOne(src, out, id) {
    const size = fs.statSync(src).size;
    let chat = readJson(out);
    if (!chat || chat.version != VERSION) chat = { version: VERSION, id, title: null, offset: 0, msgs: [] };
    if (size == chat.offset) return false;
    // shorter than before: the file was rewritten, read it all, keep what we have
    if (size < chat.offset) chat.offset = 0;
    const fd = fs.openSync(src, 'r');
    const buf = Buffer.alloc(size - chat.offset);
    let got = 0;
    try { got = fs.readSync(fd, buf, 0, buf.length, chat.offset); } finally { fs.closeSync(fd); }
    // a line still being written waits for the next run
    const end = buf.subarray(0, got).lastIndexOf(10) + 1;
    if (!end) return false;
    const seen = new Set(chat.msgs.map(m => m.id));
    for (const line of buf.toString('utf8', 0, end).split('\n')) {
        if (!line) continue;
        let r; try { r = JSON.parse(line); } catch (_) { continue; }
        if (r.type == 'custom-title' && r.customTitle) { chat.title = redact(r.customTitle); chat.named = true; }
        if (r.type == 'ai-title' && r.aiTitle && !chat.named) chat.title = redact(r.aiTitle);
        const m = messageOf(r);
        if (!m || seen.has(m.id)) continue;
        seen.add(m.id);
        chat.msgs.push(m);
    }
    chat.msgs.sort((a, b) => a.at < b.at ? -1 : a.at > b.at ? 1 : 0);
    chat.offset += end;
    writeJson(out, chat);
    return true;
}

function run(srcDir = SRC, outDir = OUT) {
    fs.mkdirSync(outDir, { recursive: true, mode: 0o700 });
    let changed = 0;
    const files = fs.existsSync(srcDir) ? fs.readdirSync(srcDir).filter(f => f.endsWith('.jsonl')) : [];
    for (const f of files) {
        const id = f.slice(0, -6);
        if (!ID_RE.test(id)) continue;
        try { if (saveOne(path.join(srcDir, f), path.join(outDir, `${id}.json`), id)) changed++; }
        catch (e) { console.error('⚠️ chat not saved', id, e.message); }
    }
    // the list is made from the saved copies, so a chat Claude Code removed stays
    if (changed || !fs.existsSync(path.join(outDir, 'index.json'))) {
        const list = fs.readdirSync(outDir).filter(f => f.endsWith('.json') && f != 'index.json')
            .map(f => readJson(path.join(outDir, f))).filter(c => c && c.msgs && c.msgs.length)
            .map(c => ({ id: c.id, title: c.title || (c.msgs.find(m => m.who == 'you') || c.msgs[0]).text.slice(0, 70),
                first: c.msgs[0].at, last: c.msgs[c.msgs.length - 1].at, count: c.msgs.length }))
            .sort((a, b) => a.last < b.last ? 1 : -1);
        writeJson(path.join(outDir, 'index.json'), list);
    }
    return { files: files.length, changed };
}

/*
Who may read the chats: this computer, the home network, the tailnet. The app
has no login, so anything that came through a public address is refused.
*/
function privateIp(ip) {
    ip = String(ip || '').trim().toLowerCase().replace(/^::ffff:/, '');
    if (ip == '::1' || /^f[cd][0-9a-f]{2}:/.test(ip) || /^fe80:/.test(ip)) return true;
    const p = ip.split('.').map(Number);
    if (p.length != 4 || p.some(n => !(n >= 0 && n <= 255))) return false;
    return p[0] == 127 || p[0] == 10 || (p[0] == 192 && p[1] == 168) ||
        (p[0] == 172 && p[1] >= 16 && p[1] <= 31) || (p[0] == 100 && p[1] >= 64 && p[1] <= 127);
}
// a name on the public internet pointed at this computer is refused as well
function privateHost(host) {
    const h = String(host || '').toLowerCase().replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
    return privateIp(h) || /^[a-z0-9-]+$/.test(h) || /\.(ts\.net|local|lan|home\.arpa)$/.test(h);
}
function mayRead(req) {
    const h = req.headers || {};
    if (h['tailscale-funnel-request'] || h['cf-connecting-ip']) return false;
    const via = String(h['x-forwarded-for'] || '').split(',').map(s => s.trim()).filter(Boolean);
    return privateIp(req.socket.remoteAddress) && via.every(privateIp) && privateHost(h.host);
}

module.exports = { messageOf, redact, saveOne, run, mayRead, privateIp, ID_RE, OUT };

if (require.main === module) {
    try { os.setPriority(10); } catch (_) {}   // the live app goes first
    const r = run();
    console.log(`💬 chats: ${r.files} files, ${r.changed} updated`);
}
