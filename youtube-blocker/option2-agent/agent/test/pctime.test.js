'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Store } = require('../src/store');
const { Features } = require('../src/features');
const { handleCommand } = require('../src/telegram');
const { Desktop } = require('../src/desktop');
const { startAskServer, watcherScript } = require('../src/ask');
const { consoleHasUser } = require('../src/windows');

const MIN = 60_000;
const silent = { info() {}, warn() {}, error() {} };
const settle = () => new Promise((r) => setImmediate(r));

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ytg-pc-'));
  const store = new Store(path.join(dir, 'state.json'));
  store.setMode('block');
  const pc = { unlocked: false, password: false, lockError: null, sayError: null };
  const calls = { lock: 0, unlock: 0, say: [], popup: [], notify: [] };
  const file = path.join(dir, 'features.json');
  const actions = {
    isUnlocked: async () => pc.unlocked,
    isActive: async () => pc.unlocked,
    lock: async () => { calls.lock += 1; if (pc.lockError) throw new Error(pc.lockError); pc.unlocked = false; },
    unlock: async () => {
      calls.unlock += 1;
      if (pc.unlocked) return 'not-locked';
      if (pc.password) return 'password';
      pc.unlocked = true;
      return 'unlocked';
    },
    say: async (text, kind) => { if (pc.sayError) throw new Error(pc.sayError); calls.say.push({ text, kind }); },
    popup: async (t) => { calls.popup.push(t); },
    notify: (text, keyboard) => { calls.notify.push({ text, keyboard }); },
  };
  const features = new Features({ file, store, log: silent, actions });
  const send = async (text) => { const r = handleCommand(text, store, {}, features); await settle(); return r; };
  const buttons = (n) => (n.keyboard ? n.keyboard.inline_keyboard.flat().map((b) => b.callback_data) : []);
  return { store, features, pc, calls, send, buttons, file, actions };
}
const minutesLeft = (f) => Math.round((new Date(f.data.pc.until) - Date.now()) / MIN);
const at = (f, beforeEnd) => new Date(new Date(f.data.pc.until).getTime() - beforeEnd * MIN);

test('timed opening: unlock, one warning, lock at the end', async () => {
  const { features: f, calls, send, pc, file, store, actions } = setup();
  await send('פתח מחשב 60');
  assert.strictEqual(minutesLeft(f), 60);
  assert.match(calls.notify.at(-1).text, /פתוח ל-60 דק׳, עד \d\d:\d\d/);
  assert.match(await send('מצב'), /💻 המחשב פתוח עד/);
  await f.pc.check(at(f, 20));
  assert.strictEqual(calls.say.length, 0);
  await f.pc.check(at(f, 5));
  await f.pc.check(at(f, 4));
  assert.deepStrictEqual(calls.say, [{ text: 'עוד 5 דקות נגמר זמן המחשב', kind: 'warning' }]);
  // a restart of the service does not lose the clock
  assert.strictEqual(new Features({ file, store, log: silent, actions }).pc.running().until, f.data.pc.until);
  await f.pc.check(at(f, 0));
  assert.strictEqual(calls.lock, 1);
  assert.strictEqual(f.data.pc, null);
  assert.strictEqual(pc.unlocked, false);
  assert.strictEqual(f.pc.status(), null);
});

test('opening without minutes or locking cancels the clock; bad minutes and passwords', async () => {
  const { features: f, calls, send, pc } = setup();
  await send('פתח מחשב 30');
  await send('פתח מחשב');
  assert.strictEqual(f.data.pc, null);
  await send('פתח מחשב 30'); // also starts on a computer that is already open
  assert.strictEqual(minutesLeft(f), 30);
  await send('נעל מחשב');
  assert.strictEqual(f.data.pc, null);
  assert.strictEqual(calls.lock, 1);
  pc.password = true;
  await send('פתח מחשב 30');
  assert.strictEqual(f.data.pc, null);
  assert.match(calls.notify.at(-1).text, /סיסמה[\s\S]*השעון לא התחיל/);
  assert.match(await send('פתח מחשב 0'), /❌/);
  assert.match(await send('פתח מחשב 9999'), /❌/);
});

test('more time: asked near the end only, approved once even if both parents press', async () => {
  const { features: f, calls, send, buttons } = setup();
  await send('פתח מחשב 30');
  assert.strictEqual(f.pc.askMore().request, null); // too early
  const before = calls.notify.length;
  assert.strictEqual(f.pc.askMore(at(f, 3)).request, 'pending');
  f.pc.askMore(at(f, 2)); // second click
  assert.strictEqual(calls.notify.length, before + 1);
  const [ten, , , no] = buttons(calls.notify.at(-1));
  assert.ok(Buffer.byteLength(no) <= 64 && no.startsWith('דחה זמן'));
  await send(ten);
  assert.strictEqual(minutesLeft(f), 40);
  assert.match(await send(ten), /כבר טופלה/);
  assert.strictEqual(minutesLeft(f), 40);
  assert.strictEqual(calls.say.at(-1).kind, 'bonus');
  f.pc.askMore(at(f, 3));
  await send(buttons(calls.notify.at(-1)).at(-1));
  assert.strictEqual(f.pc.status(at(f, 3)).request, 'denied');
  assert.strictEqual(f.pc.askMore(at(f, 2)).request, 'denied'); // no nagging
});

