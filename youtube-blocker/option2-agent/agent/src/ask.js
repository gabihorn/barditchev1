'use strict';

// Local page for the child: "אבא ואמא, אפשר יוטיוב?". Listens on 127.0.0.1 only; the request goes
// to the parents in Telegram with approve/deny buttons. It is opened automatically by a small
// watcher in the user's session when the active browser tab is a blocked YouTube page, and by
// a desktop shortcut.

const http = require('http');
const fs = require('fs');
const path = require('path');
const { run } = require('./exec');

const PAGE = `<!doctype html>
<html lang="he" dir="rtl"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>אבא ואמא, אפשר יוטיוב?</title>
<style>
  body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;
       font-family:"Segoe UI",Arial,sans-serif;background:#fff7e6;color:#2b2b2b;text-align:center}
  .card{padding:40px 32px;max-width:900px}
  .emoji{font-size:140px;line-height:1.1}
  h1{font-size:48px;margin:16px 0 8px}
  p{font-size:28px;margin:8px 0 28px;color:#555}
  .btn{display:inline-block;font-size:44px;padding:32px 56px;border-radius:32px;border:0;cursor:pointer;
       text-decoration:none;color:#fff;background:#e53935;margin:12px;box-shadow:0 8px 0 rgba(0,0,0,.2)}
  .btn:active{transform:translateY(6px);box-shadow:0 2px 0 rgba(0,0,0,.2)}
  .btn.kids{background:#43a047}
  .hidden{display:none}
</style></head>
<body><div class="card">
  <div class="emoji" id="emoji">⏳</div>
  <h1 id="title">רגע...</h1>
  <p id="text"></p>
  <button class="btn hidden" id="ask">🙋 לבקש מאבא ואמא</button>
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
    if (s.request === 'pending') return show('⏳', 'שלחתי לאבא ולאמא', 'מחכים לתשובה...', ['kids']);
    if (s.request === 'denied') return show('🙅', 'אבא ואמא אמרו: לא עכשיו', 'אפשר לראות ביוטיוב קידס', ['kids']);
    return show('🙋', 'יוטיוב סגור', 'רוצה לבקש מאבא ואמא?', ['ask', 'kids']);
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

function startAskServer({ port, features, store, log, activity = null, desktop = null }) {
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
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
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
    } else if (req.method === 'POST' && url.pathname === '/api/activity' && req.headers['x-ytg'] === '1') {
      const ok = activity && url.searchParams.has('idle') && activity.report(url.searchParams.get('idle'));
      res.writeHead(ok ? 204 : 400).end();
    } else if (req.method === 'GET' && url.pathname === '/api/desktop' && desktop) {
      json(desktop.state());
    } else if (req.method === 'POST' && url.pathname === '/api/more' && req.headers['x-ytg'] === '1') {
      json({ timer: features.pc.askMore() });
    } else if (req.method === 'POST' && url.pathname === '/api/shown' && desktop && req.headers['x-ytg'] === '1') {
      res.writeHead(desktop.complete(url.searchParams.get('id')) ? 204 : 404).end();
    } else {
      res.writeHead(404).end();
    }
  });
  server.on('error', (err) => log.warn(`ask page: ${err.message}`));
  server.listen(port, '127.0.0.1', () => log.info(`ask page on http://127.0.0.1:${port}/`));
  return server;
}

const PUBLIC_DIR = path.join(process.env.PUBLIC || 'C:\\Users\\Public', 'YouTubeGuard');
const SHORTCUT = path.join(process.env.PUBLIC || 'C:\\Users\\Public', 'Desktop', 'אבא ואמא, אפשר יוטיוב.url');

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
    // the shortcut was renamed - remove the old one
    fs.rmSync(path.join(path.dirname(SHORTCUT), 'אבא, אפשר יוטיוב.url'), { force: true });
  } catch (err) {
    log.warn(`desktop shortcut: ${err.message}`);
  }
}

const TASK = 'YouTubeGuard-Watcher';
const WATCHER = path.join(PUBLIC_DIR, 'watch.ps1');
const DESKTOP = path.join(PUBLIC_DIR, 'desktop.ps1');

