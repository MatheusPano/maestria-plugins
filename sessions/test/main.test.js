'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');
const { spawn } = require('child_process');

const root = path.join(__dirname, '..');
process.env.WIBOOR_CONFIG = path.join(os.tmpdir(), 'sessions-test-no-wiboor.json');
process.env.CLAUDE_CONFIG_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'sessions-claude-'));
const settingsFile = path.join(process.env.CLAUDE_CONFIG_DIR, 'settings.json');
fs.writeFileSync(
  settingsFile,
  JSON.stringify({ hooks: { UserPromptSubmit: [{ hooks: [{ type: 'command', command: "echo '[pedidos] x' # maestria.sessions:pedidos" }] }] } }),
);

/** A fake gh first in PATH: `gh pr view <url> --json ...` prints the state written for that url in GH_FAKE, else fails. */
const fakeBin = fs.mkdtempSync(path.join(os.tmpdir(), 'sessions-gh-'));
const ghStates = path.join(fakeBin, 'states.json');
fs.writeFileSync(ghStates, '{}');
fs.writeFileSync(
  path.join(fakeBin, 'gh'),
  `#!${process.execPath}\nconst s = JSON.parse(require('fs').readFileSync(process.env.GH_FAKE, 'utf8'))[process.argv[4]];\nif (!s) process.exit(1);\nprocess.stdout.write(JSON.stringify({ state: s, mergedAt: s === 'MERGED' ? new Date().toISOString() : null, statusCheckRollup: [] }));\n`,
  { mode: 0o755 },
);
process.env.GH_FAKE = ghStates;
process.env.PATH = `${fakeBin}${path.delimiter}${process.env.PATH}`;

const handlers = { req: {}, note: {} };
const calls = [];
let sessions = [];
const fake = {
  request: async (m, p) => {
    calls.push([m, p]);
    if (m === 'sessions.list') return sessions;
    if (m === 'view.update') return { open: false };
    if (m === 'view.open') return { tabId: 'view' };
    return null;
  },
  onRequest: (m, fn) => (handlers.req[m] = fn),
  onNotification: (m, fn) => (handlers.note[m] = fn),
  start() {},
  log() {},
};
const load = Module._load;
Module._load = function (r, parent, ...rest) {
  if (r === './maestria' && parent && parent.filename === path.join(root, 'main.js')) return fake;
  return load.call(this, r, parent, ...rest);
};
require(path.join(root, 'main.js'));
Module._load = load;
Object.assign(require('../lib/model').limits, { ready: 300, gone: 1000 });

const wait = (ms = 650) => new Promise((r) => setTimeout(r, ms));
const since = (mark, method) => calls.slice(mark).filter(([m]) => m === method);
const act = (a, values = {}) => handlers.note['view.action']({ viewId: 'painel', action: 'act', values: { a, ...values } });
const hook = (tabId, name, payload) => handlers.note.event({ type: 'hook', tabId, name, payload });
const tab = (id, over = {}) => ({ id, kind: 'claude', title: id, sessionId: `s-${id}`, cwd: '/r', status: 'idle', startedAt: '2026-01-01T00:00:00', ...over });

function fresh() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sessions-main-'));
  handlers.req.initialize({ dataDir });
  return { dataDir, records: () => JSON.parse(fs.readFileSync(path.join(dataDir, 'sessions.json'), 'utf8')).records };
}

test('the start takes the 3.x pedidos reminder out, puts the guide hook in and closes the old Pedidos screen', () => {
  const mark = calls.length;
  fresh();
  const s = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
  assert.equal(s.hooks.UserPromptSubmit, undefined);
  assert.ok(s.hooks.SessionStart[0].hooks[0].command.includes('maestria.sessions:guide'));
  assert.deepEqual(
    since(mark, 'view.close').map(([, p]) => p.viewId),
    ['pedidos'],
  );
});

