'use strict';

// Extra parental features for the standalone (telegram) agent:
//   - always-blocked custom sites      - SafeSearch locked on (hosts + browser policies)
//   - "ask dad" requests from the PC   - warning before YouTube closes
//   - daily screen-time limit          - lock / shutdown from the bot
//   - usage statistics and a weekly report
//   - messages on the screen; opening the computer for a limited time (pctime.js)
// Kept apart from store.js, which is shared with the control server.

const fs = require('fs');
const path = require('path');
const dns = require('dns').promises;
const { localParts } = require('./schedule');
const { PcTime } = require('./pctime');

const MIN = 60_000;
const DENY_COOLDOWN = 5 * MIN; // after "לא עכשיו" the child may ask again only after this
const DAY_LETTERS = ['א׳', 'ב׳', 'ג׳', 'ד׳', 'ה׳', 'ו׳', 'ש׳'];

const SAFE_SEARCH = [
  { target: 'forcesafesearch.google.com', v4: ['216.239.38.120'], v6: ['2001:4860:4802:32::78'],
    domains: ['google.com', 'www.google.com', 'google.co.il', 'www.google.co.il'] },
  { target: 'strict.bing.com', v4: ['150.171.28.16'], v6: [], domains: ['bing.com', 'www.bing.com'] },
  { target: 'safe.duckduckgo.com', v4: ['40.114.177.246'], v6: [], domains: ['duckduckgo.com', 'www.duckduckgo.com'] },
];

const ASK_KEYBOARD = {
  inline_keyboard: [
    [{ text: '✅ 15 דק׳', callback_data: 'פתח 15' }, { text: '✅ 30 דק׳', callback_data: 'פתח 30' }, { text: '✅ שעה', callback_data: 'פתח 60' }],
    [{ text: '❌ לא עכשיו', callback_data: 'דחה' }],
  ],
};

const DEFAULT_DATA = {
  sites: [],
  safeSearch: true,
  safeIps: {},                          // target -> { v4, v6 } last resolved addresses
  screen: { limit: null, bonus: { date: null, minutes: 0 } },
  days: {},                             // 'YYYY-MM-DD' -> { screen, youtube, requests, approved }
  lastReport: null,
  realUsage: false,                     // screen minutes are counted from real use only
  pc: null,                             // running computer clock: { until, minutes, warned }
  more: null,                           // request for more time: { id, status: pending | offer | approved | denied, at }
  bonusBank: 0,                         // bonus minutes saved for the next opening
  request: null,                        // { at, status: pending | approved | denied | expired }
};

