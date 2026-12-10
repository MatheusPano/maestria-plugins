'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Links } = require('../lib/links');
const { diagnose, sweep, report } = require('../lib/doctor');

const NOW = Date.parse('2026-11-11T12:00:00');
const MIN = 60 * 1000;

test('the doctor finds a closed manager with open sessions, a closed session left in the tree, a conversation without hooks and broken copies', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sessions-doctor-'));
  fs.writeFileSync(path.join(dataDir, 'links.json.estragado-1'), '{');
  const l = new Links({}, () => NOW);
  const boss = l.add({ tabId: 'fechado', name: 'tarefas', manager: true });
  l.nodes[boss].sessionId = 's-boss';
  l.add({ tabId: 'k', parent: boss, name: 'filha' });
  const empty = l.add({ tabId: 'sumiu', parent: boss, name: 'vazia' });
  const sessions = [
    { id: 'k', kind: 'claude', title: 'filha', status: 'idle', sessionId: 's-k' },
    { id: 'solta', kind: 'claude', title: 'sem hooks', status: 'unknown' },
  ];
  const found = diagnose(l, sessions, { dataDir, now: NOW });
  assert.deepEqual(
    found.map((f) => [f.fix, Boolean(f.auto)]),
    [
      [`resume:${boss}`, false],
      [`forget:${empty}`, true],
      ['', false],
      ['sweep:broken', true],
    ],
  );
  assert.match(found[0].title, /"tarefas" está fechado e tem 1 sessão aberta/);
  assert.match(found[1].title, /"vazia" fechou e ficou na árvore/);
  assert.match(found[2].detail, /"sem hooks"/);
  assert.equal(
    found.some((f) => /cart(ão|ões)/.test(f.title + f.detail)),
    false,
    'nothing about the old cards',
  );
  const r = report(found, l, sessions);
  assert.deepEqual([r.summary, r.counts, r.canFixAll, r.fixAllLabel], ['4 coisas para olhar', '3 sessões na árvore, 1 abertas', true, 'arrumar 2 automáticas']);
  assert.equal(sweep('proof', dataDir), 0, 'the proof images are gone since 2.0.0: nothing to sweep');
  assert.equal(sweep('broken', dataDir), 1);
  assert.deepEqual(
    diagnose(l, sessions, { dataDir, now: NOW }).map((f) => f.fix),
    [`resume:${boss}`, `forget:${empty}`, ''],
  );
});

test('a live tab working with its hooks quiet for over 10 min is flagged: state cannot be deduced; a tool inside an open turn, a hibernated or exited tab is not', () => {
  const l = new Links({}, () => NOW);
  const g = l.add({ tabId: 'g', name: 'g', manager: true });
  const viaNode = l.add({ tabId: 'n', parent: g, name: 'pelo nó' });
  l.nodes[viaNode].busyAt = NOW - 11 * MIN;
  const tab = (id, status, facts, extra = {}) => ({ id, kind: 'claude', title: id, status, sessionId: `s-${id}`, facts, ...extra });
  const quiet = (ago) => ({ lastEventAt: NOW - ago * MIN, lastTool: { line: 'npm test', at: NOW - 20 * MIN } });
  const sessions = [
    tab('g', 'idle', null),
    tab('calada', 'working', quiet(12)),
    tab('ferramenta', 'tool', quiet(15)),
    tab('n', 'tool', null),
    tab('recente', 'working', quiet(9)),
    tab('testes', 'tool', { busy: true, lastEventAt: NOW - 30 * MIN, lastTool: { line: 'npm test', at: NOW - 40 * MIN } }),
    tab('parada', 'idle', quiet(60)),
    tab('dorme', 'working', quiet(60), { hibernated: true }),
    tab('saiu', 'working', quiet(60), { exited: true }),
    tab('sem-nada', 'working', null),
  ];
  const found = diagnose(l, sessions, { now: NOW }).filter((f) => /sem hooks há mais de 10 min/.test(f.title));
  assert.equal(found.length, 1);
  assert.equal(found[0].title, '3 conversas vivas sem hooks há mais de 10 min');
  assert.match(found[0].detail, /^"calada", "ferramenta", "n"\./);
  assert.match(found[0].detail, /não dá para deduzir o estado/);
  assert.equal(
    diagnose(l, sessions, { now: NOW - 5 * MIN }).some((f) => /sem hooks há mais de 10 min/.test(f.title)),
    false,
  );
});

test('gerente fechado sem sessionId não oferece retomar; árvore em dia diz "Tudo certo."', () => {
  const l = new Links({}, () => NOW);
  const boss = l.add({ tabId: 'fechado', name: 'g', manager: true });
  l.add({ tabId: 'k', parent: boss, name: 'k' });
  const found = diagnose(l, [{ id: 'k', kind: 'claude', title: 'k', status: 'idle', sessionId: 's' }], { now: NOW });
  assert.deepEqual(
    found.map((f) => f.fix),
    [''],
  );
  assert.match(found[0].detail, /não dá pra retomar/);
  const ok = new Links({}, () => NOW);
  ok.add({ tabId: 'g', name: 'g', manager: true });
  const sessions = [{ id: 'g', kind: 'claude', title: 'g', status: 'idle', sessionId: 's' }];
  assert.deepEqual([report(diagnose(ok, sessions, { now: NOW }), ok, sessions).summary], ['Tudo certo.']);
});
