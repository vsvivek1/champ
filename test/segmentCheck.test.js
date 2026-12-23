const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { createSegmentCheck, istNow } = require('../segmentCheck.js');

function rig({ exchanges, rule, fixes = true, enableErr, at } = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'seg-'));
    const ruleStateFile = path.join(dir, 'rule.json');
    if (rule) fs.writeFileSync(ruleStateFile, JSON.stringify({ day: rule }));
    const r = { list: exchanges, calls: [], notes: [], at: at || { date: '2026-12-23', hhmm: '09:01', dow: 3 } };
    r.make = () => createSegmentCheck({
        getKite: () => ({ getProfile: async () => ({ exchanges: r.list }) }),
        enable: async segs => {
            r.calls.push(segs);
            if (enableErr) throw enableErr;
            if (fixes) r.list = ['NFO', 'BFO'];
        },
        notify: t => r.notes.push(t), now: () => r.at, log: () => { },
        stateFile: path.join(dir, 'state.json'), ruleStateFile,
    });
    return r;
}

test('both on: nothing is clicked', async () => {
    const r = rig({ exchanges: ['NFO', 'BFO', 'MF'] });
    assert.equal(await r.make().check(), 'enabled');
    assert.equal(r.calls.length, 0);
});

test('only the disabled segment is enabled', async () => {
    const r = rig({ exchanges: ['NFO'] });
    assert.equal(await r.make().check(), 'turned-on');
    assert.deepEqual(r.calls, [['bse_fo']]);
});

test('a rule guard stop today is left alone, yesterday\'s is not', async () => {
    const a = rig({ exchanges: ['MF'], rule: { date: '2026-12-23', stopped: true } });
    assert.equal(await a.make().check(), 'guard-stopped');
    assert.equal(a.calls.length, 0);
    const b = rig({ exchanges: ['MF'], rule: { date: '2026-12-22', stopped: true, killed: true } });
    assert.equal(await b.make().check(), 'turned-on');
});

test('switched off later the same day stays off, even after a restart; next day it is enabled', async () => {
    const r = rig({ exchanges: ['NFO', 'BFO'] });
    await r.make().check();
    r.list = ['MF'];
    assert.equal(await r.make().check(), 'done');
    assert.equal(r.calls.length, 0);
    r.at = { date: '2026-12-24', hhmm: '09:01', dow: 4 };
    assert.equal(await r.make().check(), 'turned-on');
});

test('two tries, then it gives up and tells', async () => {
    const r = rig({ exchanges: ['MF'], fixes: false });
    const c = r.make();
    assert.deepEqual([await c.check(), await c.check(), await c.check(), await c.check()], ['pending', 'pending', 'gave-up', 'done']);
    assert.equal(r.calls.length, 2);
    assert.equal(r.notes.length, 1);
});

test('an OTP is not tried again; an empty list and a weekend do nothing', async () => {
    const r = rig({ exchanges: ['MF'], enableErr: Object.assign(new Error('OTP'), { noRetry: true }) });
    const c = r.make();
    assert.equal(await c.check(), 'failed');
    assert.equal(await c.check(), 'gave-up');
    assert.equal(r.calls.length, 1);
    assert.equal(await rig({ exchanges: [] }).make().check(), 'error');
    assert.equal(await rig({ exchanges: ['MF'], at: { date: '2026-12-26', hhmm: '09:01', dow: 6 } }).make().check(), 'idle');
});

test('IST clock', () => {
    assert.deepEqual(istNow(new Date('2026-12-22T19:00:00Z')), { date: '2026-12-23', hhmm: '00:30', dow: 3 });
});
