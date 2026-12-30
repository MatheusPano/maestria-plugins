'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Sent, fromUser } = require('../lib/sent');

test('o que o plugin mandou pra uma aba é reconhecido uma vez (espaços não importam) e expira', () => {
  let now = 0;
  const sent = new Sent(() => now);
  sent.note('t', 'sigo  com\no B');
  assert.equal(sent.take('t', 'sigo com o B'), true);
  assert.equal(sent.take('t', 'sigo com o B'), false);
  sent.note('t', 'velha');
  now = 11 * 60 * 1000;
  assert.equal(sent.take('t', 'velha'), false);
});

test('o prompt que chega com as imagens coladas ([Image #N]) ainda é reconhecido como enviado pelo plugin', () => {
  const sent = new Sent(() => 0);
  sent.note('t', 'olha isso');
  assert.equal(sent.take('t', '[Image #1] [Image #2] olha isso'), true);
});

test('o texto que o plugin colou chega no prompt dentro do envelope <pasted_content> do Claude Code e ainda é reconhecido', () => {
  const sent = new Sent(() => 0);
  sent.note('t', 'Corrija o CI do PR #106.\nDepois me avise.');
  assert.equal(sent.take('t', '<pasted_content id="cbef">\nCorrija o CI do PR #106.\nDepois me avise.\n</pasted_content id="cbef">'), true);
});

test('só conta como do usuário o que não veio do plugin nem é aviso de tarefa em segundo plano', () => {
  const sent = new Sent(() => 0);
  sent.note('t', 'pelo gerente');
  assert.equal(fromUser(sent, 't', '<pasted_content id="1">\npelo gerente\n</pasted_content id="1">'), null);
  assert.equal(fromUser(sent, 't', '<task-notification>\n<task-id>a1</task-id>\n<status>completed</status>\n</task-notification>'), null);
  assert.equal(fromUser(sent, 't', '<agent-message from="revisor">\nachei 2 bugs\n</agent-message>'), null);
  assert.equal(fromUser(sent, 't', ''), null);
  sent.expect('Investigue a queda.');
  assert.equal(fromUser(sent, 'nova', 'Investigue a queda.'), null, 'o primeiro prompt de uma aba que ainda abria');
  assert.equal(fromUser(sent, 'outra', 'Investigue a queda.'), 'Investigue a queda.', 'vale uma vez só');
  assert.equal(fromUser(sent, 't', 'merged, reconnected as well'), 'merged, reconnected as well');
  assert.equal(fromUser(sent, 't', 'olha: <pasted_content id="9">\nerro 503\n</pasted_content id="9">'), 'olha: erro 503');
});

test('o primeiro prompt esperado passa a ser só da aba que abriu', () => {
  const sent = new Sent(() => 0);
  sent.expect('continue');
  sent.claim('nova', 'continue');
  assert.equal(fromUser(sent, 'outra', 'continue'), 'continue', 'outra aba não consome o prompt da nova');
  assert.equal(fromUser(sent, 'nova', 'continue'), null);
});

test('each plugin send is delivered when its own prompt hook arrives, also mid-turn (Claude Code 2.1.33, measured 2026-11-27)', () => {
  let now = 0;
  const sent = new Sent(() => now);
  sent.note('t', 'use v2');
  now = 5;
  sent.note('t', 'actually,\nuse v3');
  assert.deepEqual(
    sent.status('t').queued.map((m) => m.text),
    ['use v2', 'actually, use v3'],
  );
  assert.equal(fromUser(sent, 't', 'use v2'), null);
  assert.equal(sent.wasDelivered('t', 'use v2', 0), true);
  assert.equal(sent.wasDelivered('t', 'actually,\nuse v3', 5), false);
  assert.deepEqual(
    sent.status('t').queued.map((m) => m.text),
    ['actually, use v3'],
  );
  assert.equal(fromUser(sent, 't', 'actually,\nuse v3'), null);
  assert.equal(sent.wasDelivered('t', 'actually, use v3', 5), true);
  assert.equal(sent.wasDelivered('t', 'use v2', 1), false, 'an older send of the same text does not confirm a newer one');
  assert.deepEqual(sent.status('t').queued, []);
  sent.note('t', 'make deploy', false);
  assert.deepEqual(sent.status('t').queued, [], 'text left in the prompt for the user is not pending');
  assert.equal(fromUser(sent, 't', 'make deploy'), null, 'but it is still not typed by the user');
});

test('a slash command the plugin sent counts as delivered once it had time to run, with no prompt hook', () => {
  let now = 0;
  const sent = new Sent(() => now);
  sent.note('t', '/compact');
  assert.equal(sent.wasDelivered('t', '/compact', 0), false);
  assert.deepEqual(
    sent.status('t').queued.map((m) => m.text),
    ['/compact'],
  );
  now = 3000;
  assert.equal(sent.wasDelivered('t', '/compact', 0), true);
  assert.deepEqual(sent.status('t').queued, []);
  assert.deepEqual(
    sent.status('t').delivered.map((m) => m.text),
    ['/compact'],
  );
  sent.note('t', '/model sonnet', false);
  now = 9000;
  assert.deepEqual(
    sent.status('t').delivered.map((m) => m.text),
    ['/compact'],
    'text left in the prompt is not a run command',
  );
});

test('a prompt that starts with a path is not a slash command', () => {
  let now = 0;
  const sent = new Sent(() => now);
  sent.note('t', '/var/www/x fails, look at it');
  now = 5000;
  assert.equal(sent.wasDelivered('t', '/var/www/x fails, look at it', 0), false);
  assert.equal(sent.status('t').queued.length, 1);
});

test('a text the app refused is no longer waiting to be taken', () => {
  const s = new Sent(() => 1000);
  s.note('t1', 'faz X');
  s.drop('t1', 'faz X');
  assert.deepEqual(s.status('t1').queued, []);
});
