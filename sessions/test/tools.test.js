'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const tools = require('../lib/tools');
const { Links } = require('../lib/links');
const { stateOf } = require('../lib/state');
const { limits } = require('../lib/wake');

/** A store record, as lib/store.js keeps it. */
const record = (sessionId, over = {}) => ({ sessionId, start: 1, prs: [], task: null, images: [], ignore: [], asked: '', brief: '', lastEventAt: 0, ...over });

function makeCtx(over = {}) {
  const calls = [];
  const sessions = over.sessions || [{ id: 'me', kind: 'claude', title: 'coordenador', cwd: '/home/u' }];
  let saved = 0;
  const ctx = {
    calls,
    home: '/home/u',
    tabId: 'me',
    isDir: (p) => ['/home/u', '/home/u/repo', '/srv/app'].includes(p),
    links: new Links({}, () => 1000),
    save: () => saved++,
    saves: () => saved,
    request: async (method, params) => {
      calls.push({ method, params });
      if (method === 'session.openClaude') return { tabId: 'tab9' };
      if (method === 'sessions.list') return sessions;
      if (method === 'session.rename') return { title: params.title };
      return null;
    },
    log: () => {},
    records: {},
    ...over,
  };
  ctx.stateOf = (x) => {
    const r = (x.sessionId && ctx.records[x.sessionId]) || null;
    return { st: stateOf(x, r), r };
  };
  return ctx;
}

const body = (res) => JSON.parse(res.content[0].text);
const opened = (ctx) => ctx.calls.find((c) => c.method === 'session.openClaude');

test('sessions_open abre em segundo plano, com a cor de quem chama no nome e o primeiro pedido', async () => {
  const ctx = makeCtx();
  const res = await tools.handle('sessions_open', { cwd: '~/repo', name: 'TASK#1', prompt: '  faz X  ' }, ctx);
  assert.equal(res.isError, undefined);
  assert.deepEqual(opened(ctx).params, { cwd: '/home/u/repo', label: '● [S] TASK#1', background: true, prompt: 'faz X' });
  assert.deepEqual(body(res), { tabId: 'tab9', name: '● [S] TASK#1', cwd: '/home/u/repo', prompted: true, color: 'red' });
});

test('quem chama vira gerente: a aba dele ganha a cor, e a nova fica ligada a ele', async () => {
  const ctx = makeCtx();
  await tools.handle('sessions_open', { cwd: '/srv/app', name: 'a' }, ctx);
  assert.deepEqual(ctx.calls.find((c) => c.method === 'session.rename').params, { tabId: 'me', title: '● [G] coordenador' });
  const me = ctx.links.byTab('me');
  const child = ctx.links.byTab('tab9');
  assert.equal(ctx.links.nodes[me].manager, true);
  assert.equal(ctx.links.nodes[child].parent, me);
  assert.equal(ctx.links.nodes[child].color, 'red');
  assert.equal(ctx.saves(), 1);
});

test('a session that becomes a manager gets the guide index with its first successful sessions_open, once', async () => {
  const ctx = makeCtx({ guide: () => 'INDEX' });
  assert.equal(body(await tools.handle('sessions_open', { cwd: '/srv/app', name: 'a' }, ctx)).managerGuide, 'INDEX');
  assert.equal(body(await tools.handle('sessions_open', { cwd: '/srv/app', name: 'b' }, ctx)).managerGuide, undefined);
  ctx.tabId = 'tab9';
  assert.equal(body(await tools.handle('sessions_open', { cwd: '/srv/app', name: 'c' }, ctx)).managerGuide, 'INDEX', 'a session that becomes a manager');
  ctx.tabId = 'me';
  ctx.links.nodes[ctx.links.byTab('me')].guided = false;
  const bad = await tools.handle('sessions_open', { cwd: '/srv/app', name: 'd', model: 'bad model!' }, ctx);
  assert.equal(bad.isError, true);
  assert.equal(body(await tools.handle('sessions_open', { cwd: '/srv/app', name: 'e' }, ctx)).managerGuide, 'INDEX', 'a failed open does not use it up');
});

test('um filho que abre outra sessão passa a mesma cor adiante, sem renomear de novo', async () => {
  const ctx = makeCtx();
  await tools.handle('sessions_open', { cwd: '/srv/app', name: 'filho' }, ctx);
  ctx.tabId = 'tab9';
  ctx.calls.length = 0;
  ctx.request = async (method, params) => {
    ctx.calls.push({ method, params });
    return method === 'session.openClaude' ? { tabId: 'tab10' } : [];
  };
  const res = await tools.handle('sessions_open', { cwd: '/srv/app', name: 'neto' }, ctx);
  assert.equal(body(res).color, 'red');
  assert.equal(
    ctx.calls.some((c) => c.method === 'session.rename'),
    false,
  );
  assert.equal(ctx.links.nodes[ctx.links.byTab('tab10')].parent, ctx.links.byTab('tab9'));
});

