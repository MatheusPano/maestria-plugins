'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const reports = require('../lib/reports');
const { ReportStore, writeAtomic } = require('../lib/report-store');
const { Reporter } = require('../lib/reporter');
const { facts } = require('../lib/facts');
const reportView = require('../lib/report-view');
const { Links } = require('../lib/links');
const { ALL } = require('../lib/cards');

const at = (d, h, m = 0) => new Date(2026, 11, d, h, m).getTime();
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'sessions-reports-'));
const MIN = 60 * 1000;

function clock(start) {
  let t = start;
  const now = () => t;
  now.set = (v) => (t = v);
  now.add = (ms) => (t += ms);
  return now;
}

function reporter(dir, { now, btime = () => null, links = new Links({}, now), ...rest } = {}) {
  return new Reporter({ store: new ReportStore(dir), links: () => links, now, btime, ...rest });
}

test('a closed conversation is done, stopped or closed by the task and the facts of its own PRs', () => {
  const pr = (state) => ({ url: 'u', label: 'PR #1', state, own: true });
  const table = [
    [{ task: { state: 'FINISHED' }, prs: [pr('OPEN')] }, 'done'],
    [{ prs: [pr('MERGED'), pr('MERGED')] }, 'done'],
    [{ prs: [pr('MERGED'), pr('OPEN')] }, 'stopped'],
    [{ task: { state: 'STARTED' }, prs: [] }, 'stopped'],
    [{ task: { state: 'STARTED' }, prs: [pr('MERGED')] }, 'done'],
    [{ prs: [pr(null)] }, 'closed'],
    [{ prs: [pr('CLOSED')] }, 'closed'],
    [{ task: { state: 'PAUSED' }, prs: [] }, 'closed'],
    [{ prs: [] }, 'closed'],
    [{ prs: [{ url: 'x', state: 'MERGED' }] }, 'closed'],
    [{ prs: [{ url: 'x', state: 'OPEN' }] }, 'closed'],
    [{ branch: 'b', prs: [{ url: 'x', state: 'MERGED', head: 'b' }] }, 'done'],
  ];
  for (const [facts, outcome] of table) assert.equal(reports.closedOutcome(facts), outcome, JSON.stringify(facts));
});

test('a dead process is a reboot when the boot is newer than the last event, else interrupted mid-turn or a crash', () => {
  const boot = at(5, 12, 39);
  assert.deepEqual(reports.deathOf({ busy: true, lastEventAt: boot - MIN }, boot), { outcome: 'reboot', midTurn: true, rebootAt: boot });
  assert.deepEqual(reports.deathOf({ busy: false, lastEventAt: boot - MIN }, boot), { outcome: 'reboot', midTurn: false, rebootAt: boot });
  assert.deepEqual(reports.deathOf({ busy: true, lastEventAt: boot + MIN }, boot), { outcome: 'interrupted', midTurn: true });
  assert.deepEqual(reports.deathOf({ busy: false, lastEventAt: boot + MIN }, boot), { outcome: 'crash', midTurn: false });
  assert.deepEqual(reports.deathOf({ busy: false, lastEventAt: 5 }, null), { outcome: 'crash', midTurn: false });
});

test('the hooks fill the draft: goal is the first prompt, the last prompt and the tool follow, and the turn opens and closes', () => {
  const d = reports.draftOf({ sessionId: 's' }, 1);
  reports.applyHook(d, 'UserPromptSubmit', { prompt: `gera o CSV\n${'x'.repeat(600)}` }, 2);
  assert.equal(d.goal.length, 500);
  assert.equal(d.busy, true);
  reports.applyHook(d, 'PreToolUse', { tool_name: 'Bash', tool_input: { command: 'npm test -- export\nmore' } }, 3);
  assert.deepEqual(d.lastTool, { name: 'Bash', line: 'npm test -- export', at: 3 });
  reports.applyHook(d, 'Stop', {}, 4);
  reports.applyHook(d, 'UserPromptSubmit', { prompt: 'roda os testes de novo' }, 5);
  assert.deepEqual([d.goal.slice(0, 10), d.lastPrompt, d.turns, d.busy, d.lastEventAt], ['gera o CSV', 'roda os testes de novo', 2, true, 5]);
  reports.applyHook(d, 'SessionEnd', { reason: 'other' }, 6);
  assert.deepEqual([d.busy, d.endReason], [true, 'other'], 'a signal does not close the turn');
  reports.addPrs(d, [
    { url: 'https://github.com/o/r/pull/9#x', label: 'PR #9 · r' },
    { url: 'https://github.com/o/r/compare/a...b', label: 'abrir PR · r' },
  ]);
  assert.deepEqual(d.prs, [{ url: 'https://github.com/o/r/pull/9', label: 'PR #9 · r', state: null }]);
});

