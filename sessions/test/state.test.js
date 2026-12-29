'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { summaryOf, closable } = require('../lib/state');
const { stateOf, proofOf, needsYouOf } = require('../lib/state');

const NOW = Date.parse('2026-12-14T15:00:00');
const START = Date.parse('2026-12-14T09:00:00');
const HOUR = 3600 * 1000;
const tab = (over = {}) => ({ id: 't', kind: 'claude', sessionId: 's', status: 'idle', branch: 'feature/TASK#7', ...over });
const rec = (over = {}) => ({ sessionId: 's', start: START, prs: [], task: null, ignore: [], reply: '', lastEventAt: NOW - HOUR, stopAt: NOW - HOUR, ...over });
const pr = (n, state, over = {}) => ({ url: `https://github.com/o/r/pull/${n}`, state, ...over });

test('a task finished before the conversation began is no proof: the stale branch of BUG#96971 is no done', () => {
  const stale = rec({ task: { number: 'TASK#92418', state: 'FINISHED', finishedAt: START - 20 * 24 * HOUR } });
  assert.equal(proofOf(stale), null);
  assert.equal(stateOf(tab(), stale, NOW).col, 'ended');
  const here = rec({ task: { number: 'TASK#7', state: 'FINISHED', finishedAt: START + HOUR } });
  assert.deepEqual(proofOf(here), { key: 'task:TASK#7', text: 'TASK#7 finalizada' });
  const seenOpen = rec({ task: { number: 'TASK#7', state: 'FINISHED', wasOpen: true } });
  assert.equal(stateOf(tab(), seenOpen, NOW).code, 'proof');
});

test('every PR of its own merged after it began proves done; a cited PR, an old merge or one still open does not', () => {
  assert.equal(proofOf(rec({ prs: [pr(1, 'MERGED', { own: true, mergedAt: START + HOUR })] })).text, 'PR #1 mergeado');
  assert.equal(
    proofOf(rec({ prs: [pr(1, 'MERGED', { head: 'feature/TASK#7', mergedAt: START + HOUR })] }), 'feature/TASK#7').text,
    'PR #1 mergeado',
    'its branch',
  );
  assert.equal(proofOf(rec({ prs: [pr(1, 'MERGED', { mergedAt: START + HOUR })] })), null, 'only cited in a reply');
  assert.equal(proofOf(rec({ prs: [pr(1, 'MERGED', { own: true, mergedAt: START - HOUR })] })), null, 'merged before it began');
  assert.equal(proofOf(rec({ prs: [pr(1, 'MERGED', { own: true, wasOpen: true })] })).text, 'PR #1 mergeado', 'seen open first');
  const mixed = rec({ prs: [pr(1, 'MERGED', { own: true, mergedAt: START + HOUR }), pr(2, 'OPEN', { own: true })] });
  assert.equal(proofOf(mixed), null);
  assert.deepEqual([stateOf(tab(), mixed, NOW).col, stateOf(tab(), mixed, NOW).line], ['you', 'PR #2 aberto: revisar e mergear']);
});

test('a reply that asks William something is never done, even with a proof', () => {
  const merged = { prs: [pr(1, 'MERGED', { own: true, mergedAt: START + HOUR })] };
  const asks = stateOf(tab(), rec({ ...merged, reply: 'Mergeado.\n\nQuer que eu reinicie o plugin agora?' }), NOW);
  assert.deepEqual([asks.col, asks.code, asks.red, asks.line], ['you', 'question', true, 'Quer que eu reinicie o plugin agora?']);
  const blocked = stateOf(tab(), rec({ ...merged, reply: 'Fiz o merge. Preciso que você libere o acesso ao cluster.' }), NOW);
  assert.equal(blocked.code, 'question');
  assert.equal(stateOf(tab(), rec({ ...merged, reply: 'Mergeado e publicado.' }), NOW).col, 'done');
});

test('a proof the session was reopened past is set aside; a recorded done is done until new work', () => {
  const merged = { prs: [pr(1, 'MERGED', { own: true, mergedAt: START + HOUR })] };
  assert.equal(proofOf(rec({ ...merged, ignore: ['pr:https://github.com/o/r/pull/1'] })), null);
  const done = stateOf(tab(), rec({ done: { at: NOW - HOUR, by: 'you', text: 'marcado por você' } }), NOW);
  assert.deepEqual([done.col, done.code, done.line], ['done', 'you', 'marcado por você']);
  assert.equal(stateOf(tab({ status: 'tool' }), rec({ done: { at: NOW - HOUR, by: 'you', text: 'x' } }), NOW).col, 'running', 'working again');
});

