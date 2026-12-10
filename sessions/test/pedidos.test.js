'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Pedidos, PedidoError, taskRef } = require('../lib/pedidos');

const tmpFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sessions-pedidos-')), 'pedidos.json');

function clock(start = 1000) {
  let t = start;
  const now = () => t;
  now.tick = (ms) => (t += ms);
  return now;
}

const PR = 'https://github.com/o/r/pull/7';

test('a manager registers queued pedidos; the session doing it registers one already doing', () => {
  const now = clock();
  const p = new Pedidos({ now });
  const [a, b] = p.register(
    [
      { title: 'questionário 3966', text: 'o curso 3966 já tem questionário?', kind: 'question' },
      { title: 'atualizar o Ceph', kind: 'work' },
    ],
    { manager: 'm1' },
  );
  assert.deepEqual([a.id, a.state, a.manager, a.sessions, a.startedAt], ['p1', 'queued', 'm1', [], null]);
  assert.deepEqual([b.id, b.text, b.kind], ['p2', '', 'work']);
  const [c] = p.register([{ title: 'banner', kind: 'work' }], { manager: null, session: 's1' });
  assert.deepEqual([c.state, c.manager, c.sessions, c.startedAt], ['doing', null, ['s1'], 1000]);
  assert.deepEqual(
    p.list({ manager: 'm1' }).map((x) => x.id),
    ['p1', 'p2'],
  );
  assert.deepEqual(
    p.list({ session: 's1', states: ['doing'] }).map((x) => x.id),
    ['p3'],
  );
});

test('updates corrects the pedido instead of creating another', () => {
  const now = clock();
  const p = new Pedidos({ now });
  p.register([{ title: 'ceph', kind: 'question' }], { manager: 'm' });
  now.tick(50);
  const [u] = p.register([{ updates: 'p1', title: 'atualizar o Ceph para 19', kind: 'work' }], { manager: 'm' });
  assert.deepEqual([u.id, u.title, u.kind, u.updatedAt, p.list().length], ['p1', 'atualizar o Ceph para 19', 'work', 1050, 1]);
  assert.throws(() => p.register([{ updates: 'p9', title: 'x' }]), PedidoError);
});

test('register refuses an item without title or kind, and saves nothing of a bad batch', () => {
  const p = new Pedidos();
  assert.throws(() => p.register([]), /at least one/);
  assert.throws(() => p.register([{ kind: 'work' }]), /title/);
  assert.throws(() => p.register([{ title: 'a' }]), /kind is required/);
  assert.throws(
    () =>
      p.register([
        { title: 'a', kind: 'work' },
        { title: 'b', kind: 'chore' },
      ]),
    /kind must be/,
  );
  assert.equal(p.list().length, 0);
});

