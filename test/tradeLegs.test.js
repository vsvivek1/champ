const test = require('node:test');
const assert = require('node:assert');
const { sellFills, agrees, closingLegs } = require('../tradeLegs.js');
const S = (order_id, quantity, average_price, x = {}) => ({ order_id, tradingsymbol: 'A', transaction_type: 'SELL', status: 'COMPLETE', quantity, filled_quantity: quantity, average_price, ...x });

test('an exit in two fills is one trade at the weighted price', () => {
    const f = sellFills([S('1', 600, 10), S('2', 200, 14)], S('2', 200, 14), 'A');
    assert.deepStrictEqual(closingLegs(f, new Set()), { qty: 800, ids: ['1', '2'], price: 11 });
});
test('a booked order is never booked again', () => {
    const f = sellFills([S('1', 585, 21.15), S('2', 650, 16.55)], null, 'A');
    assert.strictEqual(closingLegs(f, new Set(['1'])).qty, 650);
    assert.strictEqual(closingLegs(f, new Set(['1', '2'])).qty, 0);
});
test('the reported fill counts even when the order book is late', () => {
    assert.strictEqual(sellFills([S('1', 585, 0, { status: 'OPEN', filled_quantity: 0 })], S('1', 585, 20), 'A')[0].qty, 585);
});
test('buys, other symbols and rejected orders do not count', () => {
    const o = [S('1', 5, 1, { transaction_type: 'BUY' }), S('2', 5, 1, { tradingsymbol: 'B' }), S('3', 5, 0, { status: 'REJECTED', filled_quantity: 0 })];
    assert.strictEqual(sellFills(o, null, 'A').length, 0);
});
test('an old position snapshot is noticed', () => {
    const u = S('1', 585, 20);
    assert.strictEqual(agrees([{ tradingsymbol: 'A', quantity: 585, day_sell_quantity: 0 }], [], u, 'A'), false);
    assert.strictEqual(agrees([{ tradingsymbol: 'A', quantity: 0, day_sell_quantity: 585 }], [], u, 'A'), true);
});
