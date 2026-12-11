'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Pedidos } = require('../lib/pedidos');
const { PedidoWatch, QUIET_MS, FORGOTTEN_MS } = require('../lib/pedido-watch');

const MIN = 60 * 1000;

function setup({ judge = async () => ({ state: 'doing', quote: null }), doneFact = async () => null, file = null } = {}) {
  const clock = { t: 1_000_000_000_000 };
  const now = () => clock.t;
  const pedidos = new Pedidos({ now });
  const sent = [];
  const judged = [];
  const watch = new PedidoWatch({
    pedidos,
    judge: async (p, reply) => {
      judged.push([p.id, reply]);
      return judge(p, reply);
    },
    doneFact,
    send: async (tabId, text) => sent.push([tabId, text]),
    file,
    now,
  });
  const [p] = pedidos.register([{ title: 'atualizar o Ceph', kind: 'work' }], { manager: 'mgr' });
  pedidos.attach({ id: p.id, session: 'tab1' });
  return { clock, pedidos, watch, sent, judged, id: p.id };
}

const running = (extra = {}) => ({ id: 'tab1', status: 'busy', facts: { busy: true, promptAt: 0, lastEventAt: 0 }, ...extra });
const resting = (facts = {}, extra = {}) => ({ id: 'tab1', status: 'ready', facts: { busy: false, lastEventAt: 1, ...facts }, ...extra });
const mgr = { id: 'mgr', status: 'ready', facts: {} };

test('stuck: 20 min Rodando with no PostToolUse, and back to doing when a tool finishes', async () => {
  const { clock, pedidos, watch, id } = setup();
  clock.t += QUIET_MS - MIN;
  await watch.review([running(), mgr]);
  assert.equal(pedidos.get(id).state, 'doing');
  clock.t += 2 * MIN;
  await watch.review([running(), mgr]);
  assert.equal(pedidos.get(id).state, 'stuck');
  watch.hook('PostToolUse', 'tab1');
  await watch.review([running(), mgr]);
  assert.equal(pedidos.get(id).state, 'doing');
});

test('stuck: a StopFailure or a crash; it leaves stuck when the session runs again', async () => {
  const { pedidos, watch, id } = setup();
  await watch.review([resting({ error: { text: 'overloaded', at: 1 } }), mgr]);
  assert.equal(pedidos.get(id).state, 'stuck');
  await watch.review([running(), mgr]);
  assert.equal(pedidos.get(id).state, 'doing');
  await watch.review([resting({ endReason: 'other', busy: true }, { exited: true }), mgr]);
  assert.equal(pedidos.get(id).state, 'stuck');
});

test('a session the user closed, or that ended out of its turn, is not a crash', async () => {
  const { pedidos, watch, id } = setup();
  await watch.review([resting({ endReason: 'prompt_input_exit', busy: true }, { exited: true }), mgr]);
  await watch.review([resting({ endReason: 'other' }, { exited: true }), mgr]);
  assert.equal(pedidos.get(id).state, 'doing');
});

test('a stuck pedido whose session ends its turn with nothing for William is doing again; a needs_you stays', async () => {
  const { clock, pedidos, watch, id } = setup();
  clock.t += QUIET_MS + MIN;
  await watch.review([running(), mgr]);
  assert.equal(pedidos.get(id).state, 'stuck');
  await watch.review([resting({}, { reply: { text: 'Os testes passaram; falta o X.', at: 5 } }), mgr]);
  assert.equal(pedidos.get(id).state, 'doing');
  pedidos.transition(id, 'needs_you', { by: 'model', needs: 'Me passa a senha.' });
  await watch.review([resting({}, { reply: { text: 'Me passa a senha.', at: 6 } }), mgr]);
  assert.equal(pedidos.get(id).state, 'needs_you');
});

test('Stop: a verdict that comes after the session went on is dropped', async () => {
  let watch;
  const { pedidos, id, ...rest } = setup({
    judge: async () => {
      watch.hook('UserPromptSubmit', 'tab1');
      return { state: 'done', quote: 'Feito.' };
    },
  });
  watch = rest.watch;
  await watch.hook('Stop', 'tab1', { last_assistant_message: 'Feito.' });
  assert.equal(pedidos.get(id).state, 'doing');
});

