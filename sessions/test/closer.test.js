'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Links } = require('../lib/links');
const closer = require('../lib/closer');

const NOW = Date.parse('2026-12-09T15:00:00Z');
const MIN = 60 * 1000;
const PR = (n, state) => ({ url: `https://github.com/o/r/pull/${n}`, label: `#${n}`, state, ci: 'ok', own: true });
const merged = { prs: [PR(1, 'MERGED')], stopAt: NOW - 5 * MIN, lastEventAt: NOW - 5 * MIN };
const finished = { prs: [], task: { number: 'TASK#7', state: 'FINISHED' }, stopAt: NOW - 5 * MIN, lastEventAt: NOW - 5 * MIN };

function setup() {
  const l = new Links({}, () => 0);
  const g = l.add({ tabId: 'g', name: 'maestria', manager: true });
  const s = (id, facts, extra = {}) => ({
    id,
    kind: 'claude',
    title: id,
    status: 'idle',
    sessionId: `s-${id}`,
    startedAt: new Date(NOW - 60 * MIN).toISOString(),
    facts,
    ...extra,
  });
  return { l, g, s };
}

test('closes only a conversation that concluded by fact, resting, out of focus and off screen', () => {
  const { l, g, s } = setup();
  for (const t of ['pr', 'task', 'dorme', 'solta']) if (t !== 'solta') l.add({ tabId: t, parent: g, name: t });
  const sessions = [
    s('g', null),
    s('pr', merged),
    s('task', finished),
    s('dorme', merged, { status: 'ended', hibernated: true }),
    s('solta', merged),
    s('aberto', { ...merged, prs: [PR(1, 'MERGED'), PR(2, 'OPEN')] }),
    s('fechado', { ...merged, prs: [PR(1, 'MERGED'), PR(2, 'CLOSED')] }),
    s('iniciada', { ...finished, task: { number: 'TASK#7', state: 'STARTED' } }),
    s('olhando', merged, { focused: true }),
    s('na-tela', merged, { onScreen: true }),
    s('rodando', merged, { status: 'tool' }),
    s('agentes', merged, { backgroundAgents: 2 }),
    s('no-turno', { ...merged, busy: true, lastEventAt: NOW - 10 * 1000 }),
    s('pergunta', merged, { status: 'waitingPermission' }),
    s('erro', { ...merged, error: { text: 'rate limit', at: NOW } }),
    s('sem-fatos', null),
  ];
  assert.deepEqual(
    closer.due(l, sessions, NOW).map((d) => [d.session.id, d.task]),
    [
      ['pr', null],
      ['task', 'TASK#7'],
      ['dorme', null],
      ['solta', null],
    ],
  );
});

test('a manager never closes by itself; a conversation resumed already concluded waits for a turn of its own', () => {
  const { l, g, s } = setup();
  const manager = s('g', merged);
  assert.deepEqual(closer.due(l, [manager], NOW), [], 'a manager without sessions');
  l.add({ tabId: 'w', parent: g, name: 'w' });
  assert.deepEqual(closer.due(l, [manager, s('w', null)], NOW), []);

  const resumed = s('r', merged, { startedAt: new Date(NOW - MIN).toISOString() });
  assert.equal(closer.endedHere(resumed), false);
  assert.deepEqual(closer.due(l, [resumed], NOW), []);
  const turned = { ...resumed, facts: { ...merged, stopAt: NOW - 10 * 1000 } };
  assert.deepEqual(
    closer.due(l, [turned], NOW).map((d) => d.session.id),
    ['r'],
  );
});

test('one notification per round: "<task> concluída, aba fechada", or the count', () => {
  assert.deepEqual(closer.notice([{ name: 'TASK#7' }]), { title: 'TASK#7 concluída, aba fechada', body: 'Está nos relatórios do painel, com retomar.' });
  const many = 'abcdefg'.split('').map((name) => ({ name }));
  assert.deepEqual(closer.notice(many), { title: '7 sessões concluídas, abas fechadas', body: 'a, b, c, d, e e mais 2. Estão nos relatórios do painel.' });
  assert.equal(closer.notice(many.slice(0, 2)).body, 'a, b. Estão nos relatórios do painel.');
});
