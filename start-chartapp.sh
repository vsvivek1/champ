#!/bin/bash
# Start the live chartApp at 09:00, Monday to Friday (cron, 21/12/2026).
# Already running live: leave it alone, never restart it in the middle of a trade.
# Not running, or running without the live flags (mock): start it live.
# No Kite login yet: the app exits and PM2 tries again, at most every 15 seconds,
# so it comes up by itself soon after the day's login is done.
# --dry-run prints what it would do and starts nothing.
export PATH=/home/think-vivek/.nvm/versions/node/v20.20.2/bin:/usr/local/bin:/usr/bin:/bin
cd /home/think-vivek/champ || exit 1
say() { echo "$(date '+%d/%m/%Y %H:%M:%S') $*"; }

state=$(pm2 jlist 2>/dev/null | node -e '
let s = ""; process.stdin.on("data", d => s += d).on("end", () => {
  let l = []; try { l = JSON.parse(s.slice(s.indexOf("[{"))); } catch (e) { }
  const a = l.find(p => p.name == "chartApp");
  const args = a ? [].concat(a.pm2_env.args || []) : [];
  const live = args.includes("--live") && args.includes("--i-mean-it");
  console.log(!a ? "absent" : !live ? "mock" : a.pm2_env.status == "online" ? "live" : "stopped");
});')

if [ "$state" = live ]; then say "chartApp is already running live, left alone"; exit 0; fi
say "chartApp is $state, starting it live"
[ "$1" = --dry-run ] && exit 0
[ "$state" != absent ] && pm2 delete chartApp >/dev/null
pm2 start chartApp.js --name chartApp --exp-backoff-restart-delay=100 -- --live --i-mean-it >/dev/null || { say "pm2 start FAILED"; exit 1; }

for i in $(seq 1 30); do
  sleep 10
  if curl -s -m 5 -o /dev/null http://127.0.0.1:3456/api/guardSettings; then say "chartApp is up on port 3456"; exit 0; fi
done
say "chartApp NOT answering on port 3456 after 5 minutes, see pm2 logs chartApp"
exit 1
