const puppeteer = require("puppeteer");
const axios = require("axios");
// authenticator, not totp: otplib totp reads the secret as ASCII; the Zerodha key is base32
const { authenticator: totp } = require("otplib");
const crypto = require("crypto");
const fs = require("fs");
const mongoose = require("mongoose");
const AccessToken = require("./models/AccessTokens");
const { connectToDatabase, closeDatabaseConnection } = require("./connectToDatabase.js");
require("dotenv").config();

// ---- ENV (supports UPPER/lower)
const env = process.env;
const API_KEY     = env.API_KEY     || env.api_key;
const API_SECRET  = env.API_SECRET  || env.api_secret;
const USER_ID     = env.USER_ID     || env.user_id;
const PASSWORD    = env.PASSWORD    || env.password;
const TOTP_SECRET = env.TOTP_SECRET || env.totp_secret;
// Use .env REDIRECT_URL or fallback to the one you sent me
const REDIRECT_URL = env.REDIRECT_URL || "https://think-vivek-thinkpad-e14-gen-5.taild05309.ts.net/validate";

if (!API_KEY || !API_SECRET || !USER_ID || !PASSWORD || !TOTP_SECRET) {
  console.error("❌ Missing env: API_KEY, API_SECRET, USER_ID, PASSWORD, TOTP_SECRET");
  process.exit(1);
}

const TOKEN_FILE = "./.kite_token.json";
const KITE_LOGIN_URL =
  `https://kite.zerodha.com/connect/login?v=3` +
  `&api_key=${encodeURIComponent(API_KEY)}` +
  `&redirect_url=${encodeURIComponent(REDIRECT_URL)}`;
const KITE_TOKEN_URL = "https://api.kite.trade/session/token";

totp.options = { step: 30, window: 1 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function next6amIST_UTC_ISO() {
  const now = new Date();
  const utcMs = now.getTime() + now.getTimezoneOffset() * 60000;
  const ist = new Date(utcMs + 5.5 * 3600000);
  const target = new Date(ist);
  target.setHours(6, 0, 0, 0);
  if (ist >= target) target.setDate(target.getDate() + 1);
  return new Date(target.getTime() - 5.5 * 3600000).toISOString();
}

function saveAccessToken({ access_token, request_token }) {
  const doc = {
    api_key: API_KEY,
    request_token,
    access_token,
    generated_at: new Date().toISOString(),
    expires_at: next6amIST_UTC_ISO(),
    redirect_url: REDIRECT_URL,
    source: "headless_totp_login",
  };
  fs.writeFileSync(TOKEN_FILE, JSON.stringify(doc, null, 2));
  console.log(`🎯 Saved to ${TOKEN_FILE}`);
}

async function saveAccessTokenToMongo({ access_token, user_id }) {
  const today = new Date().toISOString().slice(0, 10);
  const connected = await connectToDatabase();
  if (!connected) throw new Error("❌ Could not connect to MongoDB to save access token");

  await AccessToken.findOneAndUpdate(
    { date: today },
    { $set: { user_id, access_token }, $setOnInsert: { _id: new mongoose.Types.ObjectId(), date: today } },
    { upsert: true }
  );
  console.log(`🎯 Saved access token to MongoDB for ${today}`);
}

/*
The callback page belongs to the home app (server.js). It exchanges the
request_token by itself and then moves on to "/". A request_token works only
once, so first give the home app time to save its row, and exchange here only
if it did not (24/12/2026: a good login was reported as failed and locked).
The home app ADDS a row each time, but readers take the first row of the day,
so the caller must still run saveAccessTokenToMongo with the token found here.
*/
const todaysRows = () => AccessToken.find({ date: new Date().toISOString().slice(0, 10) }).sort({ _id: -1 }).lean();

async function waitForHomeAppToken(oldRows, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const row = (await todaysRows()).find((r) => r.access_token && !oldRows.has(String(r._id)));
    if (row) return { accessToken: row.access_token, userId: row.user_id };
    await sleep(1000);
  }
  return null;
}

async function exchangeForAccessToken(requestToken) {
  const checksum = crypto
    .createHash("sha256")
    .update(`${API_KEY}${requestToken}${API_SECRET}`)
    .digest("hex");

  const form = new URLSearchParams();
  form.append("api_key", API_KEY);
  form.append("request_token", requestToken);
  form.append("checksum", checksum);

  const { data } = await axios.post(KITE_TOKEN_URL, form.toString(), {
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    timeout: 45000,
  });

  const accessToken = data?.data?.access_token;
  const userId = data?.data?.user_id;
  if (!accessToken) throw new Error(`Unexpected Kite response: ${JSON.stringify(data)}`);
  return { accessToken, userId };
}

async function typeIntoFieldAndVerify(node, value) {
  for (let attempt = 0; attempt < 3; attempt++) {
    await node.click({ clickCount: 3 });
    await node.press("Backspace").catch(() => {});
    await node.type(value, { delay: 100 });
    const actual = await node.evaluate((el) => el.value);
    if (actual === value) return true;
  }
  return false;
}