function normalizeDomain(input) {
  const d = String(input || '').trim().toLowerCase()
    .replace(/^[a-z]+:\/\//, '').replace(/[/?#:].*$/, '').replace(/^www\./, '').replace(/\.$/, '');
  if (!/^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(d)) return null;
  return d;
}

function hm(minutes) {
  const m = Math.max(0, Math.round(minutes));
  return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;
}

class Features {
  // actions: { applyHosts(), setSafeSearchPolicies(on), popup(text), lock(), unlock(), shutdown(), cancelShutdown(),
  //            isActive(), isUnlocked(), say(text, kind), notify(text, keyboard) } - all may be async
  constructor({ file, store, log, actions }) {
    this.file = file;
    this.store = store;
    this.log = log;
    this.actions = actions;
    this.data = structuredClone(DEFAULT_DATA);
    this.pc = new PcTime(this);
    this.ov = null; // override currently being watched for the 5-minute warning
    try {
      this.data = { ...this.data, ...JSON.parse(fs.readFileSync(file, 'utf8')) };
    } catch { /* first run */ }
    // Older versions counted every unlocked minute as screen time (up to 24 hours a day).
    if (!this.data.realUsage) {
      for (const d of Object.values(this.data.days)) d.screen = null;
      this.data.realUsage = true;
      this.save();
    }
    store.on('change', (snap) => this.onStoreChange(snap));
  }

  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    fs.renameSync(tmp, this.file);
  }

  get tz() {
    return this.store.data.schedule.timezone;
  }

  dateKey(now) {
    return new Intl.DateTimeFormat('en-CA', { timeZone: this.tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  }

  day(now) {
    const key = this.dateKey(now);
    if (!this.data.days[key]) {
      this.data.days[key] = { screen: 0, youtube: 0, requests: 0, approved: 0 };
      const keys = Object.keys(this.data.days).sort();
      for (const k of keys.slice(0, Math.max(0, keys.length - 60))) delete this.data.days[k];
    }
    return this.data.days[key];
  }

  fire(promise, what) {
    Promise.resolve(promise).catch((err) => {
      this.log.warn(`${what}: ${err.message}`);
      this.actions.notify(`⚠️ ${what} נכשל: ${err.message}`);
    });
  }

  // ---------------- hosts ----------------

  hostsExtra() {
    const sites = [];
    for (const d of this.data.sites) sites.push(d, `www.${d}`, `m.${d}`);
    const mappings = [];
    if (this.data.safeSearch) {
      for (const s of SAFE_SEARCH) {
        const ips = this.data.safeIps[s.target] || s;
        const v4 = ips.v4 && ips.v4.length ? ips.v4 : s.v4;
        const v6 = ips.v6 && ips.v6.length ? ips.v6 : ['::']; // no IPv6 address: make IPv6 fail so IPv4 is used
        for (const d of s.domains) mappings.push([v4[0], d], [v6[0], d]);
      }
    }
    return { sites, mappings };
  }

  async resolveSafeSearch() {
    let changed = false;
    for (const s of SAFE_SEARCH) {
      const v4 = await dns.resolve4(s.target).catch(() => []);
      const v6 = await dns.resolve6(s.target).catch(() => []);
      if (!v4.length) continue;
      const prev = JSON.stringify(this.data.safeIps[s.target] || {});
      this.data.safeIps[s.target] = { v4, v6 };
      if (JSON.stringify(this.data.safeIps[s.target]) !== prev) changed = true;
    }
    if (changed) {
      this.save();
      await this.actions.applyHosts();
    }
  }

  // ---------------- store events ----------------

  onStoreChange(snap) {
    const r = this.data.request;
    if (r && r.status === 'pending' && !snap.blocked) {
      r.status = 'approved';
      this.day(new Date()).approved += 1;
      this.save();
    }
  }

  // Called every few seconds: warns 5 minutes before a temporary opening ends.
  checkYoutubeWarning(now = new Date()) {
    const s = this.store.effective;
    if (s.reason !== 'override' || s.blocked) {
      this.ov = null;
      return;
    }
    const until = new Date(s.until);
    if (!this.ov || this.ov.until !== s.until) this.ov = { until: s.until, seen: now, warned: false };
    const left = (until - now) / MIN;
    if (!this.ov.warned && left <= 5 && until - this.ov.seen > 6 * MIN) {
      this.ov.warned = true;
      this.fire(this.actions.popup('⏰ עוד 5 דקות יוטיוב נסגר.\nכדאי לסיים את הסרטון 🙂'), 'הודעה במחשב');
    }
  }

  // ---------------- requests from the PC ----------------

  expireRequest(now) {
    const r = this.data.request;
    if (r && r.status === 'pending' && now - new Date(r.at) > 30 * MIN) {
      r.status = 'expired';
      this.save();
    }
  }

  // What the child's page shows: "pending", "denied" (only during the cooldown), or null = may ask.
  requestStatus(now = new Date()) {
    const s = this.store.effective;
    const r = this.data.request;
    let request = null;
    if (r && r.status === 'pending') request = 'pending';
    else if (r && r.status === 'denied' && now - new Date(r.at) < DENY_COOLDOWN) request = 'denied';
    return { blocked: s.blocked, until: s.until, request };
  }

  ask(now = new Date()) {
    this.expireRequest(now);
    if (!this.store.effective.blocked) return this.requestStatus(now);
    const r = this.data.request;
    if (r && r.status === 'pending') return this.requestStatus(now);
    if (r && r.status === 'denied' && now - new Date(r.at) < DENY_COOLDOWN) return this.requestStatus(now);
    this.data.request = { at: now.toISOString(), status: 'pending' };
    this.day(now).requests += 1;
    this.save();
    this.log.info('ask: YouTube requested from the PC');
    this.actions.notify('🙋 בקשה מהמחשב: אפשר לפתוח יוטיוב?', ASK_KEYBOARD);
    return this.requestStatus(now);
  }

  deny(now = new Date()) {
    const r = this.data.request;
    if (!r || r.status !== 'pending') return false;
    r.status = 'denied';
    r.at = now.toISOString();
    this.save();
    return true;
  }

  // ---------------- screen time ----------------

  screenLimit(now) {
    const { limit, bonus } = this.data.screen;
    if (limit === null || limit === undefined) return null;
    return limit + (bonus && bonus.date === this.dateKey(now) ? bonus.minutes : 0);
  }

  async checkScreenTime(now, active) {
    const limit = this.screenLimit(now);
    if (limit === null) return;
    const day = this.day(now);
    const left = limit - day.screen;
    if (left > 0 && left <= 5 && day.warned !== limit) {
      day.warned = limit;
      this.save();
      this.fire(this.actions.popup(`⏰ עוד ${left} דקות נגמר זמן המחשב להיום.`), 'הודעה במחשב');
    }
    if (left <= 0 && active) {
      if (day.lockedAt !== limit) {
        day.lockedAt = limit;
        this.save();
        this.actions.notify(`⏰ זמן המסך להיום (${hm(limit)}) נגמר - המחשב ננעל.\nלהוספת זמן: הוסף זמן 30`);
      }
      this.fire(this.actions.lock(), 'נעילת המחשב');
    }
  }

  // ---------------- periodic ----------------

  async tick(now = new Date()) {
    const active = await this.actions.isActive();
    const day = this.day(now);
    if (active) {
      day.screen += 1;
      if (!this.store.effective.blocked) day.youtube += 1;
    }
    this.save();
    this.expireRequest(now);
    await this.checkScreenTime(now, active);
    const { day: weekday, minutes } = localParts(now, this.tz);
    if (weekday === 6 && minutes >= 20 * 60 && this.data.lastReport !== this.dateKey(now)) {
      this.data.lastReport = this.dateKey(now);
      this.save();
      this.actions.notify(`📊 סיכום שבועי\n${this.report(now)}`);
    }
  }

  report(now = new Date()) {
    const lines = [];
    const total = { screen: 0, youtube: 0, requests: 0, approved: 0 };
    for (let i = 6; i >= 0; i--) {
      const date = new Date(now - i * 24 * 60 * MIN);
      const key = this.dateKey(date);
      const d = this.data.days[key] || { screen: 0, youtube: 0, requests: 0, approved: 0 };
      for (const k of Object.keys(total)) total[k] += d[k] || 0;
      const label = `${DAY_LETTERS[localParts(date, this.tz).day]} ${key.slice(8)}/${key.slice(5, 7)}`;
      const req = d.requests ? ` · בקשות ${d.requests} (אושרו ${d.approved})` : '';
      lines.push(`${label}: מחשב ${d.screen === null ? '—' : hm(d.screen)} · יוטיוב ${hm(d.youtube)}${req}`);
    }
    lines.push('', `סה״כ: מחשב ${hm(total.screen)} · יוטיוב ${hm(total.youtube)} · בקשות ${total.requests} (אושרו ${total.approved})`);
    return lines.join('\n');
  }

  // ---------------- bot commands ----------------

  // Returns the reply, or null when the text is not one of these commands.
  handle(text, now = new Date()) {
    let m;
    if ((m = /^(?:חסום אתר|block site)\s+(\S+)$/i.exec(text))) {
      const d = normalizeDomain(m[1]);
      if (!d) return '❌ כתובת לא תקינה. לדוגמה: חסום אתר tiktok.com';
      if (!this.data.sites.includes(d)) this.data.sites.push(d);
      this.save();
      this.fire(this.actions.applyHosts(), 'חסימת האתר');
      return `🚫 ${d} חסום מעכשיו תמיד.`;
    }
    if ((m = /^(?:בטל אתר|הסר אתר|פתח אתר|unblock site)\s+(\S+)$/i.exec(text))) {
      const d = normalizeDomain(m[1]);
      if (!d || !this.data.sites.includes(d)) return `❌ ${m[1]} לא ברשימה.\n${this.sitesText()}`;
      this.data.sites = this.data.sites.filter((s) => s !== d);
      this.save();
      this.fire(this.actions.applyHosts(), 'הסרת החסימה');
      return `✅ ${d} הוסר מהרשימה.`;
    }
    if (/^(?:אתרים|sites)$/i.test(text)) return this.sitesText();

    if ((m = /^חיפוש בטוח(?:\s+(פעיל|כבוי|on|off))?$/i.exec(text))) {
      if (m[1]) {
        this.data.safeSearch = /^(פעיל|on)$/i.test(m[1]);
        this.save();
        this.fire(this.actions.applyHosts(), 'עדכון החיפוש הבטוח');
        this.fire(this.actions.setSafeSearchPolicies(this.data.safeSearch), 'עדכון החיפוש הבטוח');
      }
      return this.data.safeSearch
        ? '🛡️ חיפוש בטוח פעיל (Google, Bing, DuckDuckGo). לכיבוי: חיפוש בטוח כבוי'
        : '⚠️ חיפוש בטוח כבוי. להפעלה: חיפוש בטוח פעיל';
    }

    if (/^(?:נעל מחשב|נעל|lock)$/i.test(text)) {
      this.pc.clear();
      this.fire(this.pc.serial(() => this.actions.lock()), 'נעילת המחשב');
      return '🔒 המחשב ננעל.';
    }
    const pcReply = this.pc.handle(text, now);
    if (pcReply) return pcReply;
    if ((m = /^(?:תגיד|תגידי|say)(?:\s*:\s*|\s+)([\s\S]+)$/i.exec(text))) {
      const said = m[1].trim();
      if (said.length > 200) return '❌ ההודעה ארוכה מדי (עד 200 תווים).';
      Promise.resolve(this.actions.say(said, 'say'))
        .then(() => this.actions.notify(`💬 הוצג במחשב: ${said}`))
        .catch((err) => this.actions.notify(`⚠️ ההודעה לא הוצגה: ${err.message}.`));
      return '⏳ שולח למסך...';
    }
    if (/^(?:כבה מחשב|כבה|shutdown)$/i.test(text)) {
      this.fire(this.actions.shutdown(), 'כיבוי המחשב');
      return '⏻ המחשב יכבה בעוד דקה. לביטול: בטל כיבוי';
    }
    if (/^(?:בטל כיבוי|cancel shutdown)$/i.test(text)) {
      this.fire(this.actions.cancelShutdown(), 'ביטול הכיבוי');
      return '✅ הכיבוי בוטל.';
    }

    if ((m = /^זמן מסך(?:\s+(\d+|כבוי|off))?$/i.exec(text))) {
      if (m[1] && /^\d+$/.test(m[1])) {
        const mins = Number(m[1]);
        if (mins < 1 || mins > 24 * 60) return '❌ מספר דקות בין 1 ל-1440';
        this.data.screen.limit = mins;
        this.save();
      } else if (m[1]) {
        this.data.screen.limit = null;
        this.save();
      }
      return this.screenText(now);
    }
    if ((m = /^(?:הוסף זמן|add time)\s+(\d+)$/i.exec(text))) {
      if (this.data.screen.limit === null) return 'זמן מסך לא מוגדר, אין צורך להוסיף זמן.';
      const key = this.dateKey(now);
      const b = this.data.screen.bonus;
      this.data.screen.bonus = { date: key, minutes: (b && b.date === key ? b.minutes : 0) + Number(m[1]) };
      this.save();
      return `➕ נוספו ${m[1]} דקות.\n${this.screenText(now)}`;
    }

    if (/^(?:דוח|report)$/i.test(text)) return `📊 7 הימים האחרונים\n${this.report(now)}`;
    if (/^(?:דחה|deny)$/i.test(text)) {
      return this.deny(now) ? '👍 הבקשה נדחתה. במחשב יופיע "לא עכשיו".' : 'אין בקשה פתוחה.';
    }
    return null;
  }

  sitesText() {
    return this.data.sites.length
      ? `🚫 אתרים חסומים תמיד:\n${this.data.sites.map((s) => `• ${s}`).join('\n')}\n\nלהסרה: בטל אתר <כתובת>`
      : 'אין אתרים נוספים חסומים. להוספה: חסום אתר tiktok.com';
  }

  screenText(now) {
    const used = this.day(now).screen;
    const limit = this.screenLimit(now);
    if (limit === null) return `🖥️ זמן מסך: ללא הגבלה (היום: ${hm(used)}).\nלהגבלה: זמן מסך 90`;
    return `🖥️ זמן מסך: ${hm(limit)} ביום · נוצל היום ${hm(used)} · נשאר ${hm(limit - used)}\nההגבלה חלה על כל מי שמשתמש במחשב. לביטול: זמן מסך כבוי`;
  }
}

module.exports = { Features, normalizeDomain, SAFE_SEARCH, ASK_KEYBOARD };
