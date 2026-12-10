'use strict';
// Facts a report line cites: commits from git, PR state from gh, task state from Wiboor. All async and cached; a failure is no fact.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { ciOf } = require('./ci');

const PR_TTL = 3 * 60 * 1000;
const TASK_TTL = 3 * 60 * 1000;
const FETCH_TIMEOUT = 8000;

/** The Wiboor key file, the same one the wiboor skills use (WIBOOR_CONFIG overrides it). */
const wiboorConfigPath = () => process.env.WIBOOR_CONFIG || path.join(os.homedir(), '.config', 'wiboor', 'config.json');

function readWiboor(file) {
  try {
    const c = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!c.apiKey) return null;
    return {
      base: String(c.baseUrl || 'https://api.azzimuti.com.br/v1').replace(/\/$/, ''),
      header: c.authHeader || 'Authorization',
      value: `${c.authScheme === undefined ? 'Bearer ' : c.authScheme}${c.apiKey}`,
    };
  } catch {
    return null;
  }
}

async function fetchJson(url, headers) {
  const r = await fetch(url, { headers, signal: AbortSignal.timeout(FETCH_TIMEOUT) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

/** A value per key, fetched at most once per [ttl]; concurrent asks share the same promise. */
function cached(ttl, load, now) {
  const memo = new Map();
  return (key) => {
    const was = memo.get(key);
    if (was && now() - was.at < ttl) return was.value;
    const value = load(key).catch(() => null);
    memo.set(key, { at: now(), value });
    return value;
  };
}

/** [exec](cmd, args) resolves { code, stdout }; [fetcher](url, headers) resolves JSON. */
function facts({ exec, fetcher = fetchJson, wiboor = () => readWiboor(wiboorConfigPath()), now = Date.now } = {}) {
  const lines = (r) =>
    r.code === 0
      ? r.stdout
          .split('\n')
          .map((l) => l.trim())
          .filter(Boolean)
      : [];

  const emailOf = cached(10 * 60 * 1000, async (cwd) => lines(await exec('git', ['-C', cwd, 'config', 'user.email']))[0] || '', now);

  /** The commits of [branch] in [cwd] since [since] by the local author, and which of them no remote has. */
  async function commits(cwd, branch, since) {
    if (!cwd || !since) return null;
    const ref = branch || 'HEAD';
    const email = await emailOf(cwd);
    const range = [`--since=@${Math.floor(since / 1000)}`, ...(email ? [`--author=${email}`] : []), '--format=%h'];
    const all = await exec('git', ['-C', cwd, 'log', ref, ...range]);
    if (all.code !== 0) return null;
    const hashes = lines(all);
    if (!hashes.length) return { hashes, unpushed: [] };
    const local = new Set(lines(await exec('git', ['-C', cwd, 'log', ref, '--not', '--remotes', ...range])));
    return { hashes, unpushed: hashes.filter((h) => local.has(h)) };
  }

  /** { state: OPEN | MERGED | CLOSED, ci: ok | running | failed | none, head: its branch } of the PR [url]. */
  const pr = cached(
    PR_TTL,
    async (url) => {
      const r = await exec('gh', ['pr', 'view', url, '--json', 'state,mergedAt,statusCheckRollup,headRefName']);
      if (r.code !== 0) return null;
      const j = JSON.parse(r.stdout);
      return j.state
        ? { state: String(j.state).toUpperCase(), ci: ciOf(j.statusCheckRollup), ...(j.headRefName ? { head: String(j.headRefName) } : {}) }
        : null;
    },
    now,
  );

  const task = cached(
    TASK_TTL,
    async (ref) => {
      const auth = wiboor();
      if (!auth) return null;
      const [type, number] = ref.split('#');
      const j = await fetcher(`${auth.base}/tasks?search=${encodeURIComponent(number)}&count=50`, { [auth.header]: auth.value });
      const list = Array.isArray(j) ? j : (j && j.data) || [];
      const hit = list.find((t) => String(t.taskNumber) === number && (!t.type || String(t.type).toUpperCase() === type));
      return hit ? String(hit.status || '').toUpperCase() || null : null;
    },
    now,
  );

  return { commits, pr, task, hasWiboor: () => Boolean(wiboor()) };
}

module.exports = { facts, readWiboor, wiboorConfigPath };
