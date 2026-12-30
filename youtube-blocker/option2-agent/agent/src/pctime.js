'use strict';

// Opening the computer for a limited time: "פתח מחשב 60" unlocks it, a clock on the screen shows the
// time left, and at the end it is locked. In the last minutes the child can ask for more, and a
// bonus is added to the running clock or saved for the next opening.

const crypto = require('crypto');

const MIN = 60_000;
const WARN_MINUTES = 5;
const MAX_MINUTES = 600;
const MAX_BONUS = 120;
const REQUEST_VALID = 60 * MIN;
const EXPIRED_KEEP = 30 * MIN; // the screen was already locked when time ran out

class PcTime {
  // features: { data, save(), log, actions, fire(), screenLimit(), day(), dateKey(), tz }
  constructor(features) {
    this.f = features;
    this.queue = Promise.resolve();
    this.checking = false;
  }

  // One lock/unlock at a time: an approval may arrive while the computer is being locked.
  serial(fn) {
    const next = this.queue.then(fn);
    this.queue = next.catch(() => {});
    return next;
  }

  time(date) {
    return new Date(date).toLocaleTimeString('he-IL', { timeZone: this.f.tz, hour: '2-digit', minute: '2-digit' });
  }

  running(now = new Date()) {
    const pc = this.f.data.pc;
    return pc && new Date(pc.until) > now ? pc : null;
  }

  clear() {
    if (!this.f.data.pc && !this.f.data.more) return;
    this.f.data.pc = null;
    this.f.data.more = null;
    this.f.save();
  }

  // What the clock on the screen shows.
  status(now = new Date()) {
    const pc = this.f.data.pc;
    if (!pc) return null;
    const left = Math.max(0, Math.round((new Date(pc.until) - now) / 1000));
    const more = this.f.data.more;
    return {
      left,
      total: pc.minutes * 60,
      canAsk: left > 0 && left <= WARN_MINUTES * 60,
      request: more && ['pending', 'denied'].includes(more.status) ? more.status : null,
    };
  }

  line(now = new Date()) {
    const pc = this.running(now);
    const bank = this.f.data.bonusBank ? `\n🎁 בונוס שמור לפתיחה הבאה: ${this.f.data.bonusBank} דק׳` : '';
    return (pc ? `\n💻 המחשב פתוח עד ${this.time(pc.until)}` : '') + bank;
  }

  // ---------------- opening, extending ----------------

  extend(minutes, now) {
    const pc = this.f.data.pc;
    pc.until = new Date(new Date(pc.until).getTime() + minutes * MIN).toISOString();
    pc.minutes = Math.max(pc.minutes, Math.ceil((new Date(pc.until) - now) / MIN)); // keeps the slice within the circle
    if (new Date(pc.until) - now > WARN_MINUTES * MIN) pc.warned = false;
    this.f.data.more = null;
    this.f.save();
  }

  // The daily limit must not swallow time that was given explicitly.
  raiseDailyLimit(minutes, now) {
    const { screen } = this.f.data;
    if (screen.limit === null) return;
    const key = this.f.dateKey(now);
    screen.bonus = { date: key, minutes: (screen.bonus && screen.bonus.date === key ? screen.bonus.minutes : 0) + minutes };
  }

