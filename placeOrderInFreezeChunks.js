const { getFreezeLimit } = require('./getFreezeLimit.js');

/*
F&O exchanges reject a single order above the per-symbol "freeze quantity"
(RMS rule check). For NIFTY/BANKNIFTY/FINNIFTY/etc the order is split into
freeze-limit-sized chunks placed one after another.

03/12/2026: the split is now EVEN, not "freeze, freeze, leftover". A
1800+1800+200 set says loudly that one big order was cut up; three chunks of
about 1267 each look like three ordinary orders. Same total, same price, same
number of orders -- only the sizes change, so brokerage does not go up.

A small random gap is kept between BUY chunks for the same reason: chunks
fired in the same millisecond arrive as one block. SELL chunks still go
back-to-back, because a SELL here is an exit or a stop and must not be slowed
down for looks.
*/

const GAP_MIN_MS = 180, GAP_MAX_MS = 520;
const sleep = ms => new Promise(r => setTimeout(r, ms));

/*
Even sizes, every chunk a whole number of lots, every chunk within the freeze
limit, and the lots left over after the even split handed out one by one to
the first chunks. Returns [] if the numbers do not allow a split.
*/
function evenChunks(totalQty, freezeLimit, lotSize) {
  const lot = lotSize > 0 ? lotSize : 1;
  if (totalQty % lot !== 0) return [];              // odd size: leave it alone
  const totalLots = totalQty / lot;
  const lotsPerChunk = Math.floor(freezeLimit / lot);
  if (lotsPerChunk < 1) return [];
  const n = Math.ceil(totalLots / lotsPerChunk);
  const base = Math.floor(totalLots / n);
  let extra = totalLots - base * n;                 // 0..n-1 lots to spread
  const out = [];
  for (let i = 0; i < n; i++) {
    const lots = base + (extra > 0 ? 1 : 0);
    if (extra > 0) extra--;
    if (lots > 0) out.push(lots * lot);
  }
  return out;
}

async function placeOrderInFreezeChunks(kite, orderParams, lotSize) {
  const freezeLimit = getFreezeLimit(orderParams.tradingsymbol);
  const totalQty = orderParams.quantity;

  if (!freezeLimit || totalQty <= freezeLimit) {
    const response = await kite.placeOrder('regular', orderParams);
    return [response.order_id];
  }

  let chunks = evenChunks(totalQty, freezeLimit, lotSize);
  if (!chunks.length) {
    // fallback: the old full-chunk-then-remainder walk
    chunks = [];
    let remaining = totalQty;
    while (remaining > 0) {
      let q = Math.min(remaining, freezeLimit);
      if (lotSize && q % lotSize !== 0) q = Math.floor(q / lotSize) * lotSize;
      if (q <= 0) break;
      chunks.push(q);
      remaining -= q;
    }
  }

  console.log(`⚠️ ${orderParams.tradingsymbol} quantity ${totalQty} is over the freeze limit ${freezeLimit}`
    + ` — sending ${chunks.length} even chunks: ${chunks.join(' + ')}`);

  const stagger = orderParams.transaction_type == 'BUY';
  const orderIds = [];
  for (let i = 0; i < chunks.length; i++) {
    if (i > 0 && stagger) await sleep(GAP_MIN_MS + Math.floor(Math.random() * (GAP_MAX_MS - GAP_MIN_MS)));
    const response = await kite.placeOrder('regular', { ...orderParams, quantity: chunks[i] });
    orderIds.push(response.order_id);
    console.log(`  ↳ chunk ${i + 1}/${chunks.length}: ${chunks[i]} ${orderParams.tradingsymbol}, order ID: ${response.order_id}`);
  }

  return orderIds;
}

module.exports = { placeOrderInFreezeChunks, evenChunks };
