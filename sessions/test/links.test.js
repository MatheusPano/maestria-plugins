'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Links, tinted, bare } = require('../lib/links');
const { sidebar } = require('../lib/tree');

test('tinted troca a cor e o papel da frente em vez de empilhar', () => {
  assert.equal(tinted('a', 'red'), '● [S] a');
  assert.equal(tinted('a', 'red', true), '● [G] a');
  assert.equal(tinted('▲ [G] a', 'red'), '● [S] a');
  assert.equal(tinted('▲▲ a', 'red', true), '● [G] a');
  assert.equal(bare('🟩  b'), 'b');
  assert.equal(bare('[G] solta'), '[G] solta');
});

test('reconcile segue o sessionId quando o tabId muda e esquece o que sumiu há dias', () => {
  let now = 0;
  const l = new Links({}, () => now);
  const root = l.add({ tabId: 't1', name: 'g', manager: true });
  const child = l.add({ tabId: 't2', parent: root, name: 'c' });
  const gone = l.add({ tabId: 't3', parent: child, name: 'x' });
  l.reconcile([
    { id: 't1', sessionId: 's1' },
    { id: 't2', sessionId: 's2' },
  ]);
  assert.equal(l.nodes[root].sessionId, 's1');
  now = 1000;
  l.reconcile([
    { id: 'novo1', sessionId: 's1' },
    { id: 'novo2', sessionId: 's2' },
  ]);
  assert.equal(l.nodes[root].tabId, 'novo1');
  assert.equal(l.nodes[child].tabId, 'novo2');
  assert.ok(l.nodes[gone]);
  now = 4 * 24 * 3600 * 1000;
  l.reconcile([
    { id: 'novo1', sessionId: 's1' },
    { id: 'novo2', sessionId: 's2' },
  ]);
  assert.equal(l.nodes[gone], undefined);
});

test('a closed tab is forgotten after three days, whatever it was; an empty list forgets nothing', () => {
  let now = 0;
  const l = new Links({}, () => now);
  const root = l.add({ tabId: 't1', name: 'g', manager: true });
  const gone = l.add({ tabId: 't2', parent: root, name: 'd' });
  const live = [{ id: 't1', sessionId: 's1' }];
  now = 25 * 3600 * 1000;
  l.reconcile(live);
  assert.ok(l.nodes[gone], 'one day is not enough');
  now = 4 * 24 * 3600 * 1000;
  assert.equal(l.reconcile([]), false);
  assert.ok(l.nodes[gone]);
  l.reconcile(live);
  assert.equal(l.nodes[gone], undefined);
  assert.ok(l.nodes[root]);
});

test('an older links.json loses the card, the notice queue and the relay fields once; version 2 is kept as is', () => {
  const old = {
    seq: 2,
    nodes: {
      n1: { tabId: 'g', name: 'g', manager: true, color: 'red', events: [{ kind: 'turn' }], relayedAt: 5, inbox: [{ text: 'x' }] },
      n2: {
        tabId: 'a',
        parent: 'n1',
        name: 'a',
        color: 'red',
        busy: true,
        pending: [{ text: 'held' }],
        card: { state: 'done' },
        seenPrs: ['u'],
        interruptedAt: 3,
      },
    },
  };
  const l = new Links(old);
  assert.equal(l.migrated, true);
  assert.deepEqual(l.nodes.n1, { tabId: 'g', name: 'g', manager: true, color: 'red' });
  assert.deepEqual(l.nodes.n2, { tabId: 'a', parent: 'n1', name: 'a', color: 'red', busy: true, pending: [{ text: 'held' }] });
  const saved = JSON.parse(JSON.stringify(l.toJSON()));
  assert.equal(saved.v, 2);
  assert.equal(new Links(saved).migrated, false);
  assert.equal(new Links({ v: 2, nodes: { n1: { tabId: 'g', card: { state: 'x' } } } }).migrated, false, 'a version 2 file is not touched');
  assert.equal(new Links({ nodes: { n1: { tabId: 'g' } } }).migrated, false, 'nothing to drop');
});