test('the last prompt, its time, the turn end and an error stay in the draft and survive a plugin restart', () => {
  const dir = tmp();
  const now = clock(at(9, 10, 0));
  const tab = { id: 't', kind: 'claude', title: 'x', sessionId: 'a', status: 'idle', cwd: '/r' };
  const a = reporter(dir, { now });
  a.hook('UserPromptSubmit', { session_id: 'a', prompt: 'gera o CSV' }, tab);
  now.add(MIN);
  a.hook('UserPromptSubmit', { session_id: 'a', prompt: `roda os testes de novo\n${'e confere '.repeat(60)}` }, tab);
  a.hook('UserPromptSubmit', { session_id: 'a', prompt: '<task-notification>agent done</task-notification>' }, tab);
  now.add(MIN);
  a.hook('StopFailure', { session_id: 'a', error: 'rate_limit' }, tab);
  const b = reporter(dir, { now });
  const d = b.factsOf('a');
  assert.deepEqual(
    [d.goal, d.lastPrompt.slice(0, 22), d.lastPrompt.length, d.fullPrompt.length > 600, d.promptAt, d.stopAt, d.error],
    ['gera o CSV', 'roda os testes de novo', 300, true, at(9, 10, 1), at(9, 10, 2), { text: 'rate_limit', at: at(9, 10, 2) }],
  );
  b.hook('UserPromptSubmit', { session_id: 'a', prompt: 'tenta de novo' }, tab);
  assert.equal(b.factsOf('a').error, undefined, 'a new prompt clears the error');
  assert.equal(b.factsOf('nope'), null);
});

test('the open conversations citing a PR or a task are asked again; a new state repaints, the same one does not', async () => {
  const now = clock(at(9, 11, 0));
  let state = 'OPEN';
  let asked = 0;
  let repaints = 0;
  const fake = {
    commits: async () => null,
    pr: async () => {
      asked++;
      return { state, ci: 'ok' };
    },
    task: async () => 'STARTED',
  };
  const r = reporter(tmp(), { now, facts: fake, changed: () => repaints++ });
  const tab = { id: 't', kind: 'claude', title: 'TASK#5 x', sessionId: 'a', status: 'idle', cwd: '/r' };
  const quiet = { id: 'q', kind: 'claude', title: 'sem nada', sessionId: 'b', status: 'idle', cwd: '/r' };
  r.observe([tab, quiet]);
  r.hook('Stop', { session_id: 'a', last_assistant_message: 'PR: https://github.com/o/r/pull/5' }, tab);
  await new Promise((done) => setTimeout(done, 10));
  assert.deepEqual([r.factsOf('a').prs[0].state, r.factsOf('a').task.state, repaints], ['OPEN', 'STARTED', 1]);
  await r.pollFacts([tab, quiet]);
  assert.equal(asked, 1, 'at most once a minute');
  now.add(MIN);
  await r.pollFacts([tab, quiet]);
  assert.deepEqual([asked, repaints], [2, 1], 'the same facts do not repaint');
  state = 'MERGED';
  now.add(MIN);
  await r.pollFacts([tab, quiet]);
  assert.deepEqual([r.factsOf('a').prs[0].state, repaints], ['MERGED', 2]);
  assert.equal(r.factsOf('b').prs.length, 0);
});

test('the day markdown follows the spec: counts in the header, one section per end, newest first', () => {
  const line = {
    ...reports.lineOf(
      {
        sessionId: '3f2a9c1d-0000',
        tabId: 't',
        name: 'TASK#95420 relatório de vendas CSV',
        task: { number: 'TASK#95420', state: 'STARTED' },
        manager: 'tarefas',
        mark: '▲',
        inTree: true,
        cwd: '/var/www/cefis-lms',
        branch: 'feature/TASK#95420',
        goal: 'gera o CSV mensal das vendas e abre PR',
        lastPrompt: 'roda os testes de novo',
        lastReply: 'Ajustei o separador; rodando os testes.',
        lastTool: { name: 'Bash', line: 'npm test -- export', at: at(5, 12, 38) },
        commits: { hashes: ['a1b2c3d', 'e4f5a6b'], unpushed: ['a1b2c3d', 'e4f5a6b'] },
        start: at(5, 9, 12),
        turns: 41,
        tokens: 1.2e6,
      },
      { end: at(5, 12, 39), outcome: 'reboot', midTurn: true, rebootAt: at(5, 12, 39) },
    ),
    resumedAt: [at(7, 8, 46)],
  };
  const done = reports.lineOf({ sessionId: 'b', name: 'outra', start: at(5, 8, 0) }, { end: at(5, 10, 0), outcome: 'done' });
  assert.equal(
    reports.render('2026-12-05', [done, line]),
    [
      '# Sessões · 2026-12-05 (sábado)',
      'concluiu 1 · interrompida 1 (reboot 12:39)',
      '',
      '## 12:39 · ▲ TASK#95420 relatório de vendas CSV — interrompida pelo reboot, no meio do turno',
      '- gerente: tarefas · aba: [S] TASK#95420 relatório de vendas CSV · sessionId: 3f2a9c1d…',
      '- pasta: /var/www/cefis-lms · branch: feature/TASK#95420',
      '- objetivo: gera o CSV mensal das vendas e abre PR',
      '- último pedido: roda os testes de novo',
      '- última ação: Bash · npm test -- export (12:38)',
      '- última resposta: "Ajustei o separador; rodando os testes."',
      '- commits: 2 (a1b2c3d, e4f5a6b), não enviados',
      '- PRs: —',
      '- task: TASK#95420 (iniciada)',
      '- início 09:12 · fim 12:39 · 3 h 27 · 41 turnos · 1,2 M tokens',
      '- retomada: 07/12 08:46',
      '',
      '## 10:00 · outra — concluiu',
      '- gerente: — · aba: outra · sessionId: b…',
      '- pasta: — · branch: —',
      '- objetivo: —',
      '- último pedido: —',
      '- última ação: —',
      '- última resposta: —',
      '- commits: —',
      '- PRs: —',
      '- task: —',
      '- início 08:00 · fim 10:00 · 2 h 00',
      '',
    ].join('\n'),
  );
});

