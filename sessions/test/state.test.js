'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { stateOf, staleOf, redOf, concluded, ownedPrs, asksQuestion, REASONS } = require('../lib/state');

const NOW = Date.parse('2026-12-09T12:00:00Z');
const MIN = 60 * 1000;
const PR = (n, state, ci = 'none', own = true) => ({ url: `https://github.com/o/r/pull/${n}`, label: `#${n}`, state, ci, ...(own ? { own } : {}) });

const tab = (extra = {}, facts = {}) => ({
  id: 't',
  kind: 'claude',
  title: 't',
  status: 'idle',
  sessionId: 's',
  facts: { prs: [], lastEventAt: NOW - 5 * MIN, ...facts },
  ...extra,
});
const of = (s) => {
  const st = stateOf(s, NOW);
  return st.reason ? [st.state, st.reason.code, st.reason.red] : [st.state];
};

test('Rodando: a turn the hooks hold open, a working tab, or background agents and commands', () => {
  assert.deepEqual(of(tab({ status: 'tool' })), ['running']);
  assert.deepEqual(of(tab({ status: 'thinking' })), ['running']);
  assert.deepEqual(of(tab({ backgroundAgents: 2 })), ['running']);
  assert.deepEqual(of(tab({ backgroundCommands: true })), ['running']);
  assert.deepEqual(of(tab({ status: 'idle' }, { busy: true, lastEventAt: NOW - 10 * 1000 })), ['running'], 'Esc grace: the turn is still open');
  assert.deepEqual(
    of(tab({ status: 'idle' }, { busy: true, lastEventAt: NOW - 2 * MIN })),
    ['yours', 'turn', false],
    'idle past the grace: the turn ended without a hook',
  );
  assert.deepEqual(of(tab({ status: 'ready' }, { busy: true, lastEventAt: NOW - 5 * MIN })), ['running'], 'an auto-compact shows ready mid-turn');
  assert.deepEqual(of(tab({ status: 'ready' }, { busy: true, lastEventAt: NOW - 11 * MIN })), ['yours', 'turn', false]);
  assert.equal(stateOf(tab({ status: 'tool' }, { promptAt: NOW - 3 * MIN }), NOW).since, NOW - 3 * MIN);
});

test('Sua vez reasons by priority: prompt, continue, error, open PR, concluded, question, turn ended', () => {
  const interrupted = { interrupted: { cause: 'reboot', at: NOW - MIN, text: 'interrompida pelo reboot de 05/12 12:39 — continuar?' } };
  const error = { error: { text: 'rate limit', at: NOW - MIN } };
  const open = { prs: [PR(1, 'MERGED'), PR(149, 'OPEN', 'running')] };
  const ask = { reply: { text: 'Fiz o A.\n\nSigo com o B?\n- sim\n- não', at: NOW - MIN } };
  const all = tab({ status: 'waitingPermission', ...interrupted, ...ask }, { ...error, ...open });
  assert.deepEqual(of(all), ['yours', 'prompt', true]);
  assert.deepEqual(of({ ...all, status: 'idle' }), ['yours', 'continue', true]);
  const noCut = { ...all, status: 'idle', interrupted: undefined };
  assert.deepEqual(of(noCut), ['yours', 'error', true]);
  assert.equal(stateOf(noCut, NOW).reason.text, 'erro: rate limit');
  const noError = { ...noCut, facts: { ...noCut.facts, error: undefined } };
  const pr = stateOf(noError, NOW);
  assert.deepEqual([pr.reason.code, pr.reason.text, pr.reason.pr.ci, pr.reason.red], ['pr', 'revisar/mergear PR #149', 'running', true]);
  const merged = { ...noError, facts: { ...noError.facts, prs: [PR(1, 'MERGED')] } };
  assert.deepEqual([...of(merged), stateOf(merged, NOW).reason.text], ['yours', 'done', false, 'concluiu: PRs mergeados']);
  const question = { ...merged, facts: { ...merged.facts, prs: [] } };
  assert.deepEqual(of(question), ['yours', 'question', true]);
  assert.deepEqual(of({ ...question, reply: { text: 'Pronto, testes verdes.', at: NOW - MIN } }), ['yours', 'turn', false]);
  assert.equal(stateOf(tab({ status: 'ready' }, { lastEventAt: 0 }), NOW).reason.text, 'esperando o primeiro pedido');
  assert.deepEqual(REASONS, ['prompt', 'continue', 'error', 'silent', 'pr', 'done', 'question', 'turn']);
});

