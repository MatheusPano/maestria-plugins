'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Store, dayOf, startedTask, imagesOf, createdPrs } = require('../lib/store');
const { Links } = require('../lib/links');

const T0 = Date.parse('2026-12-14T09:00:00');
const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'sessions-store-'));
function clock(t = T0) {
  const now = () => t;
  now.add = (ms) => (t += ms);
  return now;
}
const make = (over = {}) =>
  new Store({ file: path.join(over.dir || dir(), 'sessions.json'), now: over.now || clock(), links: over.links || (() => new Links()), ...over });
const tab = (over = {}) => ({
  id: 't1',
  kind: 'claude',
  title: '▲ [S] TASK#7 export',
  sessionId: 's1',
  cwd: '/r',
  branch: 'feature/TASK#7',
  startedAt: '2026-12-14T08:00:00',
  ...over,
});

test('a new conversation starts at its tab; another one in the same tab (a /clear) starts now', () => {
  const now = clock();
  const store = make({ now });
  store.see([tab()]);
  assert.equal(store.get('s1').start, Date.parse('2026-12-14T08:00:00'));
  assert.deepEqual([store.get('s1').name, store.get('s1').task], ['TASK#7 export', { number: 'TASK#7', state: null }]);
  store.see([tab({ sessionId: 's2' })]);
  assert.equal(store.get('s2').start, T0);
});

test('what you typed is "asked"; a prompt the manager or the plugin typed only fills the brief, and a machine prompt is nobody', () => {
  const store = make();
  store.hook('UserPromptSubmit', { session_id: 's1', prompt: 'Brief do gerente: faça o export.' }, tab(), { byUser: false });
  assert.deepEqual([store.get('s1').brief, store.get('s1').asked, store.get('s1').busy], ['Brief do gerente: faça o export.', '', true]);
  store.hook('UserPromptSubmit', { session_id: 's1', prompt: '<pasted_content id="x">usa CSV</pasted_content>' }, tab(), { byUser: true });
  assert.equal(store.get('s1').asked, 'usa CSV');
  store.hook('UserPromptSubmit', { session_id: 's1', prompt: '<task-notification>done</task-notification>' }, tab(), { byUser: true });
  assert.equal(store.get('s1').asked, 'usa CSV');
  store.hook('Stop', { session_id: 's1', last_assistant_message: 'Pronto: https://github.com/o/r/pull/9 está aberto.' }, tab());
  const r = store.get('s1');
  assert.deepEqual(
    [r.busy, r.reply, r.prs],
    [false, 'Pronto: https://github.com/o/r/pull/9 está aberto.', [{ url: 'https://github.com/o/r/pull/9', state: null }]],
  );
});

test("a subagent's hooks neither open nor close the session's own turn", () => {
  const store = make();
  store.hook('Stop', { session_id: 's1', last_assistant_message: 'Posso seguir?' }, tab());
  store.hook('PreToolUse', { session_id: 's1', agent_id: 'a1', tool_name: 'Bash', tool_input: { command: 'ls' } }, tab());
  store.hook('PostToolUse', { session_id: 's1', agent_id: 'a1', tool_name: 'SubagentHandback' }, tab());
  assert.equal(store.get('s1').busy, false);
  assert.equal(store.working('s1'), true, 'the agent is lost with a reboot: it asks to continue');
  store.hook('SubagentStop', { session_id: 's1', agent_id: 'a1' }, tab());
  store.hook('PostToolUse', { session_id: 's1', agent_id: 'a1', tool_name: 'SubagentHandback' }, tab());
  assert.equal(store.working('s1'), false);
  store.hook('PreToolUse', { session_id: 's1', agent_id: 'killed', tool_name: 'Bash' }, tab());
  store.hook('Stop', { session_id: 's1', background_tasks: [{ id: 'a2', type: 'subagent', status: 'running' }] }, tab());
  assert.deepEqual(store.get('s1').agents, ['a2']);
  store.hook('UserPromptSubmit', { session_id: 's1', prompt: 'segue' }, tab());
  store.hook('PostToolUseFailure', { session_id: 's1', agent_id: 'a1', is_interrupt: true }, tab());
  assert.equal(store.get('s1').busy, true);
});