test('a line goes to the day of its end, not of its start, and the day files are rewritten whole', () => {
  const dir = tmp();
  const store = new ReportStore(dir);
  const line = reports.lineOf({ sessionId: 's', start: at(4, 23, 50) }, { end: at(5, 0, 5), outcome: 'closed' });
  assert.equal(store.add(line), true);
  assert.equal(store.add(line), false, 'the same line is not added twice');
  assert.deepEqual(fs.readdirSync(dir).sort(), ['2026-12-05.json', '2026-12-05.md']);
  assert.match(fs.readFileSync(path.join(dir, '2026-12-05.md'), 'utf8'), /^# Sessões · 2026-12-05 \(sábado\)\nencerrada por você 1\n/);
  assert.equal(new ReportStore(dir).readDay('2026-12-05')[0].id, line.id);
  assert.deepEqual(store.days(), ['2026-12-05']);
});

test('the write is atomic: a failed rename leaves the old file whole and no temporary file behind is read as a day', () => {
  const dir = tmp();
  const file = path.join(dir, 'x.json');
  writeAtomic(file, 'old');
  const rename = fs.renameSync;
  fs.renameSync = () => {
    throw new Error('disk full');
  };
  try {
    assert.throws(() => writeAtomic(file, 'new'), /disk full/);
  } finally {
    fs.renameSync = rename;
  }
  assert.equal(fs.readFileSync(file, 'utf8'), 'old');
  writeAtomic(file, 'new');
  assert.equal(fs.readFileSync(file, 'utf8'), 'new');
  assert.deepEqual(new ReportStore(dir).days(), []);
});

test('across a plugin restart after a reboot, the live drafts become reboot lines: mid-turn or idle; a hibernated one is not an end', () => {
  const dir = tmp();
  const now = clock(at(5, 9, 0));
  const a = reporter(dir, { now });
  const s = (id, extra = {}) => ({ id: `tab-${id}`, kind: 'claude', title: id, sessionId: id, cwd: '/r', status: 'idle', ...extra });
  a.observe([s('busy'), s('idle'), s('sleeps', { hibernated: true, status: 'ended' })]);
  now.add(MIN);
  a.hook('UserPromptSubmit', { session_id: 'busy', prompt: 'roda tudo' }, s('busy'));
  a.hook('UserPromptSubmit', { session_id: 'idle', prompt: 'olha isso' }, s('idle'));
  a.hook('Stop', { session_id: 'idle' }, s('idle'));
  assert.deepEqual(Object.keys(new ReportStore(dir).loadLive()).sort(), ['busy', 'idle', 'sleeps']);

  const boot = at(5, 12, 39);
  now.set(boot + 2 * MIN);
  const b = reporter(dir, { now, btime: () => boot });
  const ended = b.sweepReboot();
  assert.deepEqual(ended.map((l) => [l.sessionId, l.outcome, l.midTurn, l.end]).sort(), [
    ['busy', 'reboot', true, boot],
    ['idle', 'reboot', false, boot],
  ]);
  assert.deepEqual(Object.keys(new ReportStore(dir).loadLive()), ['sleeps']);
  const md = fs.readFileSync(path.join(dir, '2026-12-05.md'), 'utf8');
  assert.match(md, /interrompida 2 \(reboot 12:39\)/);
  assert.match(md, /— interrompida pelo reboot, no meio do turno\n/);
  assert.match(md, /— interrompida pelo reboot, ociosa\n/);

  const restored = [
    s('busy', { hibernated: true, status: 'ended' }),
    s('idle', { hibernated: true, status: 'ended' }),
    s('sleeps', { hibernated: true, status: 'ended' }),
  ];
  b.observe(restored);
  now.add(2 * MIN);
  assert.deepEqual(b.observe(restored), [], 'restored hibernated tabs are not ended again');
  assert.deepEqual(Object.keys(b.drafts), ['sleeps']);
  assert.equal(new ReportStore(dir).readDay('2026-12-05').length, 2);

  now.add(MIN);
  b.hook('UserPromptSubmit', { session_id: 'busy', prompt: 'continue de onde parou' }, s('busy'));
  const again = new ReportStore(dir).readDay('2026-12-05').find((l) => l.sessionId === 'busy');
  assert.deepEqual(again.resumedAt, [now()], 'resuming adds "retomada" to the old line');
  b.hook('Stop', { session_id: 'busy' }, s('busy'));
  assert.equal(b.markResumed('busy'), false, 'one mark per line');
});

test('without a reboot, a process that died shows as interrupted mid-turn or as a crash, also for drafts of an earlier run', () => {
  const dir = tmp();
  const now = clock(at(6, 10, 0));
  const s = (id, extra = {}) => ({ id: `tab-${id}`, kind: 'claude', title: id, sessionId: id, status: 'idle', ...extra });
  const a = reporter(dir, { now });
  a.observe([s('mid'), s('calm'), s('gone'), s('quit')]);
  a.hook('UserPromptSubmit', { session_id: 'mid', prompt: 'x' }, s('mid'));
  a.hook('UserPromptSubmit', { session_id: 'quit', prompt: 'x' }, s('quit'));
  a.hook('Stop', { session_id: 'quit' }, s('quit'));
  a.hook('SessionEnd', { session_id: 'quit', reason: 'prompt_input_exit' }, s('quit'));

  now.add(10 * MIN);
  const b = reporter(dir, { now, btime: () => at(1, 8, 0) });
  assert.deepEqual(b.sweepReboot(), []);
  const list = [s('mid', { exited: true, status: 'ended' }), s('calm', { exited: true, status: 'ended' }), s('quit', { exited: true, status: 'ended' })];
  assert.deepEqual(b.observe(list), [], 'one read is not enough');
  const ended = b.observe(list);
  assert.deepEqual(ended.map((e) => [e.line.sessionId, e.line.outcome, e.closed]).sort(), [
    ['calm', 'crash', false],
    ['mid', 'interrupted', false],
    ['quit', 'closed', false],
  ]);
  assert.deepEqual(b.observe(list), [], 'a tab missing for less than a minute in a run that never saw it is not ended');
  now.add(MIN);
  assert.deepEqual(
    b.observe(list).map((e) => [e.line.sessionId, e.line.outcome]),
    [['gone', 'crash']],
  );
});

test('a tab closed while the plugin watches is "closed by you"; a flicker in one read is not', () => {
  const now = clock(at(6, 10, 0));
  const r = reporter(tmp(), { now });
  const s = { id: 't', kind: 'claude', title: 'TASK#7 x', sessionId: 'a', status: 'idle', branch: 'feature/TASK#7' };
  r.observe([s]);
  r.observe([{ id: 'other', kind: 'shell' }]);
  r.observe([s]);
  assert.deepEqual(r.observe([{ id: 'other', kind: 'shell' }]), []);
  const [e] = r.observe([{ id: 'other', kind: 'shell' }]);
  assert.deepEqual([e.line.outcome, e.line.by, e.line.task, e.closed], ['closed', 'você, na aba', 'TASK#7', true]);
});

test('closing on purpose writes the line at once, undo takes it back, and the facts at the end decide the outcome', async () => {
  const now = clock(at(6, 10, 0));
  const fake = {
    commits: async () => ({ hashes: ['abc1234'], unpushed: [] }),
    pr: async () => ({ state: 'MERGED', ci: 'ok', head: 'feature/x' }),
    task: async () => 'STARTED',
  };
  const r = reporter(tmp(), { now, facts: fake, tokens: async () => 1234 });
  const s = {
    id: 't',
    kind: 'claude',
    title: 'x',
    sessionId: 'a',
    status: 'idle',
    branch: 'feature/x',
    reply: { text: 'PR https://github.com/o/r/pull/3', at: 1, links: [{ url: 'https://github.com/o/r/pull/3', label: 'PR #3 · r' }] },
  };
  const h = r.close(s, 'você, no painel');
  assert.equal(h.line.outcome, 'closed');
  r.undo(h);
  assert.deepEqual(r.store.readDay('2026-12-06'), []);
  const h2 = r.close(s, 'você, no painel');
  await new Promise((done) => setImmediate(done));
  await new Promise((done) => setTimeout(done, 10));
  const line = r.store.find('2026-12-06', h2.line.id);
  assert.deepEqual([line.outcome, line.prs[0].state, line.prs[0].ci, line.commits.hashes, line.tokens], ['done', 'MERGED', 'ok', ['abc1234'], 1234]);
});

test('the history of links.json moves into the day files once, with the outcome the data allows', () => {
  const now = clock(at(9, 12, 0));
  const links = new Links(
    {
      nodes: { n1: { tabId: 'g', name: 'tarefas', manager: true, color: 'blue' } },
      history: [
        {
          id: 'h1',
          at: at(8, 15, 0),
          by: 'gerente tarefas',
          key: 'n2',
          root: 'n1',
          name: 'TASK#1 a',
          task: 'TASK#1',
          state: 'done',
          headline: 'feito',
          why: 'PR #2 mergeado',
          reply: 'ok',
          prs: [{ url: 'https://github.com/o/r/pull/2', label: 'PR #2' }],
          branch: 'b',
          cwd: '/r',
          sessionId: 's1',
          color: 'blue',
        },
        {
          id: 'h2',
          at: at(7, 9, 0),
          by: 'você, na aba',
          key: null,
          root: null,
          name: 'solta',
          task: null,
          state: null,
          headline: '',
          why: '',
          reply: '',
          prs: [],
          branch: '',
          cwd: '',
          sessionId: 's2',
        },
      ],
    },
    now,
  );
  const dir = tmp();
  const r = reporter(dir, { now, links });
  assert.equal(r.migrate(), true);
  assert.deepEqual(links.history, []);
  assert.equal('history' in links.toJSON(), false);
  assert.equal(r.migrate(), false, 'only once');
  const a = r.store.readDay('2026-12-08')[0];
  assert.deepEqual([a.outcome, a.manager, a.mark, a.task, a.note, a.prs[0].state], ['done', 'tarefas', '▲', 'TASK#1', 'PR #2 mergeado. feito', null]);
  assert.equal(r.store.readDay('2026-12-07')[0].outcome, 'legacy');
  assert.match(fs.readFileSync(path.join(dir, '2026-12-07.md'), 'utf8'), /fechada 1\n[\s\S]*— fechada\n/);
  const again = reporter(dir, { now, links: new Links({ history: [{ id: 'h2', at: at(7, 9, 0), name: 'solta', sessionId: 's2', prs: [] }] }, now) });
  again.migrate();
  assert.equal(again.store.readDay('2026-12-07').length, 1, 'a migration cut short does not duplicate lines');
});

test('the Relatórios lane shows one day with its counts, resume per line, and moves day by day', () => {
  const now = at(9, 15, 0);
  const store = new ReportStore(tmp());
  store.add(
    reports.lineOf(
      {
        sessionId: 's1',
        name: 'TASK#3 painel',
        task: { number: 'TASK#3', state: 'FINISHED' },
        root: 'n1',
        goal: 'faz o painel',
        lastReply: 'Pronto.',
        prs: [{ url: 'u', label: 'PR #4 · r', state: 'MERGED' }],
        commits: { hashes: ['a', 'b'], unpushed: ['b'] },
      },
      { end: at(9, 14, 0), outcome: 'done', by: 'você, no painel' },
    ),
  );
  store.add(reports.lineOf({ sessionId: 's2', name: 'outra', root: 'n2' }, { end: at(9, 13, 0), outcome: 'reboot', midTurn: false, rebootAt: at(9, 13, 0) }));
  store.add(reports.lineOf({ sessionId: 's3', name: 'ontem' }, { end: at(8, 10, 0), outcome: 'crash' }));
  const v = reportView.view(store, { now });
  assert.deepEqual([v.count, v.day, v.prevLabel, v.hasNext], ['2', 'hoje · quarta 09/12', '‹ ontem', false]);
  assert.deepEqual(
    v.counts.map((c) => [c.text, c.tone]),
    [
      ['concluiu 1', 'green'],
      ['interrompida 1 (reboot 13:00)', 'red'],
    ],
  );
  const [row] = v.rows;
  assert.deepEqual(
    [row.time, row.badge, row.task, row.title, row.goal, row.reply, row.resume],
    ['14:00', 'concluiu', '#3', 'painel', 'faz o painel', 'Pronto.', `reopen:2026-12-09:${row.resume.split(':')[2]}`],
  );
  assert.deepEqual(
    row.facts.map((f) => f.label),
    ['2 commits, não enviados', 'PR #4 · r (mergeado)', 'TASK#3 (finalizada)'],
  );
  assert.equal(v.rows[1].badge, 'interrompida pelo reboot, ociosa');
  assert.deepEqual(
    reportView.view(store, { now, current: 'n2' }).rows.map((r) => r.title),
    ['outra'],
    'a manager sees its own lines',
  );
  const y = reportView.view(store, { day: '2026-12-08', now });
  assert.deepEqual([y.day, y.rows.map((r) => r.badge), y.hasNext, y.nextLabel], ['ontem · terça 08/12', ['crash'], true, 'hoje ›']);
  assert.deepEqual(reportView.view(store, { day: '2026-12-01', now }).rows, []);
  assert.deepEqual(
    reportView.pickItems(store, now).map((i) => [i.value, i.detail]),
    [
      ['2026-12-09', 'concluiu 1 · interrompida 1 (reboot 13:00)'],
      ['2026-12-08', 'crash 1'],
    ],
  );
  assert.equal(reportView.view(store, { current: ALL, now }).rows.length, 2);
});

test('facts: commits of the branch since the start with the unpushed ones, PR state cached for 3 min, task state from Wiboor', async () => {
  const repo = tmp();
  const git = (...a) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'feature/TASK#1');
  git('config', 'user.email', 'me@x');
  git('config', 'user.name', 'me');
  fs.writeFileSync(path.join(repo, 'a'), '1');
  git('add', 'a');
  git('commit', '-qm', 'one');
  const hash = git('log', '--format=%h', '-1');
  const real = require('child_process');
  const exec = (cmd, args) => new Promise((resolve) => real.execFile(cmd, args, (err, stdout) => resolve({ code: err ? 1 : 0, stdout: String(stdout || '') })));
  let calls = 0;
  const now = clock(at(9, 10, 0));
  const f = facts({
    exec: async (cmd, args) => {
      if (cmd === 'gh') {
        calls++;
        assert.deepEqual(args.slice(-2), ['--json', 'state,mergedAt,statusCheckRollup,headRefName']);
        return {
          code: 0,
          stdout: JSON.stringify({
            state: 'OPEN',
            mergedAt: null,
            statusCheckRollup: [{ status: 'IN_PROGRESS', conclusion: '' }],
            headRefName: 'feature/TASK#1',
          }),
        };
      }
      return exec(cmd, args);
    },
    fetcher: async (url, headers) => {
      assert.deepEqual([url, headers], ['https://w/v1/tasks?search=96435&count=50', { Authorization: 'Bearer k' }]);
      return {
        data: [
          { taskNumber: 964350, type: 'TASK', status: 'FINISHED' },
          { taskNumber: 96435, type: 'TASK', status: 'STARTED' },
        ],
      };
    },
    wiboor: () => ({ base: 'https://w/v1', header: 'Authorization', value: 'Bearer k' }),
    now,
  });
  assert.deepEqual(await f.commits(repo, 'feature/TASK#1', Date.now() - 60 * MIN), { hashes: [hash], unpushed: [hash] });
  assert.equal(await f.commits('/nao/existe', 'x', 1), null);
  assert.deepEqual(await f.pr('https://github.com/o/r/pull/1'), { state: 'OPEN', ci: 'running', head: 'feature/TASK#1' });
  await f.pr('https://github.com/o/r/pull/1');
  now.add(3 * MIN);
  await f.pr('https://github.com/o/r/pull/1');
  assert.equal(calls, 2);
  assert.equal(await f.task('TASK#96435'), 'STARTED');
  const none = facts({ exec, wiboor: () => null, now });
  assert.equal(await none.task('TASK#1'), null, 'without a key the task is no fact');
  const failing = facts({
    exec,
    fetcher: async () => {
      throw new Error('down');
    },
    wiboor: () => ({ base: 'b', header: 'h', value: 'v' }),
    now,
  });
  assert.equal(await failing.task('TASK#1'), null);
});