test('the reply kept by the hooks counts when the transcript gives none; a PR closed without merge is not concluded', () => {
  assert.deepEqual(of(tab({}, { lastReply: 'Qual dos dois?', replyAt: NOW - MIN })), ['yours', 'question', true]);
  assert.equal(concluded({ prs: [PR(1, 'MERGED'), PR(2, 'CLOSED')] }), false);
  assert.equal(concluded({ prs: [PR(1, 'MERGED')] }), true);
  assert.equal(concluded({ prs: [], task: { number: 'TASK#1', state: 'FINISHED' } }), true);
  assert.equal(concluded({ prs: [PR(1, 'OPEN')], task: { number: 'TASK#1', state: 'FINISHED' } }), true);
  assert.equal(concluded({ prs: [] }), false);
  assert.equal(concluded(null), false);
  assert.equal(asksQuestion('ok?'), true);
  assert.equal(asksQuestion('Veja https://x.io/?a=1 pronto.'), false);
});

test('an ended tab leaves the board; a hibernated one does not, and a manager card never decides', () => {
  assert.deepEqual(of(tab({ status: 'ended' })), ['ended']);
  assert.deepEqual(of(tab({ exited: true })), ['ended']);
  assert.deepEqual(of(tab({ status: 'ended', hibernated: true, exited: true })), ['yours', 'turn', false]);
  assert.deepEqual(of(tab({ status: 'tool', card: { state: 'done' } })), ['running']);
});

test('stale: Sua vez past the limit, never a live prompt; red counts only red reasons that are not stale', () => {
  const old = tab({ reply: { text: 'feito', at: NOW - 30 * 60 * MIN } }, { prs: [PR(3, 'OPEN')] });
  const day = 24 * 60 * MIN;
  assert.equal(staleOf(stateOf(old, NOW), day, NOW), true);
  assert.equal(staleOf(stateOf(old, NOW), 0, NOW), false, 'no limit');
  assert.equal(redOf(stateOf(old, NOW), day, NOW), false);
  assert.equal(redOf(stateOf(old, NOW), 0, NOW), true);
  const prompt = tab({ status: 'waitingAnswer' }, { lastEventAt: NOW - 40 * 60 * MIN });
  assert.equal(staleOf(stateOf(prompt, NOW), day, NOW), false);
  assert.equal(redOf(stateOf(tab({ reply: { text: 'pronto', at: NOW } }), NOW), 0, NOW), false, 'a calm reason is never red');
});

test('a tab that hibernated while the hooks held its turn open is a red "continuar?", without "não continuar"', () => {
  const cut = tab({ status: 'ended', hibernated: true }, { busy: true, lastEventAt: NOW - 30 * MIN });
  const st = stateOf(cut, NOW);
  assert.deepEqual([st.state, st.reason.code, st.reason.red, st.reason.hibernated], ['yours', 'continue', true, true]);
  assert.match(st.reason.text, /hibernou no meio do turno/);
  assert.deepEqual(of(tab({ status: 'ended', hibernated: true }, { busy: false })), ['yours', 'turn', false]);
});