test('gerentes diferentes ganham cores diferentes', async () => {
  const ctx = makeCtx({
    sessions: [
      { id: 'me', title: 'a' },
      { id: 'other', title: 'b' },
    ],
  });
  await tools.handle('sessions_open', { cwd: '/srv/app', name: 'x' }, ctx);
  ctx.tabId = 'other';
  const res = await tools.handle('sessions_open', { cwd: '/srv/app', name: 'y' }, ctx);
  assert.equal(body(res).color, 'blue');
});

test('a session stopped at the folder trust question is linked to its manager, and the result says its prompt waits', async () => {
  const ctx = makeCtx({ sleep: () => new Promise((r) => setImmediate(r)) });
  const base = ctx.request;
  let closed = false;
  ctx.request = async (m, p) => {
    if (m === 'sessions.list') return closed ? await base(m, p) : [...(await base(m, p)), { id: 'tab9', kind: 'claude', status: 'starting' }];
    return base(m, p);
  };
  const held = [];
  ctx.hold = (tabId, first, late) => held.push([tabId, first, late]);
  const res = await tools.handle('sessions_open', { cwd: '/srv/app', name: 'a', prompt: 'faz X', model: 'opus' }, ctx);
  assert.equal(res.isError, undefined);
  assert.equal(ctx.links.nodes[ctx.links.byTab('tab9')].parent, ctx.links.byTab('me'));
  assert.equal(body(res).prompted, false);
  assert.match(body(res).waiting, /do not send them again/);
  assert.deepEqual(held[0].slice(0, 2), ['tab9', { model: 'opus', prompt: 'faz X' }]);
  closed = true;
  assert.equal(await held[0][2], false);
});

test('sessions_open sem pedido não manda prompt', async () => {
  const ctx = makeCtx();
  const res = await tools.handle('sessions_open', { cwd: '/srv/app', name: 'app' }, ctx);
  assert.equal(opened(ctx).params.prompt, undefined);
  assert.equal(body(res).prompted, false);
});

test('sessions_open resolve pasta relativa contra o cwd de quem chama e tira a barra do fim', async () => {
  const ctx = makeCtx({ cwd: '/home/u' });
  const res = await tools.handle('sessions_open', { cwd: 'repo/', name: 'a' }, ctx);
  assert.equal(opened(ctx).params.cwd, '/home/u/repo');
  assert.equal(body(res).cwd, '/home/u/repo');
});

test('sessions_open recusa pasta relativa sem cwd de quem chama, inexistente e nome vazio sem abrir nada', async () => {
  for (const args of [{ cwd: 'repo', name: 'a' }, { cwd: '/nada', name: 'a' }, { cwd: '/srv/app', name: '  ' }, { name: 'a' }]) {
    const ctx = makeCtx();
    const res = await tools.handle('sessions_open', args, ctx);
    assert.equal(res.isError, true, JSON.stringify(args));
    assert.equal(ctx.calls.length, 0);
  }
});

test('sessions_open falha quando a Maestria não devolve tabId', async () => {
  const ctx = makeCtx();
  const base = ctx.request;
  ctx.request = async (m, p) => (m === 'session.openClaude' ? {} : base(m, p));
  const res = await tools.handle('sessions_open', { cwd: '/srv/app', name: 'a' }, ctx);
  assert.equal(res.isError, true);
});

test('erro da Maestria vira resultado de erro e vai pro log', async () => {
  const logged = [];
  const ctx = makeCtx({
    tabId: null,
    request: async () => {
      throw new Error('sem permissão sessions.create');
    },
    log: (...a) => logged.push(a.join(' ')),
  });
  const res = await tools.handle('sessions_open', { cwd: '/srv/app', name: 'a' }, ctx);
  assert.equal(res.isError, true);
  assert.match(res.content[0].text, /sessions\.create/);
  assert.equal(logged.length, 1);
});

