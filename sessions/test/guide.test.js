'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const guide = require('../lib/guide');
const reminder = require('../lib/reminder');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'sessions-guide-'));

function linksFile(nodes) {
  const file = path.join(tmp(), 'links.json');
  fs.writeFileSync(file, JSON.stringify({ v: 2, nodes }));
  return file;
}

test('the index points to each guide file by its absolute path, and only the index is handed over', () => {
  const out = guide.text();
  for (const f of fs.readdirSync(guide.DIR).filter((f) => f !== 'INDEX.md')) {
    assert.ok(out.includes(`\`${path.join(guide.DIR, f)}\``), f);
    const first = fs
      .readFileSync(path.join(guide.DIR, f), 'utf8')
      .split('\n')
      .find((l) => l.startsWith('- '));
    assert.ok(!out.includes(first), `${f} is not inlined`);
  }
  assert.ok(out.startsWith(`[guia do gerente: ${path.join(guide.DIR, 'INDEX.md')}]`));
  assert.ok(out.length < 1500);
});

test('the index says the manager updates the guide itself through a PR merged at once', () => {
  const out = guide.text();
  assert.match(out, /gh pr create/);
  assert.match(out, /gh pr merge/);
  assert.match(out, /push direto na main é\s+bloqueado/);
});

test('no index, no text', () => {
  assert.equal(guide.text(tmp()), null);
});

test('the hook prints the index only for a manager conversation', () => {
  const file = linksFile({ n1: { sessionId: 'boss', manager: true }, n2: { sessionId: 'worker', manager: false } });
  assert.equal(guide.hookOutput(file, JSON.stringify({ session_id: 'boss', source: 'resume' })), guide.text());
  assert.equal(guide.hookOutput(file, JSON.stringify({ session_id: 'worker' })), '');
  assert.equal(guide.hookOutput(file, JSON.stringify({ session_id: 'stranger' })), '');
  assert.equal(guide.hookOutput(file, 'not json'), '');
  assert.equal(guide.hookOutput(path.join(tmp(), 'none.json'), JSON.stringify({ session_id: 'boss' })), '');
});

test('the hook command runs inside Maestria only, and never fails the session start', () => {
  const file = linksFile({ n1: { sessionId: 'boss', manager: true } });
  const cmd = guide.command(file);
  const sh = (c, env, input) => {
    const r = spawnSync('/bin/sh', ['-c', c], { input, env });
    assert.equal(r.status, 0);
    return r.stdout.toString();
  };
  const run = (env, input) => sh(cmd, { PATH: process.env.PATH, ...env }, input);
  const inside = { MAESTRIA_APP_ID: 'x', CLAUDE_CODE_ENTRYPOINT: 'cli' };
  assert.equal(run(inside, JSON.stringify({ session_id: 'boss' })).trim(), guide.text());
  assert.equal(run({ CLAUDE_CODE_ENTRYPOINT: 'cli' }, JSON.stringify({ session_id: 'boss' })), '');
  assert.equal(run(inside, JSON.stringify({ session_id: 'other' })), '');
  assert.equal(sh(guide.command(file, '/nonexistent/node'), { ...inside, PATH: '' }, '{}'), '');
});

test('installs on SessionStart with its matcher, next to the reminder, and moves with the links file', () => {
  const file = path.join(tmp(), 'settings.json');
  const put = (links) => reminder.installHook(file, { event: 'SessionStart', matcher: guide.MATCHER, command: guide.command(links), mark: guide.MARK });
  assert.equal(reminder.install(file), 'installed');
  assert.equal(put('/a/links.json'), 'installed');
  assert.equal(put('/a/links.json'), 'present');
  assert.equal(put('/b/links.json'), 'updated');
  const s = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(s.hooks.SessionStart.length, 1);
  assert.equal(s.hooks.SessionStart[0].matcher, 'resume|compact');
  assert.ok(s.hooks.SessionStart[0].hooks[0].command.includes('/b/links.json'));
  assert.equal(s.hooks.UserPromptSubmit[0].hooks[0].command, reminder.COMMAND);
});
