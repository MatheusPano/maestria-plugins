'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Links } = require('../lib/links');
const { ALL, board, detail, managers, panel, taskOf, cardData } = require('../lib/cards');

const NOW = Date.parse('2026-11-09T12:00:00');
const min = (m) => NOW - m * 60000;
const PR = (n, state, ci = 'none') => ({ url: `https://github.com/o/r/pull/${n}`, label: `PR #${n} · r`, state, ci, own: true });

function setup() {
  const l = new Links({}, () => NOW);
  const g = l.add({ tabId: 'g', name: 'gerente', manager: true });
  const kid = (tabId) => l.add({ tabId, parent: g, name: tabId });
  return { l, g, kid };
}

const s = (id, extra = {}, facts = null) => ({
  id,
  kind: 'claude',
  title: id,
  status: 'idle',
  sessionId: `s-${id}`,
  ...(facts ? { facts: { prs: [], lastEventAt: min(30), ...facts } } : {}),
  ...extra,
});
const cols = (b) => Object.fromEntries(b.cols.map((c) => [c.state, c.cards]));
const titles = (list) => list.map((c) => c.title);

test('the panel sends the rfw library and the manager title, with two columns: Sua vez and Rodando', () => {
  const { l, g } = setup();
  const p = panel(l, g, [{ id: 'g', title: '▲ gerente' }], 'widget root = Text();', {}, NOW);
  assert.equal(p.title, 'painel · gerente');
  assert.deepEqual(p.rfw, { library: 'widget root = Text();', root: 'root' });
  assert.deepEqual(
    p.data.cols.map((c) => [c.state, c.title, c.isEmpty]),
    [
      ['yours', 'Sua vez', true],
      ['running', 'Rodando', true],
    ],
  );
  for (const c of p.data.cols) assert.doesNotMatch(c.title, /\?/);
});

test('the column comes from facts: the tab status and the hooks', () => {
  const { l, g, kid } = setup();
  for (const t of ['a', 'b', 'c']) kid(t);
  const sessions = [s('g'), s('a', { status: 'tool' }), s('b', { reply: { text: 'Feito.', at: min(2) } }), s('c', { status: 'tool' })];
  const c = cols(board(l, g, sessions, {}, NOW));
  assert.deepEqual([titles(c.yours), titles(c.running)], [['b'], ['a', 'c']]);
  const b = c.yours[0];
  assert.deepEqual([b.badge, b.reason, b.said, b.saidLabel], ['Sua vez', 'terminou o turno', 'Feito.', 'respondeu']);
});

test('Sua vez: red reasons first, longest wait first; calm ones at the end, newest first, out of the red count', () => {
  const { l, g, kid } = setup();
  for (const t of ['q', 'turn', 'old-pr', 'new-pr', 'ask', 'run']) kid(t);
  const sessions = [
    s('g'),
    s('q', { reply: { text: 'Sigo com o B?', at: min(50) } }),
    s('turn', { reply: { text: 'Feito.', at: min(5) } }),
    s('old-pr', { reply: { text: 'PR aberto', at: min(40) } }, { prs: [PR(1, 'OPEN', 'ok')] }),
    s('new-pr', { reply: { text: 'PR aberto', at: min(10) } }, { prs: [PR(2, 'OPEN', 'failed')] }),
    s('ask', { status: 'waitingPermission', needsYou: true }, { lastEventAt: min(20) }),
    s('run', { status: 'tool' }, { promptAt: min(3) }),
  ];
  const b = board(l, g, sessions, {}, NOW);
  const yours = b.cols[0];
  assert.deepEqual(titles(yours.cards), ['q', 'old-pr', 'ask', 'new-pr', 'turn']);
  assert.deepEqual(
    yours.cards.map((c) => [c.red, c.badgeTone]),
    [
      [true, 'red'],
      [true, 'red'],
      [true, 'red'],
      [true, 'red'],
      [false, 'faint'],
    ],
  );
  assert.deepEqual([yours.count, yours.calm, b.cols[1].count], ['4', '1', '1']);
  assert.deepEqual(
    yours.cards.map((c) => c.reason),
    ['precisa de você: “Sigo com o B?”', 'revisar/mergear PR #1', 'permissão na aba', 'revisar/mergear PR #2', 'terminou o turno'],
  );
  assert.equal(b.cols[1].cards[0].elapsed, 'há 3 min');
  assert.equal(managers(l, sessions, g)[1].waiting, '4');
});