test('sessions_list defaults to the live claude sessions under the caller, with the state from facts and no card', async () => {
  const sessions = [
    { id: 'me', kind: 'claude', title: 'A', cwd: '/r', branch: 'main', status: 'idle', statusLabel: 'Parado', sessionId: 's1' },
    { id: 'tab2', kind: 'shell', title: 'B', cwd: '/r', exited: true },
    { id: 'tab3', kind: 'shell', title: 'C', cwd: '/r', embedded: true },
    { id: 'tab9', kind: 'claude', title: 'D', cwd: '/s', status: 'waitingAnswer', needsYou: true, sessionId: 's9' },
    { id: 'other', kind: 'claude', title: 'E', cwd: '/s', status: 'idle' },
    { id: 'sleepy', kind: 'claude', title: 'F', cwd: '/s', status: 'idle', hibernated: true },
  ];
  const ctx = makeCtx({ sessions, records: { s9: record('s9', { asked: 'faz', lastEventAt: Date.parse('2026-12-09T10:00:00Z') }) } });
  await tools.handle('sessions_open', { cwd: '/srv/app', name: 'D' }, ctx);
  ctx.links.add({ tabId: 'sleepy', parent: ctx.links.byTab('me'), name: 'F' });
  const res = body(await tools.handle('sessions_list', {}, ctx));
  assert.deepEqual(res.sessions, [{ tabId: 'tab9', title: 'D', state: 'needs_you', now: 'pergunta na aba', since: '2026-12-09T10:00:00.000Z', asked: 'faz' }]);
  assert.equal(res.hibernated, 1);
  assert.deepEqual(Object.keys(res).sort(), ['hibernated', 'note', 'sessions']);
});

test('sessions_list carries the state line, what was asked, PRs with their own mark, task, images, branch and an open question to the manager', async () => {
  const pr = (n, state, extra = {}) => ({ url: `https://github.com/o/r/pull/${n}`, state, ci: 'ok', ...extra });
  const sessions = [
    { id: 'me', kind: 'claude', title: 'g' },
    { id: 'w', kind: 'claude', title: '▲ [S] TASK#7 w', status: 'idle', sessionId: 'sw', branch: 'feature/TASK#7', backgroundCommands: true },
    { id: 'r', kind: 'claude', title: 'r', status: 'tool', sessionId: 'sr', branch: 'main' },
    { id: 'd', kind: 'claude', title: 'd', status: 'idle', sessionId: 'sd' },
  ];
  const records = {
    sw: record('sw', {
      asked: 'faz o export',
      prs: [pr(1, 'OPEN', { head: 'feature/TASK#7' }), pr(2, 'MERGED'), pr(3, 'OPEN', { own: true })],
      task: { number: 'TASK#7', state: 'STARTED' },
      images: ['/tmp/a.png'],
      stopAt: Date.parse('2026-12-09T11:00:00Z'),
      lastEventAt: Date.now() - 2 * 3600 * 1000,
    }),
    sr: record('sr', { brief: 'roda a suíte', busy: true, lastTool: 'npm test', promptAt: Date.parse('2026-12-09T11:30:00Z'), lastEventAt: Date.now() }),
    sd: record('sd', { asked: 'merge', done: { at: Date.parse('2026-12-09T12:00:00Z'), by: 'fact', text: 'PR #5 mergeado' } }),
  };
  const ctx = makeCtx({ sessions, records });
  const g = ctx.links.add({ tabId: 'me', name: 'g', manager: true });
  const w = ctx.links.add({ tabId: 'w', parent: g, name: 'w' });
  ctx.links.add({ tabId: 'r', parent: g, name: 'r' });
  ctx.links.add({ tabId: 'd', parent: g, name: 'd' });
  ctx.links.nodes[w].asking = { at: 1, text: 'A ou B?' };
  const [ws, rs, ds] = body(await tools.handle('sessions_list', {}, ctx)).sessions;
  assert.deepEqual(Object.keys(ws), ['tabId', 'title', 'state', 'now', 'since', 'asked', 'prs', 'task', 'images', 'asksManager', 'branch', 'background']);
  assert.deepEqual(
    [ws.title, ws.state, ws.now, ws.since, ws.asked],
    ['TASK#7 w', 'needs_you', 'PR #3 aberto: revisar e mergear', '2026-12-09T11:00:00.000Z', 'faz o export'],
  );
  assert.deepEqual(ws.prs, [
    { url: 'https://github.com/o/r/pull/1', state: 'OPEN', ci: 'ok', own: true },
    { url: 'https://github.com/o/r/pull/2', state: 'MERGED', ci: 'ok' },
    { url: 'https://github.com/o/r/pull/3', state: 'OPEN', ci: 'ok', own: true },
  ]);
  assert.deepEqual(
    [ws.task, ws.images, ws.asksManager, ws.branch, ws.background],
    [{ number: 'TASK#7', state: 'STARTED' }, ['/tmp/a.png'], 'A ou B?', 'feature/TASK#7', 'shell'],
  );
  assert.deepEqual(
    rs,
    { tabId: 'r', title: 'r', state: 'running', now: 'npm test', since: '2026-12-09T11:30:00.000Z', asked: 'roda a suíte' },
    'no trunk branch',
  );
  assert.deepEqual([ds.state, ds.now], ['done', 'PR #5 mergeado']);
  for (const k of ['reason', 'replied', 'card', 'status', 'lastMessage']) assert.equal(k in ws, false, k);
});

