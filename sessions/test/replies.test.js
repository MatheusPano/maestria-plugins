'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { replies, linksIn, slug } = require('../lib/replies');

const line = (o) => JSON.stringify(o);
const said = (id, at, text, extra = {}) => line({ type: 'assistant', timestamp: at, message: { id, content: [{ type: 'text', text }] }, ...extra });

function home(dir, sessionId, lines) {
  const h = fs.mkdtempSync(path.join(os.tmpdir(), 'replies-'));
  fs.mkdirSync(path.join(h, '.claude', 'projects', dir), { recursive: true });
  fs.writeFileSync(path.join(h, '.claude', 'projects', dir, `${sessionId}.jsonl`), lines.join('\n') + '\n');
  return h;
}

test('a resposta é a última mensagem do assistente, inteira, fora de subagente', () => {
  const h = home(slug('/var/www/a.b'), 's1', [
    line({ type: 'user', timestamp: '2026-11-09T10:00:00Z', message: { content: 'oi' } }),
    said('m1', '2026-11-09T10:00:05Z', 'pensando'),
    line({ type: 'assistant', timestamp: '2026-11-09T10:00:06Z', message: { id: 'm1', content: [{ type: 'tool_use' }] } }),
    line({ type: 'user', timestamp: '2026-11-09T10:00:07Z', message: { content: [{ type: 'tool_result' }] } }),
    said('m2', '2026-11-09T10:00:09Z', 'Primeira parte.'),
    said('m2', '2026-11-09T10:00:10Z', 'Segunda parte, longa.'),
    said('x', '2026-11-09T10:00:11Z', 'do subagente', { isSidechain: true }),
    line({ type: 'system', timestamp: '2026-11-09T10:00:12Z' }),
  ]);
  const r = replies(h)('s1', '/var/www/a.b');
  assert.deepEqual(r, { text: 'Primeira parte.\nSegunda parte, longa.', at: Date.parse('2026-11-09T10:00:10Z'), links: [] });
});

test('the last call of the turn, when auto mode blocked it, comes along; one it went past, or an older turn, does not', () => {
  const at = '2026-12-22T14:07:40Z';
  const call = (id) => line({ type: 'assistant', timestamp: at, message: { id, content: [{ type: 'tool_use', id, name: 'Bash', input: { command: id } }] } });
  const result = (id, extra = {}) => line({ type: 'user', timestamp: at, message: { content: [{ type: 'tool_result', tool_use_id: id }] }, ...extra });
  const denied = { toolDenialKind: 'automode-blocked', toolDenialAskedLater: true };
  const blockedIn = (...lines) => replies(home(slug('/b'), 's', lines))('s', '/b').blocked;
  const end = said('m', at, 'O que falta: mergear.');
  const merge = { tool_name: 'Bash', tool_input: { command: 'merge' } };
  assert.deepEqual(blockedIn(call('merge'), result('merge', denied), end), merge);
  assert.deepEqual(blockedIn(call('status'), call('merge'), result('merge', denied), result('status'), end), merge, 'in parallel');
  assert.equal(blockedIn(call('commit'), result('commit', denied), call('retry'), result('retry'), end), undefined);
  assert.equal(blockedIn(call('rm'), result('rm', { toolDenialKind: 'permission-rule' }), end), undefined, 'a rule asks nothing');
  assert.equal(blockedIn(call('merge'), result('merge', denied), line({ type: 'user', message: { content: 'deixa' } }), end), undefined);
});

test('acha o transcript fora da pasta da aba e devolve null sem sessão ou sem texto', () => {
  const h = home('-outra-pasta', 's2', [said('m', '2026-11-09T10:00:00Z', 'ok')]);
  const read = replies(h);
  assert.equal(read('s2', '/mudou/de/pasta').text, 'ok');
  assert.equal(read(null, '/x'), null);
  assert.equal(read('nenhuma', '/x'), null);
});

test('mensagem sem id ainda junta as partes, e um transcript que aparece depois é achado', () => {
  const h = home('-p', 's3', [
    line({ type: 'user', timestamp: '2026-11-09T10:00:00Z', message: { content: 'oi' } }),
    line({ type: 'assistant', timestamp: '2026-11-09T10:00:01Z', message: { content: [{ type: 'text', text: 'a' }] } }),
    line({ type: 'assistant', timestamp: '2026-11-09T10:00:02Z', message: { content: [{ type: 'text', text: 'b' }] } }),
  ]);
  const read = replies(h);
  assert.equal(read('s3', '/x').text, 'a\nb');
  const now = Date.now;
  try {
    assert.equal(read('s4', '/x'), null);
    fs.writeFileSync(path.join(h, '.claude', 'projects', '-p', 's4.jsonl'), said('m', '2026-11-09T10:00:00Z', 'novo') + '\n');
    assert.equal(read('s4', '/x'), null);
    Date.now = () => now() + 31000;
    assert.equal(read('s4', '/x').text, 'novo');
  } finally {
    Date.now = now;
  }
});

test('os PRs da sessão: pr-link do Claude Code e links do GitHub na última resposta, sem repetir, mais novos primeiro', () => {
  const entries = [{ type: 'pr-link', prUrl: 'https://github.com/cefis/front/pull/1193', prRepository: 'cefis/front', prNumber: 1193 }];
  const text = 'Abra: https://github.com/cefis/atrium-ai/compare/main...feature/TASK%2389476?expand=1, e https://github.com/cefis/front/pull/1193.';
  assert.deepEqual(linksIn(entries, text), [
    { url: 'https://github.com/cefis/front/pull/1193', label: 'PR #1193 · front' },
    { url: 'https://github.com/cefis/atrium-ai/compare/main...feature/TASK%2389476?expand=1', label: 'abrir PR · atrium-ai' },
  ]);
});

test('touched diz quando a conversa mexeu no transcript, ou null', () => {
  const h = home(slug('/r'), 's9', [said('m', '2026-11-09T10:00:00Z', 'ok')]);
  const file = path.join(h, '.claude', 'projects', slug('/r'), 's9.jsonl');
  const when = new Date('2026-11-20T08:00:00Z');
  fs.utimesSync(file, when, when);
  const read = replies(h);
  assert.equal(read.touched('s9', '/r'), when.getTime());
  assert.equal(read.touched('nenhuma', '/r'), null);
  assert.equal(read.touched(null, '/r'), null);
});
