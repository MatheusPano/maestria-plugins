'use strict';
// The reminder to register pedidos (ADR-0010): a command hook on UserPromptSubmit in the user's Claude Code settings,
// since the hooks Maestria injects are http hooks whose answer the plugins never write. It prints only in an interactive
// claude inside Maestria: a `claude -p` a plugin runs inherits MAESTRIA_APP_ID too, but not the cli entrypoint.

const fs = require('fs');
const os = require('os');
const path = require('path');

const MARK = 'maestria.sessions:pedidos';
const TEXT = '[pedidos] If William wrote this message (not your manager), register it first with sessions_pedidos_register; a correction passes updates: <id>.';
const COMMAND = `[ -n "$MAESTRIA_APP_ID" ] && [ "$CLAUDE_CODE_ENTRYPOINT" = cli ] && echo '${TEXT}' || true # ${MARK}`;

/** The user's Claude Code settings, under CLAUDE_CONFIG_DIR when Claude Code is told to use another folder. */
const settingsPath = (env = process.env, home = os.homedir()) => path.join(env.CLAUDE_CONFIG_DIR || path.join(home, '.claude'), 'settings.json');

/** The file a symlinked settings.json points to: the link (a dotfiles repo) stays a link. */
const realOf = (file) => {
  try {
    return fs.realpathSync(file);
  } catch {
    return file;
  }
};

const modeOf = (file) => {
  try {
    return fs.statSync(file).mode & 0o777;
  } catch {
    return 0o644;
  }
};

const ours = (h) => h && typeof h.command === 'string' && h.command.includes(MARK);

/**
 * Puts the reminder hook in [file] once, or rewrites an older version of it, keeping every other setting.
 * Resolves 'installed', 'updated', 'present' or 'unreadable' (a settings file that is not JSON is never touched).
 */
function install(file = settingsPath()) {
  let settings = {};
  try {
    settings = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    if (e.code !== 'ENOENT') return 'unreadable';
  }
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return 'unreadable';
  const hooks = settings.hooks && typeof settings.hooks === 'object' ? settings.hooks : (settings.hooks = {});
  const groups = Array.isArray(hooks.UserPromptSubmit) ? hooks.UserPromptSubmit : (hooks.UserPromptSubmit = []);
  const hook = groups.flatMap((g) => (g && Array.isArray(g.hooks) ? g.hooks : [])).find(ours);
  if (hook && hook.command === COMMAND) return 'present';
  if (hook) hook.command = COMMAND;
  else groups.push({ hooks: [{ type: 'command', command: COMMAND, timeout: 5 }] });
  const real = realOf(file);
  fs.mkdirSync(path.dirname(real), { recursive: true });
  const tmp = `${real}.maestria-tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(settings, null, 2)}\n`, { mode: modeOf(real) });
  fs.chmodSync(tmp, modeOf(real));
  fs.renameSync(tmp, real);
  return hook ? 'updated' : 'installed';
}

module.exports = { install, settingsPath, COMMAND, TEXT, MARK };