const everyTab = () => {
  const at = Date.parse('2026-12-09T10:00:00Z');
  const sessions = [
    { id: 'me', kind: 'claude', title: 'A', cwd: '/r', branch: 'main', status: 'idle', statusLabel: 'Parado', sessionId: 's1' },
    { id: 'gone', kind: 'shell', title: 'B', cwd: '/r', exited: true },
    { id: 'inner', kind: 'shell', title: 'C', cwd: '/r', embedded: true },
    { id: 'tab9', kind: 'claude', title: 'D', cwd: '/s', status: 'waitingAnswer', needsYou: true, sessionId: 's9' },
    { id: 'sh', kind: 'shell', title: 'zsh', cwd: '/r' },
    { id: 'nap', kind: 'claude', title: 'E', cwd: '/s', status: 'idle', hibernated: true, sessionId: 'sn' },
    { id: 'fin', kind: 'claude', title: 'F', cwd: '/s', status: 'idle', sessionId: 'sf' },
  ];
  const records = {
    s9: record('s9', { asked: 'x'.repeat(400), lastEventAt: at }),
    sn: record('sn', { asked: 'dorme', stopAt: at, lastEventAt: at }),
    sf: record('sf', { asked: 'merge', stopAt: at, lastEventAt: at, done: { at, by: 'fact', text: 'PR #5 mergeado' } }),
  };
  return makeCtx({ sessions, records });
};

test('sessions_list with all: true details only what is live and asks or runs; the rest is id, title and state', async () => {
  const ctx = everyTab();
  await tools.handle('sessions_open', { cwd: '/srv/app', name: 'D' }, ctx);
  const res = body(await tools.handle('sessions_list', { all: true }, ctx));
  assert.deepEqual(res.sessions, [
    { tabId: 'me', title: 'A', state: 'ended', manager: true },
    {
      tabId: 'tab9',
      title: 'D',
      state: 'needs_you',
      now: 'pergunta na aba',
      since: '2026-12-09T10:00:00.000Z',
      asked: `${'x'.repeat(120)}…`,
      cwd: '/s',
      parentTabId: 'me',
    },
    { tabId: 'sh', title: 'zsh', kind: 'shell' },
    { tabId: 'nap', title: 'E', state: 'ended', hibernated: true },
    { tabId: 'fin', title: 'F', state: 'done' },
  ]);
  assert.match(res.note, /tabIds/);
  const mine = body(await tools.handle('sessions_list', { all: true, mine: true }, ctx)).sessions;
  assert.deepEqual(
    mine.map((s) => s.tabId),
    ['tab9'],
  );
});

test('sessions_list with all: true keeps what is still pending on a folded tab: a question, an untaken message, live background work', async () => {
  const ctx = everyTab();
  (await ctx.request('sessions.list')).find((s) => s.id === 'fin').backgroundCommands = true;
  const g = ctx.links.add({ tabId: 'me', name: 'g', manager: true });
  const nap = ctx.links.add({ tabId: 'nap', parent: g, name: 'E' });
  ctx.links.nodes[nap].asking = { at: 1, text: 'A ou B?' };
  ctx.sent = { status: (id) => ({ queued: id === 'fin' ? [{ text: 'vai', at: 1 }] : [] }) };
  const all = body(await tools.handle('sessions_list', { all: true }, ctx)).sessions;
  const by = (id) => all.find((s) => s.tabId === id);
  assert.deepEqual(by('nap'), { tabId: 'nap', title: 'E', state: 'ended', hibernated: true, parentTabId: 'me', asksManager: 'A ou B?' });
  assert.deepEqual(by('fin'), { tabId: 'fin', title: 'F', state: 'done', background: 'shell', unconfirmedSends: ['vai'] });
});

