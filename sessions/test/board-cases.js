'use strict';
// A board with every kind of card, for test/board.test.js and test/layout.test.js: a manager with sessions in each
// state, a loose one, a done whose tab closed and a done of an earlier day.

const { Links } = require('../lib/links');
const { dayOf } = require('../lib/store');

const NOW = Date.parse('2026-12-14T15:00:00');
const START = Date.parse('2026-12-14T09:00:00');
const HOUR = 3600 * 1000;
const LONG = 'um pedido comprido que não cabe numa linha só do cartão estreito de duzentos e vinte pixels de largura, com mais texto';

const pr = (n, state, over = {}) => ({ url: `https://github.com/MatheusPano/maestria-plugins/pull/${n}`, state, ci: 'ok', own: true, ...over });
const rec = (sessionId, over = {}) => ({
  sessionId,
  start: START,
  name: sessionId,
  cwd: '/r',
  prs: [],
  task: null,
  images: [],
  ignore: [],
  past: [],
  asked: '',
  brief: '',
  reply: '',
  lastEventAt: NOW - HOUR,
  stopAt: NOW - HOUR,
  color: 'blue',
  ...over,
});

/** The fake store of lib/store.js the board reads: records, the dones of a day and the earlier days. */
function storeOf(records) {
  const all = Object.fromEntries(records.map((r) => [r.sessionId, r]));
  const day = dayOf;
  return {
    records: all,
    get: (sid) => all[sid] || null,
    doneOn: (d) =>
      Object.values(all)
        .flatMap((r) => [...r.past.map((x) => ({ record: r, done: x, current: false })), ...(r.done ? [{ record: r, done: r.done, current: true }] : [])])
        .filter((x) => day(x.done.at) === d)
        .sort((a, b) => b.done.at - a.done.at),
    unseen: () =>
      Object.values(all)
        .filter((r) => r.done && !r.done.seen)
        .map((r) => ({ record: r, done: r.done, current: true })),
    daysBefore: (d) =>
      [...new Set(Object.values(all).flatMap((r) => [...r.past, ...(r.done ? [r.done] : [])].map((x) => day(x.at))))]
        .filter((x) => x < d)
        .sort()
        .reverse(),
  };
}

function cases() {
  const links = new Links({}, () => NOW);
  const g = links.add({ tabId: 'g', name: 'tarefas', manager: true });
  const tab = (id, over = {}) => ({
    id,
    kind: 'claude',
    title: `▲ [S] ${id}`,
    sessionId: id,
    cwd: '/r',
    status: 'idle',
    startedAt: '2026-12-14T09:00:00',
    ...over,
  });
  const sessions = [
    { id: 'g', kind: 'claude', title: '▲ [G] tarefas', sessionId: 'g', status: 'idle', cwd: '/r' },
    tab('prompt', { status: 'waitingPermission', needsYou: true }),
    tab('question'),
    tab('pr', { branch: 'feature/TASK#96987' }),
    tab('turn', { promptSuggestion: 'roda os testes de novo e me diga o resultado completo' }),
    tab('running', { status: 'tool', backgroundAgents: 1, backgroundCommands: true }),
    tab('proof'),
    tab('mine'),
    { id: 'loose', kind: 'claude', title: 'solta', sessionId: 'loose', status: 'idle', cwd: '/r' },
    { id: 'sh', kind: 'shell', title: 'zsh' },
  ];
  for (const s of sessions.slice(1, 8)) links.add({ tabId: s.id, parent: g, name: s.id });
  const records = [
    rec('g', { reply: 'Despachei as três sessões.' }),
    rec('prompt', { asked: LONG }),
    rec('question', {
      asked: 'escolhe o formato do export',
      reply: 'Fiz as duas versões.\n\nQual você prefere, CSV ou JSON?',
    }),
    rec('pr', {
      team: [
        { id: 'q1', name: LONG, doing: LONG, at: START, heardAt: NOW, endAt: 0 },
        { id: 'q2', name: LONG, doing: LONG, at: START, heardAt: NOW - HOUR, endAt: NOW - HOUR },
      ],
      brief: 'sessions 4.0',
      prs: [pr(60, 'OPEN', { ci: 'running' }), pr(59, 'MERGED', { mergedAt: START + HOUR })],
      task: { number: 'TASK#96987', state: 'STARTED' },
      images: ['/tmp/a.png', '/tmp/b.png'],
    }),
    rec('turn', { asked: 'confere o deploy', reply: 'O deploy subiu e os pods estão prontos.' }),
    rec('running', { asked: 'roda a suíte', busy: true, lastTool: 'npm run check', promptAt: NOW - 5 * 60000, lastEventAt: NOW }),
    rec('proof', {
      asked: 'merge o PR',
      prs: [pr(58, 'MERGED', { mergedAt: START + HOUR })],
      task: { number: 'TASK#1', state: 'FINISHED', finishedAt: START - 30 * 24 * HOUR },
    }),
    rec('mine', { asked: 'limpa os logs', done: { at: NOW - 2 * HOUR, by: 'you', text: 'marcado por você', seen: NOW - 2 * HOUR } }),
    rec('loose', { reply: 'Ok.' }),
    rec('closed', {
      name: 'fechada',
      asked: 'faz X',
      reply:
        'Fiz o merge do PR e o deploy subiu. ' +
        'Os pods novos responderam ao teste de fumaça sem erro. '.repeat(3) +
        '\n\n- Falta cadastrar a chave em produção.',
      done: { at: NOW - 3 * HOUR, by: 'fact', text: 'PR #57 mergeado', key: 'pr:x' },
      prs: [pr(57, 'MERGED')],
    }),
    rec('missed', {
      name: 'não vista',
      reply: 'O custo real é R$ 40 por TB.',
      task: { number: 'TASK#98164', state: 'FINISHED' },
      done: { at: NOW - 24 * HOUR, by: 'fact', text: 'TASK#98164 finalizada', key: 'task:TASK#98164' },
    }),
    rec('read', { name: 'já vista', done: { at: NOW - 25 * HOUR, by: 'fact', text: 'TASK#6 finalizada', seen: NOW - 20 * HOUR } }),
    rec('yesterday', { name: 'ontem', past: [{ at: NOW - 26 * HOUR, by: 'fact', text: 'TASK#5 finalizada' }] }),
  ];
  return { links, g, sessions, store: storeOf(records), records, NOW, LONG };
}

module.exports = { cases, storeOf, rec, pr, NOW, START, HOUR };
