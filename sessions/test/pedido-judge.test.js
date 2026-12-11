'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { judge, parseVerdict, promptOf, ARGS } = require('../lib/pedido-judge');

const pedido = { id: 'p1', title: 'atualizar o Ceph', text: 'atualiza o Ceph pra 19.2', kind: 'work' };

test('the prompt carries the pedido and the reply, and asks for JSON', () => {
  const p = promptOf(pedido, 'O Ceph está na 19.2.');
  assert.match(p, /Pedido \(work\): atualizar o Ceph/);
  assert.match(p, /Texto do pedido: atualiza o Ceph pra 19.2/);
  assert.match(p, /O Ceph está na 19.2\.$/);
  assert.match(p, /"state":"done\|needs_you\|doing"/);
});

test('a long reply keeps its end', () => {
  const p = promptOf(pedido, `${'a'.repeat(5000)} fim.`);
  assert.ok(p.endsWith(' fim.'));
  assert.ok(p.length < 5000);
});

test('the verdict keeps a quote that is really in the reply (spaces aside)', () => {
  const reply = 'Pronto.\nO Ceph   está na 19.2.';
  assert.deepEqual(parseVerdict('```json\n{"state":"done","quote":"O Ceph está na 19.2."}\n```', reply), { state: 'done', quote: 'O Ceph está na 19.2.' });
});

test('a done or needs_you with an invented quote is doing', () => {
  assert.deepEqual(parseVerdict('{"state":"done","quote":"Terminei tudo."}', 'Ainda falta o nó 3.'), { state: 'doing', quote: null });
  assert.deepEqual(parseVerdict('{"state":"needs_you","quote":""}', 'Ainda falta o nó 3.'), { state: 'doing', quote: null });
});

test('an answer with no JSON or an unknown state is an error', () => {
  assert.throws(() => parseVerdict('acho que acabou', 'x'), /no JSON/);
  assert.throws(() => parseVerdict('{"state":"maybe"}', 'x'), /unknown state/);
});

test('judge runs the prompt and parses the answer', async () => {
  const seen = [];
  const decide = judge({ run: async (prompt) => (seen.push(prompt), '{"state":"needs_you","quote":"Posso reiniciar?"}') });
  assert.deepEqual(await decide(pedido, 'Feito o upgrade. Posso reiniciar?'), { state: 'needs_you', quote: 'Posso reiniciar?' });
  assert.match(seen[0], /Posso reiniciar\?/);
});

test('claude -p runs on haiku, with no tools, no MCP, no settings hooks and no saved session', () => {
  const args = ARGS.join(' ');
  assert.match(args, /--model haiku/);
  assert.match(args, /--tools ''/);
  assert.match(args, /--strict-mcp-config/);
  assert.match(args, /--setting-sources ''/);
  assert.match(args, /--no-session-persistence/);
});
