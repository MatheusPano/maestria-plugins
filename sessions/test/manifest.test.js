'use strict';
const test = require('node:test');
const assert = require('node:assert');
const manifest = require('../maestria-plugin.json');

const prefix = `${manifest.id.split('.').pop().replace(/-/g, '_')}_`;
const toolName = /^[a-z][a-z0-9_]{0,47}$/;

test('every tool follows the host naming rule, or the host refuses the whole plugin', () => {
  for (const { name } of manifest.contributes.tools) {
    assert.match(name, toolName);
    assert.ok(name.startsWith(prefix), `${name} must start with ${prefix}`);
  }
});

test('every onTool activation event names a declared tool', () => {
  const names = new Set(manifest.contributes.tools.map((t) => t.name));
  for (const e of manifest.activationEvents.filter((e) => e.startsWith('onTool:'))) {
    assert.ok(names.has(e.slice('onTool:'.length)), e);
  }
});
