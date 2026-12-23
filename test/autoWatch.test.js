const test = require('node:test');
const assert = require('node:assert');
const { createAutoWatch } = require('../autoWatch.js');

const T = { NIFTY: [1, 11, 12], SENSEX: [2, 21, 22] };
function rig() {
    const r = { page: false, hold: false, sub: [], unsub: [], picks: [], fail: null, during: null,
        t: { dow: 3, hhmm: '10:00', ms: 1e9 }, cfg: { watchIndices: ['NIFTY', 'SENSEX'], reloadMin: 15 }, map: { ...T } };
    r.w = createAutoWatch({
        readCfg: () => r.cfg, pageOpen: () => r.page, holding: () => r.hold, now: () => r.t, log: () => { },
        subscribe: a => r.sub.push(...a), unsubscribe: a => r.unsub.push(...a),
        pickStrikes: async k => {
            r.picks.push(k);
            if (r.during) r.during();
            if (r.fail == k) throw new Error('x');
            const [spot, ce, pe] = r.map[k];
            return { spot, ce, pe, names: k };
        },
    });
    return r;
}

test('no page: both indexes are watched', async () => {
    const r = rig(); await r.w.refresh();
    assert.deepEqual(r.w.tokens(), [1, 11, 12, 2, 21, 22]);
    assert.ok(r.w.has('21'));
});
test('page open: nothing is watched, and a page opening clears it', async () => {
    const r = rig(); r.page = true; await r.w.refresh();
    assert.equal(r.picks.length, 0);
    r.page = false; await r.w.refresh(); r.page = true; r.w.clear();
    assert.equal(r.w.tokens().length, 0);
    assert.equal(r.unsub.length, 6);
    r.page = false; await r.w.refresh();
    assert.equal(r.w.tokens().length, 6);
});
test('page opening in the middle of a pick wins', async () => {
    const r = rig(); r.during = () => { r.page = true; }; await r.w.refresh();
    assert.equal(r.w.tokens().length, 0);
});
test('re-pick only after reloadMin, and never while holding', async () => {
    const r = rig(); await r.w.refresh();
    r.map.NIFTY = [1, 13, 12];
    r.t = { ...r.t, ms: r.t.ms + 5 * 60000 }; await r.w.refresh();
    assert.ok(r.w.has(11));
    r.t = { ...r.t, ms: r.t.ms + 11 * 60000 }; r.hold = true; await r.w.refresh();
    assert.ok(r.w.has(11));
    r.hold = false; await r.w.refresh();
    assert.ok(r.w.has(13) && !r.w.has(11));
    assert.deepEqual(r.unsub, [11]);
});
test('one index failing does not stop the other, and is retried in a minute', async () => {
    const r = rig(); r.fail = 'NIFTY'; await r.w.refresh();
    assert.deepEqual(r.w.tokens(), [2, 21, 22]);
    r.fail = null; r.t = { ...r.t, ms: r.t.ms + 60000 }; await r.w.refresh();
    assert.equal(r.w.tokens().length, 6);
});
test('nothing outside market hours or on Sunday', async () => {
    for (const t of [{ hhmm: '09:14' }, { hhmm: '15:30' }, { dow: 0 }]) {
        const r = rig(); r.t = { ...r.t, ...t }; await r.w.refresh();
        assert.equal(r.picks.length, 0);
    }
});