test('sessions_list with tabIds returns the full summary of those tabs, in that order, and says which are not open', async () => {
  const ctx = everyTab();
  await tools.handle('sessions_open', { cwd: '/srv/app', name: 'D' }, ctx);
  const [fin, tab9, gone] = body(await tools.handle('sessions_list', { tabIds: ['fin', 'tab9', 'gone', 'fin'] }, ctx)).sessions;
  assert.deepEqual([fin.tabId, fin.state, fin.now, fin.asked, fin.cwd], ['fin', 'done', 'PR #5 mergeado', 'merge', '/s']);
  assert.deepEqual(tab9, {
    tabId: 'tab9',
    kind: 'claude',
    title: 'D',
    cwd: '/s',
    branch: null,
    status: 'waitingAnswer',
    statusLabel: null,
    needsYou: true,
    hibernated: false,
    backgroundAgents: 0,
    backgroundCommands: false,
    color: 'red',
    parentTabId: 'me',
    manager: false,
    state: 'needs_you',
    now: 'pergunta na aba',
    since: '2026-12-09T10:00:00.000Z',
    asked: `${'x'.repeat(300)}…`,
  });
  assert.equal(gone.tabId, 'gone');
  assert.match(gone.error, /Nenhuma sessão aberta/);
  for (const tabIds of [[], 'fin']) assert.equal((await tools.handle('sessions_list', { tabIds }, ctx)).isError, true);
});

test('sessions_list with tabIds follows a tab whose id changed in a restart', async () => {
  const ctx = everyTab();
  ctx.links.current = (id) => (id === 'old' ? 'tab9' : id);
  const [row] = body(await tools.handle('sessions_list', { tabIds: ['old'] }, ctx)).sessions;
  assert.deepEqual([row.tabId, row.tabIdChanged], ['tab9', { from: 'old', to: 'tab9' }]);
});

test('sessions_list with all: true says why a hibernated tab needs you and whose tab a short row is', async () => {
  const at = Date.parse('2026-12-09T10:00:00Z');
  const sessions = [
    { id: 'me', kind: 'claude', title: 'A', cwd: '/r', status: 'idle', sessionId: 's1' },
    { id: 'cut', kind: 'claude', title: 'B', cwd: '/s', status: 'idle', hibernated: true, sessionId: 'sc' },
  ];
  const prs = [
    { url: 'https://github.com/o/r/pull/4', state: 'MERGED', ci: 'pass' },
    { url: 'https://github.com/o/r/pull/5', state: 'OPEN', ci: 'pass' },
  ];
  const ctx = makeCtx({ sessions, records: { sc: record('sc', { asked: 'faz', busy: true, lastEventAt: at, prs }) } });
  const g = ctx.links.add({ tabId: 'me', name: 'A', manager: true });
  ctx.links.add({ tabId: 'cut', parent: g, name: 'B' });
  const cut = body(await tools.handle('sessions_list', { all: true }, ctx)).sessions[1];
  assert.deepEqual([cut.state, cut.hibernated, cut.parentTabId, cut.now], ['needs_you', true, 'me', 'hibernou no meio do turno — continuar?']);
  assert.deepEqual(
    cut.prs.map((p) => p.url),
    [prs[1].url],
  );
  assert.equal('asked' in cut, false);
  Object.assign(ctx.records.sc, { busy: false, error: { at, text: 'z'.repeat(200) } });
  const failed = body(await tools.handle('sessions_list', { all: true }, ctx)).sessions[1];
  assert.equal(failed.now, `erro: ${'z'.repeat(54)}…`);
});

test('sessions_list cuts the text of an untaken message', async () => {
  const ctx = everyTab();
  ctx.sent = { status: (id) => ({ queued: ['fin', 'tab9'].includes(id) ? [{ text: 'y'.repeat(5000), at: 1 }] : [] }) };
  const all = body(await tools.handle('sessions_list', { all: true }, ctx)).sessions;
  for (const id of ['fin', 'tab9']) assert.deepEqual(all.find((s) => s.tabId === id).unconfirmedSends, [`${'y'.repeat(120)}…`]);
});

test('sessions_list with tabIds links the tabs again after a restart before it answers', async () => {
  const ctx = everyTab();
  const g = ctx.links.add({ tabId: 'me', name: 'A', manager: true });
  const old = ctx.links.add({ tabId: 'before', parent: g, name: 'D' });
  ctx.links.reconcile = () => {
    ctx.links.nodes[old].tabId = 'tab9';
    return true;
  };
  const [tab9] = body(await tools.handle('sessions_list', { tabIds: ['tab9'] }, ctx)).sessions;
  assert.equal(tab9.parentTabId, 'me');
});

