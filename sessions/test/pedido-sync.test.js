'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Pedidos } = require('../lib/pedidos');
const { PedidoSync, wiboorTasks } = require('../lib/pedido-sync');

const AUTH = { base: 'https://wb/v1', header: 'Authorization', value: 'Bearer k' };
const DEPS = [
  {
    id: 'd1',
    name: 'Maestria',
    users: [
      { id: 'u1', name: 'William Zephrysz' },
      { id: 'u2', name: 'Matheus Pano' },
    ],
  },
  { id: 'd2', name: 'Maestria Labs', users: [] },
];

/** A fake Wiboor API: answers by "METHOD route" and records every call. */
function api(routes) {
  const calls = [];
  const http = async (method, url, headers, body) => {
    const route = url.replace(AUTH.base, '');
    calls.push([method, route, body]);
    assert.equal(headers.Authorization, 'Bearer k');
    const r = routes[`${method} ${route}`];
    if (r instanceof Error) throw r;
    return typeof r === 'function' ? r(body) : r;
  };
  return { calls, http };
}

test('create: the TASK goes to the space and executor by name, with the pedido in the description', async () => {
  const { calls, http } = api({ 'GET /departments': DEPS, 'POST /tasks': { id: 'uuid-9', taskNumber: 97001 } });
  const tasks = wiboorTasks({ http, auth: () => AUTH });
  const t = await tasks.create({ id: 'p1', title: 'atualizar o Ceph', text: 'atualiza o <ceph>' }, { space: 'maestria', executor: 'william' });
  assert.deepEqual(t, { ref: 'TASK#97001', id: 'uuid-9' });
  assert.deepEqual(calls[1], [
    'POST',
    '/tasks',
    {
      userExecutorId: 'u1',
      title: 'atualizar o Ceph',
      type: 'TASK',
      departmentId: 'd1',
      description: '<p>atualiza o &lt;ceph&gt;</p><p>pedido p1 (maestria.sessions)</p>',
    },
  ]);
  await assert.rejects(tasks.create({ id: 'p1', title: 'x' }, { space: 'nada', executor: 'william' }), /matched 0 spaces/);
  await assert.rejects(tasks.create({ id: 'p1', title: 'x' }, { space: 'maestria', executor: 'a' }), /matched 2 members/);
  await assert.rejects(wiboorTasks({ http, auth: () => null }).create({ id: 'p', title: 'x' }, { space: 'maestria', executor: 'w' }), /no Wiboor key/);
});

test('the API answer may come wrapped in data', async () => {
  const { http } = api({
    'GET /departments': { data: DEPS },
    'POST /tasks': { data: { id: 'uuid-1', taskNumber: 5 } },
    'GET /tasks/x': { data: { status: 'CANCELED' } },
  });
  const tasks = wiboorTasks({ http, auth: () => AUTH });
  assert.deepEqual(await tasks.create({ id: 'p1', title: 'a' }, { space: 'Maestria', executor: 'William' }), { ref: 'TASK#5', id: 'uuid-1' });
  assert.equal(await tasks.finish('x'), 'CANCELED');
});

test('finish: starts a task that never started and ends it; a finished one is left alone', async () => {
  const { calls, http } = api({
    'GET /tasks/a': { status: 'NOT_STARTED' },
    'POST /tasks/a/start': null,
    'POST /tasks/a/end': { id: 'a', status: 'FINISHED' },
    'GET /tasks/b': { status: 'FINISHED' },
  });
  const tasks = wiboorTasks({ http, auth: () => AUTH });
  assert.equal(await tasks.finish('a'), 'FINISHED');
  assert.equal(await tasks.finish('b'), 'FINISHED');
  assert.deepEqual(
    calls.map(([m, r]) => `${m} ${r}`),
    ['GET /tasks/a', 'POST /tasks/a/start', 'POST /tasks/a/end', 'GET /tasks/b'],
  );
});

function setup({ taskState = {}, prState = {}, create, available = true } = {}) {
  const pedidos = new Pedidos();
  const finished = [];
  const tasks = {
    available: () => available,
    create: create || (async (p) => ({ ref: `TASK#${100 + Number(p.id.slice(1))}`, id: `uuid-${p.id}` })),
    finish: async (id) => finished.push(id),
  };
  const facts = { task: async (ref) => taskState[ref] || null, pr: async (url) => prState[url] || null };
  const logs = [];
  const clock = { t: 1000 };
  const sync = new PedidoSync({
    pedidos,
    tasks,
    facts,
    settings: () => ({ space: 'Maestria', executor: 'William' }),
    log: (...a) => logs.push(a.join(' ')),
    now: () => clock.t,
  });
  return { pedidos, sync, finished, logs, clock };
}

const PR = (n) => `https://github.com/o/r/pull/${n}`;

