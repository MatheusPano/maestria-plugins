'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const tools = require('../lib/tools');
const { Links } = require('../lib/links');
const { Pedidos } = require('../lib/pedidos');
const { callerOf } = require('../lib/pedido-tools');

const body = (r) => JSON.parse(r.content[0].text);

function setup(tabId) {
  const links = new Links({}, () => 1000);
  const boss = links.add({ tabId: 'm', name: 'gerente', manager: true });
  links.add({ tabId: 's', parent: boss, name: 'sessão' });
  const pedidos = new Pedidos();
  const created = [];
  const sync = {
    taskFor: async (p, { space } = {}) => {
      if (p.kind !== 'work') return null;
      created.push([p.id, space]);
      pedidos.attach({ id: p.id, task: 'TASK#9' });
      return 'TASK#9';
    },
  };
  const logs = [];
  return { ctx: { tabId, links, pedidos, sync, log: (...a) => logs.push(a.join(' ')) }, pedidos, created, logs };
}

test('who registers: the manager for itself, its session for it, a loose session alone', () => {
  const nested = setup('s2');
  nested.ctx.links.add({ tabId: 's2', parent: nested.ctx.links.byTab('s'), name: 'neta' });
  assert.deepEqual(callerOf(nested.ctx), { manager: 'm', session: 's2' });
  assert.deepEqual(callerOf(setup('m').ctx), { manager: 'm', session: null });
  assert.deepEqual(callerOf(setup('s').ctx), { manager: 'm', session: 's' });
  assert.deepEqual(callerOf(setup('x').ctx), { manager: null, session: 'x' });
});

test('sessions_pedidos_register: a manager splits the message; work gets its task; it is told to attach', async () => {
  const { ctx, created } = setup('m');
  const r = body(
    await tools.handle(
      'sessions_pedidos_register',
      {
        items: [
          { title: 'Ceph', text: 'atualiza o Ceph', kind: 'work', space: 'Infra' },
          { title: 'curso 3966', kind: 'question' },
        ],
      },
      ctx,
    ),
  );
  assert.deepEqual(r.pedidos, [
    { id: 'p1', title: 'Ceph', kind: 'work', state: 'queued', task: 'TASK#9' },
    { id: 'p2', title: 'curso 3966', kind: 'question', state: 'queued' },
  ]);
  assert.match(r.next, /sessions_pedidos_attach/);
  assert.deepEqual(created, [['p1', 'Infra']]);
});

test('sessions_pedidos_register with updates corrects the pedido; turning it into work gives it its task', async () => {
  const { ctx, created, pedidos } = setup('s');
  await tools.handle('sessions_pedidos_register', { items: [{ title: 'banner', kind: 'question' }] }, ctx);
  const r = body(await tools.handle('sessions_pedidos_register', { items: [{ updates: 'p1', title: 'banner do LMS', kind: 'work' }] }, ctx));
  assert.deepEqual(r, { pedidos: [{ id: 'p1', title: 'banner do LMS', kind: 'work', state: 'doing', task: 'TASK#9' }] });
  assert.deepEqual(created, [['p1', undefined]]);
  assert.equal(pedidos.list().length, 1);
});

test('sessions_pedidos_attach starts a queued pedido; a bad call is an error, not a log line', async () => {
  const { ctx, logs } = setup('m');
  await tools.handle('sessions_pedidos_register', { items: [{ title: 'a', kind: 'question' }] }, ctx);
  const r = body(await tools.handle('sessions_pedidos_attach', { id: 'p1', session: 's', pr: 'https://github.com/o/r/pull/3' }, ctx));
  assert.deepEqual(r, { id: 'p1', title: 'a', kind: 'question', state: 'doing' });
  const bad = await tools.handle('sessions_pedidos_attach', { id: 'p7', session: 's' }, ctx);
  assert.equal(bad.isError, true);
  assert.match(bad.content[0].text, /No pedido p7/);
  const empty = await tools.handle('sessions_pedidos_register', { items: [] }, ctx);
  assert.equal(empty.isError, true);
  assert.deepEqual(logs, []);
});