test('sessions_send manda pro terminal e recusa quando não dá', async (t) => {
  const real = { ...limits };
  limits.timeout = 20;
  limits.step = 5;
  t.after(() => Object.assign(limits, real));
  const sessions = [
    { id: 'me', kind: 'claude' },
    { id: 'ok', kind: 'claude', status: 'idle' },
    { id: 'sh', kind: 'shell' },
    { id: 'zz', kind: 'claude', hibernated: true },
    { id: 'ask', kind: 'claude', status: 'waitingPermission' },
  ];
  const ctx = makeCtx({ sessions });
  const res = await tools.handle('sessions_send', { tabId: 'ok', text: ' vai ' }, ctx);
  assert.deepEqual(ctx.calls.at(-1), { method: 'terminal.sendText', params: { tabId: 'ok', text: 'vai', submit: true } });
  assert.equal(body(res).delivered, null, 'no sent log: delivery unknown');
  for (const args of [
    { tabId: 'me', text: 'x' },
    { tabId: 'nada', text: 'x' },
    { tabId: 'sh', text: 'x' },
    { tabId: 'zz', text: 'x' },
    { tabId: 'ask', text: 'x' },
    { tabId: 'ok', text: ' ' },
  ]) {
    ctx.calls.length = 0;
    const r = await tools.handle('sessions_send', args, ctx);
    assert.equal(r.isError, true, JSON.stringify(args));
    assert.equal(
      ctx.calls.some((c) => c.method === 'terminal.sendText'),
      false,
    );
  }
});

test('sessions_rename mantém a cor de uma sessão ligada', async () => {
  const ctx = makeCtx({
    sessions: [
      { id: 'me', title: 'a' },
      { id: 'tab9', title: '● x' },
      { id: 'loose', title: 'y' },
    ],
  });
  await tools.handle('sessions_open', { cwd: '/srv/app', name: 'x' }, ctx);
  let res = await tools.handle('sessions_rename', { tabId: 'tab9', name: 'novo nome' }, ctx);
  assert.equal(body(res).title, '● [S] novo nome');
  res = await tools.handle('sessions_rename', { tabId: 'loose', name: 'solto' }, ctx);
  assert.equal(body(res).title, 'solto');
  assert.equal((await tools.handle('sessions_rename', { tabId: 'nada', name: 'z' }, ctx)).isError, true);
});

test('ferramenta desconhecida', async () => {
  const res = await tools.handle('sessions_nada', {}, makeCtx());
  assert.equal(res.isError, true);
});

test('sessions_close fecha só uma sessão da sua árvore que terminou o turno', async () => {
  const sessions = [
    { id: 'me', kind: 'claude', title: 'gerente' },
    { id: 'pronta', kind: 'claude', title: 'p', status: 'idle' },
    { id: 'dorme', kind: 'claude', title: 'd', status: 'working', hibernated: true },
    { id: 'ocupada', kind: 'claude', title: 'o', status: 'tool', statusLabel: 'Rodando' },
    { id: 'prompt', kind: 'claude', title: 'q', status: 'waitingPermission', statusLabel: 'Permissão' },
    { id: 'alheia', kind: 'claude', title: 'a', status: 'idle' },
  ];
  const ctx = makeCtx({ sessions });
  const me = ctx.links.add({ tabId: 'me', name: 'gerente', manager: true });
  for (const t of ['pronta', 'dorme', 'ocupada', 'prompt']) ctx.links.add({ tabId: t, parent: me, name: t });
  ctx.links.add({ tabId: 'outro', name: 'outro', manager: true });
  ctx.links.add({ tabId: 'alheia', parent: ctx.links.byTab('outro'), name: 'alheia' });
  const closed = () => ctx.calls.filter((c) => c.method === 'session.close').map((c) => c.params.tabId);
  for (const t of ['pronta', 'dorme']) assert.deepEqual(body(await tools.handle('sessions_close', { tabId: t }, ctx)), { closed: true });
  for (const [t, re] of [
    ['ocupada', /Rodando/],
    ['prompt', /Permissão/],
    ['alheia', /árvore/],
    ['me', /própria/],
    [undefined, /obrigatório/],
  ]) {
    const r = await tools.handle('sessions_close', { tabId: t }, ctx);
    assert.equal(r.isError, true, t);
    assert.match(r.content[0].text, re);
  }
  assert.deepEqual(closed(), ['pronta', 'dorme']);
});

