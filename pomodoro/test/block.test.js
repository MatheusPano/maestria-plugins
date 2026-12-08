'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { normalizeSite, shouldBlock } = require('../block');

test('normalizeSite: limpa o que se cola da barra de endereço', () => {
  assert.strictEqual(normalizeSite('youtube.com'), 'youtube.com');
  assert.strictEqual(normalizeSite('  https://www.YouTube.com/watch?v=1 '), 'youtube.com');
  assert.strictEqual(normalizeSite('http://news.ycombinator.com:443/'), 'news.ycombinator.com');
  assert.strictEqual(normalizeSite('m.instagram.com'), 'm.instagram.com');
});

test('normalizeSite: recusa o que não é domínio', () => {
  for (const bad of ['', '   ', 'localhost', 'youtube', 'a b.com', '1.2.3.4', 'ação.com']) {
    assert.strictEqual(normalizeSite(bad), null, bad);
  }
});

const base = { phase: 'focus', running: true, left: null };

test('shouldBlock: só no foco começado, ligado e com sites', () => {
  assert.strictEqual(shouldBlock(base, { on: true, sites: ['a.com'] }), true);
  assert.strictEqual(shouldBlock({ ...base, running: false, left: 1000 }, { on: true, sites: ['a.com'] }), true);
  assert.strictEqual(shouldBlock({ ...base, running: false }, { on: true, sites: ['a.com'] }), false);
  assert.strictEqual(shouldBlock({ ...base, phase: 'short' }, { on: true, sites: ['a.com'] }), false);
  assert.strictEqual(shouldBlock(base, { on: false, sites: ['a.com'] }), false);
  assert.strictEqual(shouldBlock(base, { on: true, sites: [] }), false);
});
