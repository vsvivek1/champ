/*

chartAlerts.js -- push chartApp events to the phone (appOptions app) via FCM.

Device tokens come from the `devices` collection, which the phone app
upserts itself on every launch -- no hardcoded token to go stale.
Firebase credentials: MobileAlerts/serviceAccountKey.json (gitignored).
If either is missing, alerts are skipped with one log line; chartApp
keeps running either way.

*/

const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');

const CHANNEL_ID = 'chart_alerts';      // must match the app's channel
const DEDUP_MS = 60 * 1000;             // same alert key at most once a minute

let admin = null;
let ready = false;
const lastSent = new Map();             // key -> ms

/*
THE SINK -- WHERE EVERY ALERT IS WRITTEN DOWN.

An alert that was never delivered used to leave nothing behind. The channel
off, no phone registered, a repeat inside the dedup minute: all three return
early and the only trace was a console line carrying the title, never the
body. So the log could not say which SELL was refused or why.

chartApp sets this sink at boot (warnLog). Every alertPhone call now reports
itself here before anything else, with its outcome, so the file holds the
alerts that reached the phone AND the ones that did not.
*/
let sink = null;
function setAlertSink(fn) { sink = fn; }
function toSink(row) {
    if (!sink) return;
    try { sink(row); } catch (e) { /* logging must never break an alert */ }
}

function initAlerts() {
    try {
        admin = require('firebase-admin');
        const sa = JSON.parse(fs.readFileSync(
            path.join(__dirname, 'MobileAlerts', 'serviceAccountKey.json'), 'utf8'));
        if (!admin.apps.length) admin.initializeApp({ credential: admin.credential.cert(sa) });
        ready = true;
        console.log('📱 phone alerts on');
    } catch (e) {
        console.log('⚠️ phone alerts off:', e.message || e);
    }
}

async function deviceTokens() {
    const docs = await mongoose.connection.db.collection('devices').find({}).toArray();
    return [...new Set(docs.map(d => d.fcm_token).filter(Boolean))];
}

/*
title/body are what the phone shows. key dedups repeats (defaults to
title+body); pass a key like `naked:SYMBOL` to group related alerts.
Never throws -- an alert failing must not break trading code.
*/
async function alertPhone(title, body, { key } = {}) {
    const k = key || `${title}|${body}`;
    if (!ready) {
        toSink({ title, body, key: k, outcome: 'channel-off', detail: 'no Firebase key' });
        return;
    }
    const now = Date.now();
    if (now - (lastSent.get(k) || 0) < DEDUP_MS) {
        toSink({ title, body, key: k, outcome: 'deduped', detail: `same key inside ${DEDUP_MS / 1000}s` });
        return;
    }
    lastSent.set(k, now);
    try {
        const tokens = await deviceTokens();
        if (tokens.length == 0) {
            toSink({ title, body, key: k, outcome: 'no-device', detail: 'no phone registered' });
            console.log('⚠️ alert skipped, no device registered:', title, '—', body);
            return;
        }
        const res = await admin.messaging().sendEachForMulticast({
            tokens,
            notification: { title, body },
            android: { priority: 'high', notification: { channelId: CHANNEL_ID, sound: 'default' } },
        });
        // drop tokens of uninstalled / reset apps so they don't pile up
        const dead = [];
        res.responses.forEach((r, i) => {
            const code = r.error && r.error.code;
            if (code == 'messaging/registration-token-not-registered' ||
                code == 'messaging/invalid-registration-token') dead.push(tokens[i]);
        });
        if (dead.length) await mongoose.connection.db.collection('devices').deleteMany({ fcm_token: { $in: dead } });
        toSink({
            title, body, key: k,
            outcome: res.successCount ? 'sent' : 'none-delivered',
            detail: `${res.successCount}/${tokens.length} devices`,
        });
        console.log(`📱 alert → ${res.successCount}/${tokens.length}: ${title} — ${body}`);
    } catch (e) {
        toSink({ title, body, key: k, outcome: 'failed', detail: String(e.message || e) });
        console.log('⚠️ alert failed:', e.message || e);
    }
}

// Market hours in IST, whatever timezone the server runs in.
function marketOpenIst(now = new Date()) {
    const ist = new Date(now.getTime() + (5.5 * 60 + now.getTimezoneOffset()) * 60000);
    const day = ist.getDay();
    if (day == 0 || day == 6) return false;
    const m = ist.getHours() * 60 + ist.getMinutes();
    return m >= 9 * 60 + 15 && m <= 15 * 60 + 30;
}

/*
Whether an alert would actually reach anything.

Worth asking, because the two ways this goes silent are invisible from the
outside and mean different things. No Firebase key: the whole channel is
off and the log says so once at boot. Key fine but zero devices: the
channel is up and every alert is dropped with one line a minute, so the
system looks healthy and the phone never buzzes. That second state ran for
a long time unnoticed.
*/
async function alertStatus() {
    if (!ready) return { ready: false, devices: 0, why: 'no Firebase key, so the channel is off' };
    try {
        const n = (await deviceTokens()).length;
        return {
            ready: true, devices: n,
            why: n ? null : 'no phone has registered, so every alert is dropped',
        };
    } catch (e) {
        return { ready: true, devices: null, why: String(e.message || e) };
    }
}

module.exports = { initAlerts, alertPhone, marketOpenIst, alertStatus, setAlertSink };
