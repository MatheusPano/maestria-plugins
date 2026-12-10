'use strict';
// Every card variant and column of the board at its worst for width: long titles, long words, many PRs, every reason and
// every button. test/layout.test.js lays them out at the 220 px column.

const { Links } = require('../lib/links');
const { board, ALL } = require('../lib/cards');
const reports = require('../lib/reports');
const reportView = require('../lib/report-view');
const { sidebar } = require('../lib/tree');

const NOW = Date.parse('2026-12-09T12:00:00');
const min = (m) => NOW - m * 60000;
const LONG = 'api-de-pagamentos-recorrentes-com-um-nome-bem-comprido-que-nao-cabe-em-lugar-nenhum';
const WORDS = 'texto com muitas palavras que precisa quebrar em varias linhas quando o espaco acaba de vez';
const PR = (n, state, ci) => ({ url: `https://github.com/MatheusPano/maestria-plugins/pull/${n}`, label: `PR #${n}`, state, ci, own: true });

/** [name, session, facts, ui flags]: one per card variant. */
const VARIANTS = [
  ['prompt', { status: 'waitingPermission', needsYou: true }, { lastPrompt: LONG }],
  ['continue', { interrupted: { cause: 'reboot', at: min(3), text: `interrompida pelo reboot de 05/12 12:39 — continuar? ${LONG}` } }, { lastPrompt: WORDS }],
  ['error', {}, { error: { text: `${LONG} ${WORDS}`, at: min(2) }, lastPrompt: WORDS }],
  [
    'pr',
    { branch: `feature/TASK#96437-${LONG}` },
    {
      prs: [PR(149, 'OPEN', 'running'), PR(150, 'MERGED', 'ok'), PR(151, 'CLOSED', 'failed'), PR(15200, 'OPEN', 'none')],
      commits: { hashes: Array(120).fill('a'), unpushed: Array(37).fill('a') },
      lastPrompt: LONG,
    },
  ],
  ['done', {}, { task: { number: 'TASK#96437', state: 'FINISHED' }, lastPrompt: WORDS }],
  ['question', { reply: { text: `${WORDS}\n${LONG}?`, at: min(9) } }, { lastPrompt: LONG }],
  ['turn', { reply: { text: `## ${LONG}\n${WORDS}`, at: min(12) } }, { lastPrompt: LONG }],
  ['running', { status: 'tool', activity: { lastTool: `npm test -- ${LONG}` } }, { lastPrompt: LONG, promptAt: min(1) }],
  ['behind', { backgroundAgents: 12, backgroundCommands: true }, { lastPrompt: WORDS }],
  ['writing', { reply: { text: WORDS, at: min(4) }, promptSuggestion: `${LONG} ${WORDS}` }, { lastPrompt: WORDS }, { writing: true, images: 3 }],
  ['answering', { status: 'waitingAnswer', needsYou: true }, { lastPrompt: WORDS }, { writing: true }],
  ['hibernated', { hibernated: true, status: 'ended', reply: { text: LONG, at: min(40) } }, {}],
  ['fresh', { status: 'ready' }, {}],
  ['pending', { status: 'waitingAnswer', needsYou: true }, { lastPrompt: WORDS }, { pending: true }],
];

/** The board with every variant under one manager, its columns and cards; the titles are long, with the task number. */
function cases() {
  const l = new Links({}, () => NOW);
  const g = l.add({ tabId: 'g', name: `gerente ${LONG}`, manager: true });
  const ui = { writing: {}, clears: {}, images: {}, staleMs: 24 * 3600 * 1000, showStale: true };
  const sessions = [{ id: 'g', kind: 'claude', title: 'g', status: 'tool' }];
  for (const [name, extra, facts, flags = {}] of VARIANTS) {
    const k = l.add({ tabId: name, parent: g, name });
    if (flags.writing) ui.writing[k] = true;
    if (flags.images) ui.images[k] = flags.images;
    if (flags.pending) l.nodes[k].pending = [{ text: WORDS, at: min(1) }];
    sessions.push({
      id: name,
      kind: 'claude',
      title: `▲ [S] TASK#96437 ${name} ${LONG}`,
      status: 'idle',
      sessionId: `s-${name}`,
      cwd: '/r',
      ...extra,
      facts: { prs: [], lastEventAt: min(5), ...facts },
    });
  }
  sessions.push({
    id: 'stale',
    kind: 'claude',
    title: `${LONG} parada`,
    status: 'idle',
    sessionId: 's-stale',
    reply: { text: WORDS, at: min(60 * 30) },
    facts: { prs: [PR(7, 'OPEN', 'ok')], lastEventAt: min(60 * 30) },
  });
  l.add({ tabId: 'stale', parent: g, name: 'stale' });
  const b = board(l, g, sessions, ui, NOW);
  const all = board(l, ALL, sessions, ui, NOW);
  return { board: b, all, cols: [...b.cols, ...all.cols], variants: VARIANTS.map((v) => v[0]) };
}