test('only a PR of its own drives the reason and the conclusion: created by it, cited in a prompt to it, or headed on its branch', () => {
  const other = PR(7, 'OPEN', 'ok', false);
  const reply = { reply: { text: 'Vi o PR do colega.', at: NOW - MIN } };
  assert.deepEqual(of(tab(reply, { prs: [other] })), ['yours', 'turn', false], 'a PR it only cited is listed, not its reason');
  assert.deepEqual(of(tab({ ...reply, branch: 'feature/x' }, { prs: [{ ...other, head: 'feature/x' }] })), ['yours', 'pr', true], 'its branch');
  assert.deepEqual(of(tab(reply, { branch: 'feature/x', prs: [{ ...other, head: 'feature/x' }] })), ['yours', 'pr', true], 'the branch the draft kept');
  assert.deepEqual(of(tab({ ...reply, branch: 'feature/y' }, { prs: [{ ...other, head: 'feature/x' }] })), ['yours', 'turn', false], 'another branch');
  assert.deepEqual(of(tab(reply, { prs: [{ ...other, own: true }] })), ['yours', 'pr', true], 'created or cited in a prompt');
  assert.equal(concluded({ prs: [PR(1, 'MERGED', 'ok', false)] }), false, 'a merged PR of someone else concludes nothing');
  assert.equal(concluded({ prs: [PR(1, 'MERGED', 'ok', false), PR(2, 'MERGED')] }), true);
  assert.deepEqual(
    ownedPrs({ branch: 'b', prs: [other, { ...other, url: 'u2', head: 'b' }, { ...other, url: 'u3', own: true }] }).map((p) => p.url),
    ['u2', 'u3'],
  );
});

test('background work with no hook for over an hour and the turn over is Sua vez, red, with its age', () => {
  const H = 60 * MIN;
  const quiet = tab({ backgroundCommands: true }, { lastEventAt: NOW - 13 * H });
  assert.deepEqual(of(quiet), ['yours', 'silent', false], 'a command alone may be a server: Sua vez, not red');
  assert.deepEqual(of(tab({ backgroundAgents: 1 }, { lastEventAt: NOW - 2 * H })), ['yours', 'silent', true]);
  assert.equal(stateOf(quiet, NOW).reason.text, 'comando em segundo plano sem sinal há 13 h');
  assert.equal(stateOf(tab({ backgroundAgents: 1 }, { lastEventAt: NOW - 2 * H }), NOW).reason.text, '1 agente em segundo plano sem sinal há 2 h');
  assert.deepEqual(of(tab({ backgroundCommands: true }, { lastEventAt: NOW - 50 * MIN })), ['running'], 'under an hour it still runs');
  assert.deepEqual(
    of(tab({ status: 'tool', backgroundCommands: true }, { busy: true, lastEventAt: NOW - 3 * H })),
    ['running'],
    'a turn still open is not stuck background work',
  );
});

test('unwrap drops the pasted_content envelope, with or without an id or a stray backslash', () => {
  const { unwrap } = require('../lib/state');
  assert.equal(unwrap('<pasted_content id="8352">\nO William achou\n</pasted_content id="8352">'), 'O William achou');
  assert.equal(unwrap('<\\pasted_content id="8352"> O William'), 'O William');
  assert.equal(unwrap('faz isso <pasted_content>x</pasted_content>').replace(/\s+/g, ' '), 'faz isso x');
});

test('a reply that needs you (a question or a blocker) is red and quotes the sentence', () => {
  const blocked = tab(
    {},
    { lastReply: 'Levantei os logs de ontem.\n\nPara continuar preciso do Loki, e o cofre está trancado desde o reboot.', replyAt: NOW - MIN },
  );
  assert.deepEqual(of(blocked), ['yours', 'question', true]);
  assert.equal(stateOf(blocked, NOW).reason.text, 'precisa de você: “Para continuar preciso do Loki, e o cofre está trancado desde o reboot.”');
  assert.equal(stateOf(tab({}, { lastReply: 'Fiz o A. Sigo com o B?', replyAt: NOW - MIN }), NOW).reason.text, 'precisa de você: “Sigo com o B?”');
  for (const calm of [
    'Pronto, testes verdes e PR mergeado.',
    'Não preciso de nada mais aqui.',
    'Corrigi o guard: agora o usuário sem acesso recebe 403.',
    'O endpoint fica bloqueado para quem não é admin.',
  ]) {
    assert.deepEqual(of(tab({}, { lastReply: calm, replyAt: NOW - MIN })), ['yours', 'turn', false], calm);
  }
  assert.deepEqual(of(tab({}, { lastReply: 'Estou sem acesso ao Grafana.', replyAt: NOW - MIN })), ['yours', 'question', true]);
});