test('depois do /clear a aba ganha outro sessionId e o nó segue a aba; se a conversa antiga está noutra aba, o nó vai com ela', () => {
  let now = 0;
  const l = new Links({}, () => now);
  const k = l.add({ tabId: 't1', name: 'g' });
  const other = l.add({ tabId: 't9', name: 'o' });
  l.reconcile([
    { id: 't1', sessionId: 's1', cwd: '/r' },
    { id: 't9', sessionId: 's9' },
  ]);
  now = 10;
  l.nodes[k].guided = true;
  l.reconcile([
    { id: 't1', sessionId: 's2', cwd: '/r' },
    { id: 't9', sessionId: 's9' },
  ]);
  assert.deepEqual([l.nodes[k].tabId, l.nodes[k].sessionId, l.nodes[k].seenAt, l.nodes[k].cwd], ['t1', 's2', 10, '/r']);
  assert.equal(l.nodes[k].guided, undefined, 'the cleared conversation gets the guide again');
  l.reconcile([
    { id: 't1', sessionId: 's9' },
    { id: 't2', sessionId: 's2' },
  ]);
  assert.equal(l.nodes[k].tabId, 't2');
  assert.equal(l.nodes[other].sessionId, 's9');
});

test('reconcile só pede pra salvar quando algo muda (ou o visto ficou velho), não a cada evento', () => {
  let now = 0;
  const l = new Links({}, () => now);
  l.add({ tabId: 't1', name: 'g' });
  assert.equal(l.reconcile([{ id: 't1', sessionId: 's1', cwd: '/r' }]), true);
  now = 1000;
  assert.equal(l.reconcile([{ id: 't1', sessionId: 's1', cwd: '/r' }]), false);
  now = 2 * 3600 * 1000;
  assert.equal(l.reconcile([{ id: 't1', sessionId: 's1', cwd: '/r' }]), true);
});

test('the sidebar row says the state and the reason; Sua vez red first, then the rest of Sua vez, then Rodando', () => {
  const now = 10 * 60000;
  const l = new Links({}, () => 0);
  const root = l.add({ tabId: 't1', name: 'gerente', manager: true });
  l.add({ tabId: 't4', parent: root, name: 'pronto' });
  l.add({ tabId: 't3', parent: root, name: 'trabalha' });
  l.add({ tabId: 't2', parent: root, name: 'pergunta' });
  const sessions = [
    { id: 't1', kind: 'claude', title: '● gerente', status: 'working', statusLabel: 'pensando' },
    { id: 't2', kind: 'claude', title: '● TASK#2 pergunta', status: 'waitingPermission', needsYou: true, facts: { lastEventAt: 4 * 60000, prs: [] } },
    { id: 't3', kind: 'claude', title: '● trabalha', status: 'tool', activity: { lastTool: 'npm test' } },
    { id: 't4', kind: 'claude', title: '● pronto', status: 'idle', reply: { text: 'Feito.', at: 9 * 60000 } },
  ];
  let { blocks, badge } = sidebar(l, sessions, {}, now);
  let items = blocks[1].items;
  assert.deepEqual(
    items.map((i) => [i.title, i.indent]),
    [
      ['gerente', 0],
      ['TASK#2 pergunta', 1],
      ['pronto', 1],
      ['trabalha', 1],
    ],
  );
  assert.equal(items[0].subtitle, '2 sua vez · 1 rodando');
  assert.deepEqual([items[0].subtitleTone, items[0].meta], ['red', '1']);
  assert.equal(items[0].avatar.color, '#E5534B');
  assert.deepEqual([items[1].subtitle, items[1].avatar.color, items[1].meta, items[1].metaTone], ['Sua vez · permissão na aba', 'red', '6 min', 'red']);
  assert.deepEqual([items[2].subtitle, items[2].avatar.color, items[2].metaTone], ['Sua vez · terminou o turno', 'yellow', undefined]);
  assert.deepEqual([items[3].subtitle, items[3].avatar.color], ['Rodando · npm test', 'accent']);
  assert.equal(items[1].action, 'focus:t2');
  assert.equal(badge, '1');
  assert.equal(
    sidebar(l, [{ ...sessions[0], status: 'waitingPermission', needsYou: true }, ...sessions.slice(1)], {}, now).badge,
    '2',
    'the manager waiting on you counts too',
  );
  sessions[2] = {
    ...sessions[2],
    status: 'idle',
    facts: { prs: [{ url: 'https://github.com/o/r/pull/149', state: 'OPEN', ci: 'running', own: true }], lastEventAt: 9 * 60000 },
  };
  items = sidebar(l, sessions, {}, now).blocks[1].items;
  const pr = items.find((i) => i.title === 'trabalha');
  assert.deepEqual([pr.subtitle, pr.meta, pr.avatar.color], ['Sua vez · PR #149', '1 min', 'red']);
  assert.deepEqual(
    items.map((i) => i.title),
    ['gerente', 'trabalha', 'TASK#2 pergunta', 'pronto'],
    'both red: tree order, then the calm one',
  );
  assert.equal(items[0].subtitle, '3 sua vez');
  assert.equal(
    items.some((i) => /\?/.test(i.subtitle || '')),
    false,
  );
});

