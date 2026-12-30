'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Activity } = require('../src/activity');
const { videoInRequests } = require('../src/windows');
const { retry } = require('../src/ask');
const { Store } = require('../src/store');
const { Features } = require('../src/features');
const { TelegramBot } = require('../src/telegram');

const MIN = 60_000;
const silent = { info() {}, warn() {}, error() {} };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ytg-rl-'));

test('activity: only real use counts', async () => {
  const s = { unlocked: true, video: false, restarts: 0 };
  const a = new Activity({
    isUnlocked: async () => s.unlocked, isVideoPlaying: async () => s.video, restartWatcher: () => { s.restarts += 1; }, log: silent,
  });
  const t = Date.now();
  assert.strictEqual(await a.isActive(t), false); // unlocked, nobody there
  a.report(10, t);
  assert.strictEqual(await a.isActive(t), true);
  a.report(3600, t + 1000); // an idle session does not hide the active one
  assert.strictEqual(await a.isActive(t + MIN), true);
  assert.strictEqual(await a.isActive(t + 4 * MIN), false);
  s.video = true;
  assert.strictEqual(await a.isActive(t + 4 * MIN), true);
  assert.strictEqual(s.restarts, 0);
  await a.isActive(t + 7 * MIN);
  assert.strictEqual(s.restarts, 1); // silent watcher is started again
  s.unlocked = false;
  assert.strictEqual(await a.isActive(t + 8 * MIN), false);
  for (const bad of ['x', '-1', undefined]) assert.strictEqual(a.report(bad), false);
});

test('video detection looks at browsers under DISPLAY only', () => {
  const out = (display, system) => `DISPLAY:\r\n${display}\r\n\r\nSYSTEM:\r\n${system}\r\n\r\nAWAYMODE:\r\nNone.\r\n`;
  const chrome = '[PROCESS] \\Device\\HarddiskVolume3\\Google\\Chrome\\Application\\chrome.exe\r\nVideo Wake Lock';
  assert.strictEqual(videoInRequests(out(chrome, 'None.'), ['chrome.exe']), true);
  assert.strictEqual(videoInRequests(out('None.', chrome), ['chrome.exe']), false);
  assert.strictEqual(videoInRequests(out('[PROCESS] \\Device\\x\\rustdesk.exe', 'None.'), ['chrome.exe']), false);
  assert.strictEqual(videoInRequests('', ['chrome.exe']), false);
});

test('retry keeps trying, then gives up', async () => {
  let n = 0;
  assert.strictEqual(await retry(async () => { n += 1; if (n < 3) throw new Error('not ready'); return 'ok'; }, { delayMs: 1 }), 'ok');
  await assert.rejects(retry(async () => { throw new Error('no'); }, { tries: 2, delayMs: 1 }), /no/);
});

test('old wrong screen time is cleared once, the rest is kept', () => {
  const dir = tmp();
  const file = path.join(dir, 'features.json');
  const now = new Date();
  const store = new Store(path.join(dir, 'state.json'));
  const key = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(now);
  fs.writeFileSync(file, JSON.stringify({ days: { [key]: { screen: 1440, youtube: 60, requests: 1, approved: 1 } } }));
  const f = new Features({ file, store, log: silent, actions: {} });
  assert.match(f.report(now), /מחשב — · יוטיוב 1:00 · בקשות 1/);
  f.day(now).screen += 5;
  f.save();
  assert.strictEqual(new Features({ file, store, log: silent, actions: {} }).day(now).screen, 5);
});

function fakeBot() {
  const dir = tmp();
  const store = new Store(path.join(dir, 'state.json'));
  store.setMode('block');
  const bot = new TelegramBot({ botToken: 'x' }, { store, dataDir: dir, log: silent });
  bot.state.chats = [1];
  const net = { up: true, updates: [], sent: [], timeouts: [] };
  bot.api = async (method, body) => {
    if (!net.up) throw new TypeError('fetch failed');
    if (method === 'getUpdates') { net.timeouts.push(body.timeout); const u = net.updates; net.updates = []; return u; }
    if (method === 'sendMessage') net.sent.push(body.text);
    return {};
  };
  return { bot, store, net };
}
const press = (id, data) => ({ update_id: id, callback_query: { id: 'q', data, message: { chat: { id: 1 } } } });
const say = (id, text, agoMs = 0) => ({ update_id: id, message: { date: Math.floor((Date.now() - agoMs) / 1000), chat: { id: 1 }, text } });

test('commands that waited through an outage are not executed', async () => {
  const { bot, store, net } = fakeBot();
  bot.lastOkAt = Date.now() - 60 * MIN;
  net.updates = [press(1, 'פתח 60'), say(2, 'פתח 30', 30 * MIN), say(3, 'מצב')];
  await bot.poll();
  assert.strictEqual(store.effective.blocked, true);
  assert.strictEqual(net.sent.filter((t) => /לא בוצע/.test(t)).length, 1);
  assert.ok(net.sent.some((t) => /יוטיוב חסום/.test(t))); // the fresh one was answered
  assert.strictEqual(bot.state.offset, 4);
  net.updates = [press(4, 'פתח 15')]; // online again: works as usual
  await bot.poll();
  assert.strictEqual(store.effective.blocked, false);
  assert.strictEqual(net.timeouts.at(-1), 50);
});

test('messages created while offline are delivered on reconnect', async () => {
  const { bot, net } = fakeBot();
  net.up = false;
  await bot.broadcast('בקשה מהמחשב');
  await assert.rejects(bot.poll());
  assert.strictEqual(bot.outbox.length, 1);
  net.up = true;
  await bot.poll();
  assert.deepStrictEqual(net.sent, ['בקשה מהמחשב']);
  assert.strictEqual(bot.outbox.length, 0);
});
