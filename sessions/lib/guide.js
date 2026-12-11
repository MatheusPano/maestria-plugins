'use strict';
// The manager's guide (ADR-0007): guide/INDEX.md with the absolute path of each file it points to, handed to every
// manager when it opens, when it first opens a session and, through a SessionStart command hook, when it is resumed or
// compacted. Run as a script, it is that hook: it prints the index when the session on stdin is a manager in links.json.

const fs = require('fs');
const path = require('path');

const DIR = path.join(__dirname, '..', 'guide');
const MARK = 'maestria.sessions:guide';
const MATCHER = 'resume|compact';

/** The index, its `file.md` references made absolute; null when it cannot be read. */
function text(dir = DIR) {
  let index;
  try {
    index = fs.readFileSync(path.join(dir, 'INDEX.md'), 'utf8');
  } catch {
    return null;
  }
  const body = index.replace(/`([\w.-]+\.md)`/g, (_, f) => `\`${path.join(dir, f)}\``).trim();
  return `[guia do gerente: ${path.join(dir, 'INDEX.md')}]\n${body}`;
}

/** Whether [sessionId] is a manager's conversation in the links file [file]. */
function isManager(file, sessionId) {
  if (!sessionId) return false;
  try {
    const { nodes } = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Object.values(nodes || {}).some((n) => n && n.manager && n.sessionId === sessionId);
  } catch {
    return false;
  }
}

const quote = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

/** The hook command: only in an interactive claude inside Maestria, as the pedidos reminder (ADR-0010). */
const command = (linksFile, node = process.execPath) =>
  `[ -n "$MAESTRIA_APP_ID" ] && [ "$CLAUDE_CODE_ENTRYPOINT" = cli ] && ${quote(node)} ${quote(__filename)} ${quote(linksFile)} || true # ${MARK}`;

/** The hook's work: [input] is the hook payload on stdin; returns what to print. */
function hookOutput(linksFile, input, dir = DIR) {
  let payload;
  try {
    payload = JSON.parse(input);
  } catch {
    return '';
  }
  return isManager(linksFile, payload && payload.session_id) ? text(dir) || '' : '';
}

if (require.main === module) {
  let input = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (c) => (input += c));
  process.stdin.on('end', () => {
    const out = hookOutput(process.argv[2], input);
    if (out) process.stdout.write(`${out}\n`);
  });
}

module.exports = { text, isManager, command, hookOutput, MARK, MATCHER, DIR };
