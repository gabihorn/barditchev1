'use strict';

// Local page for the child: "אבא, אפשר יוטיוב?". Listens on 127.0.0.1 only; the desktop
// shortcut opens it, the request goes to the parents in Telegram with approve/deny buttons.

const http = require('http');
const fs = require('fs');
const path = require('path');

const PAGE = `<!doctype html>
<html lang="he" dir="rtl"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>אבא, אפשר יוטיוב?</title>
<style>
  body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;
       font-family:"Segoe UI",Arial,sans-serif;background:#fff7e6;color:#2b2b2b;text-align:center}
  .card{padding:40px 32px;max-width:560px}
  .emoji{font-size:120px;line-height:1.1}
  h1{font-size:40px;margin:16px 0 8px}
  p{font-size:24px;margin:8px 0 24px;color:#555}
  .btn{display:inline-block;font-size:30px;padding:18px 40px;border-radius:20px;border:0;cursor:pointer;
       text-decoration:none;color:#fff;background:#e53935;margin:6px}
  .btn.kids{background:#43a047}
  .hidden{display:none}
</style></head>
<body><div class="card">
  <div class="emoji" id="emoji">⏳</div>
  <h1 id="title">רגע...</h1>
  <p id="text"></p>
  <button class="btn hidden" id="ask">🙋 לבקש מאבא</button>
  <a class="btn hidden" id="yt" href="https://www.youtube.com">▶️ ליוטיוב</a>
  <a class="btn kids hidden" id="kids" href="https://www.youtubekids.com">🧸 ליוטיוב קידס</a>
</div>
<script>
  const $ = (id) => document.getElementById(id);
  let asked = false;
  function show(emoji, title, text, buttons) {
    $('emoji').textContent = emoji; $('title').textContent = title; $('text').textContent = text || '';
    for (const b of ['ask', 'yt', 'kids']) $(b).classList.toggle('hidden', !buttons.includes(b));
  }
  function render(s) {
    if (!s.blocked) return show('🎉', 'יוטיוב פתוח!', s.untilText ? 'עד ' + s.untilText : '', ['yt']);
    if (s.request === 'pending') return show('⏳', 'שלחתי לאבא', 'מחכים לתשובה...', ['kids']);
    if (s.request === 'denied') return show('🙅', 'אבא אמר: לא עכשיו', 'אפשר לראות ביוטיוב קידס', ['kids']);
    return show('🙋', 'יוטיוב סגור', 'רוצה לבקש מאבא?', ['ask', 'kids']);
  }
  async function ask() {
    asked = true;
    const r = await fetch('/api/ask', { method: 'POST', headers: { 'X-YTG': '1' } });
    render(await r.json());
  }
  async function poll() {
    try { render(await (await fetch('/api/status')).json()); } catch {}
  }
  $('ask').onclick = ask;
  (async () => {
    const s = await (await fetch('/api/status')).json();
    if (new URLSearchParams(location.search).has('auto') && s.blocked && !['pending', 'denied'].includes(s.request)) await ask();
    else render(s);
    setInterval(poll, 3000);
  })();
</script></body></html>`;

function startAskServer({ port, features, store, log }) {
  const status = () => {
    const s = features.requestStatus();
    const untilText = s.until
      ? new Date(s.until).toLocaleTimeString('he-IL', { timeZone: store.data.schedule.timezone, hour: '2-digit', minute: '2-digit' })
      : null;
    return { ...s, untilText };
  };
  const server = http.createServer((req, res) => {
    // Blocks DNS-rebinding pages from reaching the local server.
    const real = server.address().port;
    if (![`127.0.0.1:${real}`, `localhost:${real}`].includes(req.headers.host)) {
      res.writeHead(403).end();
      return;
    }
    const url = new URL(req.url, `http://${req.headers.host}`);
    const json = (obj) => {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(obj));
    };
    if (req.method === 'GET' && url.pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(PAGE);
    } else if (req.method === 'GET' && url.pathname === '/api/status') {
      json(status());
    } else if (req.method === 'POST' && url.pathname === '/api/ask' && req.headers['x-ytg'] === '1') {
      // The custom header forces a CORS preflight, so other websites cannot send requests.
      features.ask();
      json(status());
    } else {
      res.writeHead(404).end();
    }
  });
  server.on('error', (err) => log.warn(`ask page: ${err.message}`));
  server.listen(port, '127.0.0.1', () => log.info(`ask page on http://127.0.0.1:${port}/`));
  return server;
}

const PUBLIC_DIR = path.join(process.env.PUBLIC || 'C:\\Users\\Public', 'YouTubeGuard');
const SHORTCUT = path.join(process.env.PUBLIC || 'C:\\Users\\Public', 'Desktop', 'אבא, אפשר יוטיוב.url');

// Desktop shortcut for every user. The icon is copied to a public folder because the
// install folder is readable by administrators only.
function installShortcut(port, log) {
  try {
    fs.mkdirSync(PUBLIC_DIR, { recursive: true });
    const icon = path.join(PUBLIC_DIR, 'ask.ico');
    fs.copyFileSync(path.join(__dirname, '..', 'assets', 'ask.ico'), icon);
    const content = `[InternetShortcut]\r\nURL=http://127.0.0.1:${port}/?auto=1\r\nIconFile=${icon}\r\nIconIndex=0\r\n`;
    let current = '';
    try { current = fs.readFileSync(SHORTCUT, 'utf8'); } catch { /* missing */ }
    if (current !== content) fs.writeFileSync(SHORTCUT, content);
  } catch (err) {
    log.warn(`desktop shortcut: ${err.message}`);
  }
}

function removeShortcut() {
  fs.rmSync(SHORTCUT, { force: true });
  fs.rmSync(PUBLIC_DIR, { recursive: true, force: true });
}

module.exports = { startAskServer, installShortcut, removeShortcut };
