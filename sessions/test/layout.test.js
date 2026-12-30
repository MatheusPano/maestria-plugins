'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { parse, expand, minWidth, walk } = require('./rfw-layout');
const { panel } = require('../lib/board');
const { cases, NOW } = require('./board-cases');

const COLUMN = 220;
const SOURCE = fs.readFileSync(path.join(__dirname, '..', 'ui', 'panel.rfwtxt'), 'utf8');
const LIB = parse(SOURCE);
const DATA = { theme: new Proxy({}, { get: () => 0 }) };

const CORE = new Set([
  'Align',
  'Center',
  'Column',
  'Container',
  'Expanded',
  'Flexible',
  'Padding',
  'Row',
  'SingleChildScrollView',
  'SizedBox',
  'Spacer',
  'Stack',
  'Text',
  'Wrap',
  'Glyph',
  'IconButton',
  'Tooltip',
  'Pressable',
  'MenuButton',
  'TextInput',
  'Picture',
  'KeyListener',
  'Markdown',
]);

const { dayOf } = require('../lib/store');

/** Today's board, with the box open on a running card, plus the "feito" column of an earlier day. */
const board = () => {
  const { links, sessions, store } = cases();
  const today = panel(links, sessions, store, { writing: { running: true }, team: { pr: true }, ended: true }, NOW);
  const past = panel(links, sessions, store, { day: dayOf(NOW - 26 * 3600 * 1000) }, NOW).cols[2];
  return { ...today, cols: [...today.cols, { ...past, id: 'past' }] };
};

/** One lane per card, so each variant is measured on its own, then every lane whole. */
const lanes = () => {
  const p = board();
  return [
    ...p.cols.flatMap((col) => col.cards.map((c) => ({ name: `${col.id} ${c.title}`, col: { ...col, cards: [c], count: '1' }, card: c }))),
    ...p.cols[0].fold.cards.map((c) => ({ name: `ended ${c.title}`, col: { ...p.cols[0], cards: [], fold: { ...p.cols[0].fold, cards: [c] } }, card: c })),
    ...p.cols.map((col) => ({ name: `${col.id} whole`, col })),
  ];
};

test('every widget the panel calls is defined in the library or comes with the app, and none is left unused', () => {
  const called = new Set();
  const visit = (n) => {
    if (!n || typeof n !== 'object') return;
    if (n.call) called.add(n.call);
    for (const v of Object.values(n)) (Array.isArray(v) ? v : [v]).forEach(visit);
  };
  Object.values(LIB).forEach(visit);
  assert.deepEqual(
    [...called].filter((w) => !LIB[w] && !CORE.has(w)),
    [],
  );
  assert.deepEqual(
    Object.keys(LIB).filter((w) => !called.has(w)),
    ['root', 'answer', 'image'],
    'only the roots main.js opens',
  );
});

test('the cases cover every card: each state, chips, the box, a done with its tab and one without', () => {
  const cards = board().cols.flatMap((c) => [...c.cards, ...c.fold.cards]);
  assert.deepEqual([...new Set(cards.map((c) => c.tone))].sort(), ['accent', 'faint', 'green', 'red']);
  assert.ok(cards.some((c) => c.hasSummary && c.hasLeft));
  assert.ok(cards.some((c) => c.hasChips && c.chips.length >= 4));
  assert.ok(cards.some((c) => c.showInput && c.hint.startsWith('↵')));
  assert.ok(cards.some((c) => c.team.show && c.team.rows.length === 2 && c.team.hasToggle));
  assert.ok(cards.some((c) => !c.hasMenu));
  assert.ok(cards.some((c) => c.go.startsWith('resume:')));
});

test('at the 220 px column nothing leaves the box: every card and every column', () => {
  const over = [];
  for (const lane of lanes()) {
    const w = minWidth(expand(LIB, 'Lane', { col: lane.col }, DATA));
    if (w > COLUMN) over.push(`${lane.name}: ${Math.round(w)} px`);
  }
  assert.deepEqual(over, []);
});

test('the title, what you asked and the state are one line each, flexed and ellipsized; the actions sit by the title', () => {
  for (const lane of lanes().filter((x) => x.card)) {
    const c = lane.card;
    const tree = expand(LIB, 'Lane', { col: lane.col }, DATA);
    const found = { title: false, line: false, go: false };
    walk(tree, (n, trail) => {
      const a = n.a;
      if (n.w === 'Text' && [c.title, c.asked, c.line].includes(a.text)) {
        assert.deepEqual([a.maxLines, a.overflow], [1, 'ellipsis'], `${lane.name}: "${String(a.text).slice(0, 20)}"`);
        assert.ok(trail.includes('Expanded'), `${lane.name}: "${String(a.text).slice(0, 20)}" is not flexed`);
        if (a.text === c.title) found.title = true;
        if (a.text === c.line) found.line = true;
      }
      if (n.w === 'IconButton' && a.tooltip === c.goTip) found.go = true;
      if (typeof a.width === 'number') assert.ok(a.width <= COLUMN, `${lane.name}: ${n.w} width ${a.width}`);
    });
    assert.deepEqual(found, { title: true, line: true, go: true }, lane.name);
  }
});

test('the summary of a done wraps: no maxLines, which gpui paints past the box', () => {
  const lane = lanes().find((x) => x.card && x.card.hasLeft);
  const seen = [];
  walk(expand(LIB, 'Lane', { col: lane.col }, DATA), (n) => {
    if (n.w === 'Text' && [lane.card.summary, lane.card.left].includes(n.a.text)) seen.push(n.a.maxLines);
  });
  assert.deepEqual(seen, [undefined, undefined]);
});

test('the check bites: a title out of its Expanded overflows the column', () => {
  const rigid = parse(
    SOURCE.replace(
      'Expanded(child: Text(text: args.c.title, maxLines: 1, overflow: "ellipsis"',
      'SizedBox(child: Text(text: args.c.title, maxLines: 1, overflow: "ellipsis"',
    ),
  );
  const lane = lanes().find((x) => x.card && x.card.title === 'prompt');
  const long = { ...lane.col, cards: [{ ...lane.card, title: 'um título de cartão bem comprido que não cabe' }] };
  assert.ok(minWidth(expand(rigid, 'Lane', { col: long }, DATA)) > COLUMN);
});

test('the "…" is always the last item of its row: the header, every card and every column', () => {
  const kidsOf = (n) => (Array.isArray(n.a.children) ? n.a.children : []).filter((c) => c && c.w);
  const has = (n, w) => {
    let found = false;
    walk(n, (x) => (found = found || x.w === w));
    return found;
  };
  const visible = (n) => {
    let seen = false;
    walk(n, (x) => (seen = seen || !['SizedBox', 'Padding', 'Spacer'].includes(x.w)));
    return seen;
  };
  const p = board();
  const boss = { show: true, go: 'go:g', goLabel: 'aba do gerente', menu: [{ action: 'mrename:g', label: 'renomear' }] };
  const trees = [expand(LIB, 'Top', {}, { ...DATA, ...p, boss }), ...lanes().map((l) => expand(LIB, 'Lane', { col: l.col }, DATA))];
  let rows = 0;
  for (const tree of trees)
    walk(tree, (n) => {
      if (n.w !== 'Row') return;
      const kids = kidsOf(n);
      const at = kids.findIndex((c) => has(c, 'MenuButton'));
      if (at < 0) return;
      rows++;
      assert.deepEqual(
        kids
          .slice(at + 1)
          .filter(visible)
          .map((c) => c.w),
        [],
        'something after the "…"',
      );
    });
  assert.ok(rows >= 2, 'the header and the cards have a "…"');
});
