'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const hosts = require('../src/hosts');
const { Store } = require('../src/store');
const { Features, normalizeDomain } = require('../src/features');
const { handleCommand } = require('../src/telegram');
const { startAskServer } = require('../src/ask');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ytg-ft-'));
const silent = { info() {}, warn() {}, error() {} };

function setup({ active = true } = {}) {
  const dir = tmp();
  const store = new Store(path.join(dir, 'state.json'));
  store.setMode('block');
  const calls = { hosts: 0, popup: [], lock: 0, unlock: 0, unlockResult: 'unlocked', shutdown: 0, cancel: 0, notify: [], policies: [] };
  const features = new Features({
    file: path.join(dir, 'features.json'),
    store,
    log: silent,
    actions: {
      applyHosts: async () => { calls.hosts += 1; },
      setSafeSearchPolicies: async (on) => { calls.policies.push(on); },
      popup: async (t) => { calls.popup.push(t); },
      lock: async () => { calls.lock += 1; },
      unlock: async () => { calls.unlock += 1; return calls.unlockResult; },
      shutdown: async () => { calls.shutdown += 1; },
      cancelShutdown: async () => { calls.cancel += 1; },
      isActive: async () => active,
      notify: (text, keyboard) => { calls.notify.push({ text, keyboard }); },
    },
  });
  return { dir, store, features, calls };
}

test('hosts: custom sites are always blocked, SafeSearch mappings are added', () => {
  const extra = { sites: ['tiktok.com', 'www.tiktok.com'], mappings: [['216.239.38.120', 'www.google.com']] };
  const allowed = hosts.render('127.0.0.1 localhost\r\n', false, ['youtube.com'], extra);
  assert.ok(allowed.includes('0.0.0.0 tiktok.com'));
  assert.ok(allowed.includes('216.239.38.120 www.google.com'));
  assert.ok(!allowed.includes('youtube.com'));
  const blocked = hosts.render(allowed, true, ['youtube.com'], extra);
  assert.ok(blocked.includes('0.0.0.0 youtube.com') && blocked.includes('0.0.0.0 tiktok.com'));
  assert.strictEqual(hosts.render(blocked, false), '127.0.0.1 localhost\r\n');
});

test('normalizeDomain', () => {
  assert.strictEqual(normalizeDomain('https://www.TikTok.com/foo?x'), 'tiktok.com');
  assert.strictEqual(normalizeDomain('roblox.com'), 'roblox.com');
  assert.strictEqual(normalizeDomain('not a domain'), null);
  assert.strictEqual(normalizeDomain('localhost'), null);
});

test('site and SafeSearch commands', () => {
  const { store, features, calls } = setup();
  assert.match(handleCommand('חסום אתר https://www.tiktok.com/', store, {}, features), /tiktok.com חסום/);
  assert.deepStrictEqual(features.hostsExtra().sites.slice(0, 3), ['tiktok.com', 'www.tiktok.com', 'm.tiktok.com']);
  assert.match(handleCommand('אתרים', store, {}, features), /tiktok.com/);
  assert.match(handleCommand('בטל אתר tiktok.com', store, {}, features), /הוסר/);
  assert.deepStrictEqual(features.data.sites, []);
  assert.match(handleCommand('חסום אתר ???', store, {}, features), /לא תקינה/);
  assert.ok(features.hostsExtra().mappings.some(([ip, d]) => d === 'www.google.com' && ip === '216.239.38.120'));
  assert.match(handleCommand('חיפוש בטוח כבוי', store, {}, features), /כבוי/);
  assert.strictEqual(features.hostsExtra().mappings.length, 0);
  assert.deepStrictEqual(calls.policies, [false]);
  assert.strictEqual(calls.hosts, 3);
  // regular commands still work
  assert.match(handleCommand('פתח 15', store, {}, features), /פתוח עד/);
});

test('lock and shutdown commands', async () => {
  const { store, features, calls } = setup();
  assert.match(handleCommand('נעל מחשב', store, {}, features), /ננעל/);
  assert.match(handleCommand('כבה מחשב', store, {}, features), /יכבה/);
  assert.match(handleCommand('בטל כיבוי', store, {}, features), /בוטל/);
  await new Promise((r) => setImmediate(r));
  assert.deepStrictEqual([calls.lock, calls.shutdown, calls.cancel], [1, 1, 1]);
});

test('unlock command reports the result', async () => {
  const { store, features, calls } = setup();
  assert.match(handleCommand('פתח מחשב', store, {}, features), /פותח/);
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(calls.unlock, 1);
  assert.match(calls.notify.at(-1).text, /המחשב נפתח\.$/);
  calls.unlockResult = 'password';
  handleCommand('פתח מחשב', store, {}, features);
  await new Promise((r) => setImmediate(r));
  assert.match(calls.notify.at(-1).text, /סיסמה/);
  // still over the screen-time limit: warn that it will lock again
  calls.unlockResult = 'unlocked';
  handleCommand('זמן מסך 1', store, {}, features);
  await features.tick();
  handleCommand('פתח מחשב', store, {}, features);
  await new Promise((r) => setImmediate(r));
  assert.match(calls.notify.at(-1).text, /הוסף זמן/);
});

