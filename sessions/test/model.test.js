'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openClaude, typeLater, valid } = require('../lib/model');

function fake(statuses) {
  const calls = [];
  const queue = [...statuses];
  const request = async (method, params) => {
    calls.push([method, params]);
    if (method === 'session.openClaude') return { tabId: 't1' };
    if (method === 'sessions.list') {
      const status = queue.length > 1 ? queue.shift() : queue[0];
      return [{ id: 't1', status, sessionId: status === 'starting' ? null : 's1' }];
    }
    return null;
  };
  return { calls, request };
}

test('without a model the prompt goes in openClaude as before', async () => {
  const { calls, request } = fake(['ready']);
  const r = await openClaude(request, { cwd: '/x', prompt: 'hi' }, '');
  assert.deepEqual(calls, [['session.openClaude', { cwd: '/x', prompt: 'hi' }]]);
  assert.equal(r.model, null);
});

test('with a model, /model is typed once the tab is ready, then the prompt', async () => {
  const { calls, request } = fake(['starting', 'starting', 'ready']);
  const r = await openClaude(request, { cwd: '/x', prompt: 'hi' }, 'sonnet', { sleep: async () => {} });
  assert.deepEqual(
    calls.filter(([m]) => m !== 'sessions.list'),
    [
      ['session.openClaude', { cwd: '/x' }],
      ['terminal.sendText', { tabId: 't1', text: '/model sonnet', submit: true }],
      ['terminal.sendText', { tabId: 't1', text: 'hi', submit: true }],
    ],
  );
  assert.deepEqual(r, { tabId: 't1', model: 'sonnet' });
});

const tick = () => new Promise((r) => setImmediate(r));

/** A tab stopped at a startup question; the app may already call it ready. */
function asking(status = 'starting') {
  const calls = [];
  const tab = { id: 't1', status };
  const other = { id: 'x', status: 'idle', sessionId: 'sx' };
  const request = async (method, params) => {
    if (method === 'session.openClaude') return { tabId: 't1' };
    if (method === 'sessions.list') return tab.gone ? (tab.alone ? [] : [other]) : [other, { ...tab }];
    calls.push(params.text);
    return null;
  };
  const start = (over = {}) => Object.assign(tab, { status: 'ready', sessionId: 's1' }, over);
  return { calls, tab, request, start };
}
const opening = (request, over = {}) => openClaude(request, { cwd: '/x', prompt: 'hi', ...over }, 'opus', { sleep: tick, readyMs: 1000 });
const ticks = async (n = 20) => {
  for (let i = 0; i < n; i++) await tick();
};

test('nothing is typed while Claude asks something at startup, even when the app calls the tab ready; it goes once Claude starts', async () => {
  for (const status of ['starting', 'ready']) {
    const { calls, request, start } = asking(status);
    const r = await opening(request);
    await ticks();
    assert.deepEqual([r.tabId, r.model, r.first, calls], ['t1', null, { model: 'opus', prompt: 'hi' }, []]);
    start();
    assert.equal(await r.late, true);
    assert.deepEqual(calls, ['/model opus', 'hi']);
  }
});

test('a tab opened with a model and no prompt also waits for the answer', async () => {
  const { calls, request, start } = asking();
  const r = await opening(request, { prompt: undefined });
  start();
  assert.equal(await r.late, true);
  assert.deepEqual(calls, ['/model opus']);
});

test('the tab closing is an error while opening, and false once it was waiting', async () => {
  const dead = asking();
  dead.tab.exited = true;
  await assert.rejects(opening(dead.request), /fechou/);
  const { calls, tab, request } = asking();
  const r = await opening(request);
  tab.gone = true;
  await ticks(4);
  tab.gone = false;
  await ticks(4);
  assert.equal(await Promise.race([r.late, 'still waiting']), 'still waiting', 'missing for a moment is not closed');
  tab.gone = true;
  assert.equal(await r.late, false);
  assert.deepEqual(calls, []);
});

test('after you may have typed in the tab, the texts wait until you leave it', async () => {
  const { calls, tab, request, start } = asking();
  const r = await opening(request);
  start({ status: 'working', focused: true });
  await ticks();
  tab.status = 'idle';
  await ticks();
  assert.deepEqual(calls, []);
  tab.focused = false;
  assert.equal(await r.late, true);
  assert.deepEqual(calls, ['/model opus', 'hi']);
});

test('closing the only open tab counts as closed', async () => {
  const { tab, request } = asking();
  const r = await opening(request);
  Object.assign(tab, { gone: true, alone: true });
  assert.equal(await r.late, false);
});

test('typing seen while opening still holds the texts back once the opening wait is over', async () => {
  const { calls, tab, request, start } = asking();
  start({ status: 'working', focused: true });
  const r = await opening(request);
  tab.status = 'idle';
  await ticks();
  assert.deepEqual(calls, []);
  tab.focused = false;
  assert.equal(await r.late, true);
});

test('a kept text follows the tab to the id a Maestria restart gave it', async () => {
  const node = { tabId: 'old' };
  const sent = [];
  const request = async (method, p) => (method === 'sessions.list' ? [{ id: 'new', status: 'idle', sessionId: 's1' }] : sent.push(p.tabId));
  const late = typeLater(request, () => node.tabId, { model: 'opus' }, { sleep: tick, touched: true });
  await ticks(4);
  node.tabId = 'new';
  assert.equal(await late, true);
  assert.deepEqual(sent, ['new']);
});

test('texts kept from before a restart do not go into a focused tab', async () => {
  const { calls, tab, request, start } = asking();
  start({ focused: true });
  const late = typeLater(request, () => 't1', { model: 'opus', prompt: 'hi' }, { sleep: tick, touched: true });
  await ticks();
  assert.deepEqual(calls, []);
  tab.focused = false;
  assert.equal(await late, true);
});

test('model names with spaces or newlines are refused', () => {
  assert.deepEqual([valid('sonnet'), valid('claude-opus-5-5'), valid('opus\nrm'), valid('a b'), valid('')], [true, true, false, false, false]);
});
