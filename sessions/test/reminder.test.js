'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const reminder = require('../lib/reminder');

const tmpFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sessions-reminder-')), '.claude', 'settings.json');
const read = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const ours = (s) => s.hooks.UserPromptSubmit.flatMap((g) => g.hooks).filter((h) => h.command.includes(reminder.MARK));

test('installs once next to the hooks already there, keeping every other setting', () => {
  const file = tmpFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const before = { model: 'opus', hooks: { UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'bash nudge.sh' }] }], Stop: [] } };
  fs.writeFileSync(file, JSON.stringify(before));
  assert.equal(reminder.install(file), 'installed');
  assert.equal(reminder.install(file), 'present');
  const after = read(file);
  assert.equal(after.model, 'opus');
  assert.deepEqual(after.hooks.Stop, []);
  assert.equal(after.hooks.UserPromptSubmit[0].hooks[0].command, 'bash nudge.sh');
  assert.equal(ours(after).length, 1);
});

test('creates the file when there is none, rewrites an older reminder in place, never touches a file that is not JSON', () => {
  const file = tmpFile();
  assert.equal(reminder.install(file), 'installed');
  const s = read(file);
  ours(s)[0].command = `echo old # ${reminder.MARK}`;
  fs.writeFileSync(file, JSON.stringify(s));
  assert.equal(reminder.install(file), 'updated');
  assert.deepEqual(
    ours(read(file)).map((h) => h.command),
    [reminder.COMMAND],
  );
  fs.writeFileSync(file, '{ "hooks": ');
  assert.equal(reminder.install(file), 'unreadable');
  assert.equal(fs.readFileSync(file, 'utf8'), '{ "hooks": ');
});

test('a symlinked settings file stays a link, and its mode is kept', () => {
  const file = tmpFile();
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const target = path.join(dir, 'dotfiles-settings.json');
  fs.writeFileSync(target, '{}', { mode: 0o600 });
  fs.chmodSync(target, 0o600);
  fs.symlinkSync(target, file);
  assert.equal(reminder.install(file), 'installed');
  assert.ok(fs.lstatSync(file).isSymbolicLink());
  assert.equal(ours(read(target)).length, 1);
  assert.equal(fs.statSync(target).mode & 0o777, 0o600);
});

test('the settings file follows CLAUDE_CONFIG_DIR', () => {
  assert.equal(reminder.settingsPath({ CLAUDE_CONFIG_DIR: '/c' }, '/h'), '/c/settings.json');
  assert.equal(reminder.settingsPath({}, '/h'), '/h/.claude/settings.json');
});

test('the hook speaks only inside Maestria, in about 30 tokens', () => {
  const run = (env) => execFileSync('/bin/sh', ['-c', reminder.COMMAND], { env: { PATH: process.env.PATH, ...env } }).toString();
  assert.equal(run({ CLAUDE_CODE_ENTRYPOINT: 'cli' }), '');
  assert.equal(run({ MAESTRIA_APP_ID: 'x', CLAUDE_CODE_ENTRYPOINT: 'sdk-cli' }), '', 'a claude -p run by a plugin');
  assert.equal(run({ MAESTRIA_APP_ID: 'x', CLAUDE_CODE_ENTRYPOINT: 'cli' }).trim(), reminder.TEXT);
  assert.ok(reminder.TEXT.length < 160);
});
