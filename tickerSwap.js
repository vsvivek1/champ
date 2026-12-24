/*
MOVE THE LIVE PRICE FEED TO A NEW KITE TOKEN (24/12/2026)

A KiteTicker keeps the token it was made with, so after a re-login the old
feed stayed dead until chartApp was restarted by hand. Here a new ticker is
made on the new token, the same handlers are put on it, and the old one is
stopped for good (reconnect off, so it cannot come back on the dead token).
*/
function createFeed(make) {
    const handlers = [];
    let current = null;

    // a late message from a replaced ticker must not reach the guard
    const attach = (t, [event, fn]) => t.on(event, (...a) => { if (t === current) fn(...a); });

    return {
        async start(token) { return current = await make(token); },
        on(event, fn) { handlers.push([event, fn]); attach(current, [event, fn]); },
        async swap(token) {
            const next = await make(token);
            const old = current;
            current = next;
            handlers.forEach(h => attach(next, h));
            try { old.autoReconnect(false); old.disconnect(); } catch (e) { /* already closed */ }
            next.connect();
            return next;
        },
    };
}

async function waitConnected(t, timeoutMs = 15000) {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
        if (t.connected()) return true;
        await new Promise(r => setTimeout(r, 250));
    }
    return t.connected();
}

module.exports = { createFeed, waitConnected };