test('sessions_send confirms delivery by the prompt hook, also into a running turn, and lists what was never confirmed', async () => {
  const { Sent } = require('../lib/sent');
  const sent = new Sent();
  const sessions = [
    { id: 'me', kind: 'claude', title: 'g' },
    { id: 'w', kind: 'claude', title: 'w', status: 'tool' },
  ];
  const ctx = makeCtx({ sessions, sent, sleep: async () => {} });
  const request = ctx.request;
  let hooked = true;
  ctx.request = async (m, p) => {
    if (m === 'terminal.sendText') {
      sent.note(p.tabId, p.text);
      if (hooked) sent.take(p.tabId, p.text);
    }
    return request(m, p);
  };
  const first = body(await tools.handle('sessions_send', { tabId: 'w', text: 'use v2' }, ctx));
  assert.deepEqual([first.delivered, first.intoRunningTurn], [true, true]);
  hooked = false;
  const second = body(await tools.handle('sessions_send', { tabId: 'w', text: 'no, v3' }, ctx));
  assert.equal(second.delivered, false);
  const third = body(await tools.handle('sessions_send', { tabId: 'w', text: 'and v4' }, ctx));
  assert.deepEqual(third.earlierUnconfirmed, ['no, v3']);
  ctx.links.add({ tabId: 'w', parent: ctx.links.ensure('me', 'g').key, name: 'w' });
  const listed = body(await tools.handle('sessions_list', {}, ctx)).sessions.find((s) => s.tabId === 'w');
  assert.deepEqual(listed.unconfirmedSends, ['no, v3', 'and v4']);
});

test('an old tabId from before a Maestria restart reaches the same conversation under its new tabId', async () => {
  const sessions = [
    { id: 'me', kind: 'claude', title: 'g', sessionId: 'sg' },
    { id: 'new', kind: 'claude', title: 'w', status: 'idle', sessionId: 'sw' },
  ];
  const ctx = makeCtx({ sessions });
  const g = ctx.links.add({ tabId: 'me', name: 'g', manager: true });
  const w = ctx.links.add({ tabId: 'old', parent: g, name: 'w' });
  ctx.links.nodes[w].sessionId = 'sw';
  const res = body(await tools.handle('sessions_send', { tabId: 'old', text: 'go on' }, ctx));
  assert.deepEqual(res.tabIdChanged, { from: 'old', to: 'new' });
  assert.deepEqual(ctx.calls.find((c) => c.method === 'terminal.sendText').params, { tabId: 'new', text: 'go on', submit: true });
  assert.equal(ctx.links.current('nobody'), null);
});

test('sessions_send and sessions_close take tabIds: one result per tab, a failure does not stop the others', async () => {
  const sessions = [
    { id: 'me', kind: 'claude', title: 'g' },
    { id: 'a', kind: 'claude', title: 'a', status: 'idle' },
    { id: 'b', kind: 'claude', title: 'b', status: 'idle' },
    { id: 'sh', kind: 'shell', title: 'sh' },
  ];
  const ctx = makeCtx({ sessions });
  const me = ctx.links.add({ tabId: 'me', name: 'g', manager: true });
  for (const t of ['a', 'b']) ctx.links.add({ tabId: t, parent: me, name: t });
  const sent = body(await tools.handle('sessions_send', { tabIds: ['a', 'sh', 'b', 'a'], text: 'rebase on main' }, ctx));
  assert.deepEqual(
    sent.results.map((r) => [r.tabId, Boolean(r.error)]),
    [
      ['a', false],
      ['sh', true],
      ['b', false],
    ],
  );
  assert.deepEqual(
    ctx.calls.filter((c) => c.method === 'terminal.sendText').map((c) => c.params.tabId),
    ['a', 'b'],
  );
  const closed = body(await tools.handle('sessions_close', { tabIds: ['a', 'b'] }, ctx));
  assert.deepEqual(closed.results, [
    { tabId: 'a', closed: true },
    { tabId: 'b', closed: true },
  ]);
  for (const args of [{ tabIds: [], text: 'x' }, { tabIds: ['a'], tabId: 'a', text: 'x' }, { text: 'x' }])
    assert.equal((await tools.handle('sessions_send', args, ctx)).isError, true);
});

/** A manager "g" with the session "w" (the caller) under it; [manager] overrides the manager's tab. */
function asking(manager = {}, over = {}) {
  const { Sent } = require('../lib/sent');
  const sent = new Sent();
  const sessions = [
    { id: 'g', kind: 'claude', title: '▲ [G] tarefas', status: 'idle', ...manager },
    { id: 'w', kind: 'claude', title: '▲ [S] TASK#7 export', status: 'tool' },
  ];
  const ctx = makeCtx({ sessions, tabId: 'w', sent, sleep: async () => {}, ...over });
  const request = ctx.request;
  ctx.request = async (m, p) => {
    if (m === 'terminal.sendText') {
      sent.note(p.tabId, p.text);
      sent.take(p.tabId, p.text);
    }
    return request(m, p);
  };
  const g = ctx.links.add({ tabId: 'g', name: 'tarefas', manager: true });
  const w = ctx.links.add({ tabId: 'w', parent: g, name: 'export' });
  return { ctx, g, w, typed: () => ctx.calls.filter((c) => c.method === 'terminal.sendText').map((c) => c.params) };
}

