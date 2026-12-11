'use strict';
// Done decided by a model (ADR-0003, ADR-0011): with no fact, a small model reads the pedido and the last reply of its
// session and answers done, needs_you or doing, quoting the sentence it went by. It runs as `claude -p` (ADR-0011).

const { spawn } = require('child_process');
const os = require('os');

const MODEL = 'haiku';
const TIMEOUT_MS = 60 * 1000;
const REPLY_MAX = 4000;
const VERDICTS = new Set(['done', 'needs_you', 'doing']);
const ARGS = ['-p', '--model', MODEL, '--no-session-persistence', '--tools', "''", '--strict-mcp-config', '--setting-sources', "''", '--output-format', 'json'];

const squash = (s) =>
  String(s || '')
    .replace(/\s+/g, ' ')
    .trim();

function promptOf(pedido, reply) {
  const text = String(reply || '');
  return [
    'Você decide o estado de um pedido do William a partir da última resposta da sessão que trabalha nele.',
    '- done: a resposta diz que o pedido foi feito por inteiro (ou respondido, se é uma pergunta).',
    '- needs_you: a resposta termina pedindo algo ao William (uma pergunta, uma permissão, um acesso, um bloqueio).',
    '- doing: nenhum dos dois (parcial, em andamento, ou sem sinal claro).',
    'quote é uma frase copiada letra por letra da resposta, a que justifica a decisão.',
    'Responda só JSON, sem nada em volta: {"state":"done|needs_you|doing","quote":"<frase exata>"}',
    '',
    `Pedido (${pedido.kind}): ${pedido.title}`,
    pedido.text ? `Texto do pedido: ${pedido.text}` : null,
    '',
    'Última resposta:',
    text.length > REPLY_MAX ? `…${text.slice(-REPLY_MAX)}` : text,
  ]
    .filter((x) => x !== null)
    .join('\n');
}

/** Runs `claude -p` on [prompt] (stdin) and resolves the text of its answer. */
function claudeRun(prompt, { timeout = TIMEOUT_MS, cwd = os.tmpdir() } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn('/bin/zsh', ['-lc', `exec claude ${ARGS.join(' ')}`], { cwd, env: process.env });
    let out = '';
    let err = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`claude -p took longer than ${Math.round(timeout / 1000)} s`));
    }, timeout);
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0 && !out) return reject(new Error(squash(err).slice(0, 300) || `claude exited with ${code}`));
      try {
        const j = JSON.parse(out);
        if (j.is_error) return reject(new Error(squash(j.result).slice(0, 300) || 'claude -p failed'));
        resolve(String(j.result || ''));
      } catch {
        resolve(out);
      }
    });
    child.stdin.on('error', () => {});
    child.stdin.end(prompt);
  });
}

/** The verdict in the model's [answer]: { state, quote }, with a quote that is really in [reply]; a done without one is doing. */
function parseVerdict(answer, reply) {
  const t = String(answer || '');
  const start = t.indexOf('{');
  const end = t.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error(`no JSON in the model's answer: ${squash(t).slice(0, 120)}`);
  const j = JSON.parse(t.slice(start, end + 1));
  const state = String(j.state || '').trim();
  if (!VERDICTS.has(state)) throw new Error(`unknown state in the model's answer: ${state}`);
  const quote = squash(j.quote);
  const real = Boolean(quote) && squash(reply).includes(quote);
  if (state !== 'doing' && !real) return { state: 'doing', quote: null };
  return { state, quote: real ? quote : null };
}

/** The judge PedidoWatch uses: (pedido, reply) resolves { state, quote }. [run] is claudeRun (a fake in tests). */
const judge =
  ({ run = claudeRun } = {}) =>
  async (pedido, reply) =>
    parseVerdict(await run(promptOf(pedido, reply)), reply);

module.exports = { judge, parseVerdict, promptOf, claudeRun, MODEL, ARGS };
