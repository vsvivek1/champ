/*
Which SELL fills belong to the trade that is closing now (28/12/2026).

The trade log used to work the quantity out by subtraction (sold today minus
already logged). It went wrong three ways on 28/12/2026: a second fill of the
same exit was logged as its own trade, an old position snapshot made a closed
trade look like a partial, and a partial's quantity came back in the next
trade. Counting by order id has none of these: one SELL order is booked once.

Pure functions, no I/O. Tested in test/tradeLegs.test.js.
*/
const filledQty = o => Number(o.filled_quantity) || (o.status == 'COMPLETE' ? Number(o.quantity) || 0 : 0);

// today's SELL fills of one symbol; `u` is the fill just reported, which the
// order book may not show yet
function sellFills(orders, u, tradingsymbol) {
    const byId = new Map();
    for (const o of [...(orders || []), ...(u ? [u] : [])]) {
        if (o.tradingsymbol != tradingsymbol || o.transaction_type != 'SELL') continue;
        const qty = filledQty(o), id = String(o.order_id);
        const old = byId.get(id);
        if (qty > 0 && (!old || qty > old.qty)) byId.set(id, { id, qty, price: Number(o.average_price) || 0 });
    }
    return [...byId.values()];
}

const sumQty = legs => legs.reduce((s, l) => s + l.qty, 0);

// do the position snapshot and the order book tell the same story?
function agrees(positions, orders, u, tradingsymbol) {
    const sold = (positions || []).filter(p => p.tradingsymbol == tradingsymbol)
        .reduce((s, p) => s + (Number(p.day_sell_quantity) || 0), 0);
    return sold == sumQty(sellFills(orders, u, tradingsymbol));
}

// the fills not booked before: { qty, price (weighted), ids }
function closingLegs(fills, bookedIds) {
    const legs = fills.filter(l => !bookedIds.has(l.id));
    const qty = sumQty(legs);
    return { qty, ids: legs.map(l => l.id),
        price: qty > 0 ? +(legs.reduce((s, l) => s + l.qty * l.price, 0) / qty).toFixed(2) : null };
}

module.exports = { sellFills, agrees, closingLegs };
