'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Revival } = require('../lib/revive');
const { Links } = require('../lib/links');
const { panel } = require('../lib/board');

const at = (d, h, m = 0) => new Date(2026, 11, d, h, m).getTime();
const iso = (ms) => {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:00.000`;
};
const MIN = 60 * 1000;
const BOOT = at(5, 12, 39);
const parked = (id, extra = {}) => ({
  id: `tab-${id}`,
  kind: 'claude',
  title: id,
  sessionId: id,
  cwd: '/r',
  status: 'ended',
  statusLabel: 'Encerrada',
  hibernated: true,
  restored: { cause: 'reboot', at: iso(BOOT), seenAt: iso(BOOT - 60 * MIN) },
  ...extra,
});

function clock(start) {
  let t = start;
  const now = () => t;
  now.add = (ms) => (t += ms);
  return now;
}

/** An app whose woken tabs leave "starting" after [startsFor] polls; it records every wake in order. */
function fakeApp(tabs, { startsFor = 1 } = {}) {
  const woken = [];
  const polls = new Map();
  const request = async (method, { tabId }) => {
    assert.equal(method, 'session.wake');
    woken.push(tabId);
    const s = tabs.find((t) => t.id === tabId);
    s.hibernated = false;
    s.status = 'starting';
    polls.set(tabId, 0);
    return { woke: true };
  };
  const list = async () => {
    for (const [id, n] of polls) {
      polls.set(id, n + 1);
      if (n + 1 >= startsFor) tabs.find((t) => t.id === id).status = 'ready';
    }
    return tabs.map((t) => ({ ...t }));
  };
  return { woken, request, list };
}

test('the parked restored tabs wake in batches of 4, each batch after the previous left "starting"', async () => {
  const tabs = ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => parked(id));
  const app = fakeApp(tabs);
  const order = [];
  const resumed = [];
  const r = new Revival({
    request: async (m, p) => {
      order.push(['wake', p.tabId, tabs.filter((t) => t.status === 'starting').length]);
      return app.request(m, p);
    },
    list: app.list,
    resumed: (sid) => resumed.push(sid),
    wait: async () => {},
  });
  await r.see(tabs.map((t) => ({ ...t })));
  assert.deepEqual(app.woken, ['tab-a', 'tab-b', 'tab-c', 'tab-d', 'tab-e', 'tab-f']);
  assert.deepEqual(
    order.map(([, , starting]) => starting),
    [0, 1, 2, 3, 0, 1],
    'the fifth waits for the first four',
  );
  assert.deepEqual(resumed, ['a', 'b', 'c', 'd', 'e', 'f']);
  await r.see(tabs.map((t) => ({ ...t, hibernated: true })));
  assert.equal(app.woken.length, 6, 'a tab is woken once per death');
});

test('a batch that never leaves "starting" lets the next one go after the timeout', async () => {
  const tabs = ['a', 'b', 'c', 'd', 'e'].map((id) => parked(id));
  const app = fakeApp(tabs, { startsFor: Infinity });
  const now = clock(0);
  const r = new Revival({ request: app.request, list: app.list, now, settleMs: 10 * 1000, pollMs: 2000, wait: async (ms) => now.add(ms) });
  await r.see(tabs);
  assert.deepEqual(app.woken, ['tab-a', 'tab-b', 'tab-c', 'tab-d', 'tab-e']);
  assert.equal(now(), 20 * 1000);
});

test('without the restored field (an older Maestria) nothing is woken and the sessions pass unchanged', async () => {
  const s = { id: 't', kind: 'claude', sessionId: 's', hibernated: true, status: 'ended', statusLabel: 'Encerrada' };
  const woken = [];
  const r = new Revival({ request: async (m, p) => woken.push(p.tabId), list: async () => [] });
  assert.equal(r.see([s]), null);
  assert.deepEqual(woken, []);
  assert.deepEqual(r.mark([s]), [s]);
});

test('a parked restored tab says why it stopped, and the one cut mid-turn asks to continue', () => {
  const r = new Revival({ request: async () => {}, list: async () => [], midTurn: (s) => s.sessionId === 'busy' });
  const [busy, calm] = r.mark([parked('busy'), parked('calm')]);
  assert.equal(calm.statusLabel, 'interrompida pelo reboot de 05/12 12:39');
  assert.equal(calm.interrupted, undefined);
  assert.equal(busy.interrupted.text, 'interrompida pelo reboot de 05/12 12:39 — continuar?');
  const woke = r.mark([parked('busy', { hibernated: false, status: 'ready', statusLabel: 'Pronto' })])[0];
  assert.equal(woke.statusLabel, 'Pronto');
  assert.ok(woke.interrupted, 'still asks until the next prompt drops the field');
  const { interrupted, ...fresh } = woke;
  assert.ok(interrupted);
  assert.equal(r.mark([{ ...fresh, restored: null }])[0].interrupted, undefined);
  const ptyd = r.mark([parked('busy', { restored: { cause: 'ptyd', at: iso(BOOT) } })])[0];
  assert.equal(ptyd.interrupted.text, 'interrompida em 05/12 12:39 — continuar?');
});

test('a conversation cut mid-turn needs you with "continuar"; a clean restored one does not', () => {
  const links = new Links();
  const store = { get: (sid) => ({ sessionId: sid, busy: sid === 'busy', lastEventAt: BOOT - MIN, prs: [], ignore: [] }) };
  const r = new Revival({ request: async () => ({}), list: async () => [], midTurn: (s) => s.sessionId === 'busy' });
  const fresh = () => [parked('busy', { hibernated: false, status: 'idle' }), parked('calm', { hibernated: false, status: 'idle' })];
  const sessions = r.mark(fresh());
  const ui = { ended: true };
  const cols = panel(links, sessions, { ...store, doneOn: () => [], unseen: () => [], daysBefore: () => [] }, ui, BOOT + MIN).cols;
  const { cards: you, fold } = cols.find((c) => c.id === 'you');
  const busy = you.find((c) => c.title === 'busy');
  assert.match(busy.line, /continuar\?$/);
  assert.ok(busy.menu.some((m) => m.action === 'continue:busy'));
  assert.ok(!fold.cards.find((c) => c.title === 'calm').menu.some((m) => m.action.startsWith('continue')));
  r.drop('tab-busy');
  const after = panel(
    links,
    r.mark(fresh()),
    { ...store, get: (sid) => ({ ...store.get(sid), busy: false }), doneOn: () => [], unseen: () => [], daysBefore: () => [] },
    ui,
    BOOT + MIN,
  );
  assert.doesNotMatch(after.cols[0].fold.cards.find((c) => c.title === 'busy').line, /continuar/);
});