test('attach hangs session, task and PR once; a queued pedido that gets a session starts', () => {
  const now = clock();
  const p = new Pedidos({ now });
  const events = [];
  p.on((e) => events.push([e.type, e.from, e.to].filter(Boolean).join(':')));
  p.register([{ title: 'a', kind: 'work' }], { manager: 'm' });
  now.tick(10);
  const a = p.attach({ id: 'p1', session: 's1', task: '96571', pr: PR });
  p.attach({ id: 'p1', session: 's1', pr: PR });
  assert.deepEqual([a.state, a.startedAt, a.sessions, a.task, a.prs], ['doing', 1010, ['s1'], 'TASK#96571', [PR]]);
  assert.deepEqual(p.get('p1').sessions, ['s1']);
  assert.deepEqual(events, ['registered', 'attached', 'transition:queued:doing', 'attached']);
  assert.throws(() => p.attach({ id: 'p1' }), /session, task or pr/);
  assert.throws(() => p.attach({ id: 'p1', task: 'ceph' }), /TASK#123/);
  assert.throws(() => p.attach({ id: 'p1', pr: 'github.com/o/r' }), /pull request URL/);
});

test('a task the plugin created keeps its Wiboor id until another task replaces it', () => {
  const p = new Pedidos();
  p.register([{ title: 'a', kind: 'work' }]);
  p.attach({ id: 'p1', task: 'TASK#1', taskId: 'uuid-1' });
  p.attach({ id: 'p1', task: 'task#1' });
  assert.equal(p.get('p1').taskId, 'uuid-1');
  p.attach({ id: 'p1', task: 'BUG#2' });
  assert.deepEqual([p.get('p1').task, p.get('p1').taskId], ['BUG#2', undefined]);
});

test('transition: done keeps who decided and the quote, needs_you the exact text, leaving clears them', () => {
  const now = clock();
  const p = new Pedidos({ now });
  p.register([{ title: 'a', kind: 'work' }], { session: 's' });
  assert.throws(() => p.transition('p1', 'needs_you'), /exact text/);
  assert.throws(() => p.transition('p1', 'finished'), /state must be/);
  assert.throws(() => p.transition('p1', 'done', { by: 'guess' }), /by must be/);
  p.transition('p1', 'needs_you', { needs: 'aprovar o deploy' });
  assert.equal(p.get('p1').needs, 'aprovar o deploy');
  now.tick(5);
  const { pedido, changed } = p.transition('p1', 'done', { by: 'model', quote: 'Pronto, PR mergeado.' });
  assert.deepEqual([changed, pedido.needs, pedido.doneAt, pedido.doneBy, pedido.doneQuote], [true, null, 1005, 'model', 'Pronto, PR mergeado.']);
  assert.equal(p.transition('p1', 'done', { by: 'model' }).changed, false);
  const back = p.transition('p1', 'doing', { by: 'model' }).pedido;
  assert.deepEqual([back.doneAt, back.doneBy, back.doneQuote], [null, null, null]);
});

test("the user's decision wins: neither a fact nor a model moves it afterwards", () => {
  const p = new Pedidos();
  p.register([{ title: 'a', kind: 'work' }], { session: 's' });
  p.transition('p1', 'done', { by: 'fact', quote: 'PR #7 mergeado' });
  assert.equal(p.transition('p1', 'doing', { by: 'user' }).changed, true);
  assert.equal(p.transition('p1', 'done', { by: 'fact' }).changed, false);
  assert.equal(p.transition('p1', 'stuck', { by: 'model' }).changed, false);
  assert.equal(p.get('p1').state, 'doing');
  assert.equal(p.transition('p1', 'done', { by: 'user' }).pedido.doneBy, 'user');
});

test('every change is saved to the file and read back; a broken file is set aside', () => {
  const file = tmpFile();
  const p = new Pedidos({ file });
  p.register([{ title: 'a', kind: 'question' }], { manager: 'm' });
  p.attach({ id: 'p1', session: 's' });
  const again = new Pedidos({ file });
  assert.deepEqual(again.get('p1'), p.get('p1'));
  again.register([{ title: 'b', kind: 'work' }]);
  assert.equal(again.list()[1].id, 'p2');
  fs.writeFileSync(file, '{oops');
  const logs = [];
  const fresh = new Pedidos({ file, log: (...a) => logs.push(a.join(' ')) });
  assert.equal(fresh.list().length, 0);
  assert.ok(fs.readdirSync(path.dirname(file)).some((f) => f.startsWith('pedidos.json.broken-')));
  assert.match(logs[0], /unreadable/);
});

test('a hand-edited file loads: missing lists become empty and new ids never collide', () => {
  const file = tmpFile();
  fs.writeFileSync(file, JSON.stringify({ items: [{ id: 'p4', title: 'x', state: 'doing' }, { title: 'no id' }] }));
  const p = new Pedidos({ file });
  assert.deepEqual(p.get('p4').sessions, []);
  assert.equal(p.list().length, 1);
  assert.equal(p.register([{ title: 'b', kind: 'work' }])[0].id, 'p5');
});

test('a listener that throws does not break the change, and the event carries a copy', () => {
  const logs = [];
  const p = new Pedidos({ log: (...a) => logs.push(a.join(' ')) });
  p.on(() => {
    throw new Error('boom');
  });
  p.on((e) => e.pedido.sessions.push('x'));
  p.register([{ title: 'a', kind: 'work' }]);
  assert.deepEqual(p.get('p1').sessions, []);
  assert.match(logs[0], /listener failed: boom/);
});

test('taskRef', () => {
  assert.deepEqual(['96571', 'task#1', 'BUG#22', 'TASK 1', ''].map(taskRef), ['TASK#96571', 'TASK#1', 'BUG#22', null, null]);
});
