/*
ZERODHA LOGIN LOCK (08/12/2026)

A few failed logins in a row lock the Zerodha account (it happened on
06/12 and again on 08/12). So after ANY failed headless login -- login.js
or killSwitch.js -- this file is written, and neither script will try to
log in again while it exists. Nothing deletes it automatically.

After you have unlocked the account (and logged in once by hand to check
the password), delete it:
    rm ~/champ/zerodha-login.lock
*/
const fs = require('fs');
const path = require('path');

const LOCK_FILE = path.join(__dirname, 'zerodha-login.lock');

function loginLocked() {
    try { return fs.readFileSync(LOCK_FILE, 'utf8').trim() || 'locked'; }
    catch { return null; }
}

function lockLogin(who, reason) {
    try {
        if (!fs.existsSync(LOCK_FILE)) {
            fs.writeFileSync(LOCK_FILE, `${new Date().toISOString()} ${who}: ${String(reason).slice(0, 300)}\n`
                + `No headless Zerodha login runs while this file exists. Delete it by hand once the account is fine.\n`);
        }
        console.error(`🔒 ${LOCK_FILE} written -- no more automatic Zerodha logins until you delete it`);
    } catch (e) { console.error('⚠️ could not write the login lock', e.message); }
}

function refuseIfLocked(who) {
    const why = loginLocked();
    if (!why) return;
    const err = new Error(`${who}: login is locked (${LOCK_FILE}). Not trying. Delete the file by hand once the account is unlocked.\n${why}`);
    err.noRetry = true;
    err.loginLocked = true;
    throw err;
}

module.exports = { LOCK_FILE, loginLocked, lockLogin, refuseIfLocked };