test('a call auto mode blocked marks its idle tab as waiting for you until the next prompt, the call running, or the process ending', () => {
  let read = { text: 'O que falta: mergear.', blocked: { tool_name: 'Bash', tool_input: { description: 'Merge PR 119' } } };
  const store = make({ readReply: () => read });
  const stop = () => store.hook('Stop', { session_id: 's1' }, tab());
  const idle = tab({ status: 'idle' });
  const shown = (s = idle) => store.mark([s])[0];
  stop();
  assert.deepEqual([shown().needsYou, shown().blocked], [true, 'Merge PR 119']);
  assert.equal(shown({ ...idle, hibernated: true }).blocked, undefined, 'its process is gone, and the prompt with it');
  for (const name of ['UserPromptSubmit', 'PreToolUse', 'SessionEnd']) {
    stop();
    store.hook(name, { session_id: 's1', prompt: 'segue', tool_name: 'Bash' }, tab());
    assert.equal(shown(), idle, name);
  }
  stop();
  store.markDone('s1', { by: 'you', text: 'marcado por você' });
  assert.equal(shown().needsYou, true, 'his click does not answer it: nothing may be typed there');
  read = { text: 'Pronto.' };
  stop();
  assert.equal(shown(), idle);
});

test('his click replaces a done by fact; a reopen sets the finished task aside even with a PR still open', () => {
  const store = make();
  const r = store.ensure('s1', tab());
  Object.assign(r, { task: { number: 'TASK#7', state: 'FINISHED', wasOpen: true }, prs: [{ url: 'https://github.com/o/r/pull/1', state: 'OPEN', own: true }] });
  store.markDone('s1', { by: 'fact', text: 'TASK#7 finalizada', key: 'x' });
  assert.equal(store.markDone('s1', { by: 'you', text: 'marcado por você' }), true);
  assert.equal(r.done.by, 'you');
  store.reopen('s1');
  assert.ok(r.ignore.includes('task:TASK#7'));
});

test('a done by fact is taken back without spending its proof; his click is not', () => {
  const store = make();
  const r = store.ensure('s1', tab());
  store.markDone('s1', { by: 'fact', text: 'TASK#7 finalizada', key: 'task:TASK#7' });
  assert.equal(store.retract('s1'), true);
  assert.deepEqual([r.done, r.ignore, r.past], [null, [], []]);
  store.markDone('s1', { by: 'you', text: 'x' });
  assert.equal(store.retract('s1'), false);
});

test('a PR gh fails on is unreadable only after a while, and readable again when it answers; creating a cited PR makes it its work', async () => {
  const now = clock();
  const store = make({ now });
  const url = 'https://github.com/o/r/pull/80';
  store.hook('UserPromptSubmit', { session_id: 's1', prompt: `revisa ${url}` }, tab());
  const r = store.get('s1');
  assert.deepEqual(r.prs, [{ url, state: null, own: true, cited: true }]);
  let answer = null;
  const facts = { pr: async () => answer, taskInfo: async () => null };
  await store.gather(r, facts);
  assert.equal(r.prs[0].unreadable, false);
  now.add(16 * 60 * 1000);
  await store.gather(r, facts);
  assert.equal(r.prs[0].unreadable, true);
  answer = { state: 'OPEN', ci: 'ok' };
  await store.gather(r, facts);
  assert.deepEqual([r.prs[0].state, 'unreadable' in r.prs[0]], ['OPEN', false]);
  store.addPrs(r, [url], true);
  assert.equal('cited' in r.prs[0], false);
});

