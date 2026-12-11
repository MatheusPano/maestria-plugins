'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Pedidos } = require('../lib/pedidos');
const { PedidoNotices, desktop, message, EXPIRE_MS } = require('../lib/pedido-notices');

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'sessions-notices-'));

function clock(start = 1000) {
  let t = start;
  const now = () => t;
  now.tick = (ms) => (t += ms);
  return now;
}

function fakeShow() {
  const shown = [];
  const show = (note, cb) => {
    const handle = { note, cb, killed: false, kill: () => (handle.killed = true) };
    shown.push(handle);
    return handle;
  };
  return { shown, show };
}

function setup({ dir = null, now = clock() } = {}) {
  const pedidos = new Pedidos({ file: dir && path.join(dir, 'pedidos.json'), now });
  const { shown, show } = fakeShow();
  const opened = [];
  const notices = new PedidoNotices({ pedidos, file: dir && path.join(dir, 'notices.json'), show, open: (id) => opened.push(id), now });
  return { pedidos, notices, shown, opened, now };
}

test('started, done, stuck and needs you notify with the pedido title and what happened', () => {
  const { pedidos, shown, now } = setup();
  const [p] = pedidos.register([{ title: 'questionário 3966', kind: 'work' }], { manager: 'm1' });
  pedidos.attach({ id: p.id, session: 's1' });
  now.tick(1);
  pedidos.transition(p.id, 'needs_you', { needs: 'Posso apagar as 3 questões antigas?' });
  now.tick(1);
  pedidos.transition(p.id, 'stuck');
  now.tick(1);
  pedidos.transition(p.id, 'done', { by: 'model', quote: 'Questionário publicado.' });
  assert.deepEqual(
    shown.map((h) => h.note),
    [
      { title: 'começou: questionário 3966', body: 'saiu da fila e está sendo feito' },
      { title: 'precisa de você: questionário 3966', body: 'Posso apagar as 3 questões antigas?' },
      { title: 'travou: questionário 3966', body: 'parou sem concluir; clique para abrir' },
      { title: 'feito ✓: questionário 3966', body: 'Questionário publicado.' },
    ],
  );
});

test('a done marked by William, a session registering its own pedido and stuck back to doing do not notify', () => {
  const { pedidos, shown, now } = setup();
  const [p] = pedidos.register([{ title: 'banner', kind: 'work' }], { session: 's1' });
  pedidos.transition(p.id, 'stuck');
  now.tick(1);
  pedidos.transition(p.id, 'doing');
  now.tick(1);
  pedidos.transition(p.id, 'done', { by: 'user' });
  assert.deepEqual(
    shown.map((h) => h.note.title),
    ['travou: banner'],
  );
  assert.equal(message({ type: 'attached', pedido: p }), null);
});

test('a change of state kills the waiting notification: at most one per pedido', () => {
  const { pedidos, shown, now } = setup();
  const [p, q] = pedidos.register(
    [
      { title: 'a', kind: 'work' },
      { title: 'b', kind: 'work' },
    ],
    { manager: 'm1' },
  );
  pedidos.attach({ id: p.id, session: 's1' });
  pedidos.attach({ id: q.id, session: 's2' });
  now.tick(1);
  pedidos.transition(p.id, 'stuck');
  assert.deepEqual(
    shown.map((h) => [h.note.title, h.killed]),
    [
      ['começou: a', true],
      ['começou: b', false],
      ['travou: a', false],
    ],
  );
  now.tick(1);
  pedidos.transition(p.id, 'done', { by: 'user' });
  assert.equal(shown[2].killed, true);
});

test('the needs text rewritten while it already needs you does not notify again; a new turn that asks again does', () => {
  const { pedidos, shown, now } = setup();
  const [p] = pedidos.register([{ title: 'a', kind: 'work' }], { session: 's1' });
  pedidos.transition(p.id, 'needs_you', { needs: 'A?' });
  now.tick(1);
  pedidos.transition(p.id, 'needs_you', { needs: 'A, reworded?' });
  now.tick(1);
  pedidos.transition(p.id, 'doing');
  now.tick(1);
  pedidos.transition(p.id, 'needs_you', { needs: 'B?' });
  assert.deepEqual(
    shown.map((h) => [h.note.body, h.killed]),
    [
      ['A?', true],
      ['B?', false],
    ],
  );
});

test('a click opens the pedido; stop kills what still waits', () => {
  const { pedidos, notices, shown, opened } = setup();
  const [p] = pedidos.register([{ title: 'a', kind: 'question' }], { manager: 'm1' });
  pedidos.attach({ id: p.id, session: 's1' });
  shown[0].cb.click();
  assert.deepEqual(opened, ['p1']);
  notices.stop();
  assert.equal(shown[0].killed, true);
});

