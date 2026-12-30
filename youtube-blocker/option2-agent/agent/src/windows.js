'use strict';

// Desktop actions from the service (session 0): pop-up messages, lock, shutdown,
// and detecting whether someone is using the computer right now.

const { run } = require('./exec');

// Shows a message box on every logged-on desktop.
function popup(text, seconds = 60) {
  return run('msg', ['*', `/time:${seconds}`, text]);
}

async function querySessions() {
  // "query session" exits with 1 on some builds even on success - read stdout either way.
  const out = await run('query', ['session']).catch((err) => err.stdout || '');
  return String(out).split(/\r?\n/);
}

async function consoleSessionId() {
  const line = (await querySessions()).find((l) => /console/i.test(l));
  const m = line && /\s(\d+)\s/.exec(line);
  return m ? m[1] : null;
}

// A user session that was disconnected (by lock() below). Session 0 is the services session.
function disconnectedSessionId(lines) {
  for (const line of lines) {
    const m = /(\S+)\s+(\d+)\s+Disc\b/i.exec(line);
    if (m && m[2] !== '0' && !/^services$/i.test(m[1])) return m[2];
  }
  return null;
}

// After lock() the console shows the lock screen of a new session, without a user name.
function consoleHasUser(lines) {
  return lines.some((l) => /\bconsole\s+\S.*?\s+\d+\s+Active\b/i.test(l));
}

// Disconnecting the console session drops it to the lock screen (apps keep running).
async function lock() {
  const id = await consoleSessionId();
  if (!id) throw new Error('no console session');
  await run('tsdiscon', [id]);
}

// Reattaches a session disconnected by lock() to the screen. LocalSystem may do this without the
// user's password. A screen locked by the user (Win+L) still needs the password.
// Returns 'unlocked' | 'not-locked' | 'password'.
async function unlock() {
  const lines = await querySessions();
  // Never switch users: another account may be disconnected in the background.
  const id = consoleHasUser(lines) ? null : disconnectedSessionId(lines);
  if (id) {
    await run('tscon', [id, '/dest:console']);
    return 'unlocked';
  }
  return (await isRunning('LogonUI.exe')) ? 'password' : 'not-locked';
}

function shutdown(seconds, comment) {
  return run('shutdown', ['/s', '/t', String(seconds), '/c', comment]);
}

function cancelShutdown() {
  return run('shutdown', ['/a']);
}

async function isRunning(image) {
  const out = await run('tasklist', ['/FI', `IMAGENAME eq ${image}`, '/NH', '/FO', 'CSV']).catch(() => '');
  return String(out).toLowerCase().includes(`"${image.toLowerCase()}"`);
}

// Someone is logged on and the screen is not locked.
async function isUnlocked() {
  if (!(await isRunning('explorer.exe'))) return false;
  return !(await isRunning('LogonUI.exe'));
}

// "powercfg /requests" lists who keeps the display on; a browser does so while a video is playing.
function videoInRequests(output, browsers) {
  const display = /^DISPLAY:([\s\S]*?)^SYSTEM:/m.exec(String(output).replace(/\r/g, ''));
  if (!display) return false;
  const text = display[1].toLowerCase();
  return browsers.some((exe) => text.includes(`\\${exe.toLowerCase()}`));
}

async function isVideoPlaying(browsers) {
  return videoInRequests(await run('powercfg', ['/requests']).catch(() => ''), browsers);
}

module.exports = { popup, lock, unlock, shutdown, cancelShutdown, isUnlocked, isVideoPlaying, videoInRequests, disconnectedSessionId, consoleHasUser };