test('a PR it created and a task it started are its own; the task in the title does not replace the started one', () => {
  const store = make();
  store.hook(
    'PostToolUse',
    { session_id: 's1', tool_name: 'Bash', tool_input: { command: 'gh pr create --title x' }, tool_response: { stdout: 'https://github.com/o/r/pull/12\n' } },
    tab(),
  );
  store.hook('PreToolUse', { session_id: 's1', tool_name: 'Bash', tool_input: { command: 'python3 scripts/wtask.py start --task 96987' } }, tab());
  const r = store.get('s1');
  assert.deepEqual(r.prs, [{ url: 'https://github.com/o/r/pull/12', state: null, own: true }]);
  assert.deepEqual(r.task, { number: 'TASK#96987', state: null, started: true, ref: '#96987' });
  store.see([tab()]);
  assert.equal(store.get('s1').task.number, 'TASK#96987');
  assert.equal(startedTask({ tool_name: 'mcp__wiboor-desk__set_task_status', tool_input: { task: 'BUG#5', status: 'iniciar' } }), 'BUG#5');
  assert.equal(startedTask({ tool_name: 'Bash', tool_input: { command: 'wtask.py end --task 5' } }), null);
  assert.deepEqual(createdPrs({ tool_name: 'Bash', tool_input: { command: 'gh pr view 3' }, tool_response: 'https://github.com/o/r/pull/3' }), []);
});

test('the images it made: a screenshot command and an image file it wrote', () => {
  assert.deepEqual(imagesOf({ tool_name: 'Bash', tool_input: { command: 'grim -g "0,0 800x600" /tmp/shot-1.png && echo ok' } }), ['/tmp/shot-1.png']);
  assert.deepEqual(imagesOf({ tool_name: 'Write', tool_input: { file_path: '/tmp/chart.png' } }), ['/tmp/chart.png']);
  assert.deepEqual(imagesOf({ tool_name: 'Bash', tool_input: { command: 'cp /tmp/a.png /tmp/b.png' } }), [], 'copying is not making');
  const d = dir();
  const file = path.join(d, 'shot.png');
  fs.writeFileSync(file, 'png');
  const store = make({ dir: d });
  store.hook('PostToolUse', { session_id: 's1', tool_name: 'Bash', tool_input: { command: `grim ${file}` } }, tab());
  store.hook('PostToolUse', { session_id: 's1', tool_name: 'Bash', tool_input: { command: 'grim /tmp/gone-123.png' } }, tab());
  assert.deepEqual(store.get('s1').images, [file, '/tmp/gone-123.png']);
  assert.deepEqual(store.images(store.get('s1')), [file]);
});

test('new work on a done session reopens it: the done goes to the past and its proof no longer counts', () => {
  const now = clock();
  const store = make({ now });
  store.see([tab()]);
  assert.equal(store.markDone('s1', { by: 'fact', text: 'PR #1 mergeado', key: 'pr:u1' }), true);
  assert.equal(store.markDone('s1', { by: 'fact', text: 'x' }), false, 'already done');
  assert.deepEqual(
    store.doneOn(dayOf(T0)).map((d) => [d.record.sessionId, d.done.text, d.current]),
    [['s1', 'PR #1 mergeado', true]],
  );
  now.add(24 * 3600 * 1000);
  store.hook('UserPromptSubmit', { session_id: 's1', prompt: 'agora o import' }, tab(), { byUser: true });
  const r = store.get('s1');
  assert.deepEqual([r.done, r.past.length, r.ignore], [null, 1, ['pr:u1']]);
  assert.deepEqual(store.daysBefore(dayOf(now())), [dayOf(T0)]);
  assert.deepEqual(
    store.doneOn(dayOf(T0)).map((d) => d.current),
    [false],
  );
});