test('layout D: you asked, the reason only in Sua vez, what it answered or does now, branch, commits and PRs with CI', () => {
  const { l, g, kid } = setup();
  const k = kid('w');
  const r = kid('r');
  const facts = {
    lastPrompt: 'roda os testes de novo',
    prs: [PR(149, 'OPEN', 'running'), PR(150, 'MERGED', 'ok')],
    commits: { hashes: ['a', 'b', 'c'], unpushed: ['c'] },
  };
  const sessions = [
    s('g'),
    s(
      'w',
      { title: '▲ [S] TASK#95420 relatório de vendas', branch: 'feature/TASK#95420', reply: { text: '## Pronto\nAjustei o separador.', at: min(4) } },
      facts,
    ),
    s('r', { status: 'tool', branch: 'main', activity: { lastTool: 'npm test -- export' } }, { lastPrompt: 'faz o export' }),
  ];
  const c = cols(board(l, g, sessions, {}, NOW));
  const w = c.yours[0];
  assert.deepEqual(
    [w.key, w.task, w.title, w.asked, w.hasReason, w.reason, w.saidLabel, w.said, w.branch, w.commits, w.prs.map((p) => [p.label, p.ci, p.act])],
    [
      k,
      '#95420',
      'relatório de vendas',
      'roda os testes de novo',
      true,
      'revisar/mergear PR #149',
      'respondeu',
      'Pronto Ajustei o separador.',
      'feature/TASK#95420',
      '3 commits, 1 sem push',
      [
        ['#149', 'running', 'fpr:w:0'],
        ['#150 mergeado', 'ok', 'fpr:w:1'],
      ],
    ],
  );
  assert.deepEqual([w.writing, w.boxAct, w.canWrite, w.acts.go, w.acts.detail], [true, `message:${k}`, true, 'focus:w', `detail:${k}`]);
  const run = c.running[0];
  assert.deepEqual(
    [run.key, run.badge, run.hasReason, run.saidLabel, run.said, run.branch, run.hasFooter, run.writing],
    [r, 'Rodando', false, 'agora', 'npm test -- export', '', false, true],
  );
});

test('the buttons: continue on a cut conversation, answer a prompt from the tree, nothing to type into a loose tab at a prompt', () => {
  const { l, kid } = setup();
  const k = kid('p');
  const cut = s('cut', { interrupted: { cause: 'reboot', at: min(1), text: 'interrompida pelo reboot de 09/11 11:59 — continuar?' } });
  const sessions = [
    s('g'),
    s('p', { status: 'waitingAnswer', needsYou: true }),
    cut,
    s('loose', { status: 'waitingPermission', needsYou: true }),
    s('sleep', { hibernated: true, status: 'ended', reply: { text: 'ok', at: min(9) } }),
  ];
  const all = Object.fromEntries(cols(board(l, ALL, sessions, {}, NOW)).yours.map((c) => [c.title, c]));
  assert.deepEqual(
    [all.cut.canContinue, all.cut.acts.continue, all.cut.menu.map((m) => m.action)],
    [true, 'continue:@cut', ['wake:@cut', 'nocontinue:@cut', 'close:@cut'].filter((a) => a !== 'wake:@cut')],
  );
  assert.deepEqual(
    [all.p.asks, all.p.boxAct, all.p.canPaste, all.p.boxHint],
    [true, `answer:${k}`, false, 'responda aqui: vai para a aba quando ela sair da pergunta'],
  );
  assert.deepEqual([all.loose.canWrite, all.loose.asks], [false, true]);
  assert.deepEqual(
    all.sleep.menu.map((m) => m.action),
    ['wake:@sleep', 'close:@sleep'],
  );
  assert.equal(
    all.p.menu.some((m) => m.action.startsWith('close:')),
    false,
    'a tab at a prompt is not closable',
  );
});

test('every open Claude conversation, under a manager or not; shells and ended tabs stay out', () => {
  const { l, kid } = setup();
  kid('w');
  const sessions = [
    s('g', { reply: { text: 'coordenando', at: NOW } }),
    s('w', { status: 'tool' }),
    s('p', { title: 'pergunta', status: 'waitingAnswer', needsYou: true }),
    s('f', { title: 'feita', reply: { text: '## Pronto\nPR aberto', at: NOW } }),
    s('v', { title: 'vazia', status: 'ready' }),
    { id: 'sh', kind: 'shell', title: 'zsh', status: 'unknown' },
    s('x', { title: 'fechada', exited: true }),
    s('e', { title: 'encerrada', status: 'ended' }),
  ];
  const b = board(l, ALL, sessions, {}, NOW);
  const c = cols(b);
  assert.deepEqual(titles(c.yours), ['pergunta', 'g', 'feita', 'vazia']);
  assert.deepEqual(titles(c.running), ['w']);
  const feita = c.yours.find((x) => x.title === 'feita');
  assert.deepEqual([feita.key, feita.said, feita.color, feita.acts.detail], ['@f', 'Pronto PR aberto', 0xff8b8b8b, 'focus:f']);
  assert.equal(c.yours.find((x) => x.title === 'vazia').reason, 'esperando o primeiro pedido');
  assert.deepEqual([b.name, b.canTell, b.managerTab, b.total], ['todas as sessões', false, '', '5 sessões']);
  const chips = managers(l, sessions, ALL);
  assert.deepEqual(
    chips.map((m) => [m.name, m.active, m.waiting]),
    [
      ['todas', true, '1'],
      ['gerente', false, ''],
    ],
  );
});