test('a draft only a hook opened waits for the list like an unseen one; a tab listed then gone, even hibernated, was closed', () => {
  const now = clock(at(6, 10, 0));
  const r = reporter(tmp(), { now });
  r.hook('UserPromptSubmit', { session_id: 'new', prompt: 'oi' }, null);
  const other = { id: 'o', kind: 'shell' };
  r.observe([other]);
  assert.deepEqual(r.observe([other]), [], 'a session the list has not shown yet is not closed on the second read');
  const sleeper = { id: 't', kind: 'claude', title: 'dorme', sessionId: 'z', status: 'ended', hibernated: true };
  r.observe([other, sleeper]);
  r.observe([other]);
  const [e] = r.observe([other]);
  assert.deepEqual([e.line.sessionId, e.line.outcome, e.line.end], ['z', 'closed', now()]);
  assert.equal(r.endedTab('t'), true);
});

test('closing the last tab ends it on the next empty reads', () => {
  const now = clock(at(6, 10, 0));
  const r = reporter(tmp(), { now });
  r.observe([{ id: 't', kind: 'claude', title: 'x', sessionId: 'a', status: 'idle' }]);
  r.observe([]);
  assert.deepEqual(
    r.observe([]).map((e) => e.line.outcome),
    ['closed'],
  );
});

