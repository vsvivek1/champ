const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const c = require('../chatLog.js');

const user = (uuid, text, x = {}) => ({ type: 'user', uuid, timestamp: '2026-12-28T04:00:00Z', origin: { kind: 'human' }, message: { content: text }, ...x });

test('only the talk is kept', () => {
    assert.equal(c.messageOf(user('a', 'hi <system-reminder>x</system-reminder>')).text, 'hi');
    assert.equal(c.messageOf(user('b', '<task-notification>x', { origin: { kind: 'task-notification' } })), null);
    assert.equal(c.messageOf(user('c', 'This session is being continued from', { isCompactSummary: true })), null);
    assert.equal(c.messageOf({ type: 'user', uuid: 'd', message: { content: [{ type: 'tool_result', content: 'secret' }] } }), null);
    assert.equal(c.messageOf({ type: 'attachment', uuid: 'e', attachment: { type: 'queued_command', prompt: 'typed later', origin: { kind: 'human' }, source_uuid: 'q' } }).id, 'q');
    assert.equal(c.messageOf({ type: 'assistant', uuid: 'f', message: { content: [{ type: 'thinking', thinking: 't' }, { type: 'text', text: 'ok' }, { type: 'tool_use' }] } }).text, 'ok');
});

test('keys are hidden, ordinary talk is not', () => {
    for (const s of ['access_token: "abc123def456ghi"', 'password=Hunter22x', 'sk-ant-api03-abcdefghijklmnop', 'mongodb://me:pa55@host/db'])
        assert.match(c.redact(s), /hidden/, s);
    for (const s of ['instrument token 12345678 ticked', 'SL 16.95, 195 qty', 'the secret: wait for the candle'])
        assert.equal(c.redact(s), s);
});

test('reads only what was added, and keeps a chat whose file is gone', () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-')), src = path.join(d, 's'), out = path.join(d, 'o');
    fs.mkdirSync(src);
    const f = path.join(src, 'aaaaaaaa-1.jsonl'.replace('-1', '-0001')), line = o => JSON.stringify(o) + '\n';
    const saved = () => JSON.parse(fs.readFileSync(path.join(out, 'aaaaaaaa-0001.json')));
    fs.writeFileSync(f, line(user('1', 'one')) + line({ type: 'ai-title', aiTitle: 'T' }) + '{"half":');
    assert.equal(c.run(src, out).changed, 1);
    assert.deepEqual(saved().msgs.map(m => m.text), ['one']);
    fs.writeFileSync(f, line(user('1', 'one')) + line({ type: 'ai-title', aiTitle: 'T' }) + line(user('2', 'two ₹')));
    c.run(src, out);
    assert.deepEqual(saved().msgs.map(m => m.text), ['one', 'two ₹']);
    assert.equal(c.run(src, out).changed, 0);
    fs.unlinkSync(f);
    c.run(src, out);
    const list = JSON.parse(fs.readFileSync(path.join(out, 'index.json')));
    assert.deepEqual([list[0].title, list[0].count], ['T', 2]);
    fs.rmSync(d, { recursive: true });
});

test('only this computer, the home network and the tailnet may read', () => {
    const req = (ip, host, h = {}) => ({ socket: { remoteAddress: ip }, headers: { host, ...h } });
    assert.ok(c.mayRead(req('::1', 'localhost:3456')));
    assert.ok(c.mayRead(req('::ffff:192.168.1.7', '192.168.1.5:3456')));
    assert.ok(c.mayRead(req('127.0.0.1', 'pc.tail1.ts.net', { 'x-forwarded-for': '100.75.1.2, 127.0.0.1' })));
    assert.ok(!c.mayRead(req('8.8.8.8', '1.2.3.4')));
    assert.ok(!c.mayRead(req('127.0.0.1', 'x.ts.net', { 'x-forwarded-for': '8.8.8.8' })));
    assert.ok(!c.mayRead(req('127.0.0.1', 'evil.example.com')));
    assert.ok(!c.mayRead(req('127.0.0.1', 'x.ts.net', { 'tailscale-funnel-request': '?1' })));
});
