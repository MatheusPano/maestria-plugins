'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Links } = require('../lib/links');
const cleanup = require('../lib/cleanup');

const NOW = Date.parse('2026-11-25T12:00:00Z');
const HOUR = 3600 * 1000;

function setup() {
  const l = new Links({}, () => 0);
  const g = l.add({ tabId: 'g', name: 'maestria', manager: true });
  const kid = (tabId, name, parent = g) => l.add({ tabId, parent, name });
  const touched = {};
  const s = (id, hours, extra = {}) => {
    touched[id] = NOW - hours * HOUR;
    return { id, kind: 'claude', title: id, status: 'idle', hibernated: true, sessionId: `s-${id}`, ...extra };
  };
  return { l, g, kid, s, opts: (idle) => ({ idle, now: NOW, touched: (x) => touched[x.id] || null }) };
}

test('parked for over a day, in three groups by the state from facts, with the why and the age; not the ones in view nor the live ones', () => {
  const { l, kid, s, opts } = setup();
  kid('feito', 'TASK#1 CI do Drive');
  kid('aberto', 'TASK#2 token');
  l.nodes[kid('rodava', 'TASK#3 nota')].busy = true;
  kid('semcartao', 'TASK#4 avaliação');
  const sub = kid('sub', 'subgerente');
  l.nodes[sub].manager = true;
  kid('filha', 'filha', sub);
  const pr = (n, state, extra = {}) => ({ url: `https://github.com/o/r/pull/${n}`, state, ...extra });
  const sessions = [
    s('feito', 50, { title: 'TASK#1 CI do Drive', facts: { task: { number: 'TASK#1', state: 'FINISHED' }, prs: [] } }),
    s('aberto', 30, { facts: { prs: [pr(40, 'OPEN', { own: true })] } }),
    s('rodava', 96, { hibernated: false, exited: true, status: 'ended' }),
    s('semcartao', 72, { reply: { text: 'Causa no **filtro** de data.' }, facts: { prs: [pr(9, 'OPEN')] } }),
    s('solta', 26, { title: '⚡ solta' }),
    s('nova', 5),
    s('olhando', 40, { focused: true }),
    s('na-tela', 40, { onScreen: true }),
    s('viva', 40, { hibernated: false }),
    s('terminal', 40, { kind: 'terminal' }),
    s('sub', 48),
    s('filha', 1, { hibernated: false }),
  ];
  const list = cleanup.candidates(l, sessions, opts('1d'));
  assert.deepEqual(list.map((c) => [c.tabId, c.group, c.task, c.title, c.sub, c.age]), [
    ['rodava', 'open', 'TASK#3', 'nota', 'parou no meio do turno', '4 d'],
    ['semcartao', 'free', 'TASK#4', 'avaliação', 'última resposta: “Causa no filtro de data.”', '3 d'],
    ['feito', 'done', 'TASK#1', 'CI do Drive', 'concluiu: TASK#1 finalizada', '2 d'],
    ['sub', 'open', '', 'subgerente', 'gerente com sessões abertas embaixo', '2 d'],
    ['aberto', 'open', 'TASK#2', 'token', 'espera você: revisar/mergear PR #40', '1 d'],
    ['solta', 'free', '', '⚡ solta', 'sem resposta', '1 d'],
  ]);
  assert.deepEqual([...cleanup.defaults(list)], ['semcartao', 'feito', 'solta']);
  assert.deepEqual(cleanup.candidates(l, sessions, opts('6h')).map((c) => c.tabId).includes('nova'), false);
  assert.deepEqual(cleanup.candidates(l, sessions, opts('3d')).map((c) => c.tabId), ['rodava', 'semcartao']);
  assert.deepEqual(cleanup.candidates(l, [s('sem-hora', 0, { startedAt: '2026-11-20T12:00:00Z' })], { now: NOW }).map((c) => c.age), ['5 d'], 'sem transcript, conta desde a abertura da aba');
});

test('o modal mostra os grupos, o que está marcado e o botão com a contagem', () => {
  const { l, kid, s, opts } = setup();
  kid('feito', 'feito');
  kid('aberto', 'aberto');
  const facts = (state) => ({ prs: [{ url: 'https://github.com/o/r/pull/1', state, own: true }] });
  const list = cleanup.candidates(l, [s('feito', 30, { facts: facts('MERGED') }), s('aberto', 30, { facts: facts('OPEN') }), s('solta', 30)], opts('1d'));
  const picked = cleanup.defaults(list);
  let v = cleanup.view(list, picked, '1d');
  assert.deepEqual(v.idles.map((i) => [i.label, i.active]), [['6 h', false], ['1 dia', true], ['3 dias', false], ['7 dias', false]]);
  assert.deepEqual(v.groups.map((g) => [g.title, g.checked, g.items.map((c) => c.checked)]), [['Concluiu · 1', true, [true]], ['Nada pendente · 1', true, [true]], ['Espera você · 1', false, [false]]]);
  assert.deepEqual([v.summary, v.run, v.canRun], ['2 marcadas · fica 1 aberta', 'Fechar 2 e guardar nos relatórios', true]);
  v = cleanup.view(list, new Set(), '1d');
  assert.deepEqual([v.summary, v.run, v.canRun], ['0 marcadas · ficam 3 abertas', 'Nada marcado', false]);
  assert.equal(cleanup.view([], new Set()).isEmpty, true);
  assert.deepEqual([cleanup.sidebarLine(0), cleanup.sidebarLine(1), cleanup.sidebarLine(35)], ['', '1 parada há mais de 1 dia', '35 paradas há mais de 1 dia']);
});

test('the one that stopped mid-turn, the one with an error and the manager with a hibernated session below stay unpicked; no sessionId, not listed', () => {
  const { l, kid, s, opts } = setup();
  kid('erro', 'erro');
  const meio = kid('meio', 'meio');
  l.nodes[meio].busy = true;
  const chefe = kid('chefe', 'chefe');
  l.nodes[chefe].manager = true;
  kid('neta', 'neta', kid('filha', 'filha', chefe));
  const list = cleanup.candidates(l, [s('erro', 30, { facts: { prs: [], error: { text: 'rate limit', at: 1 } } }), s('meio', 30), s('chefe', 30), s('neta', 2), s('anonima', 30, { sessionId: null })], opts('1d'));
  assert.deepEqual(list.map((c) => [c.tabId, c.group, c.sub]), [
    ['erro', 'open', 'espera você: erro: rate limit'],
    ['meio', 'open', 'parou no meio do turno'],
    ['chefe', 'open', 'gerente com sessões abertas embaixo'],
  ]);
  assert.deepEqual([...cleanup.defaults(list)], []);
});

test('a session whose reply ends in a question waits for you: unpicked', () => {
  const { l, kid, s, opts } = setup();
  kid('pergunta', 'pergunta');
  const list = cleanup.candidates(l, [s('pergunta', 30, { reply: { text: 'Qual das duas prefere?', at: 1 } })], opts('1d'));
  assert.deepEqual(list.map((c) => [c.group, c.sub]), [['open', 'espera você: a resposta termina em pergunta']]);
});