test('a closed tab of the tree is not on the board: its end is in the reports', () => {
  const { l, g, kid } = setup();
  kid('gone');
  kid('live');
  const b = board(l, g, [s('g'), s('live', { status: 'tool' })], {}, NOW);
  assert.deepEqual([titles(cols(b).yours), titles(cols(b).running), b.total], [[], ['live'], '1 sessão']);
});

test('the stale group folds Sua vez past the limit; it opens and closes', () => {
  const { l, g, kid } = setup();
  kid('old');
  kid('new');
  const sessions = [
    s('g'),
    s('old', { reply: { text: 'feito', at: min(30 * 60) } }, { prs: [PR(1, 'OPEN')] }),
    s('new', { reply: { text: 'feito', at: min(5) } }, { prs: [PR(2, 'OPEN')] }),
  ];
  const day = 24 * 3600 * 1000;
  const folded = board(l, g, sessions, { staleMs: day }, NOW).cols[0];
  assert.deepEqual([folded.count, titles(folded.cards), folded.stale, folded.staleCards.length], ['1', ['new'], '1 parada há mais de 1 dia', 0]);
  const open = board(l, g, sessions, { staleMs: day, showStale: true }, NOW).cols[0];
  assert.deepEqual([open.stale, titles(open.staleCards)], ['esconder as paradas', ['old']]);
});

test('the write box is always there, with the suggestion as its placeholder, and the big editor opens on the same field id', () => {
  const { l, g, kid } = setup();
  const k = kid('w');
  const sessions = [s('g'), s('w', { reply: { text: 'feito', at: min(2) }, promptSuggestion: 'roda os testes' })];
  const plain = cols(board(l, g, sessions, {}, NOW)).yours[0];
  assert.deepEqual([plain.writing, plain.boxHint, plain.hasSuggestion], [true, 'sugestão: roda os testes', true]);
  const open = cols(board(l, g, sessions, { clears: { [k]: 2 } }, NOW)).yours[0];
  assert.deepEqual(
    [open.writing, open.input, open.clear, open.suggestion, open.acts.expandAnswer],
    [true, `answer-${k}`, 2, 'roda os testes', `expand:answer:${k}`],
  );
  const ed = board(l, g, sessions, { expanded: `answer:${k}` }, NOW).editor;
  assert.deepEqual(
    [ed.show, ed.input, ed.submit, ed.paste, ed.canPaste, ed.title],
    [true, `answer-${k}`, `message:${k}`, `paste:${k}`, true, 'mensagem para w'],
  );
  const tell = board(l, g, sessions, { expanded: `tell:${g}` }, NOW);
  assert.deepEqual([tell.editor.show, tell.editor.input, tell.canTell], [true, `tell-${g}`, false]);
  assert.equal(board(l, g, [sessions[1]], { expanded: `tell:${g}` }, NOW).editor.show, false, 'no tell editor while the manager tab is closed');
});

test('the open card shows the whole last prompt and reply, and where the session lives', () => {
  const { l, kid } = setup();
  const k = kid('w');
  const long = `${'faz isso e aquilo '.repeat(30)}fim`;
  const sessions = [
    s(
      'w',
      {
        cwd: '/r',
        branch: 'feature/x',
        reply: { text: '# Pronto\nlinha 1\nlinha 2', at: min(1) },
        activity: { prompts: 3, tools: 9, touched: ['/r/a/b/c.js'] },
      },
      { lastPrompt: long.slice(0, 300), fullPrompt: long },
    ),
  ];
  const d = detail(l, k, sessions, {}, NOW);
  assert.deepEqual([d.asked, d.reply, d.replyLabel, d.title], [long, 'Pronto\nlinha 1\nlinha 2', 'RESPONDEU', 'w']);
  assert.deepEqual(
    d.info.map((i) => i.k),
    ['Aba', 'Branch', 'Pasta', 'Atividade'],
  );
  assert.deepEqual(d.touched, ['b/c.js']);
  assert.equal(detail(l, k, [], {}, NOW), null, 'a closed tab has no card');
});

test('the task number comes from the title or the branch', () => {
  assert.equal(taskOf({ title: 'TASK#12 x' }), 'TASK#12');
  assert.equal(taskOf({ title: 'x', branch: 'hotfix/bug#7' }), 'BUG#7');
  assert.equal(taskOf({ title: 'x' }), null);
});

test('no card label carries a question mark: the state is Rodando or Sua vez', () => {
  const { l } = setup();
  const sessions = [s('a', { status: 'tool' }), s('b', { reply: { text: 'Qual?', at: NOW } }), s('c', { status: 'waitingAnswer' })];
  for (const c of cols(board(l, ALL, sessions, {}, NOW)).yours.concat(cols(board(l, ALL, sessions, {}, NOW)).running)) {
    assert.ok(['Rodando', 'Sua vez'].includes(c.badge));
    assert.doesNotMatch(c.badge, /\?/);
  }
  assert.equal(cardData({ key: '@a', node: { free: true }, session: s('a', { status: 'tool' }) }, { clears: {}, writing: {} }, NOW).badge, 'Rodando');
});
