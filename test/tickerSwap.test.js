// node --test test/tickerSwap.test.js
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const { createFeed, waitConnected } = require('../tickerSwap.js');

class FakeTicker extends EventEmitter {
    constructor(token) { super(); this.token = token; this.up = false; this.auto = true; }
    connect() { this.up = true; this.emit('connect'); }
    disconnect() { this.up = false; }
    autoReconnect(v) { this.auto = v; }
    connected() { return this.up; }
}

test('swap moves handlers to the new token and silences the old ticker', async () => {
    const feed = createFeed(async t => new FakeTicker(t));
    const old = await feed.start('dead');
    const ticks = []; let connects = 0;
    feed.on('connect', () => connects++);
    feed.on('ticks', x => ticks.push(x));
    old.connect(); old.emit('ticks', 1);

    const next = await feed.swap('fresh');
    old.emit('ticks', 'late');
    next.emit('ticks', 2);

    assert.equal(next.token, 'fresh');
    assert.deepEqual(ticks, [1, 2]);
    assert.equal(connects, 2);
    assert.equal(old.auto, false);
    assert.equal(old.connected(), false);
    assert.equal(await waitConnected(next, 100), true);
});