// Runs in the user's session (the service cannot see browser windows). When the active tab of a
// browser is a blocked YouTube page, it opens the ask page. It also reports how long the mouse and
// keyboard have been idle. Exits once the script is removed or replaced by a new version.
function watcherScript(port) {
  return [
    "$ErrorActionPreference = 'SilentlyContinue'",
    `$url = 'http://127.0.0.1:${port}'`,
    '$lastAt = [datetime]::MinValue',
    '$idleAt = [datetime]::MinValue',
    '$version = (Get-Item $PSCommandPath).LastWriteTimeUtc',
    "Add-Type -Namespace Ytg -Name Input -MemberDefinition '",
    '  [StructLayout(LayoutKind.Sequential)] struct Info { public uint size; public uint time; }',
    '  [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref Info i);',
    '  public static uint IdleSeconds() {',
    '    Info i = new Info(); i.size = 8;',
    '    if (!GetLastInputInfo(ref i)) throw new System.ComponentModel.Win32Exception();',
    '    return unchecked((uint)System.Environment.TickCount - i.time) / 1000;',
    "  }'",
    "Add-Type -Namespace Ytg -Name Session -MemberDefinition '[DllImport(\"kernel32.dll\")] public static extern uint WTSGetActiveConsoleSessionId();'",
    '$session = (Get-Process -Id $PID).SessionId',
    '$ui = $null',
    '$uiAt = [datetime]::MinValue',
    'while ((Get-Item $PSCommandPath).LastWriteTimeUtc -eq $version) {',
    '  Start-Sleep -Milliseconds 1500',
    '  if (((Get-Date) - $idleAt).TotalSeconds -ge 20) {',
    '    $idleAt = Get-Date',
    '    try {',
    '      $idle = [Ytg.Input]::IdleSeconds()',
    '      $null = Invoke-RestMethod "$url/api/activity?idle=$idle" -Method Post -Headers @{ "X-YTG" = "1" } -TimeoutSec 3',
    '    } catch { }',
    '  }',
    // the clock and messages are handled by desktop.ps1, only on the visible session
    '  if ((-not $ui -or $ui.HasExited) -and ((Get-Date) - $uiAt).TotalSeconds -ge 5 -and [Ytg.Session]::WTSGetActiveConsoleSessionId() -eq $session) {',
    '    try { $d = Invoke-RestMethod "$url/api/desktop" -TimeoutSec 3 } catch { $d = $null }',
    '    if ($d.active) {',
    '      $uiAt = Get-Date',
    `      $ui = Start-Process conhost.exe -PassThru -ArgumentList '--headless powershell.exe -NoProfile -STA -ExecutionPolicy Bypass -WindowStyle Hidden -File "${DESKTOP}" -Port ${port}'`,
    '    }',
    '  }',
    '  if (((Get-Date) - $lastAt).TotalSeconds -lt 30) { continue }',
    '  $hit = Get-Process chrome, msedge, brave, opera, firefox | Where-Object {',
    "    $t = $_.MainWindowTitle -replace '[\\u200E\\u200F\\u202A-\\u202E]', ''",
    "    $t -match '^(www\\.|m\\.)?(youtube\\.com|youtu\\.be)\\b' -or $t -match '(^|\\s-\\s)YouTube(\\s-\\s|$)'",
    '  } | Select-Object -First 1',
    '  if (-not $hit) { continue }',
    '  try { $s = Invoke-RestMethod "$url/api/status" -TimeoutSec 3 } catch { continue }',
    '  if (-not $s.blocked) { continue }',
    '  $lastAt = Get-Date',
    '  Start-Process "$url/?from=youtube"',
    '}',
    '',
  ].join('\r\n');
}

function taskXml() {
  const args = `--headless powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "${WATCHER}"`;
  return `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.3" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo><Description>YouTube Guard: opens the ask page when a blocked YouTube tab is active</Description></RegistrationInfo>
  <Triggers><LogonTrigger><Enabled>true</Enabled></LogonTrigger></Triggers>
  <Principals><Principal id="Users"><GroupId>S-1-5-32-545</GroupId><RunLevel>LeastPrivilege</RunLevel></Principal></Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <Hidden>true</Hidden>
    <RestartOnFailure><Interval>PT1M</Interval><Count>999</Count></RestartOnFailure>
  </Settings>
  <Actions Context="Users"><Exec><Command>conhost.exe</Command><Arguments>${args.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}</Arguments></Exec></Actions>
</Task>
`;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Right after boot the Task Scheduler may not answer yet ("The network address is invalid").
async function retry(fn, { tries = 10, delayMs = 30_000 } = {}) {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (err) {
      if (i >= tries) throw err;
      await sleep(delayMs);
    }
  }
}

async function installWatcher(port, dataDir, log) {
  try {
    fs.mkdirSync(PUBLIC_DIR, { recursive: true });
    const ui = fs.readFileSync(path.join(__dirname, '..', 'assets', 'desktop.ps1'));
    let currentUi = null;
    try { currentUi = fs.readFileSync(DESKTOP); } catch { /* missing */ }
    if (!currentUi || !currentUi.equals(ui)) fs.writeFileSync(DESKTOP, ui);
    const script = watcherScript(port);
    let current = '';
    try { current = fs.readFileSync(WATCHER, 'utf8'); } catch { /* missing */ }
    if (current !== script) {
      fs.writeFileSync(WATCHER, script);
      await sleep(5000); // a running watcher notices the new file and exits
    }
    const xmlFile = path.join(dataDir, 'watcher-task.xml');
    fs.writeFileSync(xmlFile, '\uFEFF' + taskXml(), 'utf16le');
    await retry(() => run('schtasks', ['/create', '/tn', TASK, '/xml', xmlFile, '/f']));
    await run('schtasks', ['/run', '/tn', TASK]).catch(() => {}); // fails when nobody is logged on
  } catch (err) {
    log.warn(`watcher: ${err.message}`);
  }
}

async function removeShortcut() {
  await run('schtasks', ['/delete', '/tn', TASK, '/f']).catch(() => {});
  fs.rmSync(SHORTCUT, { force: true });
  fs.rmSync(PUBLIC_DIR, { recursive: true, force: true });
}

module.exports = { startAskServer, installShortcut, installWatcher, removeShortcut, watcherScript, retry };
