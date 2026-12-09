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

test('shouldBlock: só no foco começado e com algum site', () => {
  assert.strictEqual(shouldBlock(base, ['a.com']), true);
  assert.strictEqual(shouldBlock({ ...base, running: false, left: 1000 }, ['a.com']), true);
  assert.strictEqual(shouldBlock({ ...base, running: false }, ['a.com']), false);
  assert.strictEqual(shouldBlock({ ...base, phase: 'short' }, ['a.com']), false);
  assert.strictEqual(shouldBlock(base, []), false);
});

const { parseSites } = require('../block');

test('parseSites: vírgula, espaço ou linha; sem repetir; separa o que não é site', () => {
  assert.deepStrictEqual(parseSites('youtube.com, https://www.instagram.com/x\nx.com;  youtube.com'), {
    sites: ['youtube.com', 'instagram.com', 'x.com'],
    bad: [],
  });
  assert.deepStrictEqual(parseSites('youtube.com, banana'), { sites: ['youtube.com'], bad: ['banana'] });
  assert.deepStrictEqual(parseSites('  '), { sites: [], bad: [] });
});

const { bundledVersion } = require('../block');

test('bundledVersion: a versão do ajudante que vem com o plugin', () => {
  assert.ok(bundledVersion() >= 2);
});