test('the board opens with its library once; then every repaint sends only the data', async () => {
  fresh();
  sessions = [tab('a')];
  const mark = calls.length;
  handlers.note['view.action']({ viewId: 'sidebar', action: 'panel:' });
  await wait();
  fake.request = ((orig) => async (m, p) => (m === 'view.update' ? (calls.push([m, p]), { open: true }) : orig(m, p)))(fake.request);
  handlers.note.event({ type: 'session.status' });
  await wait();
  const views = calls.slice(mark).filter(([m, p]) => (m === 'view.open' || m === 'view.update') && p.viewId === 'painel');
  assert.equal(views[0][0], 'view.open');
  assert.ok(views[0][1].rfw && views[0][1].data.cols.length === 3);
  assert.ok(views.length > 1);
  for (const [, p] of views.slice(1)) assert.equal(p.rfw, undefined);
  assert.ok(since(mark, 'sidebar.update').length > 0);
});

test('a PR the session created, merged after it began, makes it done; its tab closes by itself only after he saw it', async () => {
  const { records } = fresh();
  sessions = [tab('w', { onScreen: false })];
  const url = 'https://github.com/o/r/pull/77';
  hook('w', 'UserPromptSubmit', { session_id: 's-w', prompt: 'abre o PR e faz o merge' });
  hook('w', 'PostToolUse', { session_id: 's-w', tool_name: 'Bash', tool_input: { command: 'gh pr create -t x' }, tool_response: `${url}\n` });
  hook('w', 'Stop', { session_id: 's-w', last_assistant_message: `Mergeado: ${url}` });
  fs.writeFileSync(ghStates, JSON.stringify({ [url]: 'MERGED' }));
  await wait();
  await wait();
  const mark = calls.length;
  handlers.note.event({ type: 'session.status' });
  await wait();
  const r = records()['s-w'];
  assert.deepEqual(
    [r.asked, r.prs[0].own, r.prs[0].state, r.done && r.done.by, r.done && r.done.text],
    ['abre o PR e faz o merge', true, 'MERGED', 'fact', 'PR #77 mergeado'],
  );
  assert.equal(since(mark, 'session.close').length, 0, 'he has not seen it yet');
  act(`reply:s-w:${r.done.at}`);
  await wait();
  await wait();
  const shown = calls.slice(mark).find(([m, p]) => m.startsWith('view.') && p.viewId === 'resposta');
  assert.deepEqual([shown[1].data.text, shown[1].data.go], [`Mergeado: ${url}`, 'resume:s-w']);
  assert.ok(records()['s-w'].done.seen);
  assert.deepEqual(
    since(mark, 'session.close').map(([, p]) => p.tabId),
    ['w'],
  );
});

test('focus: coming to the tab of a done, or leaving it, is seeing it; the tab a restart restores in focus is not', async () => {
  const { dataDir } = fresh();
  const seen = () => JSON.parse(fs.readFileSync(path.join(dataDir, 'sessions.json'), 'utf8')).records;
  const focus = async (id) => {
    sessions = ['x', 'y', 'z'].map((t) => tab(t, { focused: t === id, onScreen: true }));
    handlers.note.event({ type: 'session.status' });
    await wait(1000);
  };
  const file = path.join(dataDir, 'sessions.json');
  const rec = (id) => ({
    sessionId: `s-${id}`,
    start: 1,
    prs: [],
    images: [],
    ignore: [],
    past: [],
    seenAt: Date.now(),
    reply: 'ok',
    done: { at: Date.now(), by: 'fact', text: 'x' },
  });
  fs.writeFileSync(file, JSON.stringify({ v: 2, records: { 's-x': rec('x'), 's-y': rec('y'), 's-z': rec('z') } }));
  handlers.req.initialize({ dataDir });
  await focus('x');
  assert.equal(seen()['s-x'].done.seen, undefined, 'restored in focus');
  await focus('y');
  assert.ok(seen()['s-x'].done.seen && seen()['s-y'].done.seen);
  assert.equal(seen()['s-z'].done.seen, undefined);
  sessions = [tab('z', { focused: true, onScreen: true })];
  handlers.note.event({ type: 'session.closed' });
  await wait(1000);
  assert.equal(seen()['s-z'].done.seen, undefined, 'the focused tab closed and the focus fell on it');
});

test('a reply that asks William something is not done, even with the PR merged', async () => {
  const { records } = fresh();
  sessions = [tab('q')];
  const url = 'https://github.com/o/r/pull/78';
  fs.writeFileSync(ghStates, JSON.stringify({ [url]: 'MERGED' }));
  hook('q', 'PostToolUse', { session_id: 's-q', tool_name: 'Bash', tool_input: { command: 'gh pr create' }, tool_response: url });
  hook('q', 'Stop', { session_id: 's-q', last_assistant_message: 'Mergeado. Posso reiniciar o plugin?' });
  await wait();
  await wait();
  handlers.note.event({ type: 'session.status' });
  await wait();
  assert.equal(records()['s-q'].done, null);
});

