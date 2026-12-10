'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Links } = require('../lib/links');
const cleanup = require('../lib/cleanup');

const NOW = Date.parse('2026-11-25T12:00:00Z');
const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;

function setup() {
  const l = new Links({}, () => 0);
  const g = l.add({ tabId: 'g', name: 'maestria', manager: true });
  const kid = (tabId, name, parent = g) => l.add({ tabId, parent, name });
  const touched = {};
  const s = (id, hours, extra = {}) => {
    if (hours) touched[id] = NOW - hours * HOUR;
    return { id, kind: 'claude', title: id, status: 'idle', hibernated: true, sessionId: `s-${id}`, ...extra };
  };
  return { l, g, kid, s, opts: (days) => ({ days, now: NOW, touched: (x) => touched[x.id] || null }) };
}

const pr = (n, state, extra = {}) => ({ url: `https://github.com/o/r/pull/${n}`, state, ...extra });

test('one criterion: Sua vez for more than N days, every one listed and picked but a red reason; not the ones in view, the running ones nor a live prompt', () => {
  const { l, kid, s, opts } = setup();
  kid('feito', 'TASK#1 CI do Drive');
  kid('aberto', 'TASK#2 token');
  kid('semresposta', 'TASK#4 avaliação');
  const sessions = [
    s('feito', 0, { title: 'TASK#1 CI do Drive', facts: { task: { number: 'TASK#1', state: 'FINISHED' }, prs: [], stopAt: NOW - 50 * HOUR } }),
    s('aberto', 0, { facts: { prs: [pr(40, 'OPEN', { own: true })], stopAt: NOW - 100 * HOUR } }),
    s('semresposta', 0, { reply: { text: 'Causa no **filtro** de data.', at: NOW - 80 * HOUR }, facts: { prs: [pr(9, 'OPEN')] } }),
    s('acabou', 120, { hibernated: false, exited: true, status: 'ended' }),
    s('solta', 26, { title: '⚡ solta' }),
    s('olhando', 100, { focused: true }),
    s('na-tela', 100, { onScreen: true }),
    s('roda', 100, { hibernated: false, status: 'tool' }),
    s('permissao', 100, { hibernated: false, status: 'waitingPermission', needsYou: true }),
    s('terminal', 100, { kind: 'terminal' }),
  ];
  const list = cleanup.candidates(l, sessions, opts(1));
  assert.deepEqual(
    list.map((c) => [c.tabId, c.task, c.title, c.sub, c.hold, c.age]),
    [
      ['acabou', '', 'acabou', 'a conversa já terminou', false, '5 d'],
      ['aberto', 'TASK#2', 'token', 'revisar/mergear PR #40', true, '4 d'],
      ['semresposta', 'TASK#4', 'avaliação', 'última resposta: “Causa no filtro de data.”', false, '3 d'],
      ['feito', 'TASK#1', 'CI do Drive', 'concluiu: TASK#1 finalizada', false, '2 d'],
      ['solta', '', '⚡ solta', 'esperando o primeiro pedido', false, '1 d'],
    ],
  );
  assert.deepEqual([...cleanup.defaults(list)], ['acabou', 'semresposta', 'feito', 'solta'], 'the red reason (open PR) comes unpicked');
  assert.deepEqual(
    cleanup.candidates(l, sessions, opts(3)).map((c) => c.tabId),
    ['acabou', 'aberto', 'semresposta'],
  );
  assert.deepEqual(
    cleanup.candidates(l, sessions, opts(7)).map((c) => c.tabId),
    [],
  );
  assert.deepEqual(
    cleanup.candidates(l, [s('sem-hora', 0, { startedAt: '2026-11-20T12:00:00Z' })], { now: NOW, days: 3 }).map((c) => c.age),
    ['5 d'],
    'no transcript: counts from the tab opening',
  );
});

test('the wait counts from the last move of the conversation: a reply today keeps it out', () => {
  const { l, kid, s, opts } = setup();
  kid('hoje', 'hoje');
  const list = cleanup.candidates(l, [s('hoje', 200, { reply: { text: 'Feito.', at: NOW - HOUR } })], opts(1));
  assert.deepEqual(list, []);
});

