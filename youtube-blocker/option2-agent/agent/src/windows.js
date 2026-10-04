'use strict';

// Desktop actions from the service (session 0): pop-up messages, lock, shutdown,
// and detecting whether someone is using the computer right now.

const { run } = require('./exec');

// Shows a message box on every logged-on desktop.
function popup(text, seconds = 60) {
  return run('msg', ['*', `/time:${seconds}`, text]);
}

async function consoleSessionId() {
  // "query session" exits with 1 on some builds even on success - read stdout either way.
  const out = await run('query', ['session']).catch((err) => err.stdout || '');
  const line = String(out).split(/\r?\n/).find((l) => /console/i.test(l));
  const m = line && /\s(\d+)\s/.exec(line);
  return m ? m[1] : null;
}

// Disconnecting the console session drops it to the lock screen (apps keep running).
async function lock() {
  const id = await consoleSessionId();
  if (!id) throw new Error('no console session');
  await run('tsdiscon', [id]);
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
async function isActive() {
  if (!(await isRunning('explorer.exe'))) return false;
  return !(await isRunning('LogonUI.exe'));
}

module.exports = { popup, lock, shutdown, cancelShutdown, isActive };
