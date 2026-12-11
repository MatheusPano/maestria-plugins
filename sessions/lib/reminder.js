'use strict';
// The command hooks the plugin keeps in the user's Claude Code settings (ADR-0010), such as the reminder to register
// pedidos on UserPromptSubmit, since the hooks Maestria injects are http hooks whose answer the plugins never write. It prints only in an interactive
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

const marked = (mark) => (h) => h && typeof h.command === 'string' && h.command.includes(mark);

/**
 * Puts the command hook marked [mark] on [event] (with [matcher], if any) in [file] once, or rewrites an older version
 * of it, keeping every other setting. Resolves 'installed', 'updated', 'present' or 'unreadable' (a settings file that
 * is not JSON is never touched).
 */
function installHook(file, { event, command, mark, matcher }) {
  let settings = {};
  try {
    settings = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    if (e.code !== 'ENOENT') return 'unreadable';
  }
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return 'unreadable';
  const hooks = settings.hooks && typeof settings.hooks === 'object' ? settings.hooks : (settings.hooks = {});
  const groups = Array.isArray(hooks[event]) ? hooks[event] : (hooks[event] = []);
  const ours = marked(mark);
  const group = groups.find((g) => g && Array.isArray(g.hooks) && g.hooks.some(ours));
  const hook = group && group.hooks.find(ours);
  if (hook && hook.command === command && group.matcher === matcher) return 'present';
  if (hook) {
    hook.command = command;
    if (matcher) group.matcher = matcher;
    else delete group.matcher;
  } else groups.push({ ...(matcher ? { matcher } : {}), hooks: [{ type: 'command', command, timeout: 5 }] });
  const real = realOf(file);
  fs.mkdirSync(path.dirname(real), { recursive: true });
  const tmp = `${real}.maestria-tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(settings, null, 2)}\n`, { mode: modeOf(real) });
  fs.chmodSync(tmp, modeOf(real));
  fs.renameSync(tmp, real);
  return hook ? 'updated' : 'installed';
}

/** The pedidos reminder on UserPromptSubmit. */
const install = (file = settingsPath()) => installHook(file, { event: 'UserPromptSubmit', command: COMMAND, mark: MARK });

module.exports = { install, installHook, settingsPath, COMMAND, TEXT, MARK };
