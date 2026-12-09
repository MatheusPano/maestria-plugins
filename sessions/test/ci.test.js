'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { ciOf } = require('../lib/ci');

test('ciOf reads gh checks: any failure fails, anything unfinished runs, all green is ok, none is none', () => {
  const run = { status: 'COMPLETED', conclusion: 'SUCCESS' };
  assert.equal(ciOf([]), 'none');
  assert.equal(ciOf([run, { status: 'COMPLETED', conclusion: 'SKIPPED' }]), 'ok');
  assert.equal(ciOf([run, { status: 'IN_PROGRESS', conclusion: '' }]), 'running');
  assert.equal(ciOf([run, { status: 'COMPLETED', conclusion: 'FAILURE' }]), 'failed');
  assert.equal(ciOf([{ state: 'SUCCESS' }, { state: 'PENDING' }]), 'running');
  assert.equal(ciOf([{ state: 'FAILURE' }]), 'failed');
});
