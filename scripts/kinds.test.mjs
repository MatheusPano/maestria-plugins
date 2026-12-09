import { test } from 'node:test';
import assert from 'node:assert/strict';
import { kinds } from './kinds.mjs';

test('per-platform main object makes a feature', () => {
  assert.deepEqual(kinds({ main: { 'linux-x64': ['bin/x'] } }), ['feature']);
});

test('tools alone make a feature', () => {
  assert.deepEqual(kinds({ contributes: { tools: [{ name: 't' }] } }), ['feature']);
});

test('empty main object and no contributions makes nothing', () => {
  assert.deepEqual(kinds({ main: {} }), []);
});

test('themes and features combine', () => {
  assert.deepEqual(kinds({ main: ['a.js'], contributes: { themes: [{}] } }), ['theme', 'feature']);
});