test('the modal shows the criterion, one list with what is picked and the button with the count; "all" toggles', () => {
  const { l, kid, s, opts } = setup();
  kid('feito', 'feito');
  kid('aberto', 'aberto');
  const facts = (state) => ({ prs: [pr(1, state, { own: true })], stopAt: NOW - 4 * DAY });
  const list = cleanup.candidates(l, [s('feito', 0, { facts: facts('MERGED') }), s('aberto', 0, { facts: facts('OPEN') }), s('solta', 100)], opts(3));
  const picked = cleanup.defaults(list);
  let v = cleanup.view(list, picked, 3);
  assert.equal(v.criterion, 'Sua vez há mais de 3 dias');
  assert.deepEqual(
    v.items.map((c) => [c.tabId, c.checked, c.red]),
    [
      ['solta', true, false],
      ['feito', true, false],
      ['aberto', false, true],
    ],
  );
  assert.deepEqual([v.all, v.allLabel, v.summary, v.run, v.canRun], [true, '3 abas', '2 marcadas · fica 1 aberta', 'Fechar 2 e guardar nos relatórios', true]);
  assert.equal(cleanup.view(list, new Set(['solta', 'feito']), 3).all, true, '"all" means every one not held');
  v = cleanup.view(list, new Set(), 3);
  assert.deepEqual([v.summary, v.run, v.canRun], ['0 marcadas · ficam 3 abertas', 'Nada marcado', false]);
  assert.deepEqual([cleanup.view([], new Set(), 1).isEmpty, cleanup.view([], new Set(), 1).empty], [true, 'Nenhuma aba em Sua vez há mais de 1 dia.']);
  assert.deepEqual(
    [cleanup.sidebarLine(0), cleanup.sidebarLine(1, 1), cleanup.sidebarLine(35, 7)],
    ['', '1 parada há mais de 1 dia', '35 paradas há mais de 7 dias'],
  );
});

test('the setting takes 1, 3 or 7 days; anything else is 3', () => {
  assert.deepEqual(['1', '3', '7', 7, '2', '', undefined, 'x'].map(cleanup.daysOf), [1, 3, 7, 7, 3, 3, 3, 3]);
});

test('the one that stopped mid-turn, the one with an error and the manager with a session below stay unpicked; no sessionId, not listed', () => {
  const { l, kid, s, opts } = setup();
  kid('erro', 'erro');
  const meio = kid('meio', 'meio');
  l.nodes[meio].busy = true;
  const chefe = kid('chefe', 'chefe');
  l.nodes[chefe].manager = true;
  kid('neta', 'neta', kid('filha', 'filha', chefe));
  const list = cleanup.candidates(
    l,
    [
      s('erro', 100, { facts: { prs: [], error: { text: 'rate limit', at: NOW - 100 * HOUR } } }),
      s('meio', 90),
      s('chefe', 80),
      s('neta', 2),
      s('anonima', 100, { sessionId: null }),
    ],
    opts(3),
  );
  assert.deepEqual(
    list.map((c) => [c.tabId, c.sub, c.hold]),
    [
      ['erro', 'erro: rate limit', true],
      ['meio', 'parou no meio do turno', true],
      ['chefe', 'gerente com sessões abertas embaixo', true],
    ],
  );
  assert.deepEqual([...cleanup.defaults(list)], []);
});

test('a session whose reply ends in a question is red: listed with the reason, not picked', () => {
  const { l, kid, s, opts } = setup();
  kid('pergunta', 'pergunta');
  const list = cleanup.candidates(l, [s('pergunta', 0, { reply: { text: 'Qual das duas prefere?', at: NOW - 4 * DAY } })], opts(3));
  assert.deepEqual(
    list.map((c) => [c.sub, c.hold]),
    [['precisa de você: “Qual das duas prefere?”', true]],
  );
});

test("[within] limits the list to one manager's tabs, open tabs at rest included", () => {
  const { l, kid, s, opts } = setup();
  kid('q1', 'q1');
  const sessions = [s('q1', 100, { hibernated: false }), s('q2', 100)];
  assert.deepEqual(
    cleanup.candidates(l, sessions, { ...opts(3), within: new Set(['q1']) }).map((c) => c.tabId),
    ['q1'],
  );
  assert.deepEqual(
    cleanup.candidates(l, sessions, opts(3)).map((c) => c.tabId),
    ['q1', 'q2'],
  );
});
