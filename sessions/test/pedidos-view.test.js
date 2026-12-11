'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { Links } = require('../lib/links');
const { Pedidos } = require('../lib/pedidos');
const { screen, pending, counts } = require('../lib/pedidos-view');
const { sidebar } = require('../lib/tree');
const { parse, expand, minWidth, walk } = require('./rfw-layout');
const { LONG, WORDS } = require('./layout-cases');

const NOW = Date.parse('2026-12-11T15:00:00');
const H = 3600 * 1000;
const COLUMN = 220;
const LIB = parse(fs.readFileSync(path.join(__dirname, '..', 'ui', 'panel.rfwtxt'), 'utf8'));
const DATA = { theme: new Proxy({}, { get: () => 0 }) };

/** Two managers (g, h) and a loose session; pedidos in every state, made at [hoursAgo] before NOW. */
function world() {
  let clock = NOW;
  const pedidos = new Pedidos({ now: () => clock });
  const links = new Links({}, () => NOW);
  const g = links.add({ tabId: 'g', name: 'tarefas', manager: true });
  links.add({ tabId: 's1', parent: g, name: 'lms' });
  links.add({ tabId: 'h', name: 'infra', manager: true });
  const at = (hoursAgo, fn) => {
    clock = NOW - hoursAgo * H;
    const out = fn();
    clock = NOW;
    return out;
  };
  const reg = (title, manager, session, hoursAgo) => at(hoursAgo, () => pedidos.register([{ title, kind: 'work' }], { manager, session })[0].id);
  const ids = {
    needs: reg('curso 3966', 'g', 's1', 2),
    doing: reg('banner do LMS', 'g', 's1', 1),
    queued: reg('ceph', 'h', null, 3),
    old: reg('transcrição', 'g', null, 30),
    oldNeeds: reg('esperando há dias', 'h', 'x', 40),
    done: reg('questionário', 'g', 's1', 5),
    yesterday: reg('ontem', 'g', 's1', 30),
    loose: reg('avulso', null, 'z', 0.5),
  };
  pedidos.transition(ids.needs, 'needs_you', { needs: 'aprovar o PR #149 do curso 3966' });
  pedidos.transition(ids.oldNeeds, 'needs_you', { needs: 'decidir' });
  at(1, () => pedidos.transition(ids.done, 'done', { by: 'model', quote: 'Questionário publicado no curso 3966.' }));
  at(20, () => pedidos.transition(ids.yesterday, 'done', { by: 'fact' }));
  pedidos.attach({ id: ids.done, task: 'TASK#96753' });
  const sessions = [
    { id: 'g', kind: 'claude', title: 'g', status: 'idle' },
    { id: 's1', kind: 'claude', title: 's1', status: 'tool', activity: { lastTool: 'npm test' } },
  ];
  return { pedidos, links, sessions, ids };
}

const titles = (g) => g.items.map((i) => i.title);

test('the screen: open for more than 24 h in red on top, then Precisa de você, Fazendo and Feito hoje of every manager', () => {
  const { pedidos, links, sessions } = world();
  const s = screen(pedidos, links, sessions, NOW);
  assert.deepEqual(
    s.groups.map((g) => [g.title, titles(g)]),
    [
      ['Aberto há mais de 24 h', ['transcrição']],
      ['Precisa de você', ['curso 3966', 'esperando há dias']],
      ['Fazendo', ['banner do LMS', 'avulso', 'ceph']],
      ['Feito hoje', ['questionário']],
    ],
  );
  const [old, needs, doing, done] = s.groups;
  assert.deepEqual([old.items[0].red, old.items[0].badge, old.items[0].badgeTone], [true, 'aberto há 30 h', 'red']);
  const curso = needs.items.find((i) => i.title === 'curso 3966');
  assert.deepEqual([curso.text, curso.go, curso.manager], ['aprovar o PR #149 do curso 3966', 'focus:s1', 'tarefas']);
  const banner = doing.items[0];
  assert.deepEqual([banner.text, banner.elapsed, banner.toggle], ['agora: npm test', 'há 1 h', `pdone:${banner.id}`]);
  assert.equal(doing.items.find((i) => i.title === 'ceph').text, 'sem sessão ainda');
  assert.equal(doing.items.find((i) => i.title === 'avulso').manager, 'avulso');
  assert.equal(doing.items.find((i) => i.title === 'ceph').go, '', 'neither its session nor its manager tab is open');
  const q = done.items[0];
  assert.deepEqual(
    [q.badge, q.elapsed, q.text, q.task, q.toggleLabel],
    ['feito ✓', 'pelo modelo · 14:00', '“Questionário publicado no curso 3966.”', '#96753', 'reabrir'],
  );
  assert.equal(q.confirm, `pdone:${q.id}`, 'a done by the model can be confirmed, which closes its task');
  assert.equal(s.summary, '1 há mais de 24 h · 2 precisam de você · 3 fazendo · 1 feito hoje');
});

