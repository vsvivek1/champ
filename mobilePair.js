/*

mobilePair.js -- pair the Android app with this chartApp, over Tailscale.

  node mobilePair.js              show the Tailscale URL and the key
  node mobilePair.js --new        new key: phones paired before stop working
  node mobilePair.js --port 3457  for a mock run
  node mobilePair.js --wifi       also list plain Wi-Fi addresses

*/

const os = require('os');
const { execFileSync } = require('child_process');
const { ensureKey, writeKey, KEY_FILE } = require('./mobileApi.js');

const args = process.argv.slice(2);
const at = args.indexOf('--port');
const port = Number(at >= 0 ? args[at + 1] : 3456) || 3456;
const key = args.includes('--new') ? writeKey(KEY_FILE) : ensureKey(KEY_FILE);

// the MagicDNS name (thinkpad.tail1234.ts.net), else the 100.x address
function tailscaleHost() {
    for (const bin of ['tailscale', '/Applications/Tailscale.app/Contents/MacOS/Tailscale']) {
        try {
            const st = JSON.parse(execFileSync(bin, ['status', '--json'], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }));
            const me = st.Self || {};
            const magic = st.CurrentTailnet && st.CurrentTailnet.MagicDNSEnabled;
            const name = String(me.DNSName || '').replace(/\.$/, '');
            const ip = (me.TailscaleIPs || []).find(x => x.includes('.'));
            if (st.BackendState == 'Running') return (magic && name) || ip || null;
        } catch (e) { /* not installed here, or not running */ }
    }
    return null;
}

const wifi = [];
let tail = tailscaleHost();
for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const a of list || []) {
        if ((a.family != 'IPv4' && a.family != 4) || a.internal || /^(docker|br-|veth|virbr)/.test(name)) continue;
        const [x, y] = a.address.split('.').map(Number);
        if (x == 100 && y >= 64 && y < 128) tail = tail || a.address;
        else wifi.push(a.address);
    }
}

function show(title, host) {
    const code = `champ://${host}:${port}/${key}`;
    console.log(title);
    console.log(`  URL   http://${host}:${port}`);
    console.log(`  Key   ${key.match(/.{4}/g).join('-')}`);
    console.log(`  Code  ${code}\n`);
    try { require('qrcode-terminal').generate(code, { small: true }); } catch (e) { /* the text is enough */ }
    console.log('');
}

console.log('');
if (tail) show('TAILSCALE — works from anywhere, phone must have Tailscale on', tail);
else console.log('Tailscale is not running on this laptop. Start it with `tailscale up`, then run this again.\n');
if (args.includes('--wifi')) for (const ip of wifi) show('SAME WI-FI ONLY', ip);
console.log('The key can place real orders. Do not share it or a photo of this screen.\n');
