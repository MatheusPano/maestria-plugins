'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Store } = require('../lib/store');
const { replies } = require('../lib/replies');
const { panel } = require('../lib/board');
const { cases, NOW } = require('./board-cases');

const T0 = Date.parse('2026-12-14T09:00:00');
const MIN = 60000;
const tab = { id: 't1', kind: 'claude', title: 'x', sessionId: 's1', cwd: '/r', startedAt: '2026-12-14T08:00:00' };

function make(metas = {}) {
  let t = T0;
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sessions-team-')), 'sessions.json');
  const store = new Store({ file, now: () => t, readAgent: (sessionId, cwd, id) => metas[id] || null });
  const hook = (name, p = {}) => store.hook(name, { session_id: 's1', ...p }, tab);
  const team = () => store.get('s1').team.map((a) => [a.id, a.name, a.doing, a.endAt ? 'ended' : 'running']);
  return { store, hook, team, wait: (ms) => (t += ms), at: () => t };
}

test('each subagent has its name, what it is doing, and whether it ended', () => {
  const { store, hook, team, wait } = make({ a1: { name: 'Revisa o plugin' }, a2: { name: 'Mede o tempo' } });
  hook('PreToolUse', { agent_id: 'a1', tool_name: 'Read', tool_input: { file_path: '/r/a.js' } });
  hook('PreToolUse', { agent_id: 'a2', agent_type: 'Explore', tool_name: 'Bash', tool_input: { command: 'ls' } });
  wait(2 * MIN);
  hook('PreToolUse', { agent_id: 'a1', tool_name: 'Bash', tool_input: { command: 'npm test', description: 'Roda os testes' } });
  hook('SubagentStop', { agent_id: 'a2' });
  assert.deepEqual(team(), [
    ['a1', 'Revisa o plugin', 'Roda os testes', 'running'],
    ['a2', 'Mede o tempo', 'ls', 'ended'],
  ]);
  const [, a2] = store.get('s1').team;
  assert.deepEqual([a2.at, a2.endAt], [T0, T0 + 2 * MIN]);
});

test('without its file yet the agent shows its type, and the name comes with a later hook', () => {
  const metas = {};
  const { hook, team } = make(metas);
  hook('PreToolUse', { agent_id: 'a1', agent_type: 'Explore', tool_name: 'Read' });
  assert.equal(team()[0][1], 'Explore');
  metas.a1 = { name: 'Procura o bug' };
  hook('PreToolUse', { agent_id: 'a1', agent_type: 'Explore', tool_name: 'Read' });
  assert.equal(team()[0][1], 'Procura o bug');
});

test('an agent that called no tool shows once it stops, and one called again runs again', () => {
  const { store, hook, team } = make({ a1: { name: 'Responde', startedAt: T0 - 3 * MIN } });
  hook('SubagentStop', { agent_id: 'a1' });
  assert.equal(team()[0][3], 'ended');
  assert.equal(store.get('s1').team[0].at, T0 - 3 * MIN);
  hook('PreToolUse', { agent_id: 'a1', tool_name: 'Read' });
  assert.equal(team()[0][3], 'running');
});

test('the stop of an agent never seen and with no file, one internal to Claude Code, is not listed', () => {
  const { store, hook } = make();
  hook('SubagentStop', { agent_id: 'inner', agent_type: '' });
  assert.deepEqual(store.get('s1').team || [], []);
});

test("the session's Stop ends the agents it no longer lists and shows the ones it lists", () => {
  const { hook, team } = make({ a2: { name: 'Novo' } });
  hook('PreToolUse', { agent_id: 'a1', tool_name: 'Read' });
  hook('Stop', { background_tasks: [{ id: 'a2', type: 'subagent', status: 'running' }] });
  assert.deepEqual(
    team().map((a) => [a[0], a[3]]),
    [
      ['a1', 'ended'],
      ['a2', 'running'],
    ],
  );
});

test('an agent whose file says it finished ends without its hook, unless it was called again since', () => {
  const metas = {};
  const { store, hook, team, wait } = make(metas);
  hook('PreToolUse', { agent_id: 'a1', tool_name: 'Read' });
  metas.a1 = { name: 'Lê', finishedAt: T0 - MIN };
  store.see([tab]);
  assert.equal(team()[0][3], 'running');
  metas.a1 = { name: 'Lê', finishedAt: T0 + MIN };
  wait(2 * MIN);
  store.see([tab]);
  assert.deepEqual([team()[0][3], store.get('s1').team[0].endAt], ['ended', T0 + MIN]);
  assert.equal(store.get('s1').team[0].cut, false);
  hook('PreToolUse', { agent_id: 'a1', tool_name: 'Read' });
  metas.a1 = { name: 'Lê', finishedAt: T0 + 3 * MIN, cut: true };
  store.see([tab]);
  assert.equal(store.get('s1').team[0].cut, true);
});