test('the same event is not shown twice, not even after a restart', () => {
  const dir = tmpDir();
  const now = clock();
  const first = setup({ dir, now });
  const [p] = first.pedidos.register([{ title: 'a', kind: 'work' }], { manager: 'm1' });
  first.pedidos.attach({ id: p.id, session: 's1' });
  const event = { type: 'transition', pedido: first.pedidos.get(p.id), from: 'queued', to: 'doing', by: 'fact' };
  first.notices.onEvent(event);
  first.notices.stop();
  const again = setup({ dir, now });
  again.notices.onEvent(event);
  assert.equal(first.shown.length, 1);
  assert.equal(again.shown.length, 0);
  now.tick(1);
  again.pedidos.transition(p.id, 'done');
  assert.deepEqual(
    again.shown.map((h) => h.note.title),
    ['feito ✓: a'],
  );
});

function fakeExec() {
  const calls = [];
  const execFile = (cmd, args, opts, cb) => {
    const child = { killed: false, kill: (signal) => (child.killed = signal) };
    calls.push({ cmd, args, opts, cb, child });
    return child;
  };
  return { calls, execFile };
}

test('on Linux notify-send waits for the click with an expiry; the default action clicks', () => {
  const { calls, execFile } = fakeExec();
  const show = desktop({ execFile, request: () => Promise.reject(new Error('unused')), platform: 'linux' });
  const seen = [];
  const handle = show({ title: 't', body: 'b' }, { click: () => seen.push('click'), end: () => seen.push('end') });
  assert.deepEqual(calls[0].args, ['-a', 'maestria', '-t', String(EXPIRE_MS), '-A', 'default=Abrir', '--', 't', 'b']);
  assert.ok(calls[0].opts.timeout > EXPIRE_MS);
  assert.equal(calls[0].opts.killSignal, 'SIGINT');
  calls[0].cb(null, 'default\n');
  assert.deepEqual(seen, ['end', 'click']);
  handle.kill();
  assert.equal(calls[0].child.killed, 'SIGINT');
});

test('a killed or dismissed notification does not click', () => {
  const { calls, execFile } = fakeExec();
  const show = desktop({ execFile, request: async () => null, platform: 'linux' });
  const seen = [];
  const cb = { click: () => seen.push('click'), end: () => seen.push('end') };
  show({ title: 't', body: 'b' }, cb).kill();
  calls[0].cb(new Error('killed'), '');
  show({ title: 't', body: 'b' }, cb);
  calls[1].cb(null, '');
  assert.deepEqual(seen, ['end']);
});

test('a notify-send without -A (old libnotify) falls back to window.notify, also for later ones', async () => {
  const { calls, execFile } = fakeExec();
  const asked = [];
  const show = desktop({ execFile, request: async (method, params) => asked.push(params.title), platform: 'linux' });
  const cb = { click: () => {}, end: () => {} };
  show({ title: 't', body: 'b' }, cb);
  calls[0].cb(Object.assign(new Error('exit 1'), { code: 1 }), '', 'Unknown option -A');
  show({ title: 't2', body: 'b2' }, cb);
  show({ title: 't3', body: 'b3' }, cb);
  await new Promise((r) => setImmediate(r));
  assert.equal(calls.length, 1);
  assert.deepEqual(asked, ['t', 't2', 't3']);
});

test('a passing notify-send failure (no notification daemon yet) falls back once and tries notify-send again', async () => {
  const { calls, execFile } = fakeExec();
  const asked = [];
  const show = desktop({ execFile, request: async (method, params) => asked.push(params.title), platform: 'linux' });
  const cb = { click: () => {}, end: () => {} };
  show({ title: 't', body: 'b' }, cb);
  calls[0].cb(Object.assign(new Error('exit 1'), { code: 1 }), '', 'Could not connect to the notification server');
  show({ title: 't2', body: 'b2' }, cb);
  calls[1].cb(Object.assign(new Error('timed out'), { killed: true, signal: 'SIGINT' }), '', '');
  await new Promise((r) => setImmediate(r));
  assert.equal(calls.length, 2);
  assert.deepEqual(asked, ['t']);
});

test('without notify-send, and off Linux, it falls back to window.notify', async () => {
  const { calls, execFile } = fakeExec();
  const asked = [];
  const request = async (method, params) => asked.push([method, params]);
  const show = desktop({ execFile, request, platform: 'linux' });
  const cb = { click: () => {}, end: () => {} };
  show({ title: 't', body: 'b' }, cb);
  calls[0].cb(Object.assign(new Error('nope'), { code: 'ENOENT' }), '');
  assert.equal(show({ title: 't2', body: 'b2' }, cb), null);
  assert.equal(desktop({ execFile, request, platform: 'darwin' })({ title: 't3', body: 'b3' }, cb), null);
  await new Promise((r) => setImmediate(r));
  assert.equal(calls.length, 1);
  assert.deepEqual(
    asked.map(([m, p]) => [m, p.title]),
    [
      ['window.notify', 't'],
      ['window.notify', 't2'],
      ['window.notify', 't3'],
    ],
  );
});