test('the PRs of the reply reach the draft even when the Stop payload carries the reply text', () => {
  const now = clock(at(6, 10, 0));
  const reply = { text: 'PR aberto', at: now() - 5000, links: [{ url: 'https://github.com/o/r/pull/7', label: 'PR #7 · r' }] };
  const r = reporter(tmp(), { now, readReply: () => reply });
  r.hook('UserPromptSubmit', { session_id: 'a', prompt: 'x' }, null);
  r.hook('Stop', { session_id: 'a', last_assistant_message: 'PR aberto: https://github.com/o/r/pull/7' }, null);
  assert.deepEqual(
    r.drafts.a.prs.map((p) => p.url),
    ['https://github.com/o/r/pull/7'],
  );
  assert.equal(r.drafts.a.lastReply, 'PR aberto: https://github.com/o/r/pull/7');
});

test('a close takes the node conversation and folder from the tree; a manager close says so', () => {
  const now = clock(at(6, 10, 0));
  const links = new Links({}, now);
  const g = links.add({ tabId: 'g', name: 'tarefas', manager: true });
  const k = links.add({ tabId: 'w', parent: g, name: 'w' });
  Object.assign(links.nodes[k], { sessionId: 's-w', cwd: '/r' });
  const r = reporter(tmp(), { now, links });
  const { line } = r.close({ id: 'w', kind: 'claude', title: '▲ [S] w', status: 'idle' }, 'gerente tarefas');
  assert.deepEqual([line.sessionId, line.cwd, line.note, line.prs, line.manager], ['s-w', '/r', undefined, [], 'tarefas']);
  assert.equal(reports.outcomeText(line), 'encerrada pelo gerente');
});

