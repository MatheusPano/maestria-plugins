'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { panel, sidebar } = require('../lib/board');
const { dayOf } = require('../lib/store');
const { cases, NOW, HOUR } = require('./board-cases');

const titles = (col) => col.cards.map((c) => c.title);

test('one screen, three columns, every session in exactly one of them', () => {
  const { links, sessions, store } = cases();
  const p = panel(links, sessions, store, {}, NOW);
  assert.deepEqual(
    p.cols.map((c) => [c.id, c.title]),
    [
      ['you', 'precisa de você'],
      ['running', 'rodando'],
      ['done', 'feito hoje e não vistos'],
    ],
  );
  const [you, running, done] = p.cols;
  assert.deepEqual(titles(you), ['prompt', 'question', 'pr', 'turn', 'solta'], 'red first, then the rest, newest first');
  assert.deepEqual(titles(running), ['running']);
  assert.deepEqual(titles(done), ['proof', 'mine', 'fechada', 'não vista'], 'the proof found now, then by when, then the unseen ones of earlier days');
  const all = p.cols.flatMap((c) => c.cards.map((x) => x.title));
  assert.equal(new Set(all).size, all.length, 'no session twice');
  assert.ok(!all.includes('tarefas'), 'an idle manager lives in the header, not on the board');
  assert.ok(!all.includes('zsh'));
});

test('the card: what you asked, the state in one line, and the small facts', () => {
  const { links, sessions, store } = cases();
  const [you, running] = panel(links, sessions, store, {}, NOW).cols;
  const pr = you.cards.find((c) => c.title === 'pr');
  assert.deepEqual([pr.asked, pr.line, pr.tone, pr.age], ['sessions 4.0', 'PR #60 aberto: revisar e mergear', 'red', '1 h']);
  assert.deepEqual(
    pr.chips.map((k) => [k.icon, k.label, k.tone]),
    [
      ['image', '2', 'faint'],
      ['pull', '#60', 'yellow'],
      ['pull', '#59', 'purple'],
      ['task', 'TASK#96987', 'faint'],
    ],
  );
  assert.deepEqual([pr.go, pr.hasMenu, pr.hasChips, pr.showInput], ['go:pr', true, true, true]);
  assert.deepEqual(
    pr.menu.map((m) => m.action),
    ['done:pr', 'close:pr'],
  );
  const q = you.cards.find((c) => c.title === 'question');
  assert.deepEqual([q.line, q.tone], ['Qual você prefere, CSV ou JSON?', 'red']);
  const prompt = you.cards.find((c) => c.title === 'prompt');
  assert.deepEqual([prompt.line, prompt.showInput], ['permissão na aba', false], 'a prompt is answered in the tab');
  assert.equal(you.cards.find((c) => c.title === 'turn').hint, '↵ roda os testes de novo e me diga o resultado completo');
  const run = running.cards[0];
  assert.deepEqual([run.line, run.tone, run.showInput, run.age], ['npm run check', 'accent', false, '5 min']);
  assert.deepEqual(run.chips[0], { icon: 'terminal', label: '1 agente + shell', act: 'go:running', tone: 'accent' });
  assert.ok(run.menu.some((m) => m.action === 'write:running'));
  assert.equal(panel(links, sessions, store, { writing: { running: true } }, NOW).cols[1].cards[0].showInput, true);
});

test('a turn that ended with a question keeps its agent chip in "precisa de você"', () => {
  const { links, sessions, store } = cases();
  sessions.find((s) => s.id === 'question').backgroundAgents = 1;
  const [you, running] = panel(links, sessions, store, {}, NOW).cols;
  assert.deepEqual(titles(running), ['running']);
  const card = you.cards.find((c) => c.title === 'question');
  assert.deepEqual([card.line, card.chips[0].label], ['Qual você prefere, CSV ou JSON?', '1 agente']);
  sessions.find((s) => s.id === 'g').backgroundAgents = 1;
  assert.ok(titles(panel(links, sessions, store, {}, NOW).cols[0]).includes('tarefas'), 'a manager with an agent running stays on the board');
});