test('the card writes to its tab, marks done by a click, and reopens', async () => {
  const { records } = fresh();
  sessions = [tab('c')];
  await wait();
  let mark = calls.length;
  act('send:s-c', { text: '  roda de novo  ' });
  await wait(50);
  assert.deepEqual(
    since(mark, 'terminal.sendText').map(([, p]) => [p.tabId, p.text, p.submit]),
    [['c', 'roda de novo', true]],
  );
  hook('c', 'UserPromptSubmit', { session_id: 's-c', prompt: 'roda de novo' });
  act('done:s-c');
  await wait();
  assert.deepEqual(
    [records()['s-c'].asked, records()['s-c'].brief, records()['s-c'].done.by],
    ['', 'roda de novo', 'you'],
    'what the panel typed is not "asked"',
  );
  act('reopen:s-c');
  await wait();
  assert.deepEqual([records()['s-c'].done, records()['s-c'].past.length], [null, 1]);
  sessions = [tab('c', { status: 'waitingPermission', needsYou: true })];
  mark = calls.length;
  act('send:s-c', { text: 'x' });
  await wait(50);
  assert.equal(since(mark, 'terminal.sendText').length, 0, 'a prompt in the tab is answered there');
  assert.ok(since(mark, 'window.showBanner').some(([, p]) => /responda lá/.test(p.text)));
});

test('sessions_list answers with the 4.0 states through the tool call', async () => {
  fresh();
  sessions = [tab('boss'), tab('kid', { status: 'tool' })];
  await wait();
  const list = JSON.parse((await handlers.req['tool.call']({ tool: 'sessions_list', args: { all: true }, tabId: 'boss', cwd: '/' })).content[0].text);
  assert.deepEqual(
    list.sessions.map((s) => [s.tabId, s.state]),
    [
      ['boss', 'ended'],
      ['kid', 'running'],
    ],
  );
});

/** Runs [body] with a fake app where session.openClaude opens the tab "new", stopped at a startup question. */
async function withAsking(body) {
  const base = fake.request;
  const texts = [];
  fake.request = async (m, p) => {
    if (m === 'session.openClaude') {
      sessions = [...sessions, tab('new', { sessionId: null, status: 'starting' })];
      return { tabId: 'new' };
    }
    if (m === 'terminal.sendText') texts.push([p.tabId, p.text]);
    return base(m, p);
  };
  try {
    await body(texts);
  } finally {
    fake.request = base;
  }
}
const call = async (tool, args) => JSON.parse((await handlers.req['tool.call']({ tool, args, tabId: 'boss', cwd: os.tmpdir() })).content[0].text);
const openHeld = () => call('sessions_open', { cwd: os.tmpdir(), name: 'x', prompt: 'faz X', model: 'opus' });
const set = (id, over) => (sessions = sessions.map((s) => (s.id === id ? { ...s, ...over } : s)));
const rowOf = async (id) => (await call('sessions_list', { tabIds: [id] })).sessions[0];

test('a session at the folder trust question is in the tree and waits for you, also after a plugin restart; its prompt goes once accepted', async () => {
  const { dataDir } = fresh();
  sessions = [tab('boss')];
  await withAsking(async (texts) => {
    assert.equal((await openHeld()).prompted, false);
    const row = await rowOf('new');
    assert.deepEqual([row.parentTabId, row.state], ['boss', 'needs_you']);
    const kept = JSON.parse(fs.readFileSync(path.join(dataDir, 'links.json'), 'utf8'));
    assert.deepEqual(Object.values(kept.nodes).find((n) => n.tabId === 'new').first, { model: 'opus', prompt: 'faz X' });
    set('new', { sessionId: 's-new', status: 'ready' });
    await wait(3000);
    assert.deepEqual(texts, [
      ['new', '/model opus'],
      ['new', 'faz X'],
    ]);
    assert.equal(fs.readFileSync(path.join(dataDir, 'links.json'), 'utf8').includes('faz X'), false);

    sessions = [tab('boss'), tab('old', { sessionId: null, status: 'starting' })];
    texts.length = 0;
    const node = Object.values(kept.nodes).find((n) => n.tabId === 'new');
    Object.assign(node, { tabId: 'old' });
    fs.writeFileSync(path.join(dataDir, 'links.json'), JSON.stringify(kept));
    handlers.req.initialize({ dataDir });
    assert.equal((await rowOf('old')).state, 'needs_you');
    set('old', { sessionId: 's-old', status: 'ready' });
    await wait(3000);
    assert.deepEqual(texts.at(-1), ['old', 'faz X']);
  });
});