async function typeTotp(page, otp, landed) {
  // Zerodha's login page (v3.0.0, new look) still uses #userid and #password.
  // So #userid and a bare input[type=password] must NOT be in this list: if the
  // password step failed, the login page is still on screen and the OTP would be
  // typed into the user id box and submitted. That burns a second wrong login and
  // Zerodha locks the account after a few of those.
  const selectors = ["#pin", 'input[name="twofa-value"]', 'input[autocomplete="one-time-code"]', 'input[type="number"]'];
  for (const sel of selectors) {
    // Kite submits by itself after the 6th digit, so the page may be gone already
    if (await landed()) return false;
    try {
      await page.waitForSelector(sel, { timeout: 8000 });
      const nodes = await page.$$(sel);
      if (nodes.length === 1) {
        return await typeIntoFieldAndVerify(nodes[0], otp);
      }
      if (nodes.length >= 6 && otp.length === 6) {
        let allOk = true;
        for (let i = 0; i < 6; i++) {
          const ok = await typeIntoFieldAndVerify(nodes[i], otp[i]);
          if (!ok) allOk = false;
        }
        if (allOk) return true;
      }
    } catch {}
  }
  return false;
}

/*
Which Chrome to drive.

puppeteer.executablePath() points inside ~/.cache/puppeteer. That download
goes missing after a node_modules wipe or a puppeteer version bump, and
then the login dies with "Could not find Chrome" -- at 09:00, with no
token in the DB and nobody watching. The Chrome installed on the machine
is always there, so prefer it and keep puppeteer's copy as the fallback.
autologin.js was fixed the same way; chartApp now runs THIS file, so it
needs the same footing.
*/
function chromePath() {
  const fromEnv = process.env.PUPPETEER_EXECUTABLE_PATH;
  if (fromEnv && fs.existsSync(fromEnv)) return fromEnv;

  const system = ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium"]
    .find((p) => fs.existsSync(p));
  if (system) return system;

  try {
    const bundled = puppeteer.executablePath();
    if (bundled && fs.existsSync(bundled)) return bundled;
  } catch {}

  throw new Error("❌ No Chrome found. Install google-chrome or set PUPPETEER_EXECUTABLE_PATH.");
}