test('a prompt in the tab, an error and a cut turn need you; a turn that only ended does not', () => {
  assert.deepEqual(
    [stateOf(tab({ status: 'waitingPermission', needsYou: true }), rec(), NOW)].map((x) => [x.col, x.line, x.red]),
    [['you', 'permissão na aba', true]],
  );
  assert.deepEqual(
    [stateOf(tab(), rec({ error: { text: 'rate limit', at: NOW } }), NOW)].map((x) => [x.code, x.line, x.red]),
    [['error', 'erro: rate limit', true]],
  );
  assert.equal(stateOf(tab({ hibernated: true, status: 'ended' }), rec({ busy: true }), NOW).code, 'continue');
  assert.equal(stateOf(tab({ interrupted: { text: 'interrompida pelo reboot — continuar?', at: NOW } }), rec(), NOW).code, 'continue');
  const idle = stateOf(tab(), rec({ reply: 'Terminei o export.\nO CSV está em /tmp/x.csv.' }), NOW);
  assert.deepEqual([idle.col, idle.code, idle.red, idle.line], ['ended', 'turn', false, 'terminou: Terminei o export. O CSV está em /tmp/x.csv.']);
  const fresh = stateOf(tab(), rec({ stopAt: 0, reply: '' }), NOW);
  assert.deepEqual([fresh.col, fresh.line], ['ended', 'esperando o primeiro pedido']);
});

test('rodando: the tab works, the hooks still hold the turn, or something runs in the background', () => {
  const work = stateOf(tab({ status: 'tool' }), rec({ busy: true, lastTool: 'npm test', promptAt: NOW - 60000 }), NOW);
  assert.deepEqual([work.col, work.line, work.since], ['running', 'npm test', NOW - 60000]);
  assert.equal(stateOf(tab({ status: 'idle' }), rec({ busy: true, lastEventAt: NOW - 10000 }), NOW).col, 'running', 'Esc grace');
  assert.equal(stateOf(tab({ status: 'idle' }), rec({ busy: true, lastEventAt: NOW - 60000 }), NOW).col, 'ended', 'past the grace');
  const fresh = rec({ lastEventAt: NOW - 5 * 60000, stopAt: 0 });
  const shell = stateOf(tab({ backgroundCommands: true }), fresh, NOW);
  assert.deepEqual([shell.col, shell.line], ['running', 'esperando shell'], 'no turn of its own ended yet');
});

test('a turn that ended is over even with background work still counted: the question needs you, the plain end does not', () => {
  const recent = { lastEventAt: NOW - 5 * 60000, stopAt: NOW - 5 * 60000 };
  const asks = stateOf(tab({ backgroundAgents: 1 }), rec({ ...recent, reply: 'Conferi os 21.\n\nPosso encerrar a consulta no MySQL?' }), NOW);
  assert.deepEqual([asks.col, asks.code, asks.red, asks.line], ['you', 'question', true, 'Posso encerrar a consulta no MySQL?']);
  const idle = stateOf(tab({ backgroundAgents: 1, backgroundCommands: true }), rec({ ...recent, reply: 'Lancei a suíte.' }), NOW);
  assert.deepEqual([idle.col, idle.code, idle.red], ['ended', 'turn', false]);
  assert.equal(stateOf(tab({ backgroundAgents: 1 }), rec({ ...recent, error: { text: 'x', at: NOW } }), NOW).code, 'error');
  assert.equal(stateOf(tab({ status: 'working', backgroundAgents: 1 }), rec({ ...recent, busy: true }), NOW).col, 'running', 'its own turn is on');
  const esc = rec({ reply: 'Posso seguir?', stopAt: NOW - HOUR, promptAt: NOW - 5 * 60000, turnAt: NOW - 5 * 60000, lastEventAt: NOW - 1000, busy: true });
  assert.deepEqual([stateOf(tab({ backgroundAgents: 1 }), esc, NOW).line], ['esperando 1 agente'], 'an answered question does not come back after Esc');
  assert.equal(stateOf(tab(), esc, NOW).code, 'question', "a subagent's hook does not stretch the Esc grace");
  const open = rec({ prs: [pr(1, 'OPEN', { own: true })], lastEventAt: NOW - 2 * HOUR, stopAt: NOW - 2 * HOUR });
  assert.equal(stateOf(tab({ backgroundAgents: 1 }), open, NOW).code, 'silent', 'a stuck agent beats an open PR');
  const stuck = stateOf(tab({ backgroundAgents: 2 }), rec({ lastEventAt: NOW - 2 * HOUR }), NOW);
  assert.deepEqual([stuck.col, stuck.code, stuck.red], ['you', 'silent', true]);
});