test('finds the session disconnected by the lock', () => {
  const { disconnectedSessionId } = require('../src/windows');
  const out = [
    ' SESSIONNAME       USERNAME                 ID  STATE   TYPE        DEVICE',
    ' services                                    0  Disc',
    '                   gabi                      1  Disc',
    '>console                                     5  Conn',
  ];
  assert.strictEqual(disconnectedSessionId(out), '1');
  assert.strictEqual(disconnectedSessionId(out.slice(0, 2)), null);
});

test('ask flow: request, approve via "פתח", deny with cooldown', () => {
  const { store, features, calls } = setup();
  assert.strictEqual(features.ask().request, 'pending');
  assert.strictEqual(calls.notify.length, 1);
  assert.ok(calls.notify[0].keyboard.inline_keyboard.flat().some((b) => b.callback_data === 'דחה'));
  features.ask(); // duplicate click does not spam the parents
  assert.strictEqual(calls.notify.length, 1);

  handleCommand('פתח 15', store, {}, features);
  assert.strictEqual(features.data.request.status, 'approved');
  assert.strictEqual(features.requestStatus().blocked, false);

  handleCommand('חסום', store, {}, features);
  features.ask();
  assert.match(handleCommand('דחה', store, {}, features), /נדחתה/);
  assert.strictEqual(features.ask().request, 'denied'); // cooldown
  assert.strictEqual(calls.notify.length, 2);
  // after the cooldown the page offers to ask again (it used to stay on "denied" forever)
  assert.strictEqual(features.requestStatus(new Date(Date.now() + 6 * 60_000)).request, null);
  assert.strictEqual(features.ask(new Date(Date.now() + 6 * 60_000)).request, 'pending');
  // the last request is 11 minutes ahead and may fall on the next day near midnight
  const days = Object.values(features.data.days);
  assert.strictEqual(days.reduce((n, d) => n + d.requests, 0), 3);
  assert.strictEqual(days.reduce((n, d) => n + d.approved, 0), 1);
});

test('5-minute warning before a temporary opening ends', () => {
  const { store, features, calls } = setup();
  store.setOverride(false, 30);
  const until = new Date(store.effective.until);
  features.checkYoutubeWarning(new Date(until - 20 * 60_000));
  assert.strictEqual(calls.popup.length, 0);
  features.checkYoutubeWarning(new Date(until - 4 * 60_000));
  features.checkYoutubeWarning(new Date(until - 3 * 60_000));
  assert.strictEqual(calls.popup.length, 1);
  // a short opening (3 minutes) gets no warning
  store.setOverride(false, 3);
  features.checkYoutubeWarning();
  assert.strictEqual(calls.popup.length, 1);
});

test('screen time: counts active minutes, warns, locks, extra time', async () => {
  const { store, features, calls } = setup();
  assert.match(handleCommand('זמן מסך 7', store, {}, features), /0:07 ביום/);
  for (let i = 0; i < 2; i++) await features.tick();
  assert.strictEqual(calls.popup.length, 1); // 5 minutes left
  for (let i = 0; i < 5; i++) await features.tick();
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(calls.lock, 1);
  assert.match(calls.notify.at(-1).text, /ננעל/);
  await features.tick();
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(calls.lock, 2); // keeps it locked
  assert.strictEqual(calls.notify.filter((n) => /ננעל/.test(n.text)).length, 1);
  assert.match(handleCommand('הוסף זמן 10', store, {}, features), /נוספו 10/);
  await features.tick();
  assert.strictEqual(calls.lock, 2);
  assert.match(handleCommand('זמן מסך כבוי', store, {}, features), /ללא הגבלה/);
  assert.strictEqual(features.day(new Date()).screen, 9);
});

test('inactive time is not counted; report lists 7 days', async () => {
  const { store, features } = setup({ active: false });
  await features.tick();
  assert.strictEqual(features.day(new Date()).screen, 0);
  const report = handleCommand('דוח', store, {}, features);
  assert.strictEqual(report.split('\n').filter((l) => /^\S+ \d\d\/\d\d: מחשב/.test(l)).length, 7);
});

test('ask page: host check, CSRF header, status', async (t) => {
  const { store, features } = setup();
  const server = startAskServer({ port: 0, features, store, log: silent });
  await new Promise((r) => server.once('listening', r));
  t.after(() => server.close());
  const port = server.address().port;
  const req = (method, p, headers = {}) => new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, method, path: p, headers: { Host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      let b = '';
      res.on('data', (c) => { b += c; });
      res.on('end', () => resolve({ status: res.statusCode, body: b }));
    });
    r.on('error', reject);
    r.end();
  });
  assert.match((await req('GET', '/')).body, /אבא ואמא, אפשר יוטיוב/);
  assert.strictEqual((await req('GET', '/', { Host: 'evil.com' })).status, 403);
  assert.strictEqual((await req('POST', '/api/ask')).status, 404); // no custom header
  assert.strictEqual(features.data.request, null);
  const asked = JSON.parse((await req('POST', '/api/ask', { 'X-YTG': '1' })).body);
  assert.strictEqual(asked.request, 'pending');
  assert.strictEqual(JSON.parse((await req('GET', '/api/status')).body).blocked, true);
});