  // minutes = null: open without a clock. isMore: approval of extra time.
  open(minutes, { isMore = false } = {}) {
    return this.serial(async () => {
      const { f } = this;
      if (isMore && this.running() && (await f.actions.isUnlocked())) {
        const now = new Date();
        if (this.running(now)) {
          this.raiseDailyLimit(minutes, now);
          this.extend(minutes, now);
          f.actions.notify(`➕ נוספו ${minutes} דק׳. המחשב פתוח עד ${this.time(f.data.pc.until)}.`);
          this.announce(`קיבלת עוד ${minutes} דקות`, 'bonus');
          return;
        }
      }
      const result = await f.actions.unlock();
      if (result === 'password') {
        f.actions.notify(`🔒 המחשב ננעל ידנית (לא דרך הבוט), אז צריך להקליד את הסיסמה במחשב.${minutes ? '\nהשעון לא התחיל. אחרי הקלדת הסיסמה שלח שוב.' : ''}`);
        return;
      }
      const now = new Date();
      if (minutes === null) {
        this.clear();
        f.actions.notify(result === 'not-locked' ? 'המחשב לא נעול. אין הגבלת זמן.' : `🔓 המחשב נפתח.${this.overLimitText(now)}`);
        return;
      }
      if (isMore) this.raiseDailyLimit(minutes, now);
      const bonus = isMore ? 0 : f.data.bonusBank;
      const total = minutes + bonus;
      f.data.pc = { until: new Date(now.getTime() + total * MIN).toISOString(), minutes: total, warned: total <= WARN_MINUTES };
      f.data.more = null;
      if (!isMore) f.data.bonusBank = 0;
      f.save();
      f.actions.notify(`🔓 המחשב פתוח ל-${total} דק׳${bonus ? ` (כולל ${bonus} דק׳ בונוס)` : ''}, עד ${this.time(f.data.pc.until)}. בסוף הוא יינעל לבד.${this.overLimitText(now)}`);
    }).catch((err) => {
      this.f.log.warn(`unlock: ${err.message}`);
      this.f.actions.notify(`⚠️ פתיחת המחשב נכשלה: ${err.message}`);
    });
  }

  overLimitText(now) {
    const limit = this.f.screenLimit(now);
    return limit !== null && this.f.day(now).screen >= limit
      ? '\n⚠️ זמן המסך להיום נגמר, אז המחשב יינעל שוב בעוד דקה.\nלעוד זמן: הוסף זמן 30'
      : '';
  }

  // Shown on the screen; falls back to a plain message box.
  announce(text, kind) {
    this.f.fire(Promise.resolve(this.f.actions.say(text, kind)).catch(() => this.f.actions.popup(text)), 'הודעה במחשב');
  }

  // Called every few seconds: warning, then lock.
  async check(now = new Date()) {
    const pc = this.f.data.pc;
    if (!pc || this.checking) return;
    const left = new Date(pc.until) - now;
    if (left > 0) {
      if (!pc.warned && left <= WARN_MINUTES * MIN) {
        pc.warned = true;
        this.f.save();
        this.announce(`עוד ${Math.max(1, Math.round(left / MIN))} דקות נגמר זמן המחשב`, 'warning');
      }
      return;
    }
    this.checking = true;
    try {
      await this.serial(() => this.expire(pc, now));
    } finally {
      this.checking = false;
    }
  }

  async expire(pc, now) {
    const { f } = this;
    const unlocked = await f.actions.isUnlocked();
    if (f.data.pc !== pc || new Date(pc.until) > now) return; // extended or cancelled meanwhile
    if (!unlocked) {
      // Already locked. If it is opened by hand soon, it is locked again; later it is a new day's use.
      if (now - new Date(pc.until) > EXPIRED_KEEP) this.clear();
      return;
    }
    try {
      await f.actions.lock();
    } catch (err) {
      f.log.warn(`lock: ${err.message}`);
      if (!pc.lockFailed) f.actions.notify(`⚠️ הזמן נגמר אבל נעילת המחשב נכשלה: ${err.message}\nאנסה שוב.`);
      pc.lockFailed = true;
      return; // the next check tries again
    }
    f.data.pc = null;
    if (!f.data.more || f.data.more.status !== 'pending') f.data.more = this.newMore('offer', now);
    f.save();
    f.actions.notify('⏰ הזמן נגמר והמחשב ננעל. לתת עוד קצת?', this.moreKeyboard());
  }

  // ---------------- "עוד קצת זמן?" ----------------

  newMore(status, now) {
    return { id: crypto.randomBytes(3).toString('hex'), status, at: now.toISOString() };
  }