test('a work pedido gets its task; a question, a pedido with a task, or no Wiboor key gets none', async () => {
  const { pedidos, sync } = setup();
  const [w, q] = pedidos.register([
    { title: 'a', kind: 'work' },
    { title: 'b', kind: 'question' },
  ]);
  assert.equal(await sync.taskFor(w), 'TASK#101');
  assert.deepEqual([pedidos.get('p1').task, pedidos.get('p1').taskId], ['TASK#101', 'uuid-p1']);
  assert.equal(await sync.taskFor(q), null);
  assert.equal(await sync.taskFor(pedidos.get('p1')), 'TASK#101');
  const off = setup({ available: false });
  const [x] = off.pedidos.register([{ title: 'a', kind: 'work' }]);
  assert.equal(await off.sync.taskFor(x), null);
});

test('a task that fails to be created is logged, and settle tries again 10 min later', async () => {
  let fail = true;
  const { pedidos, sync, logs, clock } = setup({
    create: async () => {
      if (fail) throw new Error('HTTP 500');
      return { ref: 'TASK#7', id: 'uuid-7' };
    },
  });
  const [w] = pedidos.register([{ title: 'a', kind: 'work' }]);
  assert.equal(await sync.taskFor(w), null);
  assert.equal(pedidos.get('p1').task, null);
  assert.match(logs[0], /no task for p1: HTTP 500/);
  fail = false;
  assert.equal(await sync.taskFor(pedidos.get('p1')), null, 'a correction right after the failure waits too');
  await sync.settle();
  assert.equal(pedidos.get('p1').task, null);
  clock.t += 10 * 60 * 1000 + 1;
  await sync.settle();
  assert.equal(pedidos.get('p1').task, 'TASK#7');
});

test('settle: every PR merged makes it done by fact and closes the task the plugin created', async () => {
  const prState = { [PR(1)]: { state: 'MERGED' }, [PR(2)]: { state: 'OPEN' } };
  const { pedidos, sync, finished } = setup({ prState });
  const [a] = pedidos.register([{ title: 'a', kind: 'work' }], { session: 's' });
  await sync.taskFor(a);
  pedidos.attach({ id: 'p1', pr: PR(1) });
  pedidos.attach({ id: 'p1', pr: PR(2) });
  assert.deepEqual(await sync.settle(), []);
  prState[PR(2)] = { state: 'MERGED' };
  assert.deepEqual(await sync.settle(), ['p1']);
  const p = pedidos.get('p1');
  assert.deepEqual([p.state, p.doneBy, p.doneQuote], ['done', 'fact', 'PR #1, PR #2 mergeados']);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(finished, ['uuid-p1']);
  assert.deepEqual(await sync.settle(), []);
});

test('settle during a pass joins it', async () => {
  const { pedidos, sync } = setup({ prState: { [PR(1)]: { state: 'MERGED' } } });
  pedidos.register([{ title: 'a', kind: 'question' }], { session: 's' });
  pedidos.attach({ id: 'p1', pr: PR(1) });
  const [x, y] = await Promise.all([sync.settle(), sync.settle()]);
  assert.deepEqual([x, y], [['p1'], ['p1']]);
});

test('settle: a PR closed unmerged and replaced by a merged one does not hold it open', async () => {
  const prState = { [PR(10)]: { state: 'CLOSED' }, [PR(11)]: { state: 'OPEN' } };
  const { pedidos, sync } = setup({ prState });
  pedidos.register([{ title: 'a', kind: 'question' }], { session: 's' });
  pedidos.attach({ id: 'p1', pr: PR(10) });
  assert.deepEqual(await sync.settle(), []);
  pedidos.attach({ id: 'p1', pr: PR(11) });
  assert.deepEqual(await sync.settle(), []);
  prState[PR(11)] = { state: 'MERGED' };
  assert.deepEqual(await sync.settle(), ['p1']);
});

test('settle: a finished task makes it done; a task attached by hand is never closed by the plugin', async () => {
  const { pedidos, sync, finished } = setup({ taskState: { 'TASK#5': 'FINISHED' } });
  pedidos.register([{ title: 'a', kind: 'work' }], { session: 's' });
  pedidos.attach({ id: 'p1', task: 'TASK#5' });
  assert.deepEqual(await sync.settle(), ['p1']);
  assert.equal(pedidos.get('p1').doneQuote, 'TASK#5 finalizada');
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(finished, []);
});

test('settle leaves alone a pedido the user decided, and one done by a model does not close the task', async () => {
  const { pedidos, sync, finished } = setup({ prState: { [PR(1)]: { state: 'MERGED' } } });
  const [a, b] = pedidos.register(
    [
      { title: 'a', kind: 'work' },
      { title: 'b', kind: 'work' },
    ],
    { session: 's' },
  );
  await sync.taskFor(a);
  await sync.taskFor(b);
  pedidos.attach({ id: 'p1', pr: PR(1) });
  pedidos.transition('p1', 'doing', { by: 'user' });
  pedidos.transition('p2', 'done', { by: 'model', quote: 'feito' });
  assert.deepEqual(await sync.settle(), []);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(finished, []);
});