test('the records survive a restart; a first 4.0 start takes the 3.x drafts in', () => {
  const d = dir();
  const a = make({ dir: d });
  a.see([tab()]);
  a.markDone('s1', { by: 'you', text: 'marcado por você' });
  a.flush();
  assert.equal(make({ dir: d }).get('s1').done.text, 'marcado por você');

  const old = dir();
  fs.mkdirSync(path.join(old, 'reports'));
  const draft = {
    sessionId: 'x',
    start: 5,
    name: 'velha',
    lastPrompt: 'faz',
    goal: 'meta',
    busy: true,
    prs: [{ url: 'https://github.com/o/r/pull/1', own: true, state: 'OPEN' }],
    task: { number: 'TASK#1', state: 'STARTED' },
  };
  fs.writeFileSync(path.join(old, 'reports', 'live.json'), JSON.stringify({ drafts: { x: draft } }));
  const b = make({ dir: old });
  assert.deepEqual(
    [b.get('x').start, b.get('x').asked, b.get('x').brief, b.get('x').busy, b.get('x').prs, b.get('x').task],
    [5, 'faz', 'meta', true, [{ url: 'https://github.com/o/r/pull/1', state: 'OPEN', own: true }], { number: 'TASK#1', state: 'STARTED' }],
  );
  b.flush();
  fs.writeFileSync(path.join(old, 'reports', 'live.json'), JSON.stringify({ drafts: { y: { ...draft, sessionId: 'y' } } }));
  assert.equal(make({ dir: old }).get('y'), null, 'only once');
});

test('the facts: a PR seen open, a task seen open, and the type of a task started by number', async () => {
  const now = clock();
  const store = make({ now });
  store.see([tab()]);
  const r = store.get('s1');
  r.prs.push({ url: 'https://github.com/o/r/pull/1', state: null, own: true });
  r.task = { number: 'TASK#5', state: null, started: true, ref: '#5' };
  let state = 'OPEN';
  const facts = {
    pr: async () => ({ state, ci: 'ok', head: 'feature/TASK#7', ...(state === 'MERGED' ? { mergedAt: T0 + 1 } : {}) }),
    taskInfo: async (ref) => ({ state: state === 'OPEN' ? 'STARTED' : 'FINISHED', ref: ref === '#5' ? 'BUG#5' : ref, finishedAt: T0 + 2 }),
  };
  let changed = 0;
  store.changed = () => changed++;
  await store.pollFacts([tab()], facts);
  assert.deepEqual([r.prs[0].state, r.prs[0].wasOpen, r.task.number, r.task.state, r.task.wasOpen], ['OPEN', true, 'BUG#5', 'STARTED', true]);
  state = 'MERGED';
  await store.pollFacts([tab()], facts);
  assert.equal(r.prs[0].state, 'OPEN', 'asked again only after a minute');
  now.add(61 * 1000);
  await store.pollFacts([tab()], facts);
  assert.deepEqual([r.prs[0].state, r.prs[0].mergedAt, r.task.state, r.task.finishedAt], ['MERGED', T0 + 1, 'FINISHED', T0 + 2]);
  assert.equal(changed, 2);
});

test('conversations unseen for two weeks without a recent done are forgotten', () => {
  const now = clock();
  const store = make({ now });
  store.see([tab(), tab({ id: 't2', sessionId: 's2' }), tab({ id: 't3', sessionId: 's3' })]);
  now.add(10 * 24 * 3600 * 1000);
  store.markDone('s2', { by: 'you', text: 'x' });
  now.add(5 * 24 * 3600 * 1000);
  assert.equal(store.prune(new Set(['s3'])), 1);
  assert.deepEqual(Object.keys(store.records).sort(), ['s2', 's3']);
});

test('a done is unseen until he sees it, across restarts and past the two weeks', () => {
  const now = clock();
  const d = dir();
  const store = make({ now, dir: d });
  store.see([tab(), tab({ id: 't2', sessionId: 's2' })]);
  store.markDone('s1', { by: 'fact', text: 'TASK#7 finalizada', key: 'task:TASK#7' });
  store.markDone('s2', { by: 'you', text: 'marcado por você' });
  now.add(30 * 24 * 3600 * 1000);
  assert.equal(store.prune(), 1);
  store.flush();
  const again = make({ now, dir: d });
  assert.deepEqual(
    again.unseen().map((x) => x.record.sessionId),
    ['s1'],
    'his own click is seen already',
  );
  assert.deepEqual([again.markSeen('s1'), again.markSeen('s1'), again.unseen()], [true, false, []]);
});

