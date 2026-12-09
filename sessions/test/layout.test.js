'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { parse, expand, minWidth, walk } = require('./rfw-layout');
const { cases, reportsLane } = require('./layout-cases');

const COLUMN = 220;
const SOURCE = fs.readFileSync(path.join(__dirname, '..', 'ui', 'panel.rfwtxt'), 'utf8');
const LIB = parse(SOURCE);
const DATA = { theme: new Proxy({}, { get: () => 0 }) };
const board = cases();

/** One lane per card, so each variant is measured on its own, then every lane whole. */
const lanes = () => [
  ...board.cols.flatMap((col) => [...col.cards, ...col.staleCards].map((c) => ({ name: `${col.state} ${c.reasonCode || 'running'} ${c.title.split(' ')[0]}`, col: { ...col, cards: [c], staleCards: [], stale: '' }, card: c }))),
  ...board.cols.map((col) => ({ name: `${col.state} whole`, col })),
];

const CORE = new Set(['Align', 'Center', 'Column', 'Container', 'Expanded', 'Flexible', 'Padding', 'Rotation', 'Row', 'SingleChildScrollView', 'SizedBox', 'Spacer', 'Stack', 'Text', 'Wrap', 'Glyph', 'IconButton', 'Tooltip', 'Pressable', 'MenuButton', 'TextInput', 'Picture', 'KeyListener', 'Markdown']);

test('every widget the panel calls is defined in the library or comes with the app, and none is left unused', () => {
  const called = new Set();
  const visit = (n) => {
    if (!n || typeof n !== 'object') return;
    if (n.call) called.add(n.call);
    for (const v of Object.values(n)) (Array.isArray(v) ? v : [v]).forEach(visit);
  };
  Object.values(LIB).forEach(visit);
  assert.deepEqual([...called].filter((w) => !LIB[w] && !CORE.has(w)), []);
  assert.deepEqual(Object.keys(LIB).filter((w) => !called.has(w)), ['root', 'detail', 'image', 'doctor', 'cleanup'], 'only the roots main.js opens');
});

test('every card variant is in the layout cases: each Sua vez reason, Rodando, the write box, a stale one', () => {
  const cards = board.cols.flatMap((c) => [...c.cards, ...c.staleCards]);
  assert.deepEqual([...new Set(cards.map((c) => c.reasonCode || 'running'))].sort(), ['continue', 'done', 'error', 'pr', 'prompt', 'question', 'running', 'turn']);
  assert.ok(cards.some((c) => c.writing && c.canPaste && c.hasSuggestion && c.hasImages));
  assert.ok(cards.some((c) => c.writing && c.asks));
  assert.ok(cards.some((c) => c.context));
  assert.ok(cards.some((c) => c.stale));
  assert.ok(board.cols.some((c) => c.stale && c.staleCards.length));
});

test('at the 220 px column nothing leaves the box: every card variant, every column and the Relatórios lane', () => {
  const over = [];
  for (const lane of lanes()) {
    const w = minWidth(expand(LIB, 'Lane', { col: lane.col }, DATA));
    if (w > COLUMN) over.push(`${lane.name}: ${Math.round(w)} px`);
  }
  const reports = minWidth(expand(LIB, 'Reports', {}, { ...DATA, reports: reportsLane() }));
  if (reports > COLUMN) over.push(`Relatórios: ${Math.round(reports)} px`);
  assert.deepEqual(over, []);
});

test('the card at 220 px: the title ellipsizes, the badge and the buttons wrap, no fixed width wider than the column', () => {
  for (const lane of lanes().filter((x) => x.card)) {
    const tree = expand(LIB, 'Lane', { col: lane.col }, DATA);
    const found = { title: false, badge: false, go: false };
    walk(tree, (n, trail) => {
      const a = n.a;
      if (!trail.includes('SingleChildScrollView')) return;
      if (typeof a.width === 'number') assert.ok(a.width <= COLUMN, `${lane.name}: ${n.w} width ${a.width}`);
      if (n.w === 'Text' && a.overflow === 'ellipsis') assert.notEqual(trail[trail.length - 2], 'Wrap', `${lane.name}: an ellipsized Wrap item gets no width in gpui`);
      if (n.w === 'Text' && a.text === lane.card.title) {
        found.title = true;
        assert.deepEqual([a.maxLines, a.overflow], [1, 'ellipsis'], lane.name);
        assert.ok(trail.includes('Flexible') || trail.includes('Expanded'), `${lane.name}: the title is not flexed`);
      }
      if (n.w === 'Text' && a.text === lane.card.badge) {
        found.badge = true;
        assert.ok(trail.includes('Wrap'), `${lane.name}: the badge does not wrap`);
      }
      if (n.w === 'Text' && a.text === 'ir para a aba') {
        found.go = true;
        assert.ok(trail.includes('Wrap'), `${lane.name}: the buttons do not wrap`);
      }
      if (n.w === 'Text' && [lane.card.asked, lane.card.said, lane.card.reason, lane.card.branch].includes(a.text) && a.text) {
        assert.ok(a.maxLines >= 1 && a.overflow === 'ellipsis', `${lane.name}: "${String(a.text).slice(0, 20)}" has no ellipsis`);
      }
    });
    assert.deepEqual(found, { title: true, badge: true, go: true }, lane.name);
  }
});

test('the check bites: a title out of its Flexible or the buttons in a Row overflow the column', () => {
  const lane = lanes().find((x) => x.card && x.card.reasonCode === 'pr');
  const rigidTitle = parse(SOURCE.replace(/Flexible\(\s*child: Pressable\(\s*radius: 4\.0,\s*onTap: event "act" \{ a: args\.c\.acts\.detail \},/, 'SizedBox(child: Pressable(radius: 4.0, onTap: event "act" { a: args.c.acts.detail },'));
  assert.ok(minWidth(expand(rigidTitle, 'Lane', { col: lane.col }, DATA)) > COLUMN);
  const rowButtons = parse(SOURCE.replace(/widget Buttons = Padding\(\s*padding: \[0\.0, 10\.0, 0\.0, 0\.0\],\s*child: Wrap\(/, 'widget Buttons = Padding(padding: [0.0, 10.0, 0.0, 0.0], child: Row('));
  const cut = lanes().find((x) => x.card && x.card.canContinue);
  assert.ok(minWidth(expand(rowButtons, 'Lane', { col: cut.col }, DATA)) > COLUMN);
});