test('a proof waits for the background work: it is not done while an agent still runs', () => {
  const merged = { prs: [pr(1, 'MERGED', { own: true, mergedAt: START + HOUR })], lastEventAt: NOW - 60000 };
  const waits = stateOf(tab({ backgroundAgents: 1 }), rec(merged), NOW);
  assert.deepEqual([waits.col, waits.line], ['running', 'esperando 1 agente']);
  assert.equal(stateOf(tab(), rec(merged), NOW).col, 'done');
});

test('a finished task is no proof while a PR of its own is not merged or closed, not even one already recorded', () => {
  const task = { number: 'TASK#98229', state: 'FINISHED', finishedAt: START + HOUR, wasOpen: true };
  const merged = pr(118, 'MERGED', { own: true, mergedAt: START + HOUR });
  const withPr = (state, over = {}) => rec({ task, prs: [merged, pr(119, state, { own: true })], ...over });
  const open = stateOf(tab(), withPr('OPEN'), NOW);
  assert.deepEqual([open.col, open.line], ['you', 'PR #119 aberto: revisar e mergear']);
  assert.equal(proofOf(withPr(null)), null, 'a PR just created, its state not read yet');
  assert.ok(proofOf(rec({ task, prs: [pr(119, null, { own: true, unreadable: true })] })), 'a PR gh cannot read does not hold it back');
  assert.equal(proofOf(withPr('CLOSED')).text, 'TASK#98229 finalizada');
  assert.equal(proofOf(rec({ task, prs: [pr(7, 'OPEN')] })).text, 'TASK#98229 finalizada', 'a cited PR does not block');
  const cited = (over) => proofOf(rec({ task, prs: [pr(80, 'OPEN', { own: true, cited: true, ...over })] }), 'feature/TASK#7');
  assert.ok(cited({}), 'a PR it was asked to review');
  assert.equal(cited({ head: 'feature/TASK#7' }), null);
  const done = { at: NOW - 60000, by: 'fact', text: 'TASK#98229 finalizada', key: 'task:TASK#98229' };
  assert.equal(stateOf(tab(), withPr('OPEN', { done }), NOW).code, 'pr');
  assert.equal(stateOf(tab(), withPr('MERGED', { done }), NOW).col, 'done');
  assert.equal(stateOf(tab(), withPr('OPEN', { done: { ...done, by: 'you' } }), NOW).col, 'done', 'his click stands');
});

test('a prompt waiting for you beats every proof: in the tab, or the "Run anyway?" of a call auto mode blocked', () => {
  const done = { at: NOW - 60000, by: 'fact', text: 'TASK#7 finalizada', key: 'task:TASK#7' };
  const task = { number: 'TASK#7', state: 'FINISHED', finishedAt: START + HOUR };
  for (const over of [{ task }, { task, done }]) {
    for (const status of ['waitingPermission', 'waitingAnswer']) assert.equal(stateOf(tab({ status }), rec(over), NOW).code, 'prompt');
    const blocked = stateOf(tab({ needsYou: true, blocked: 'Merge PR 119' }), rec(over), NOW);
    assert.deepEqual([blocked.col, blocked.code, blocked.red, blocked.line], ['you', 'prompt', true, 'rodar mesmo assim? Merge PR 119']);
  }
  const marked = tab({ needsYou: true, blocked: 'Merge PR 119' });
  assert.equal(stateOf(marked, rec({ done: { ...done, by: 'you' } }), NOW).col, 'done', 'his click moves the card');
  assert.equal(closable(marked), false, 'the prompt may still be in the tab');
});

test('needsYouOf finds the question past the list of options, and ignores a "não preciso"', () => {
  assert.equal(needsYouOf('Pronto.\n\nQual prefere?\n- A\n- B'), 'Qual prefere?');
  assert.equal(needsYouOf('Não preciso de nada, terminei.'), '');
  assert.equal(needsYouOf('O arquivo `a?b` existe.'), '');
});