/** The Relatórios lane of a day with one line per outcome, every field at its longest. */
function reportsLane() {
  const lines = Object.keys(reports.OUTCOMES).map((outcome, i) => {
    const draft = {
      ...reports.draftOf(
        { sessionId: `s-${outcome}`, tabId: `t-${outcome}`, name: `TASK#96437 ${outcome} ${LONG}`, cwd: '/r', branch: `feature/${LONG}` },
        min(300),
      ),
      goal: `${LONG} ${WORDS}`,
      lastReply: `${WORDS} ${LONG}`,
      prs: [PR(149, 'OPEN', 'running'), PR(150, 'MERGED', 'ok')],
      task: { number: 'TASK#96437', state: 'STARTED' },
      commits: { hashes: Array(42).fill('a'), unpushed: ['a'] },
      manager: `gerente ${LONG}`,
      mark: '▲',
    };
    return {
      ...reports.lineOf(draft, { end: min(i * 10), outcome, midTurn: i % 2 === 0, rebootAt: min(i), by: `você, removendo o gerente ${LONG}` }),
      resumedAt: [min(1), min(2)],
    };
  });
  return reportView.view({ readDay: () => lines }, { now: NOW });
}

/** The side bar with three levels of managers and every row kind at its longest: each Sua vez reason, Rodando, stale, closed, cut. */
function treeRows() {
  const l = new Links({}, () => NOW);
  const g = l.add({ tabId: 'g', name: `gerente ${LONG}`, manager: true });
  const sub = l.add({ tabId: 'sub', parent: g, name: `sub ${LONG}`, manager: true });
  const deep = l.add({ tabId: 'deep', parent: sub, name: `deep ${LONG}`, manager: true });
  const sessions = [
    { id: 'g', kind: 'claude', title: `▲ [G] gerente ${LONG}`, status: 'tool' },
    { id: 'sub', kind: 'claude', title: `▲ [S] sub ${LONG}`, status: 'idle', sessionId: 's-sub' },
    { id: 'deep', kind: 'claude', title: `▲ [S] deep ${LONG}`, status: 'idle', sessionId: 's-deep' },
  ];
  for (const [name, extra, facts] of VARIANTS) {
    l.add({ tabId: name, parent: deep, name });
    sessions.push({
      id: name,
      kind: 'claude',
      title: `▲ [S] TASK#96439 ${name} ${LONG}`,
      status: 'idle',
      sessionId: `s-${name}`,
      cwd: '/r',
      ...extra,
      facts: { prs: [], lastEventAt: min(59), ...facts },
    });
  }
  l.add({ tabId: 'stale', parent: deep, name: 'stale' });
  sessions.push({
    id: 'stale',
    kind: 'claude',
    title: `${LONG} parada`,
    status: 'idle',
    sessionId: 's-stale',
    reply: { text: WORDS, at: min(60 * 24 * 40) },
    facts: { prs: [PR(7, 'OPEN', 'ok')], lastEventAt: min(60 * 24 * 40) },
  });
  l.add({ tabId: 'gone', parent: deep, name: `fechada ${LONG}` });
  l.nodes[l.add({ tabId: 'cut', parent: deep, name: `cortada ${LONG}` })].busy = true;
  const ui = { staleMs: 24 * 3600 * 1000, unfoldedStale: { [deep]: true }, parked: 12345, closeDays: 7, reportsToday: 1234 };
  sessions.push({ id: 'loose', kind: 'claude', title: `solta ${LONG}`, status: 'waitingPermission', statusLabel: WORDS });
  return { blocks: sidebar(l, sessions, ui, NOW).blocks, variants: VARIANTS.map((v) => v[0]) };
}

module.exports = { cases, reportsLane, treeRows, LONG, WORDS, NOW };