test('feito: an open done goes to its tab, a closed one resumes; an earlier day shows its dones, with the way back', () => {
  const { links, sessions, store } = cases();
  const done = panel(links, sessions, store, {}, NOW).cols[2];
  const mine = done.cards.find((c) => c.title === 'mine');
  const closed = done.cards.find((c) => c.title === 'fechada');
  assert.deepEqual([mine.go, mine.line, mine.menu.map((m) => m.action)], ['go:mine', 'marcado por você · 13:00', ['reopen:mine', 'write:mine', 'close:mine']]);
  assert.deepEqual(
    [closed.go, closed.goTip, closed.line.startsWith('PR #57 mergeado · '), closed.showInput],
    ['resume:closed', 'retomar a conversa', true, false],
  );
  assert.deepEqual([done.hasPrev, done.hasNext], [true, false]);
  const yesterday = dayOf(NOW - 26 * HOUR);
  const past = panel(links, sessions, store, { day: yesterday }, NOW).cols[2];
  assert.equal(past.title, `feito em ${yesterday.slice(8, 10)}/${yesterday.slice(5, 7)}`);
  assert.deepEqual([titles(past), past.hasNext, past.cards.at(-1).hasMenu], [['não vista', 'já vista', 'ontem'], true, false]);
});

test('a done he has not seen stays on the board on any later day, dated, until it is seen', () => {
  const { links, sessions, store } = cases();
  const later = NOW + 9 * 24 * HOUR;
  const at = () => panel(links, sessions, store, {}, later).cols[2];
  const card = at().cards.find((c) => c.title === 'não vista');
  assert.deepEqual([card.line, card.tone, card.menu[0].action], ['TASK#98164 finalizada · 13/12 15:00', 'green', 'seen:missed']);
  assert.ok(!titles(at()).includes('já vista'));
  store.records.missed.done.seen = later;
  store.records.closed.done.seen = later;
  assert.deepEqual([at().title, titles(at())], ['feito hoje', ['proof']]);
});

test('the done card says how it ended and what was left, with the whole reply one click away', () => {
  const { links, sessions, store } = cases();
  const { cards } = panel(links, sessions, store, {}, NOW).cols[2];
  const closed = cards.find((c) => c.title === 'fechada');
  assert.ok(closed.summary.startsWith('Fiz o merge do PR e o deploy subiu.') && closed.summary.length <= 150);
  assert.deepEqual([closed.left, closed.open], ['Falta cadastrar a chave em produção.', `reply:closed:${NOW - 3 * HOUR}`]);
  assert.equal(cards.find((c) => c.title === 'mine').hasSummary, false, 'no reply, no summary');
});

test('the manager chips filter the board to one tree, with its tab and its menu', () => {
  const { links, sessions, store, g } = cases();
  const all = panel(links, sessions, store, {}, NOW);
  assert.deepEqual(
    all.managers.map((m) => [m.name, m.count, m.active]),
    [
      ['todas', '', true],
      ['tarefas', '3', false],
    ],
  );
  assert.equal(all.boss.show, false);
  const one = panel(links, sessions, store, { filter: g }, NOW);
  assert.ok(!titles(one.cols[0]).includes('solta'));
  assert.ok(!titles(one.cols[2]).includes('fechada'), 'a loose done is outside the tree');
  assert.deepEqual([one.boss.show, one.boss.go, one.boss.menu.map((m) => m.action)], [true, 'go:g', [`mrename:${g}`, `mrelease:${g}`]]);
});

test('a manager that asks you something or works is on the board', () => {
  const { links, sessions, store } = cases();
  store.records.g.reply = 'Despachei. Posso reiniciar o plugin?';
  assert.ok(titles(panel(links, sessions, store, {}, NOW).cols[0]).includes('tarefas'));
});

test('the sidebar: the tree with each state, the loose sessions below, and the red count on the badge', () => {
  const { links, sessions, store, g } = cases();
  const side = sidebar(links, sessions, store, NOW);
  assert.equal(side.badge, '3');
  const [header, tree, section, loose] = side.blocks;
  assert.deepEqual(
    header.actions.map((a) => a.action),
    ['panel:', 'novo'],
  );
  assert.deepEqual(
    tree.items.map((i) => [i.title, i.indent]),
    [
      ['tarefas', 0],
      ['prompt', 1],
      ['question', 1],
      ['pr', 1],
      ['turn', 1],
      ['running', 1],
      ['proof', 1],
      ['mine', 1],
    ],
  );
  assert.deepEqual([tree.items[0].subtitle, tree.items[0].meta, tree.items[0].action], ['3 precisam de você · 1 rodando', '3', 'go:g']);
  assert.ok(tree.items[0].actions.some((a) => a.action === `panel:${g}`));
  assert.deepEqual([tree.items[3].subtitle, tree.items[7].dim], ['PR #60 aberto: revisar e mergear', true]);
  assert.deepEqual([section.text, loose.items[0].title], ['outras sessões', 'solta']);
  assert.ok(loose.items[0].menu.some((m) => m.action === 'manager:loose'));
  assert.ok(loose.items[0].menu.find((m) => m.label === 'ligar ao gerente').children.some((c) => c.action === `link:${g}:loose`));
});