test('the token total reads a transcript once even when asked twice at the same time', async () => {
  const { totals } = require('../lib/usage');
  const file = path.join(tmp(), 't.jsonl');
  const row = (id, n) =>
    JSON.stringify({ type: 'assistant', timestamp: new Date().toISOString(), message: { id, usage: { input_tokens: n, output_tokens: 1 } } });
  fs.writeFileSync(file, `${row('m1', 10)}\n${row('m2', 20)}\n${row('m3', 30)}\n`);
  const total = totals(() => file, 50);
  assert.deepEqual(await Promise.all([total('s'), total('s')]), [63, 63]);
  fs.appendFileSync(file, `${row('m4', 40)}\n`);
  assert.equal(await total('s'), 104);
});

test('the sidebar never calls a hibernated tab "encerrada" and links today\'s reports', () => {
  const { sidebar } = require('../lib/tree');
  const links = new Links({}, () => 1);
  const g = links.add({ tabId: 'g', name: 'g', manager: true });
  links.add({ tabId: 'w', parent: g, name: 'w' });
  const sessions = [
    { id: 'g', kind: 'claude', title: 'g', status: 'idle', statusLabel: 'Ocioso' },
    { id: 'w', kind: 'claude', title: 'w', status: 'ended', statusLabel: 'Encerrada', hibernated: true },
    { id: 'x', kind: 'claude', title: 'solta', status: 'ended', statusLabel: 'Encerrada', hibernated: true },
  ];
  const { blocks } = sidebar(links, sessions, { reportsToday: 3 }, at(9, 10, 0));
  const items = blocks.flatMap((b) => b.items || []);
  assert.equal(
    items.some((i) => /Encerrada/.test(i.subtitle || '')),
    false,
  );
  assert.ok(items.some((i) => i.title === 'solta' && i.subtitle === 'Hibernada'));
  assert.ok(items.some((i) => i.title === 'hoje · 3 conversas' && i.action === 'reports:today:show'));
  assert.ok(
    sidebar(links, sessions, {}, at(9, 10, 0))
      .blocks.flatMap((b) => b.items || [])
      .some((i) => i.title === 'hoje · nenhuma conversa'),
  );
});