test('sessions_ask_manager types a framed question into the manager tab and says it was delivered', async () => {
  const { ctx, w, typed } = asking();
  const res = body(await tools.handle('sessions_ask_manager', { question: ' A or B? ', context: 'B breaks the API' }, ctx));
  assert.deepEqual(res, { manager: 'tarefas', delivered: true });
  assert.deepEqual(typed(), [
    { tabId: 'g', submit: true, text: '[sessions] TASK#7 export (tabId w) asks: A or B?\ncontext: B breaks the API\nAnswer with sessions_send to tabId w.' },
  ]);
  assert.deepEqual(ctx.links.nodes[w].asking.text, 'A or B?');
  assert.ok(ctx.saves() > 0);
  const busy = asking({ status: 'tool' });
  assert.deepEqual(body(await tools.handle('sessions_ask_manager', { question: 'x' }, busy.ctx)), {
    manager: 'tarefas',
    delivered: true,
    intoRunningTurn: true,
  });
  assert.equal(busy.typed()[0].text, '[sessions] TASK#7 export (tabId w) asks: x\nAnswer with sessions_send to tabId w.');
});

test('sessions_ask_manager is refused without a manager, with the manager closed or waiting on the user, and without a question', async () => {
  const text = (r) => (assert.equal(r.isError, true), r.content[0].text);
  const loose = asking();
  loose.ctx.links.remove(loose.g);
  assert.match(text(await tools.handle('sessions_ask_manager', { question: 'x' }, loose.ctx)), /no manager/);
  const top = asking({}, { tabId: 'g' });
  assert.match(text(await tools.handle('sessions_ask_manager', { question: 'x' }, top.ctx)), /no manager/, 'a manager has no manager');
  for (const [manager, re] of [
    [{ exited: true }, /tab is closed/],
    [{ status: 'waitingPermission' }, /waiting on the user/],
    [{ needsYou: true, status: 'idle' }, /waiting on the user/],
    [{ kind: 'shell' }, /tab is closed/],
  ]) {
    const { ctx, w, typed } = asking(manager);
    assert.match(text(await tools.handle('sessions_ask_manager', { question: 'x' }, ctx)), re, JSON.stringify(manager));
    assert.deepEqual(typed(), []);
    assert.equal(ctx.links.nodes[w].asking, undefined, 'a refused question is not pending');
  }
  const { ctx, typed } = asking();
  assert.match(text(await tools.handle('sessions_ask_manager', { question: '  ' }, ctx)), /question is required/);
  assert.deepEqual(typed(), []);
});

test('sessions_ask_manager: one open question per session, until the manager answers with sessions_send or an hour passes', async () => {
  const { ctx, w, typed } = asking();
  await tools.handle('sessions_ask_manager', { question: 'first' }, ctx);
  const again = await tools.handle('sessions_ask_manager', { question: 'second' }, ctx);
  assert.equal(again.isError, true);
  assert.match(again.content[0].text, /already asked your manager at \d\d:\d\d/);
  assert.equal(typed().length, 1);
  ctx.tabId = 'g';
  await tools.handle('sessions_send', { tabId: 'w', text: 'go with A' }, ctx);
  assert.equal(ctx.links.nodes[w].asking, undefined, 'the answer clears the question');
  ctx.tabId = 'w';
  assert.equal((await tools.handle('sessions_ask_manager', { question: 'second' }, ctx)).isError, undefined);
  ctx.links.nodes[w].asking.at = Date.now() - tools.ASK_MS - 1;
  assert.equal((await tools.handle('sessions_ask_manager', { question: 'third' }, ctx)).isError, undefined, 'an unanswered question expires');
  assert.equal(ctx.links.nodes[w].asking.text, 'third');
});

test('sessions_ask_manager that fails to type leaves no open question', async () => {
  const { ctx, w } = asking();
  const request = ctx.request;
  ctx.request = async (m, p) => {
    if (m === 'terminal.sendText') throw new Error('pty gone');
    return request(m, p);
  };
  const r = await tools.handle('sessions_ask_manager', { question: 'x' }, ctx);
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /pty gone/);
  assert.equal(ctx.links.nodes[w].asking, undefined);
});

test('sessions_card and the pedidos tools are gone in 4.0', async () => {
  for (const name of ['sessions_card', 'sessions_pedidos_register', 'sessions_pedidos_attach']) {
    const r = await tools.handle(name, {}, makeCtx());
    assert.equal(r.isError, true, name);
  }
});