test('a v1 file did not track what he saw: only the last day with a done comes back as unseen', () => {
  const d = dir();
  const done = (days) => ({ at: T0 - days * 24 * 3600 * 1000, by: 'fact', text: 'x' });
  const records = Object.fromEntries([0, 3, 4].map((n) => [`d${n}`, { sessionId: `d${n}`, past: [], done: done(n) }]));
  fs.writeFileSync(path.join(d, 'sessions.json'), JSON.stringify({ v: 1, records }));
  const store = make({ dir: d });
  const ids = () => store.unseen().map((x) => x.record.sessionId);
  assert.deepEqual(ids(), ['d0', 'd3']);
});

test('a new reply on a done he saw, with no prompt from anyone, is news again', () => {
  const store = make();
  const stop = (text) => store.hook('Stop', { session_id: 's1', last_assistant_message: text }, tab());
  stop('Fiz.');
  store.markDone('s1', { by: 'fact', text: 'x' });
  store.markSeen('s1');
  stop('Fiz.');
  assert.equal(store.unseen().length, 0);
  store.hook('UserPromptSubmit', { session_id: 's1', prompt: '<task-notification>shell</task-notification>' }, tab());
  stop('O deploy falhou no fim.');
  assert.equal(store.unseen().length, 1);
});

test('a very long reply keeps how it opens and how it ends', () => {
  const store = make();
  store.hook('Stop', { session_id: 's1', last_assistant_message: `Abre. ${'x'.repeat(20000)} Fecha.` }, tab());
  const { reply } = store.get('s1');
  assert.ok(reply.startsWith('Abre.') && reply.includes('[…]') && reply.endsWith('Fecha.') && reply.length < 12100);
});

test('a reopened done keeps the reply it ended with', () => {
  const store = make();
  store.hook('Stop', { session_id: 's1', last_assistant_message: 'Fiz o export.' }, tab());
  store.markDone('s1', { by: 'you', text: 'x' });
  store.hook('UserPromptSubmit', { session_id: 's1', prompt: 'agora o import' }, tab());
  store.hook('Stop', { session_id: 's1', last_assistant_message: 'Fiz o import.' }, tab());
  assert.equal(store.get('s1').past[0].reply, 'Fiz o export.');
});

test('a reopen sets aside every proof it held, and the reopened done leaves that day', () => {
  const now = clock();
  const store = make({ now });
  store.see([tab()]);
  const r = store.get('s1');
  r.task = { number: 'TASK#5', state: 'FINISHED', finishedAt: T0 + 1 };
  r.prs = [{ url: 'https://github.com/o/r/pull/1', state: 'MERGED', own: true, mergedAt: T0 + 1 }];
  store.markDone('s1', { by: 'fact', text: 'TASK#5 finalizada', key: 'task:TASK#5' });
  store.reopen('s1');
  assert.deepEqual(r.ignore, ['task:TASK#5', 'pr:https://github.com/o/r/pull/1']);
  assert.equal(require('../lib/state').proofOf(r), null);
  assert.deepEqual(store.doneOn(dayOf(T0)), []);
});

test('a message with only an image reopens a done; a machine prompt does not', () => {
  const store = make();
  store.see([tab()]);
  store.markDone('s1', { by: 'you', text: 'x' });
  store.hook('UserPromptSubmit', { session_id: 's1', prompt: '<task-notification>shell done</task-notification>' }, tab(), { byUser: true });
  assert.ok(store.get('s1').done);
  store.hook('UserPromptSubmit', { session_id: 's1', prompt: '' }, tab(), { byUser: true });
  assert.equal(store.get('s1').done, null);
});

test('a task started by its UUID is not read as a number', () => {
  assert.equal(startedTask({ tool_name: 'Bash', tool_input: { command: 'wtask.py start --task 3fa85f64-5717-4562-b3fc-2c963f66afa6' } }), null);
  assert.equal(startedTask({ tool_name: 'Bash', tool_input: { command: 'wtask.py start --task 96987 && echo ok' } }), '#96987');
});
