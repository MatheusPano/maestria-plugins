'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Links } = require('../lib/links');
const { sidebar } = require('../lib/tree');
const { board, panel } = require('../lib/cards');
const cleanup = require('../lib/cleanup');
const manager = require('../lib/manager');

const NOW = Date.parse('2026-12-01T12:00:00Z');
const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;

/** A manager with one fresh session waiting on you (an open PR), two waiting for days, one running and one closed tab. */
function tree() {
  const l = new Links({}, () => NOW);
  const g = l.add({ tabId: 'g', name: 'Bootcamp', manager: true });
  const kid = (tabId, name, card) => {
    const k = l.add({ tabId, parent: g, name });
    if (card) l.nodes[k].card = { bullets: [], action: null, proof: null, at: card.since, ...card };
    return k;
  };
  const k = {
    fresh: kid('fresh', 'fresca', { state: 'needs_you', headline: 'revise o PR', since: NOW - HOUR }),
    old1: kid('old1', 'velha 1', { state: 'needs_you', headline: 'merge?', since: NOW - 130 * HOUR }),
    old2: kid('old2', 'velha 2', { state: 'needs_you', headline: 'decida', since: NOW - 424 * HOUR }),
    run: kid('run', 'rodando', { state: 'working', headline: 'testes', since: NOW - 10 * 60000 }),
    gone: kid('gone', 'fechada', null),
  };
  const since = { fresh: NOW - HOUR, old1: NOW - 130 * HOUR, old2: NOW - 424 * HOUR };
  const facts = (id) => ({ prs: [{ url: `https://github.com/o/r/pull/${id.length}`, state: 'OPEN', ci: 'ok', own: true }], stopAt: since[id], lastEventAt: since[id] });
  const sessions = [
    { id: 'g', kind: 'claude', title: '▲ [G] Bootcamp', status: 'idle', sessionId: 's-g', reply: { text: 'Abri as sessões.', at: NOW - 2 * HOUR } },
    ...['fresh', 'old1', 'old2'].map((id) => ({ id, kind: 'claude', title: id, status: 'idle', sessionId: `s-${id}`, facts: facts(id) })),
    { id: 'run', kind: 'claude', title: 'run', status: 'tool', sessionId: 's-run' },
  ];
  return { l, g, k, sessions };
}

test('sidebar: sessions waiting past the limit leave the red count and the badge for a folded "paradas" row', () => {
  const { l, g, k, sessions } = tree();
  const before = sidebar(l, sessions, {}, NOW);
  assert.equal(before.badge, '3', 'no limit, all count');
  const { blocks, badge } = sidebar(l, sessions, { staleMs: DAY }, NOW);
  assert.equal(badge, '1');
  const items = blocks[1].items;
  assert.equal(items[0].subtitle, '1 precisa de você · 1 rodando · 1 sem pendência · 2 paradas');
  assert.equal(items[0].meta, '1');
  const fold = items.find((i) => i.action === `foldstale:${g}`);
  assert.equal(fold.title, '2 paradas há mais de 1 dia');
  assert.equal(items.some((i) => i.title === 'old1'), false, 'folded by default');
  const open = sidebar(l, sessions, { staleMs: DAY, unfoldedStale: { [g]: true } }, NOW).blocks[1].items;
  assert.deepEqual(open.filter((i) => i.title.startsWith('old')).map((i) => i.title), ['old1', 'old2']);
  assert.equal(open.find((i) => i.action === `foldstale:${g}`).title, 'esconder as paradas');
  assert.ok(k.fresh);
});

test('sidebar: the manager menu renames, cleans its stale sessions and removes; a sub-manager keeps "tirar da árvore"', () => {
  const { l, g, sessions } = tree();
  const sub = l.add({ tabId: 'sub', parent: g, name: 'sub', manager: true });
  l.add({ tabId: 'neta', parent: sub, name: 'neta' });
  const items = sidebar(l, sessions, {}, NOW).blocks[1].items;
  assert.deepEqual(items[0].menu.map((m) => m.action), [`panel:${g}`, `mrename:${g}`, `mclean:${g}`, `mremove:${g}`]);
  const subRow = items.find((i) => i.title === 'sub');
  assert.deepEqual(subRow.menu.map((m) => m.action), [`resume:${sub}`, `panel:${sub}`, `unlink:${sub}`]);
  const closed = sidebar(l, sessions.filter((s) => s.id !== 'g'), {}, NOW).blocks[1].items[0];
  assert.equal(closed.menu[0].action, `resume:${g}`);
});