test('a árvore recua cada nível e um sub-gerente vem antes das sessões', () => {
  const l = new Links({}, () => 0);
  const r = l.add({ tabId: 'a', name: 'g', manager: true });
  const c1 = l.add({ tabId: 'b', parent: r, name: 'c1' });
  l.add({ tabId: 'c', parent: c1, name: 'n1' });
  l.add({ tabId: 'd', parent: r, name: 'c2' });
  const live = ['a', 'b', 'c', 'd'].map((id) => ({ id, title: id, status: 'tool' }));
  const items = sidebar(l, live).blocks[1].items;
  assert.deepEqual(
    items.map((i) => [i.title, i.indent]),
    [
      ['a', 0],
      ['b', 1],
      ['c', 2],
      ['d', 1],
    ],
  );
  assert.equal(items[1].strong, true);
});

test('as sessões soltas aparecem embaixo com tornar gerente e ligar a um gerente', () => {
  const l = new Links({}, () => 0);
  const r = l.add({ tabId: 'a', name: 'g', manager: true });
  const { blocks } = sidebar(l, [
    { id: 'a', kind: 'claude', title: 'g' },
    { id: 'x', kind: 'claude', title: 'solta' },
    { id: 'sh', kind: 'shell', title: 'sh' },
  ]);
  assert.equal(blocks[2].type, 'section');
  const [solta] = blocks[3].items;
  assert.equal(solta.title, 'solta');
  assert.equal(solta.menu[0].action, 'manager:x');
  assert.deepEqual(
    solta.menu[1].children.map((c) => c.action),
    [`link:${r}:x`],
  );
});

test('link move a subárvore pra cor do novo pai e recusa ciclo; promote dá cor nova; remove sobe os filhos', () => {
  const l = new Links({}, () => 0);
  const red = l.add({ tabId: 'a', name: 'r', manager: true });
  const blue = l.add({ tabId: 'b', name: 'b', manager: true });
  const kid = l.add({ tabId: 'k', parent: blue, name: 'k' });
  const grand = l.add({ tabId: 'g', parent: kid, name: 'g' });
  l.link('k', red);
  assert.equal(l.nodes[kid].parent, red);
  assert.equal(l.nodes[grand].color, 'red');
  assert.throws(() => l.link('a', grand), /ciclo/);
  l.promote(kid);
  assert.equal(l.nodes[kid].parent, null);
  assert.notEqual(l.nodes[kid].color, 'red');
  assert.equal(l.nodes[grand].color, l.nodes[kid].color);
  l.remove(kid);
  assert.equal(l.nodes[grand].parent, null);
  const fresh = l.link('novo', red, 'novo');
  assert.equal(l.nodes[fresh].color, 'red');
});