/** What Claude Code leaves once it is past its startup questions: its registry file, and a process with the tab id in its command line. */
function registerClaude(tabId, cwd) {
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)', `{"url":"http://127.0.0.1:1/mcp/${tabId}"}`], { stdio: 'ignore' });
  const dir = path.join(process.env.CLAUDE_CONFIG_DIR, 'sessions');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${child.pid}.json`);
  fs.writeFileSync(file, JSON.stringify({ pid: child.pid, cwd, status: 'idle' }));
  return () => {
    child.kill();
    fs.rmSync(file);
  };
}

test('a new tab whose id the app does not know yet gets its prompt once Claude registers itself; another tab of the folder does not count', async () => {
  fresh();
  sessions = [tab('boss')];
  await withAsking(async (texts) => {
    const undo = [registerClaude('new2', '/r')];
    try {
      await openHeld();
      set('new', { status: 'ready' });
      await wait(1200);
      assert.deepEqual(texts, [], 'a question is still on the screen');
      assert.equal((await rowOf('new')).state, 'needs_you');
      undo.push(registerClaude('new', '/r'));
      await wait(3000);
      assert.deepEqual(texts, [
        ['new', '/model opus'],
        ['new', 'faz X'],
      ]);
      assert.notEqual((await rowOf('new')).state, 'needs_you');
    } finally {
      undo.forEach((f) => f());
    }
  });
});

test('when a waiting tab closes, its manager is told the prompt did not go', async () => {
  fresh();
  sessions = [tab('boss')];
  await withAsking(async (texts) => {
    await openHeld();
    sessions = [tab('boss')];
    await wait(1200);
    assert.equal(texts.length, 1);
    assert.equal(texts[0][0], 'boss');
    assert.match(texts[0][1], /did NOT get its first prompt/);
  });
});

test('the notice of a lost prompt waits for a manager that is at a question', async () => {
  fresh();
  sessions = [tab('boss')];
  await withAsking(async (texts) => {
    await openHeld();
    sessions = [tab('boss', { status: 'waitingPermission' })];
    await wait(2500);
    assert.deepEqual(texts, []);
    set('boss', { status: 'idle' });
    await wait(5500);
    assert.match(texts[0][1], /did NOT get its first prompt/);
  });
});

test('a kept prompt that waits for you to leave the tab says so', async () => {
  fresh();
  sessions = [tab('boss')];
  await withAsking(async (texts) => {
    await openHeld();
    set('new', { sessionId: 's-new', status: 'working', focused: true });
    await wait(1200);
    set('new', { status: 'idle' });
    const row = await rowOf('new');
    assert.equal(row.state, 'needs_you');
    assert.match(row.now, /saia desta aba/);
    set('new', { focused: false });
    await wait(3000);
    assert.deepEqual(texts.at(-1), ['new', 'faz X']);
  });
});

test('an invalid manager model is said, not ignored', async () => {
  fresh();
  handlers.note['settings.changed']({ settings: { managerModel: 'claude opus' } });
  const base = fake.request;
  fake.request = async (m, p) => {
    if (m === 'window.pick') return os.tmpdir();
    if (m === 'window.input') return 'g';
    if (m === 'session.openClaude') return { tabId: 'g1' };
    return base(m, p);
  };
  const mark = calls.length;
  try {
    handlers.req['command.invoke']({ command: 'gerente', context: {} });
    await wait(100);
  } finally {
    fake.request = base;
    handlers.note['settings.changed']({ settings: {} });
  }
  assert.ok(since(mark, 'window.showBanner').some(([, p]) => /modelo inválido/.test(p.text)));
});