test('a /clear ends the old conversation without saying the tab closed; a straggler hook does not bring it back', () => {
  const now = clock(at(6, 10, 0));
  const r = reporter(tmp(), { now });
  const tab = (sessionId) => ({ id: 't', kind: 'claude', title: 'x', sessionId, status: 'idle' });
  r.observe([tab('old')]);
  r.hook('SessionEnd', { session_id: 'old', reason: 'clear' }, tab('old'));
  r.observe([tab('new')]);
  const [e] = r.observe([tab('new')]);
  assert.deepEqual([e.line.sessionId, e.line.outcome, e.closed], ['old', 'closed', false]);
  r.hook('Notification', { session_id: 'old', message: 'x' }, null);
  assert.equal(r.drafts.old, undefined);
  assert.equal(r.store.last('old').line.resumedAt.length, 0);
});

test('closing a tab whose conversation already has a line writes no second one; a tab without a draft that goes is still closed', () => {
  const now = clock(at(6, 10, 0));
  const r = reporter(tmp(), { now });
  const dead = { id: 'd', kind: 'claude', title: 'x', sessionId: 'a', status: 'ended', exited: true };
  r.observe([{ ...dead, exited: false, status: 'idle' }]);
  r.observe([dead]);
  assert.equal(r.observe([dead])[0].line.outcome, 'crash');
  const h = r.close(dead, 'você, na limpeza');
  r.undo(h);
  assert.equal(r.store.readDay('2026-12-06').length, 1);
  const other = { id: 'o', kind: 'shell' };
  r.observe([other]);
  assert.deepEqual(r.observe([other]), [], 'the closed tab was already ended');
  const sleeper = { id: 'h', kind: 'claude', title: 'y', sessionId: 'b', status: 'ended', hibernated: true };
  r.store.add(reports.lineOf({ sessionId: 'b' }, { end: at(5, 9, 0), outcome: 'reboot' }));
  r.observe([other, sleeper]);
  r.observe([other]);
  assert.deepEqual(r.observe([other]), [{ line: null, closed: true, key: null }]);
  assert.equal(r.endedTab('h'), true);
});

test('a day file that cannot be written is reported and does not stop the end of the conversation', () => {
  const errors = [];
  const dir = tmp();
  const store = new ReportStore(dir, (e) => errors.push(e.message));
  fs.chmodSync(dir, 0o500);
  try {
    const now = clock(at(6, 10, 0));
    const r = new Reporter({ store, links: () => new Links({}, now), now });
    const { line } = r.close({ id: 't', kind: 'claude', title: 'x', sessionId: 'a' }, 'você, no painel');
    assert.equal(store.readDay('2026-12-06')[0].id, line.id);
    assert.ok(errors.length > 0);
  } finally {
    fs.chmodSync(dir, 0o700);
  }
});

