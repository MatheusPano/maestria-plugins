'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Revival, CONTINUE, continueText } = require('../lib/revive');
const { ReportStore } = require('../lib/report-store');
const { Reporter } = require('../lib/reporter');
const { Links } = require('../lib/links');
const { cardData, liveOf } = require('../lib/cards');
const { sidebar } = require('../lib/tree');

const at = (d, h, m = 0) => new Date(2026, 11, d, h, m).getTime();
const iso = (ms) => {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:00.000`;
};
const MIN = 60 * 1000;
const BOOT = at(5, 12, 39);
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'sessions-revive-'));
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
  assert.deepEqual(order.map(([, , starting]) => starting), [0, 1, 2, 3, 0, 1], 'the fifth waits for the first four');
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

test('the card of a conversation cut mid-turn waits on you with one click to continue', () => {
  const r = new Revival({ request: async () => {}, list: async () => [], midTurn: () => true });
  const [s] = r.mark([parked('busy', { hibernated: false, status: 'ready', statusLabel: 'Pronto' })]);
  const ui = { picked: {}, rejecting: {}, clears: {}, open: {}, writing: {}, staleMs: 0 };
  const c = cardData({ key: `@${s.id}`, node: { name: 'busy', tabId: s.id, free: true }, session: s, card: null }, liveOf([s]), ui, BOOT + MIN);
  assert.equal(c.state, 'needs_you');
  assert.equal(c.kind, 'continue');
  assert.equal(c.headline, continueText(s.restored));
  assert.equal(c.badge, 'interrompida');
  assert.equal(c.acts.continue, `continue:@${s.id}`);
  assert.equal(CONTINUE, 'continue de onde parou');
});

test('the sidebar never calls a restored tab "Encerrada" nor "Hibernada"', () => {
  const r = new Revival({ request: async () => {}, list: async () => [], midTurn: (s) => s.sessionId === 'busy' });
  const links = new Links({}, () => 1);
  const g = links.add({ tabId: 'g', name: 'g', manager: true });
  links.add({ tabId: 'tab-busy', parent: g, name: 'busy' });
  const sessions = r.mark([{ id: 'g', kind: 'claude', title: 'g', status: 'idle', statusLabel: 'Ocioso' }, parked('busy'), parked('calm')]);
  const items = sidebar(links, sessions, {}, BOOT + MIN).blocks.flatMap((b) => b.items || []);
  assert.equal(items.some((i) => /Encerrada|Hibernada/.test(i.subtitle || '')), false);
  assert.ok(items.some((i) => i.title === 'busy' && i.subtitle === 'interrompida pelo reboot de 05/12 12:39 — continuar?'));
  assert.ok(items.some((i) => i.title === 'calm' && i.subtitle === 'interrompida pelo reboot de 05/12 12:39'));
});

test('the draft of a restored tab becomes the line of its death: a reboot at the boot, a ptyd death as interrupted or crash', () => {
  const dir = tmp();
  const now = clock(at(5, 9, 0));
  const links = new Links({}, now);
  const a = new Reporter({ store: new ReportStore(dir), links: () => links, now });
  const live = (id) => ({ id: `tab-${id}`, kind: 'claude', title: id, sessionId: id, cwd: '/r', status: 'idle' });
  a.observe(['busy', 'calm', 'mid', 'idle'].map(live));
  now.add(MIN);
  for (const id of ['busy', 'mid']) a.hook('UserPromptSubmit', { session_id: id, prompt: 'roda' }, live(id));

  now.add(5 * MIN);
  const b = new Reporter({ store: new ReportStore(dir), links: () => links, now });
  const ptyd = { cause: 'ptyd', at: iso(at(5, 9, 3)), seenAt: iso(at(5, 9, 3)) };
  const list = [parked('busy'), parked('calm'), parked('mid', { restored: ptyd }), parked('idle', { restored: ptyd })];
  assert.equal(b.midTurnOf(list[0]), true);
  assert.equal(b.midTurnOf(list[1]), false);
  const ended = b.observe(list);
  assert.deepEqual(
    ended.map((e) => [e.line.sessionId, e.line.outcome, e.line.midTurn, e.closed]).sort(),
    [['busy', 'reboot', true, false], ['calm', 'reboot', false, false], ['idle', 'crash', false, false], ['mid', 'interrupted', true, false]],
  );
  assert.equal(ended.find((e) => e.line.sessionId === 'busy').line.end, BOOT);
  assert.deepEqual(Object.keys(b.drafts), []);
  assert.deepEqual(b.observe(list), [], 'a restored tab ends once');
  assert.equal(b.midTurnOf(parked('busy', { hibernated: false, status: 'ready' })), true, 'after the wake the line still knows');
  assert.equal(b.midTurnOf(parked('calm', { hibernated: false, status: 'ready' })), false);
  const md = fs.readFileSync(path.join(dir, '2026-12-05.md'), 'utf8');
  assert.doesNotMatch(md, /encerrada/i);
});

test('"não continuar" or a dismissed card takes the cut conversation out of "Esperam você"', () => {
  const r = new Revival({ request: async () => {}, list: async () => [], midTurn: () => true });
  const raw = parked('busy', { hibernated: false, status: 'ready', statusLabel: 'Pronto' });
  const ui = { picked: {}, rejecting: {}, clears: {}, open: {}, writing: {}, staleMs: 0 };
  const node = { name: 'busy', tabId: raw.id };
  const [s] = r.mark([raw]);
  const card = { state: 'working', dismissed: true, at: BOOT };
  assert.notEqual(cardData({ key: 'k1', node, session: s, card }, liveOf([s]), ui, BOOT + MIN).state, 'needs_you');
  const open = cardData({ key: 'k1', node, session: s, card: null }, liveOf([s]), ui, BOOT + MIN);
  assert.ok(open.menu.some((m) => m.action === 'nocontinue:k1'));
  r.drop(raw.id);
  const [after] = r.mark([raw]);
  assert.equal(after.interrupted, undefined);
});

test('a restored tab that wakes and hibernates again before any prompt is not a second death', () => {
  const dir = tmp();
  const now = clock(at(5, 13, 0));
  const links = new Links({}, now);
  const r = new Reporter({ store: new ReportStore(dir), links: () => links, now });
  r.observe([parked('calm')]);
  assert.equal(new ReportStore(dir).readDay('2026-12-05').length, 1);
  now.add(MIN);
  r.hook('SessionStart', { session_id: 'calm' }, parked('calm', { hibernated: false, status: 'ready' }));
  r.observe([parked('calm', { hibernated: false, status: 'ready' })]);
  now.add(MIN);
  assert.deepEqual(r.observe([parked('calm')]), []);
  assert.equal(new ReportStore(dir).readDay('2026-12-05').length, 1);
});

test('the manager hears that a session was cut mid-turn by the reboot, not that it hibernated', () => {
  const relay = require('../lib/relay');
  const links = new Links({}, () => 1);
  const g = links.add({ tabId: 'g', name: 'g', manager: true });
  const w = links.add({ tabId: 'tab-busy', parent: g, name: 'busy' });
  relay.queue(links, w, { kind: 'interrupted', text: 'reboot' });
  const text = relay.digest(links, links.nodes[g].events, [parked('busy')], BOOT + MIN, {});
  assert.match(text, /interrompida no meio do turno pelo reboot da máquina/);
  assert.doesNotMatch(text, /hibernou/);
});