test('needs_you: a question in the reply or a prompt in the tab, with the exact text', async () => {
  const { pedidos, watch, id } = setup();
  await watch.review([resting({}, { reply: { text: 'Fiz o upgrade.\n\nPosso reiniciar o nó 3 agora?', at: 5 } }), mgr]);
  assert.equal(pedidos.get(id).state, 'needs_you');
  assert.equal(pedidos.get(id).needs, 'Posso reiniciar o nó 3 agora?');
  await watch.review([running(), mgr]);
  assert.equal(pedidos.get(id).state, 'doing');
  await watch.review([resting({}, { status: 'waitingPermission', statusLabel: 'Bash: ceph orch upgrade start' }), mgr]);
  assert.equal(pedidos.get(id).needs, 'Bash: ceph orch upgrade start');
});

test('a user decision is never moved', async () => {
  const { pedidos, watch, id } = setup();
  pedidos.transition(id, 'doing', { by: 'user' });
  await watch.review([resting({ error: { text: 'x', at: 1 } }), mgr]);
  assert.equal(pedidos.get(id).state, 'doing');
});

test('24 h: the manager is asked once a day, never for needs_you or done', async () => {
  const { clock, pedidos, watch, sent, id } = setup();
  clock.t += FORGOTTEN_MS - MIN;
  await watch.review([mgr]);
  assert.equal(sent.length, 0);
  clock.t += 2 * MIN;
  await watch.review([mgr]);
  await watch.review([mgr]);
  assert.deepEqual(sent, [['mgr', '[pedidos] atualizar o Ceph está aberto há 24h: retome ou pergunte ao William se ainda vale']]);
  clock.t += FORGOTTEN_MS;
  pedidos.transition(id, 'needs_you', { needs: 'Posso?' });
  await watch.review([mgr]);
  assert.equal(sent.length, 1);
});

test('24 h: the day of the nudge survives a restart, and a closed manager tab gets none', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pedido-watch-'));
  const file = path.join(dir, 'nudges.json');
  const a = setup({ file });
  a.clock.t += FORGOTTEN_MS + MIN;
  await a.watch.review([]);
  assert.equal(a.sent.length, 0);
  await a.watch.review([mgr]);
  assert.equal(a.sent.length, 1);
  const again = new PedidoWatch({ pedidos: a.pedidos, judge: async () => null, send: async (t, x) => a.sent.push([t, x]), file, now: () => a.clock.t });
  await again.review([mgr]);
  assert.equal(a.sent.length, 1);
});

test('Stop: with no fact, the judge decides done with the quote', async () => {
  const { pedidos, watch, judged, id } = setup({ judge: async () => ({ state: 'done', quote: 'O Ceph está na 19.2.' }) });
  await watch.hook('Stop', 'tab1', { last_assistant_message: 'Pronto. O Ceph está na 19.2.' });
  assert.deepEqual(judged, [[id, 'Pronto. O Ceph está na 19.2.']]);
  const p = pedidos.get(id);
  assert.equal(p.state, 'done');
  assert.equal(p.doneBy, 'model');
  assert.equal(p.doneQuote, 'O Ceph está na 19.2.');
});

test('Stop: needs_you by the judge; doing changes nothing; the reply is read when the payload has none', async () => {
  let verdict = { state: 'needs_you', quote: 'Me passa a senha do RGW.' };
  const { pedidos, watch, judged, id } = setup({ judge: async () => verdict });
  await watch.hook('Stop', 'tab1', {}, () => 'Me passa a senha do RGW.');
  assert.equal(pedidos.get(id).state, 'needs_you');
  assert.equal(pedidos.get(id).needs, 'Me passa a senha do RGW.');
  assert.equal(judged[0][1], 'Me passa a senha do RGW.');
  verdict = { state: 'doing', quote: null };
  await watch.hook('Stop', 'tab1', { last_assistant_message: 'Sigo amanhã.' });
  assert.equal(pedidos.get(id).state, 'needs_you');
});

test('Stop: a done fact wins and the judge is not called; nor is it for a session with no pedido', async () => {
  const { pedidos, watch, judged, id } = setup({ doneFact: async () => 'PR #3 mergeado' });
  await watch.hook('Stop', 'other', { last_assistant_message: 'ok' });
  await watch.hook('Stop', 'tab1', { last_assistant_message: 'ok' });
  assert.equal(judged.length, 0);
  assert.equal(pedidos.get(id).doneBy, 'fact');
  assert.equal(pedidos.get(id).doneQuote, 'PR #3 mergeado');
});

test('Stop: a failing judge leaves the pedido as it was', async () => {
  const { pedidos, watch, id } = setup({
    judge: async () => {
      throw new Error('no claude');
    },
  });
  await watch.hook('Stop', 'tab1', { last_assistant_message: 'Feito.' });
  assert.equal(pedidos.get(id).state, 'doing');
});
