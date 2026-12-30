'use strict';

// Decides whether someone is really using the computer. An unlocked screen is not enough: a PC that
// stays on all day would count 24 hours. The watcher in the user's session reports how long ago the
// mouse or keyboard was used; a video playing in a browser counts too (children watch without input).

const IDLE_LIMIT = 3 * 60_000;
const WATCHER_SILENT = 5 * 60_000;

class Activity {
  // isUnlocked(), isVideoPlaying(), restartWatcher() - may be async
  constructor({ isUnlocked, isVideoPlaying, restartWatcher, log }) {
    Object.assign(this, { isUnlocked, isVideoPlaying, restartWatcher, log });
    this.lastInputAt = 0;
    this.lastReportAt = Date.now();
  }

  report(idleSeconds, now = Date.now()) {
    const idle = Number(idleSeconds);
    if (!Number.isFinite(idle) || idle < 0) return false;
    this.lastReportAt = now;
    this.lastInputAt = Math.max(this.lastInputAt, now - idle * 1000);
    return true;
  }

  async isActive(now = Date.now()) {
    if (!(await this.isUnlocked())) {
      this.lastReportAt = now; // nobody is logged on or the screen is locked: silence is expected
      return false;
    }
    if (now - this.lastReportAt > WATCHER_SILENT) {
      this.log.warn('watcher is silent - starting it again');
      this.lastReportAt = now; // next attempt in 5 minutes
      this.restartWatcher(); // not awaited: it may retry for a few minutes
    }
    if (now - this.lastInputAt < IDLE_LIMIT) return true;
    return this.isVideoPlaying();
  }
}

module.exports = { Activity };