test('more time after the lock opens the computer again', async () => {
  const { features: f, calls, send, buttons, pc } = setup();
  await send('פתח מחשב 30');
  await f.pc.check(at(f, 0));
  const keys = buttons(calls.notify.at(-1));
  assert.strictEqual(keys.length, 3);
  await send(keys[1]);
  assert.strictEqual(pc.unlocked, true);
  assert.strictEqual(minutesLeft(f), 15);
});

test('failed lock is retried and reported once; an already locked screen is left alone', async () => {
  const { features: f, calls, send, pc } = setup();
  await send('פתח מחשב 30');
  pc.lockError = 'x';
  await f.pc.check(at(f, 0));
  await f.pc.check(at(f, -1));
  assert.strictEqual(calls.lock, 2);
  assert.strictEqual(calls.notify.filter((n) => /נכשלה/.test(n.text)).length, 1);
  pc.lockError = null;
  await f.pc.check(at(f, -1));
  assert.strictEqual(f.data.pc, null);

  await send('פתח מחשב 30');
  pc.unlocked = false;
  await f.pc.check(at(f, -1));
  assert.strictEqual(calls.lock, 3);
  assert.notStrictEqual(f.data.pc, null);
  await f.pc.check(at(f, -40));
  assert.strictEqual(f.data.pc, null);
});

test('bonus: extends a running clock, otherwise saved for the next timed opening', async () => {
  const { features: f, calls, send } = setup();
  assert.match(await send('בונוס 15 סידרת את החדר'), /נשמר: 15/);
  assert.deepStrictEqual(calls.say.at(-1), { text: 'סידרת את החדר. קיבלת בונוס של 15 דקות', kind: 'bonus' });
  await send('פתח מחשב 30');
  assert.strictEqual(minutesLeft(f), 45);
  assert.match(calls.notify.at(-1).text, /כולל 15 דק׳ בונוס/);
  await send('זמן מסך 90');
  await send('בונוס 10');
  assert.strictEqual(minutesLeft(f), 55);
  assert.strictEqual(f.screenLimit(new Date()), 100); // the daily limit does not swallow it
  assert.strictEqual(f.data.bonusBank, 0);
  assert.match(await send('בונוס 500'), /❌/);
});

test('messages to the screen', async () => {
  const { calls, send, pc } = setup();
  await send('תגיד: בוא לאכול');
  await send('תגיד בוא\nהביתה');
  assert.deepStrictEqual(calls.say.map((s) => s.text), ['בוא לאכול', 'בוא\nהביתה']);
  assert.match(calls.notify.at(-1).text, /הוצג במחשב/);
  pc.sayError = 'המחשב נעול';
  await send('תגיד שלום');
  assert.match(calls.notify.at(-1).text, /לא הוצגה: המחשב נעול/);
  assert.match(await send(`תגיד ${'א'.repeat(201)}`), /ארוכה/);
});

test('desktop link: confirm, refuse unknown ids, time out, locked', async (t) => {
  const { features, store } = setup();
  const s = { unlocked: true };
  const desktop = new Desktop({ isUnlocked: async () => s.unlocked, getTimer: () => null, timeoutMs: 150 });
  const server = startAskServer({ port: 0, features, store, log: silent, desktop });
  await new Promise((r) => server.once('listening', r));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}/api`;
  const post = (p, body, headers = { 'X-YTG': '1' }) => fetch(base + p, { method: 'POST', body, headers }).then((r) => r.status);
  assert.strictEqual((await (await fetch(`${base}/desktop`)).json()).active, false);

  const shown = desktop.show('שלום');
  await settle();
  const res = await fetch(`${base}/desktop`);
  assert.match(res.headers.get('content-type'), /utf-8/); // PowerShell 5.1 garbles Hebrew without it
  const { message } = await res.json();
  assert.strictEqual(message.text, 'שלום');
  assert.strictEqual(await post(`/shown?id=${message.id}`, null, {}), 404); // no custom header
  assert.strictEqual(await post('/shown?id=nope'), 404);
  assert.strictEqual(await post(`/shown?id=${message.id}`), 204);
  await shown;

  await assert.rejects(desktop.show('x'), /לא הגיב/);
  assert.strictEqual(desktop.state().active, false);
  s.unlocked = false;
  await assert.rejects(desktop.show('x'), /נעול/);
});

test('unlock never switches to another user', () => {
  const other = '                   other                     2  Disc';
  assert.strictEqual(consoleHasUser(['>console           gabi                      1  Active', other]), true);
  assert.strictEqual(consoleHasUser([' console                                     3  Conn', other]), false);
});

test('watcher script starts the desktop helper', () => {
  assert.match(watcherScript(8099), /desktop\.ps1" -Port 8099/);
});