async function run() {
  const chrome = chromePath();
  console.log("🧭 Chrome:", chrome);

  const browser = await puppeteer.launch({
    headless: "new",
    executablePath: chrome,
    dumpio: true,
    args: [
      "--no-sandbox",
      "--disable-setuid-sandbox",
      "--disable-dev-shm-usage",
      "--disable-gpu",
      "--no-first-run",
      "--no-default-browser-check",
      "--window-size=1280,800",
      "--disable-features=site-per-process,IsolateOrigins",
    ],
    protocolTimeout: 120000,
  });

  let page = await browser.newPage();
  page.setDefaultTimeout(45000);
  page.setDefaultNavigationTimeout(90000);

  // Make it less “headless-y”
  await page.setUserAgent(
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/119.0.0.0 Safari/537.36"
  );
  await page.setViewport({ width: 1280, height: 800 });
  await page.setExtraHTTPHeaders({ "Accept-Language": "en-US,en;q=0.9" });
  await page.evaluateOnNewDocument(() => {
    Object.defineProperty(navigator, "webdriver", { get: () => false });
    window.chrome = { runtime: {} };
  });

  // true once any tab is on the home app, whichever page of it
  const callbackOrigin = new URL(REDIRECT_URL).origin;
  const landed = async () => (await browser.pages()).some((p) => p.url().startsWith(callbackOrigin + "/"));

  // the home app drops request_token from the address quickly, so note it as it passes
  let requestToken = null;
  page.on("request", (r) => {
    if (!r.url().startsWith(callbackOrigin + "/")) return;
    requestToken = new URL(r.url()).searchParams.get("request_token") || requestToken;
  });

  try {
    // rows already saved today. Compare by row id: Kite can give the same token twice in a day
    if (!(await connectToDatabase())) throw new Error("❌ Could not connect to MongoDB before the login");
    const oldRows = new Set((await todaysRows()).map((r) => String(r._id)));

    // 1) Load Kite login with your redirect_url
    await page.goto(KITE_LOGIN_URL, { waitUntil: "domcontentloaded" });

    // 2) Credentials (current DOM uses #userid and #password)
    await page.waitForSelector("#userid", { timeout: 20000 });
    await page.type("#userid", USER_ID, { delay: 10 });

    await page.waitForSelector("#password", { timeout: 20000 });
    await page.type("#password", PASSWORD, { delay: 10 });

    // 3) Submit credentials
    await page.click("button[type='submit']");
    await sleep(2500);

    /*
    3b) Stop here if Zerodha rejected the user id or password. Without this we
    keep going and try the OTP, which costs another failed login attempt.

    06/12/2026: the message does not always land inside one sleep. On a LOCKED
    account it arrived after this check had already passed, so the script sat
    in the 35-second OTP loop and then reported "Could not find TOTP input" --
    which reads like a selector bug and sent the search in the wrong direction
    for the real reason, which was printed on screen the whole time. So the
    same check now also runs inside the OTP wait and once more before that
    loop gives up.
    */
    const credReject = async () => {
      try {
        return await page.evaluate(() => {
          const t = document.body ? document.body.innerText : "";
          const m = t.match(/Invalid username or password|User is blocked|account is locked[^.]*/i);
          return m ? m[0].trim() : null;
        });
      } catch { return null; }
    };
    const rejected = (why) => new Error(
      `\u274c Zerodha rejected the login: "${why}". Fix the account or the`
      + ` USER_ID / PASSWORD in .env -- nothing is wrong with this script.`);

    const credError = await credReject();
    if (credError) throw rejected(credError);

    // 4) TOTP page (same tab or new tab)—wait for it to appear, following tab swaps
    const start = Date.now();
    let otpEntered = false;
    while (Date.now() - start < 35000 && !otpEntered) {
      const pages = await browser.pages();
      const newest = pages[pages.length - 1];
      if (newest !== page) page = newest;

      const otp = totp.generate(TOTP_SECRET);
      otpEntered = await typeTotp(page, otp, landed);
      if (otpEntered) {
        console.log("TOTP entered");
        // no button any more if Kite has already submitted by itself
        await page.click("button[type='submit']").catch(() => {});
      } else if (await landed()) {
        otpEntered = true;
      } else {
        // the rejection can show up a second or two after the submit, so look
        // for it on every pass instead of only once before the loop
        const late = await credReject();
        if (late) throw rejected(late);
        await sleep(250);
      }
    }
    if (!otpEntered) {
      try {
        await page.screenshot({ path: "./.login_debug.png" });
        const inputs = await page.$$eval("input", (els) =>
          els.map((el) => ({ id: el.id, name: el.name, type: el.type, autocomplete: el.autocomplete }))
        );
        console.error("🔎 Page URL at failure:", page.url());
        console.error("🔎 Inputs on page:", JSON.stringify(inputs));
        console.error("🔎 Screenshot saved to ./.login_debug.png");
      } catch (debugErr) {
        console.error("🔎 Failed to capture debug info:", debugErr.message);
      }
      const why = await credReject();
      if (why) throw rejected(why);
      throw new Error("❌ Could not find TOTP input on 2FA screen");
    }

    // 6) Wait for **redirect to your callback URL** and capture request_token
    const redirectDeadline = Date.now() + 70000;
    while (!(await landed()) && Date.now() < redirectDeadline) await sleep(300);
    if (!(await landed())) {
      try {
        const allPages = await browser.pages();
        const urls = allPages.map((p) => {
          try { return p.url(); } catch { return "<err>"; }
        });
        console.error("🔎 Expected REDIRECT_URL prefix:", REDIRECT_URL);
        console.error("🔎 Open tab URLs at timeout:", JSON.stringify(urls));
        await page.screenshot({ path: "./.login_debug_redirect.png" });
        console.error("🔎 Screenshot saved to ./.login_debug_redirect.png");
      } catch (debugErr) {
        console.error("🔎 Failed to capture debug info:", debugErr.message);
      }
      throw new Error("❌ Did not see redirect to your REDIRECT_URL");
    }

    console.log("Redirected to the home app");

    // 7) Take the token the home app saved, or exchange request_token here
    let session = await waitForHomeAppToken(oldRows);
    if (!session) {
      if (!requestToken) throw new Error("❌ The home app saved no token and request_token was not seen");
      session = await exchangeForAccessToken(requestToken);
    }
    const { accessToken, userId } = session;
    // the token itself is not printed: this runs under pm2 and the log is kept
    console.log(`🎯 access_token received (…${String(accessToken).slice(-4)})`);
    saveAccessToken({ access_token: accessToken, request_token: requestToken });
    await saveAccessTokenToMongo({ access_token: accessToken, user_id: userId });
  } finally {
    try { await browser.close(); } catch {}
    try { await closeDatabaseConnection(); } catch {}
  }
}

// a failed headless login earlier (see loginLock.js): do not try again until the lock file is deleted by hand
const { loginLocked, lockLogin, LOCK_FILE } = require("./loginLock.js");
if (loginLocked()) {
  console.error(`🔒 Not logging in: ${LOCK_FILE} exists.\n${loginLocked()}`);
  process.exit(1);
}

run()
  .then(() => process.exit(0))
  .catch((err) => {
    const msg = err?.response?.data || err?.message || err;
    console.error("❌ Error:", msg);
    lockLogin("login.js", typeof msg === "string" ? msg : JSON.stringify(msg));
    process.exit(1);
  });