  // The id makes each approval single-use: if both parents press, the time is added once.
  moreKeyboard() {
    const { id, status } = this.f.data.more;
    const rows = [[10, 15, 30].map((n) => ({ text: `✅ עוד ${n} דק׳`, callback_data: `עוד ${n} #${id}` }))];
    if (status === 'pending') rows.push([{ text: '❌ לא הפעם', callback_data: `דחה זמן #${id}` }]);
    return { inline_keyboard: rows };
  }

  askMore(now = new Date()) {
    const s = this.status(now);
    if (!s || !s.canAsk || s.request) return s;
    this.f.data.more = this.newMore('pending', now);
    this.f.save();
    this.f.log.info('ask: more computer time requested');
    this.f.actions.notify(`🙋 בקשה מהמחשב: אפשר עוד קצת זמן? (נשארו ${Math.ceil(s.left / 60)} דק׳)`, this.moreKeyboard());
    return this.status(now);
  }

  // Whether a button that carries this id may still be used.
  isOpenRequest(id, now) {
    const more = this.f.data.more;
    return Boolean(more && more.id === id && ['pending', 'offer'].includes(more.status) && now - new Date(more.at) < REQUEST_VALID);
  }

  // ---------------- bot commands ----------------

  handle(text, now) {
    let m;
    if ((m = /^(?:פתח מחשב|שחרר מחשב|unlock)(?:\s+(\d+))?$/i.exec(text))) {
      const minutes = m[1] ? Number(m[1]) : null;
      if (minutes !== null && (minutes < 1 || minutes > MAX_MINUTES)) return `❌ מספר דקות בין 1 ל-${MAX_MINUTES}`;
      this.open(minutes);
      return '⏳ פותח את המחשב...';
    }
    if ((m = /^עוד\s+(\d+)(?:\s+#(\w+))?$/.exec(text))) {
      const minutes = Number(m[1]);
      if (minutes < 1 || minutes > MAX_MINUTES) return `❌ מספר דקות בין 1 ל-${MAX_MINUTES}`;
      if (m[2]) {
        if (!this.isOpenRequest(m[2], now)) return 'הבקשה הזאת כבר טופלה. להוספת זמן אפשר לכתוב: עוד 10';
        this.f.data.more.status = 'approved';
        this.f.save();
      }
      this.open(minutes, { isMore: true });
      return '⏳ מוסיף זמן...';
    }
    if ((m = /^דחה זמן(?:\s+#(\w+))?$/.exec(text))) {
      const more = this.f.data.more;
      if (!more || more.status !== 'pending' || (m[1] && m[1] !== more.id)) return 'אין בקשה פתוחה.';
      more.status = 'denied';
      this.f.save();
      return '👍 במחשב יופיע "לא הפעם". המחשב יינעל בסוף הזמן.';
    }
    if ((m = /^בונוס\s+(\d+)(?:\s+([\s\S]+))?$/.exec(text))) {
      const minutes = Number(m[1]);
      if (minutes < 1 || minutes > MAX_BONUS) return `❌ בונוס בין 1 ל-${MAX_BONUS} דקות`;
      const why = m[2] ? `${m[2].trim().slice(0, 100)}. ` : '';
      const said = `${why}קיבלת בונוס של ${minutes} דקות`;
      if (this.running(now)) {
        this.raiseDailyLimit(minutes, now);
        this.extend(minutes, now);
        this.announce(said, 'bonus');
        return `🎁 נוספו ${minutes} דק׳. המחשב פתוח עד ${this.time(this.f.data.pc.until)}.`;
      }
      this.f.data.bonusBank = Math.min(MAX_BONUS, this.f.data.bonusBank + minutes);
      this.f.save();
      Promise.resolve(this.f.actions.say(said, 'bonus')).catch(() => {}); // the screen may be locked; the bonus is saved anyway
      return `🎁 אין עכשיו שעון פעיל, אז הבונוס נשמר: ${this.f.data.bonusBank} דק׳ יתווספו לפתיחה הבאה עם זמן (למשל: פתח מחשב 30).`;
    }
    return null;
  }
}

module.exports = { PcTime };
