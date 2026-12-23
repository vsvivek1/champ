// the autopilot must not skip a setup for its reward-to-risk number (23/12/2026)
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const src = fs.readFileSync(require.resolve('../autoPilot.js'), 'utf8');

test('no reward-to-risk floor is left in the autopilot', () => {
    assert.ok(!/minRR|rrFloor/.test(src));
    assert.ok(!('minRR' in require('../autoPilot.js').AUTO_DEFAULTS));
});
test('a THIN verdict goes on like WARNED', () => {
    assert.match(src, /row\.verdict == 'WARNED' \|\| row\.verdict == 'THIN'/);
});