test('panel: stale cards leave "Sua vez" and the manager chip, behind a row that unfolds them', () => {
  const { l, g, sessions } = tree();
  const col = (data) => data.cols.find((c) => c.state === 'yours');
  const folded = col(board(l, g, sessions, { staleMs: DAY }, NOW));
  assert.deepEqual([folded.count, folded.cards.map((c) => c.title), folded.stale, folded.staleCards.length], ['1', ['fresh'], '2 paradas há mais de 1 dia', 0]);
  const open = col(board(l, g, sessions, { staleMs: DAY, showStale: true }, NOW));
  assert.deepEqual([open.stale, open.staleCards.map((c) => c.title)], ['esconder as paradas', ['old2', 'old1']], 'the longest red wait first');
  const off = col(board(l, g, sessions, {}, NOW));
  assert.deepEqual([off.count, off.stale], ['3', '']);
  const chips = panel(l, g, sessions, '', { staleMs: DAY }, NOW).data.managers;
  assert.deepEqual(chips.map((c) => c.waiting), ['1', '1']);
  assert.equal(board(l, g, sessions, { staleMs: 6 * HOUR }, NOW).cols[0].stale, '2 paradas há mais de 6 h');
});

test('a live prompt is never stale however old the last event; a fresh turn leaves the paradas group', () => {
  const { l, g, sessions } = tree();
  const asking = sessions.map((s) => (s.id === 'old1' ? { ...s, status: 'waitingAnswer', needsYou: true } : s));
  const col = board(l, g, asking, { staleMs: DAY }, NOW).cols[0];
  assert.deepEqual([col.count, col.stale], ['2', '1 parada há mais de 1 dia']);
  assert.equal(sidebar(l, asking, { staleMs: DAY }, NOW).badge, '2');
  const fresh = sessions.map((s) => (s.id === 'old2' ? { ...s, reply: { text: 'Rebase feito.', at: NOW - HOUR } } : s));
  assert.equal(board(l, g, fresh, { staleMs: DAY }, NOW).cols[0].stale, '1 parada há mais de 1 dia', 'a reply today is not stale');
});

test('one manager\'s cleanup: only its tabs, and tabs at rest (not only hibernated ones) come', () => {
  const { l, sessions } = tree();
  const touched = { fresh: NOW - HOUR, old1: NOW - 130 * HOUR, old2: NOW - 424 * HOUR, run: NOW - 200 * HOUR };
  const other = { id: 'x', kind: 'claude', title: 'de fora', status: 'idle', hibernated: true, sessionId: 's-x' };
  touched.x = NOW - 300 * HOUR;
  const opts = (within) => ({ idle: '1d', now: NOW, within, touched: (s) => touched[s.id] || null });
  const all = [...sessions, other];
  assert.deepEqual(cleanup.candidates(l, all, opts(null)).map((c) => c.tabId), ['x'], 'no scope, only hibernated ones');
  const within = new Set(['fresh', 'old1', 'old2', 'run', 'gone']);
  const mine = cleanup.candidates(l, all, opts(within));
  assert.deepEqual(mine.map((c) => [c.tabId, c.group]), [['old2', 'open'], ['old1', 'open']], 'the running, the recent and the outside one stay');
  const asking = [...all.filter((s) => s.id !== 'old1'), { id: 'old1', kind: 'claude', title: 'old1', status: 'waitingAnswer', needsYou: true, sessionId: 's-old1' }];
  assert.equal(cleanup.candidates(l, asking, opts(within)).some((c) => c.tabId === 'old1'), false, 'a tab at a prompt would lose its pending call: it stays');
});

test('removing a manager: closes what rests, releases what runs, drops what is closed; the confirmation says so', () => {
  const { l, g, k, sessions } = tree();
  const p = manager.plan(l, g, sessions);
  assert.deepEqual(p.close.map((x) => x.key), [g, k.fresh, k.old1, k.old2]);
  assert.deepEqual(p.release.map((x) => x.key), [k.run]);
  assert.deepEqual(p.drop.map((x) => x.key), [k.gone]);
  const c = manager.choices(l, g, p);
  assert.equal(c.title, 'remover o gerente Bootcamp');
  assert.deepEqual(c.items.map((i) => i.value), ['close', 'release', 'cancel']);
  assert.deepEqual(c.items.slice(0, 2).map((i) => i.label), ['fechar Bootcamp e as 5 sessões dele', 'soltar as 5 sessões da árvore e tirar o gerente']);
  assert.match(c.items[0].detail, /1 rodando ou com pergunta na aba fica aberta, fora da árvore/);
  manager.drop(l, g);
  assert.deepEqual(l.nodes, {});
});