test('your next prompt clears the ones that ended; a machine prompt does not', () => {
  const { hook, team } = make();
  hook('PreToolUse', { agent_id: 'a1', tool_name: 'Read' });
  hook('PreToolUse', { agent_id: 'a2', tool_name: 'Read' });
  hook('SubagentStop', { agent_id: 'a1' });
  hook('UserPromptSubmit', { prompt: '<task-notification>done</task-notification>' });
  assert.equal(team().length, 2);
  hook('UserPromptSubmit', { prompt: 'segue' });
  assert.deepEqual(
    team().map((a) => a[0]),
    ['a2'],
  );
});

test('the agents of a process that died stopped when last heard; a compaction does not touch them', () => {
  const died = {
    'the process ended': ({ hook }) => hook('SessionEnd', { reason: 'other' }),
    'the conversation came back in a new process': ({ hook }) => hook('SessionStart', { source: 'resume' }),
    'the tab hibernated': ({ store }) => store.see([{ ...tab, hibernated: true }]),
  };
  for (const [how, die] of Object.entries(died)) {
    const t = make();
    t.hook('UserPromptSubmit', { prompt: 'faz' });
    t.hook('PreToolUse', { agent_id: 'a1', tool_name: 'Read' });
    t.wait(5 * MIN);
    t.hook('SessionStart', { source: 'compact' });
    assert.equal(t.team()[0][3], 'running');
    die(t);
    const [a] = t.store.get('s1').team;
    assert.deepEqual([a.endAt, a.cut], [T0, true], how);
    t.hook('PreToolUse', { agent_id: 'a1', tool_name: 'Read' });
    assert.deepEqual([t.team()[0][3], a.cut], ['running', false], how);
  }
});

test('past the limit the ones that ended leave first, never one that runs', () => {
  const { hook, team } = make();
  hook('PreToolUse', { agent_id: 'long', tool_name: 'Read' });
  for (let i = 0; i < 60; i++) {
    hook('PreToolUse', { agent_id: `b${i}`, tool_name: 'Read' });
    hook('SubagentStop', { agent_id: `b${i}` });
  }
  assert.deepEqual([team().length, team()[0][0], team().at(-1)[0]], [40, 'long', 'b59']);
});

test('a record of an older version, with no team, takes agents', () => {
  const { store, hook, team } = make();
  hook('UserPromptSubmit', { prompt: 'oi' });
  delete store.get('s1').team;
  store.see([tab]);
  hook('Stop', {});
  hook('UserPromptSubmit', { prompt: 'segue' });
  hook('PreToolUse', { agent_id: 'a1', tool_name: 'Read' });
  assert.equal(team().length, 1);
});

test('the agent file gives the name and whether it finished', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'sessions-home-'));
  const project = path.join(home, '.claude', 'projects', '-r');
  fs.mkdirSync(path.join(project, 's1', 'subagents'), { recursive: true });
  fs.writeFileSync(path.join(project, 's1.jsonl'), '');
  const meta = (id, j) => fs.writeFileSync(path.join(project, 's1', 'subagents', `agent-${id}.meta.json`), j);
  meta('a1', JSON.stringify({ agentType: 'Explore', description: 'Procura o bug', name: 'bug', finished: true }));
  meta('a2', JSON.stringify({ agentType: 'Explore' }));
  meta('a3', '{"agentTy');
  const { agent } = replies(home);
  const { mtimeMs } = fs.statSync(path.join(project, 's1', 'subagents', 'agent-a1.meta.json'));
  assert.deepEqual(agent('s1', '/r', 'a1'), { name: 'Procura o bug', startedAt: 0, finishedAt: mtimeMs, cut: false });
  assert.deepEqual(agent('s1', '/r', 'a2'), { name: 'Explore', startedAt: 0, finishedAt: 0, cut: false });
  assert.deepEqual([agent('s1', '/r', 'a3'), agent('s1', '/r', 'none'), agent('s1', '/r', '../../x')], [null, null, null]);
});