test('no old pedido, no red group; an empty group says so', () => {
  const pedidos = new Pedidos({ now: () => NOW });
  const s = screen(pedidos, new Links({}, () => NOW), [], NOW);
  assert.deepEqual(
    s.groups.map((g) => [g.key, g.isEmpty]),
    [
      ['needs', true],
      ['doing', true],
      ['done', true],
    ],
  );
});

test("a manager's Pendente: only its open pedidos, the old ones first, five at most and the rest counted", () => {
  const { pedidos, links } = world();
  const p = pending(pedidos, links, 'g', NOW);
  assert.deepEqual(
    p.rows.map((r) => [r.title, r.badge, r.red]),
    [
      ['transcrição', 'há 30 h', true],
      ['curso 3966', 'precisa de você', false],
      ['banner do LMS', 'fazendo', false],
    ],
  );
  assert.deepEqual([p.show, p.count, p.hasMore], [true, '3', false]);
  for (let i = 0; i < 4; i++) pedidos.register([{ title: `mais ${i}`, kind: 'question' }], { manager: 'g' });
  const many = pending(pedidos, links, 'g', NOW);
  assert.deepEqual([many.rows.length, many.more], [5, '+2 na tela de pedidos']);
  assert.equal(pending(pedidos, links, null, NOW).show, false, 'the Todas view has no Pendente');
  assert.equal(pending(null, links, 'g', NOW).show, false);
  Object.assign(links.node(links.byTab('g')), { tabId: 'g2', formerTabs: ['g'] });
  assert.equal(pending(pedidos, links, 'g2', NOW).count, '7', 'after a restart the manager tab is new, its pedidos stay');
});

test('the side bar opens the screen from its first row, red when a pedido is open for more than 24 h', () => {
  const { pedidos, links, sessions } = world();
  const n = counts(pedidos, NOW);
  assert.deepEqual(n, { needs: 2, doing: 4, old: 1 });
  const row = sidebar(links, sessions, { pedidos: n }, NOW).blocks[0].items[0];
  assert.deepEqual([row.title, row.subtitle, row.tone, row.meta, row.action], ['Pedidos', '2 precisam de você · 4 fazendo', 'red', '1 24h', 'pedidos']);
  assert.equal(sidebar(links, sessions, {}, NOW).blocks[0].type, 'header', 'before the pedidos load, no row');
});

/** Every field at its worst for width. */
function worst() {
  const item = (over) => ({
    id: 'p1',
    title: LONG,
    manager: `gerente ${LONG}`,
    color: 0,
    task: '#96753',
    badge: 'precisa de você',
    badgeTone: 'yellow',
    elapsed: 'pelo modelo · 14:00',
    text: `${WORDS} ${LONG}`,
    hasText: true,
    textTone: 'fg',
    red: true,
    go: 'focus:s1',
    toggle: 'pdone:p1',
    toggleLabel: 'feito ✓',
    confirm: 'pdone:p1',
    ...over,
  });
  const group = (key) => ({
    key,
    title: `${key} ${LONG}`,
    tone: 'red',
    count: '999',
    items: [item(), item({ go: '', toggleLabel: 'reabrir', badge: 'aberto há 12 d' })],
    isEmpty: true,
    empty: WORDS,
  });
  return {
    summary: `${WORDS} · ${LONG}`,
    groups: ['old', 'needs', 'doing', 'done'].map(group),
    pending: {
      show: true,
      count: '99',
      rows: [{ id: 'p1', title: LONG, badge: 'precisa de você', badgeTone: 'yellow', red: true, act: 'pdone:p1' }],
      more: `+99 na tela de pedidos ${LONG}`,
      hasMore: true,
    },
  };
}

test('at the 220 px column nothing leaves the box: the Pedidos screen and the Pendente list', () => {
  const data = { ...DATA, ...worst() };
  for (const root of ['pedidos', 'Pending']) {
    const w = minWidth(expand(LIB, root, {}, data));
    assert.ok(w <= COLUMN, `${root}: ${Math.round(w)} px`);
  }
});

test('the titles ellipsize in a flexed slot and the buttons wrap', () => {
  const data = { ...DATA, ...worst() };
  const found = { title: 0, go: 0, check: 0, confirm: 0 };
  walk(expand(LIB, 'pedidos', {}, data), (n, trail) => {
    if (n.w !== 'Text') return;
    if (n.a.text === LONG) {
      found.title++;
      assert.deepEqual([n.a.maxLines, n.a.overflow], [1, 'ellipsis']);
      assert.ok(trail.includes('Flexible') || trail.includes('Expanded'));
    }
    if (n.a.text === 'ir para a aba') found.go++;
    if (n.a.text === 'confirmar ✓') found.confirm++;
    if (n.a.text === 'feito ✓' || n.a.text === 'reabrir') {
      found.check++;
      assert.ok(trail.includes('Wrap'));
    }
  });
  assert.deepEqual(found, { title: 8, go: 4, check: 8, confirm: 8 });
});
