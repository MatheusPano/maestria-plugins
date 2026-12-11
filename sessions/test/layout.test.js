'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { parse, expand, minWidth, walk } = require('./rfw-layout');
const { cases, reportsLane, treeRows } = require('./layout-cases');

const COLUMN = 220;
const SOURCE = fs.readFileSync(path.join(__dirname, '..', 'ui', 'panel.rfwtxt'), 'utf8');
const LIB = parse(SOURCE);
const DATA = { theme: new Proxy({}, { get: () => 0 }) };
const board = cases();

/** One lane per card, so each variant is measured on its own, then every lane whole. */
const lanes = () => [
  ...board.cols.flatMap((col) =>
    [...col.cards, ...col.staleCards].map((c) => ({
      name: `${col.state} ${c.reasonCode || 'running'} ${c.title.split(' ')[0]}`,
      col: { ...col, cards: [c], staleCards: [], stale: '' },
      card: c,
    })),
  ),
  ...board.cols.map((col) => ({ name: `${col.state} whole`, col })),
];

const CORE = new Set([
  'Align',
  'Center',
  'Column',
  'Container',
  'Expanded',
  'Flexible',
  'Padding',
  'Rotation',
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
    ['root', 'detail', 'image', 'doctor', 'cleanup', 'pedidos'],
    'only the roots main.js opens',
  );
});

test('every card variant is in the layout cases: each Sua vez reason, Rodando, the write box, a stale one', () => {
  const cards = board.cols.flatMap((c) => [...c.cards, ...c.staleCards]);
  assert.deepEqual([...new Set(cards.map((c) => c.reasonCode || 'running'))].sort(), [
    'continue',
    'done',
    'error',
    'pr',
    'prompt',
    'question',
    'running',
    'turn',
  ]);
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
      if (n.w === 'Text' && a.overflow === 'ellipsis')
        assert.notEqual(trail[trail.length - 2], 'Wrap', `${lane.name}: an ellipsized Wrap item gets no width in gpui`);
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
      const short = [lane.card.asked, lane.card.branch].includes(a.text);
      const long = [lane.card.said, lane.card.reason].includes(a.text);
      const clamped = a.maxLines === 1 && a.overflow === 'ellipsis';
      const cut = !a.maxLines && String(a.text).length <= 160;
      if (n.w === 'Text' && a.text && short && !long) assert.ok(clamped, `${lane.name}: "${String(a.text).slice(0, 20)}" has no ellipsis`);
      if (n.w === 'Text' && a.text && long && !short) assert.ok(cut, `${lane.name}: "${String(a.text).slice(0, 20)}" is clamped or uncut`);
      if (n.w === 'Text' && a.text && long && short) assert.ok(clamped || cut, `${lane.name}: "${String(a.text).slice(0, 20)}"`);
    });
    assert.deepEqual(found, { title: true, badge: true, go: true }, lane.name);
  }
});

test('the check bites: a title out of its Flexible or the buttons in a Row overflow the column', () => {
  const lane = lanes().find((x) => x.card && x.card.reasonCode === 'pr');
  const rigidTitle = parse(
    SOURCE.replace(
      /Flexible\(\s*child: Pressable\(\s*radius: 4\.0,\s*onTap: event "act" \{ a: args\.c\.acts\.detail \},/,
      'SizedBox(child: Pressable(radius: 4.0, onTap: event "act" { a: args.c.acts.detail },',
    ),
  );
  assert.ok(minWidth(expand(rigidTitle, 'Lane', { col: lane.col }, DATA)) > COLUMN);
  const rowButtons = parse(
    SOURCE.replace(
      /widget Buttons = Padding\(\s*padding: \[0\.0, 10\.0, 0\.0, 0\.0\],\s*child: Wrap\(/,
      'widget Buttons = Padding(padding: [0.0, 10.0, 0.0, 0.0], child: Row(',
    ),
  );
  const cut = lanes().find((x) => x.card && x.card.canContinue);
  assert.ok(minWidth(expand(rowButtons, 'Lane', { col: cut.col }, DATA)) > COLUMN);
});

/**
 * The narrowest a row of the side bar's flat list can be, after crates/mx-app/src/rfw_view/blocks_list.rs: the title and
 * the subtitle truncate in a flexed column, so only the paddings, the indent, the chevron, the dot or icon, the hover
 * buttons (invisible, still laid out) and the meta stay rigid. Text is 13.5 px, the meta 2 px smaller.
 */
const SIZE = 13.5;
function rowRigid(it) {
  let w = 6 + (it.indent || 0) * 16 + 6;
  if (it.expanded !== undefined) w += 21;
  if (it.avatar) w += (it.avatar.size || 26) + (it.avatar.size ? 7 : 10);
  else if (it.icon) w += 16 + 10;
  w += (it.actions || []).length * 26;
  if (it.meta) w += 8 + String(it.meta).length * (SIZE - 2) * 0.55;
  return w;
}

/** The side bar at its 248 px minimum, less a 12 px gutter on each side; a title keeps at least 40 px to show a few letters. */
const SIDEBAR = 248 - 24;
const TITLE_ROOM = 40;

test("at the side bar's minimum width every tree row fits: rigid parts leave room for the title, which truncates", () => {
  const { blocks, variants } = treeRows();
  const lists = blocks.filter((b) => b.type === 'list');
  assert.ok(
    lists.every((b) => b.flat),
    'flat lists truncate the title and the subtitle',
  );
  const items = lists.flatMap((b) => b.items);
  const tree = lists[0].items;
  for (const v of variants.filter((x) => !['writing', 'answering', 'pending'].includes(x)))
    assert.ok(
      tree.some((i) => i.title.includes(` ${v} `)),
      `no row for ${v}`,
    );
  assert.ok(tree.some((i) => i.action && i.action.startsWith('foldstale:')));
  assert.ok(tree.some((i) => /interrompida/.test(i.subtitle || '')));
  assert.ok(tree.some((i) => /^fechada/.test(i.subtitle || '')));
  assert.ok(Math.max(...tree.map((i) => i.indent || 0)) >= 3, 'three levels deep');
  const over = items.filter((i) => rowRigid(i) + TITLE_ROOM > SIDEBAR).map((i) => `${String(i.title).slice(0, 30)}: ${Math.round(rowRigid(i))} px`);
  assert.deepEqual(over, []);
  for (const i of items) {
    assert.equal(typeof i.title, 'string');
    assert.ok(!i.meta || String(i.meta).length <= 6, `meta "${i.meta}" is rigid and too long`);
  }
});

test('the tree row check bites: a long meta or a deep indent would leave no room for the title', () => {
  assert.ok(rowRigid({ indent: 3, avatar: { size: 16 }, meta: 'há 3 dias e 4 horas', actions: [{}] }) + TITLE_ROOM > SIDEBAR);
  assert.ok(rowRigid({ indent: 10, avatar: { size: 16 } }) + TITLE_ROOM > SIDEBAR);
});

test('no text of the panel is clamped to more than one line: gpui would paint the rest past the box', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '../ui/panel.rfwtxt'), 'utf8');
  const clamped = src.split('\n').filter((l) => /\bText\(/.test(l) && /maxLines: (?:[2-9]|args\.)/.test(l));
  assert.deepEqual(clamped, []);
});