test('needsYouOf finds what the end of a reply asks: a question before the last sentence, or the turn handed over without one', () => {
  for (const [reply, ask] of [
    ['O CI passou. Posso fazer o merge? Depois repito o teste.', 'Posso fazer o merge?'],
    ['Pronto.\n\nQual das duas cores?\n\nO print está em /tmp/a.png.', 'Qual das duas cores?'],
    ['Está tudo no PR.\n\nA vez é sua: mergear o #9.', 'A vez é sua: mergear o #9.'],
    ['O rascunho espera o seu OK.', 'O rascunho espera o seu OK.'],
    ['Reinicie o app. Quando o ícone voltar, me avise.', 'Quando o ícone voltar, me avise.'],
    ['The draft is waiting for your approval.', 'The draft is waiting for your approval.'],
    ['Posso mergear o "fix"?', 'Posso mergear o "fix"?'],
    ['Posso apagar as duas (a de 2024 e a de 2025)?', 'Posso apagar as duas (a de 2024 e a de 2025)?'],
    ['Se estiver ok, me avisa que eu mergeio.', 'Se estiver ok, me avisa que eu mergeio.'],
    ['Não mergeei porque está com você a decisão.', 'Não mergeei porque está com você a decisão.'],
  ])
    assert.equal(needsYouOf(reply), ask, reply);
});

test('needsYouOf leaves out what is not asked now: a quote, an "if it fails", a promise to wait, a courtesy, a question far above', () => {
  for (const reply of [
    'Respondi o comentário dele ("quando foi isso?") na tarefa.',
    'Mandei imprimir. Se travar de novo, me avisa.',
    'A suíte está rodando. Não faço o deploy sem o seu OK.',
    "Tests are running. I won't merge without your OK.",
    'Tudo no ar. Qualquer coisa me avisa.',
    'Não está com você, já mergeei.',
    'Nada está esperando você.',
    'Troquei o texto do botão para "me avise".',
    'O log me diz que o cache expirou.',
    'Por que falhava? O cache expirava antes do login.\nCorrigi, mergeei e o deploy está no ar.',
    `Por que caiu? Faltou memória.\n\n${'O limite subiu e os pods voltaram. '.repeat(25)}`,
  ])
    assert.equal(needsYouOf(reply), '', reply);
});

test('a PR merged before the conversation began is a reference: it neither counts nor blocks the proof', () => {
  const prs = [pr(50, 'MERGED', { own: true, mergedAt: START - 30 * 24 * HOUR }), pr(61, 'MERGED', { own: true, mergedAt: START + HOUR })];
  assert.equal(proofOf(rec({ prs })).text, 'PR #61 mergeado');
});

test('a question, an error or an interruption after a done beats the done', () => {
  const done = { at: NOW - 2 * HOUR, by: 'you', text: 'marcado por você' };
  assert.equal(stateOf(tab(), rec({ done, stopAt: NOW - HOUR, reply: 'Posso aplicar a migration?' }), NOW).code, 'question');
  assert.equal(stateOf(tab(), rec({ done, stopAt: NOW - HOUR, error: { text: 'x', at: NOW } }), NOW).code, 'error');
  assert.equal(stateOf(tab({ interrupted: { text: 'continuar?', at: NOW } }), rec({ done }), NOW).code, 'continue');
  assert.equal(
    stateOf(tab(), rec({ done, stopAt: NOW - 3 * HOUR, reply: 'Posso aplicar a migration?' }), NOW).col,
    'done',
    'the question came before the done',
  );
});

test('the summary: the opening of the reply without its marks, and the open end it names further down', () => {
  const reply =
    '## Feito\n\nMergeei os [dois PRs](https://x.y/1) e **fechei** a task.\n\n- ' +
    'Detalhe do que mudou. '.repeat(10) +
    '\n- Não conferi o deploy em produção.';
  const s = summaryOf(reply);
  assert.ok(s.lead.startsWith('Feito Mergeei os dois PRs e fechei a task. Detalhe'));
  assert.equal(s.left, 'Não conferi o deploy em produção.');
  assert.deepEqual(summaryOf('Tudo pronto. Não testei no mobile.'), { lead: 'Tudo pronto. Não testei no mobile.', left: '' }, 'not twice');
  assert.equal(summaryOf('Pronto. ' + 'x '.repeat(100) + "\nI didn't check the deploy.").left, "I didn't check the deploy.");
  for (const fine of ['Sem pendências.', 'Não falta nada.', 'Nada ficou pendente.', 'O deploy não deu erro.', 'Nothing is pending.'])
    assert.equal(summaryOf(`Pronto. ${'x '.repeat(100)}\n${fine}\nFalta a chave.`).left, 'Falta a chave.', fine);
  assert.deepEqual(summaryOf(''), { lead: '', left: '' });
});
