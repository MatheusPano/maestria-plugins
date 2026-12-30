'use strict';
// Whether Claude is past its startup questions in a tab that has no sessionId yet: the app learns the id only with the first prompt.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const folder = () => path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'sessions');
const known = new Set();

const real = (p) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return p;
  }
};

/** The pids Claude Code registered in [cwd]; it writes `sessions/<pid>.json` only once no startup question is left. */
function registered(cwd) {
  let files;
  try {
    files = fs.readdirSync(folder());
  } catch {
    return [];
  }
  const dir = real(cwd);
  return files
    .filter((f) => /^\d+\.json$/.test(f))
    .filter((f) => {
      try {
        const { cwd: at } = JSON.parse(fs.readFileSync(path.join(folder(), f), 'utf8'));
        return Boolean(at) && real(at) === dir;
      } catch {
        return false;
      }
    })
    .map((f) => f.slice(0, -'.json'.length));
}

const commandsOf = (pids) =>
  new Promise((resolve) =>
    execFile('ps', ['-ww', '-o', 'args=', '-p', pids.join(',')], { timeout: 5000, maxBuffer: 1 << 24 }, (_, out) => resolve(String(out || ''))),
  );

/** True once the Claude of the tab [s] takes text. The app puts the tab id in the urls of the command line. */
async function isStarted(s) {
  if (known.has(s.id)) return true;
  const pids = s.cwd ? registered(s.cwd) : [];
  if (!pids.length) return false;
  const found = (await commandsOf(pids)).split(/[^\w/-]+/).some((word) => word.endsWith(`/mcp/${s.id}`));
  if (found) known.add(s.id);
  return found;
}

module.exports = { isStarted, wasStarted: (tabId) => known.has(tabId) };