test('gerente leva [G] e sessão [S]; retitles só pede o que perdeu a marca e mantém o nome que a aba tem', () => {
  const l = new Links({}, () => 1);
  const g = l.add({ tabId: 'g', name: 'coord', manager: true });
  l.add({ tabId: 'a', parent: g, name: 'a' });
  l.add({ tabId: 'b', parent: g, name: 'b' });
  const mark = tinted('x', l.nodes[g].color).split(' ')[0];
  const sessions = [
    { id: 'g', title: `${mark} renomeado` },
    { id: 'a', title: `${mark} [S] a` },
    { id: 'b', title: 'b sem marca' },
  ];
  assert.deepEqual(l.retitles(sessions), [
    { tabId: 'g', title: `${mark} [G] renomeado` },
    { tabId: 'b', title: `${mark} [S] b sem marca` },
  ]);
  assert.equal(bare(`${mark}${mark} renomeado`), 'renomeado');
});

test('um título que é só a pasta (a aba retomada na mão) volta ao nome do nó, com a marca', () => {
  const l = new Links({}, () => 0);
  const g = l.add({ tabId: 't1', name: 'tarefas', manager: true });
  const mark = (name) => tinted(name, l.nodes[g].color, true);
  assert.deepEqual(
    l.retitles([
      { id: 't1', title: '~', cwd: '/home/u' },
      { id: 't2', title: 'x' },
    ]),
    [{ tabId: 't1', title: mark('tarefas') }],
  );
  assert.deepEqual(l.retitles([{ id: 't1', title: 'repo', cwd: '/srv/repo' }]), [{ tabId: 't1', title: mark('tarefas') }]);
  assert.deepEqual(l.retitles([{ id: 't1', title: 'outro nome', cwd: '/srv/repo' }]), [{ tabId: 't1', title: mark('outro nome') }]);
});

test('gerente com a aba fechada diz "fechada" e o clique retoma a conversa; sessão fechada também retoma', () => {
  const l = new Links({}, () => 0);
  const r = l.add({ tabId: 'velha', name: 'tarefas', manager: true });
  const kid = l.add({ tabId: 'k', parent: r, name: 'filha' });
  const gone = l.add({ tabId: 'sumiu', parent: r, name: 'fechou' });
  const items = sidebar(l, [{ id: 'k', kind: 'claude', title: 'filha', status: 'tool' }], { unfoldedStale: { [r]: true } }).blocks[1].items;
  const [boss, live, closed] = items;
  assert.deepEqual([boss.title, boss.subtitle, boss.action, boss.menu[0].action], ['tarefas', 'fechada · 1 rodando · 1 parada', `resume:${r}`, `resume:${r}`]);
  assert.deepEqual(
    [closed.title, closed.subtitle, closed.action, closed.menu.map((m) => m.action)],
    ['fechou', 'fechada · clique para retomar', `resume:${gone}`, [`resume:${gone}`, `forget:${gone}`]],
  );
  assert.equal(live.action, 'focus:k');
  assert.ok(kid);
});

test('tints: a aba de um nó ganha a cor da Maestria mais próxima; Maestria sem tint e aba solta ficam de fora', () => {
  const l = new Links({}, () => 1);
  const g = l.add({ tabId: 'g', name: 'g', manager: true });
  l.paint(g, 'blue');
  l.add({ tabId: 'a', parent: g, name: 'a' });
  const sessions = [
    { id: 'g', title: 'g', tint: null },
    { id: 'a', title: 'a', tint: 'cyan' },
    { id: 'velha', title: 'x' },
    { id: 'solta', title: 's', tint: 'pink' },
    { id: 'z', title: 'z', exited: true, tint: null },
  ];
  assert.deepEqual(l.tints(sessions), [{ tabId: 'g', tint: 'cyan' }]);
  assert.deepEqual(l.tints([{ id: 'a', title: 'a' }]), []);
});
