/*

autoWatch.js -- strikes for the autopilot when NO chart page is open.

The setup detector only read the strikes the page had loaded. A restart
forgets those, so with no page open the autopilot was armed and watching
nothing (23/12/2026: "when my lap is not open how can we open sensex or
nifty in chart, that is where i need auto pilot").

This picks one CE and one PE per index in autoTrade.json `watchIndices`,
by the same premium band the page's auto pick uses, and re-picks every
`reloadMin` minutes because spot walks away from a morning strike.

- A page open: the page's own strikes rule, this set is emptied.
- A position open: no re-pick, the same rule headless mode has.
- It never touches the charted strikes and never places an order. It only
  answers "which strikes should be scanned".

*/
function createAutoWatch({ readCfg, pickStrikes, pageOpen, holding, subscribe, unsubscribe, now, log = console.log }) {
    const byIndex = new Map();     // index -> { spot, ce, pe, names }
    const triedAt = new Map();     // index -> ms of the last pick attempt
    let busy = false;

    const tokens = () => [...byIndex.values()].flatMap(w => [w.spot, w.ce, w.pe]);
    const has = tok => tokens().includes(Number(tok));

    function drop(key) {
        const w = byIndex.get(key);
        if (!w) return;
        byIndex.delete(key);
        const gone = [w.spot, w.ce, w.pe].filter(t => !has(t));
        if (gone.length) unsubscribe(gone);
    }

    function clear() {
        for (const k of [...byIndex.keys()]) drop(k);
        triedAt.clear();           // pick at once when the page goes away
    }

    async function refresh() {
        const cfg = readCfg();
        const t = now();
        const inHours = t.dow >= 1 && t.dow <= 5 && t.hhmm >= '09:15' && t.hhmm < '15:30';
        const want = [].concat(cfg.watchIndices || []).map(k => String(k).toUpperCase());
        if (pageOpen() || !inHours) return clear();
        if (busy) return;
        busy = true;
        try {
            for (const k of [...byIndex.keys()]) if (!want.includes(k)) drop(k);
            const every = Math.max(1, Number(cfg.reloadMin) || 15) * 60000;
            for (const key of want) {
                if (byIndex.has(key) && holding()) continue;
                // a failed pick is tried again in a minute, a good one after reloadMin
                const gap = byIndex.has(key) ? every : 60000;
                if (triedAt.has(key) && t.ms - triedAt.get(key) < gap) continue;
                triedAt.set(key, t.ms);
                try {
                    const p = await pickStrikes(key, cfg);
                    if (pageOpen()) return clear();     // a page came while we asked Kite
                    const old = byIndex.get(key);
                    const w = { spot: Number(p.spot), ce: Number(p.ce), pe: Number(p.pe), names: p.names };
                    byIndex.set(key, w);
                    subscribe([w.spot, w.ce, w.pe]);
                    if (old) {
                        const gone = [old.spot, old.ce, old.pe].filter(x => !has(x));
                        if (gone.length) unsubscribe(gone);
                    }
                    if (!old || old.ce != w.ce || old.pe != w.pe) log(`🛰 no page open — autopilot watching ${key}: ${p.names}`);
                } catch (e) {
                    log(`⚠️ auto watch could not pick ${key} — ${e.message || e}`);
                }
            }
        } finally { busy = false; }
    }

    // a subscribe sent while the socket was down is lost
    function resubscribe() { const t = tokens(); if (t.length) subscribe(t); }

    const status = () => [...byIndex.entries()].map(([index, w]) => ({ index, names: w.names, ce: w.ce, pe: w.pe }));
    return { refresh, clear, resubscribe, tokens, has, status };
}

module.exports = { createAutoWatch };