test('an agent cut by an Esc finished: its file says stopped, or its transcript ends in the interruption', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'sessions-home-'));
  const dir = path.join(home, '.claude', 'projects', '-r', 's1', 'subagents');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(home, '.claude', 'projects', '-r', 's1.jsonl'), '');
  const said = (role, text) => JSON.stringify({ type: role, message: { role, content: [{ type: 'text', text }] } });
  const esc = said('user', '[Request interrupted by user for tool use]');
  const put = (id, extra, lines) => {
    fs.writeFileSync(path.join(dir, `agent-${id}.meta.json`), JSON.stringify({ description: id, ...extra }));
    fs.writeFileSync(path.join(dir, `agent-${id}.jsonl`), lines.join('\n') + '\n');
  };
  put('stopped', { stoppedByUser: true }, [said('user', 'faz')]);
  put('esc', {}, [said('user', 'x'.repeat(20000)), esc]);
  put('again', {}, [esc, said('user', 'segue')]);
  put('quotes', {}, [said('assistant', '[Request interrupted by user] é o texto')]);
  put('back', { finished: true }, [esc]);
  fs.utimesSync(path.join(dir, 'agent-back.meta.json'), 1000, 1000);
  const { agent } = replies(home);
  const ended = (id) => agent('s1', '/r', id).finishedAt > 0;
  assert.deepEqual(['stopped', 'esc', 'again', 'quotes'].map(ended), [true, true, false, false]);
  assert.ok(agent('s1', '/r', 'esc').startedAt > 0);
  assert.deepEqual(
    ['stopped', 'esc', 'again'].map((id) => agent('s1', '/r', id).cut),
    [true, true, false],
  );
  const back = agent('s1', '/r', 'back');
  assert.deepEqual([back.finishedAt, back.cut], [fs.statSync(path.join(dir, 'agent-back.jsonl')).mtimeMs, true]);
});

const card = (over = {}, ui = {}) => {
  const c = cases();
  Object.assign(c.store.get('running'), over.r);
  Object.assign(
    c.sessions.find((s) => s.id === 'running'),
    over.s,
  );
  const p = panel(c.links, c.sessions, c.store, ui, NOW);
  return p.cols.flatMap((col) => [...col.cards, ...col.fold.cards]).find((x) => x.title === 'running');
};
const agent = (id, over = {}) => ({ id, name: `agente ${id}`, doing: `faz ${id}`, at: NOW - 10 * MIN, heardAt: NOW, ...over });

test('the card lists who is running, and the click brings the ones that ended', () => {
  const team = [agent('a'), agent('b', { at: NOW - 3 * MIN }), agent('c', { endAt: NOW - 6 * MIN }), agent('d', { at: NOW - 2 * MIN, endAt: NOW - 1 * MIN })];
  const closed = card({ r: { team } }).team;
  assert.deepEqual([closed.show, closed.label, closed.toggle, closed.act], [true, '2 agentes rodando · 2 terminaram', 'ver todos', 'team:running']);
  assert.deepEqual(
    closed.rows.map((x) => [x.name, x.doing, x.age, x.tone]),
    [
      ['agente a', 'faz a', '10 min', 'accent'],
      ['agente b', 'faz b', '3 min', 'accent'],
    ],
  );
  const open = card({ r: { team } }, { team: { running: true } }).team;
  assert.equal(open.toggle, 'recolher');
  assert.deepEqual(
    open.rows.slice(2).map((x) => [x.name, x.doing, x.age, x.tone]),
    [
      ['agente d', 'terminou', '1 min', 'green'],
      ['agente c', 'terminou', '4 min', 'green'],
    ],
  );
});

test('many running agents show the first four until the click', () => {
  const team = [1, 2, 3, 4, 5, 6].map((n) => agent(`n${n}`));
  assert.deepEqual([card({ r: { team } }).team.rows.length, card({ r: { team } }).team.toggle], [4, 'ver todos']);
  assert.equal(card({ r: { team } }, { team: { running: true } }).team.rows.length, 6);
});

test('nothing to open when every agent is already on the card, and no list without agents', () => {
  assert.equal(card({ r: { team: [agent('a')] } }).team.toggle, '');
  assert.equal(card().team.show, false);
});

test('the listed agents leave the chip to the shell; a hibernated tab has none running', () => {
  const team = [agent('a')];
  assert.deepEqual(
    card({ r: { team } }).chips.map((k) => k.label),
    ['shell'],
  );
  const asleep = card({ r: { team }, s: { hibernated: true, status: 'idle' } }, { ended: true, team: { running: true } });
  const dead = card({ r: { team: [agent('a', { endAt: NOW, cut: true }), agent('b')] } }).team;
  assert.equal(dead.label, '1 agente rodando · 1 parou');
  assert.deepEqual([asleep.team.label, asleep.team.rows[0].doing, asleep.team.rows[0].tone], ['1 agente parou', 'parou', 'faint']);
});
