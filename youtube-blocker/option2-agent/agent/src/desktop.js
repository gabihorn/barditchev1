'use strict';

// Link to the helper in the user's session (assets/desktop.ps1). The service itself runs in
// session 0 and cannot draw on the screen or speak, so messages wait here until
// the helper picks them up through the local server and confirms them.

const crypto = require('crypto');

class Desktop {
  // isUnlocked() may be async; getTimer() returns the clock to show, or null
  constructor({ isUnlocked, getTimer, timeoutMs = 25_000 }) {
    Object.assign(this, { isUnlocked, getTimer, timeoutMs });
    this.pending = []; // { id, text, kind, resolve, timer }
  }

  // kind: say | bonus | warning. Resolves once it is really on the screen.
  async show(text, kind = 'say') {
    if (!(await this.isUnlocked())) throw new Error('המחשב נעול');
    return new Promise((resolve, reject) => {
      const item = { id: crypto.randomBytes(8).toString('hex'), text, kind, resolve };
      item.timer = setTimeout(() => {
        this.pending = this.pending.filter((p) => p !== item);
        reject(new Error('המסך במחשב לא הגיב'));
      }, this.timeoutMs);
      this.pending.push(item);
    });
  }

  state() {
    const [message] = this.pending;
    const timer = this.getTimer();
    return {
      active: Boolean(timer || message),
      timer,
      message: message ? { id: message.id, text: message.text, kind: message.kind } : null,
    };
  }

  // The helper showed a message. Unknown ids (expired, forged) are refused.
  complete(id) {
    const item = this.pending.find((p) => p.id === id);
    if (!item) return false;
    this.pending = this.pending.filter((p) => p !== item);
    clearTimeout(item.timer);
    item.resolve();
    return true;
  }
}

module.exports = { Desktop };