test("a PR is the conversation's own when it created it with gh pr create or a prompt to it cited it; a reply only cites", () => {
  const d = reports.draftOf({ sessionId: 'a' }, 1);
  const url = (n) => `https://github.com/o/r/pull/${n}`;
  assert.equal(reports.applyHook(d, 'UserPromptSubmit', { prompt: `revise ${url(5)} e o https://github.com/o/r/compare/x` }, 2), true);
  reports.addPrs(d, [{ url: url(6) }, { url: url(5) }]);
  const created = reports.applyHook(
    d,
    'PostToolUse',
    {
      tool_name: 'Bash',
      tool_input: { command: "gh pr create --title 'x' --body \"$(cat <<'EOF'\nbody\nEOF\n)\"" },
      tool_response: { stdout: `${url(7)}\n`, stderr: '' },
    },
    3,
  );
  assert.equal(created, true, 'a new own PR is worth saving at once');
  reports.applyHook(d, 'PostToolUse', { tool_name: 'Bash', tool_input: { command: 'gh pr view 8' }, tool_response: { stdout: url(8) } }, 4);
  reports.applyHook(
    d,
    'PostToolUse',
    { tool_name: 'mcp__github__create_pull_request', tool_input: {}, tool_response: [{ type: 'text', text: JSON.stringify({ html_url: url(9) }) }] },
    5,
  );
  reports.applyHook(d, 'UserPromptSubmit', { prompt: `<task-notification>${url(10)}</task-notification>` }, 6);
  reports.applyHook(d, 'UserPromptSubmit', { prompt: `[sessions] w (tabId w) asks: merge ${url(12)}?` }, 7);
  reports.addPrs(d, [{ url: url(6) }], true);
  assert.deepEqual(
    d.prs.map((p) => [p.url.split('/').pop(), Boolean(p.own)]),
    [
      ['5', true],
      ['6', true],
      ['7', true],
      ['9', true],
    ],
  );
  reports.addPrs(d, [{ url: url(11) }]);
  assert.equal(d.prs.find((p) => p.url === url(11)).own, undefined, 'a PR only a reply cited is not its own');
});

test('a PR headed on the branch the conversation had when gh answered stays its own after a checkout', async () => {
  const now = clock(at(6, 10, 0));
  const fake = { commits: async () => null, pr: async () => ({ state: 'OPEN', ci: 'ok', head: 'feature/x' }), task: async () => null };
  const r = reporter(tmp(), { now, facts: fake });
  const s = { id: 't', kind: 'claude', title: 'x', sessionId: 'a', status: 'idle', branch: 'feature/x' };
  r.observe([s]);
  r.takeReply(r.drafts.a, { text: 'PR', at: 1, links: [{ url: 'https://github.com/o/r/pull/3' }] });
  await r.refreshFacts(r.drafts.a);
  r.observe([{ ...s, branch: 'main' }]);
  assert.equal(r.drafts.a.branch, 'main');
  assert.equal(r.drafts.a.prs[0].own, true);
});

test('the reports lane of a manager with nothing today says how many lines other managers have', () => {
  const { view } = require('../lib/report-view');
  const now = Date.parse('2026-12-10T12:00:00');
  const store = { readDay: () => [{ id: 'a', root: 'n17', end: now - 1000, outcome: 'done', by: 'sozinha', goal: '', prs: [] }] };
  const mine = view(store, { current: 'n79', now });
  assert.equal(mine.count, '0');
  assert.equal(mine.empty, 'Nenhuma conversa deste gerente terminou hoje ainda. 1 de outros gerentes: veja em “todas”.');
  assert.equal(view(store, { current: 'n17', now }).count, '1');
});

test('after a reboot the resumed draft keeps what you asked; a prompt you did not type does not replace it', () => {
  const dir = tmp();
  const now = clock(at(10, 9));
  const store = new ReportStore(dir);
  store.add(
    reports.lineOf(
      { sessionId: 's1', name: 'curso 3966', goal: 'faz o questionário', lastPrompt: 'fez o questionario do curso?' },
      { end: at(10, 8), outcome: 'reboot', rebootAt: at(10, 8) },
    ),
  );
  const r = reporter(dir, { now });
  r.hook('UserPromptSubmit', { session_id: 's1', prompt: 'O PC do William reiniciou e esta sessão foi restaurada.' }, null, { byUser: false });
  const d = r.drafts.s1;
  assert.deepEqual([d.lastPrompt, d.goal, d.resumedFrom.outcome], ['fez o questionario do curso?', 'faz o questionário', 'reboot']);
  r.hook('UserPromptSubmit', { session_id: 's1', prompt: 'e o curso 3966 já tem questionário?' }, null, { byUser: true });
  assert.deepEqual([d.lastPrompt, d.resumedFrom], ['e o curso 3966 já tem questionário?', undefined]);
});

test('a draft of 2.1.0 born from a reboot with only the resume prompt heals on load', () => {
  const dir = tmp();
  const store = new ReportStore(dir);
  store.add(reports.lineOf({ sessionId: 's2', name: 'x', lastPrompt: 'gera a transcrição' }, { end: at(10, 8), outcome: 'reboot', rebootAt: at(10, 8) }));
  store.saveLive({ s2: { ...reports.draftOf({ sessionId: 's2' }, at(10, 9)), v: undefined, turns: 1, lastPrompt: 'O PC do William reiniciou…' } });
  const r = reporter(dir, { now: clock(at(10, 10)) });
  assert.deepEqual([r.drafts.s2.lastPrompt, r.drafts.s2.resumedFrom.outcome], ['gera a transcrição', 'reboot']);
  r.hook('UserPromptSubmit', { session_id: 's2', prompt: 'agora corrige o teste X' }, null, { byUser: true });
  r.save();
  const again = reporter(dir, { now: clock(at(10, 11)) });
  assert.equal(again.drafts.s2.lastPrompt, 'agora corrige o teste X', 'the heal runs once: a later restart keeps the prompt you typed');
});
