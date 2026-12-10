'use strict';
// Rodando or Sua vez, and why, from facts only: the tab list (status, prompt, background work, restored) and the
// conversation's draft (hooks, cited PRs and task with their gh and Wiboor state). The manager's card never decides it.

const { continueOf } = require('./revive');

const RESTING = new Set(['ready', 'idle']);
const STOPPED = new Set([...RESTING, 'ended', 'unknown']);
const PROMPT = new Set(['waitingPermission', 'waitingAnswer']);
/** Esc mid-thought sends no hook: a tab seen idle this long after the last hook is out of the turn. */
const BUSY_GRACE = 30 * 1000;
/** "ready" mid-turn is an auto-compact and lasts seconds; a turn "ready" this long ended without a hook. */
const STALE_READY = 10 * 60 * 1000;
/** Background work the session has not heard from (no hook) this long, with its turn over, is stuck: Sua vez. */
const SILENT_BEHIND = 60 * 60 * 1000;

const plain = (text) =>
  String(text || '')
    .replace(/^#{1,6} +/gm, '')
    .replace(/\*\*|__|`/g, '');

/** A prompt without the wrappers the client puts around pasted text: only the words remain. */
const unwrap = (text) =>
  String(text || '')
    .replace(/<\\?\/?pasted_content\b[^>]*>/g, ' ')
    .trim();

const QUESTION = /(?<=\S)\?(?=[\s"'”»)\]*_:…]|$)/;
const ITEM = /^\s*(?:[-*•]|\d+[.)]|[a-zA-Z][.)])\s/;

/** The last sentence of a reply, skipping the list of options that usually follows the question. */
function lastAsk(text) {
  const rows = plain(text)
    .split('\n')
    .map((r) => r.trim())
    .filter(Boolean);
  let i = rows.length - 1;
  while (i > 0 && ITEM.test(rows[i])) i--;
  const row = rows[i] || '';
  const sentences = row.split(/(?<=[.!?])\s+/);
  return sentences[sentences.length - 1] || '';
}

const asksQuestion = (text) => Boolean(text) && QUESTION.test(lastAsk(text));
/** A blocker the reply names: it needs access, a key or something only you can give before it goes on. */
const BLOCKED =
  /(?<!\bn[ãa]o )\b(?:preciso (?:d[aoe]s? |que voc[êe])|falta(?:m)? (?:acesso|permiss[ãa]o|a senha|o token|a chave)|(?:estou|estamos|fiquei|ficamos) (?:sem acesso|bloquead[oa]s?)|(?:est[áa]|est[ãa]o|continua|ficou) trancad[oa]s?|aguardo (?:voc[êe]|seu|sua)|depende de voc[êe])/i;
/** The sentence of the reply that needs you (a question or a blocker), or ''. */
function needsYouOf(text) {
  if (!text) return '';
  const ask = lastAsk(text);
  if (QUESTION.test(ask)) return ask;
  const rows = plain(text)
    .split('\n')
    .map((r) => r.trim())
    .filter(Boolean)
    .slice(-3);
  for (const row of rows.reverse()) {
    const hit = row.split(/(?<=[.!?])\s+/).find((x) => BLOCKED.test(x));
    if (hit) return hit;
  }
  return '';
}

/** Background agents still running with the session's own turn already stopped. */
const agentsOf = (s) => (s && !s.hibernated && !PROMPT.has(s.status) && Number(s.backgroundAgents)) || 0;
/** A Bash tool command still alive (run_in_background), whose end wakes the session again. */
const commandsOf = (s) => Boolean(s && !s.hibernated && !PROMPT.has(s.status) && s.backgroundCommands);
const behindOf = (s) => agentsOf(s) > 0 || commandsOf(s);
const behindParts = (s) => {
  const n = agentsOf(s);
  return [n && `${n} ${n === 1 ? 'agente' : 'agentes'}`, commandsOf(s) && 'comando'].filter(Boolean).join(' e ');
};
const behind = (s) => `rodando em segundo plano (${behindParts(s)})`;
/** Hours (or minutes) in words, e.g. "13 h", "45 min". */
const ageText = (ms) => (ms >= 3600 * 1000 ? `${Math.floor(ms / 3600 / 1000)} h` : `${Math.max(1, Math.floor(ms / 60 / 1000))} min`);
/** Background work quiet past SILENT_BEHIND with the turn over: its quiet time, else 0. */
function silentBehind(s, now = Date.now()) {
  const f = s && s.facts;
  if (!behindOf(s) || !f || f.busy || !f.lastEventAt) return 0;
  const quiet = now - f.lastEventAt;
  return quiet > SILENT_BEHIND ? quiet : 0;
}
const running = (s) => Boolean(s) && !s.hibernated && !STOPPED.has(s.status);
/** Closing loses no work: hibernated, stopped or ended, and nothing in the background. */
const closable = (s) => Boolean(s) && (s.hibernated || RESTING.has(s.status) || s.status === 'ended') && !behindOf(s);

/** The hooks still hold the turn open while the tab looks stopped, for as long as that can be true. */
function hooksOpen(s, f, now) {
  if (!f || !f.busy || s.hibernated) return false;
  const quiet = now - (f.lastEventAt || 0);
  if (s.status === 'idle') return quiet < BUSY_GRACE;
  if (s.status === 'ready') return quiet < STALE_READY;
  return false;
}

const PULL = /\/pull\/(\d+)/;
const prNumber = (url) => {
  const m = String(url || '').match(PULL);
  return m ? `#${m[1]}` : '';
};

/** The tab hibernated while the hooks still held its turn open: the work was cut off. */
const cutOf = (s) => Boolean(s && s.hibernated && s.facts && s.facts.busy);

/**
 * The PRs that are the conversation's own: it created them (`gh pr create`), a prompt to it cited them, or their head
 * branch is its branch. Any other PR it cites stays in the facts and drives neither the reason nor the outcome.
 */
const ownedPrs = (f, branch = '') => {
  const mine = branch || (f && f.branch) || '';
  return ((f && f.prs) || []).filter((p) => p.own || (Boolean(p.head) && p.head === mine));
};

/** Concluded by fact: the Wiboor task is finished, or every PR of its own is merged and none is open. */
function concluded(f, branch = '') {
  if (!f) return false;
  if (f.task && f.task.state === 'FINISHED') return true;
  const prs = ownedPrs(f, branch);
  return prs.length > 0 && prs.every((p) => p.state === 'MERGED');
}

/** The reasons of Sua vez, by priority; the red ones count in the badge and in the manager chips. */
const REASONS = ['prompt', 'continue', 'error', 'silent', 'pr', 'done', 'question', 'turn'];
const RED = new Set(['prompt', 'continue', 'error', 'pr', 'question']);

const WAITS = { waitingAnswer: 'pergunta na aba', waitingPermission: 'permissão na aba' };
const replyOf = (s) => (s.reply && s.reply.text ? s.reply : s.facts && s.facts.lastReply ? { text: s.facts.lastReply, at: s.facts.replyAt || 0 } : null);

const yours = (code, text, since, extra = {}) => ({ state: 'yours', reason: { code, text, red: RED.has(code), ...extra }, since: since || 0 });

/**
 * The board state of the tab [s] (a sessions.list entry with `facts`, the conversation's draft): 'running', 'yours' with a
 * reason, or 'ended' (the conversation is over: it leaves the board for the reports).
 */
function stateOf(s, now = Date.now()) {
  if (!s || (s.status === 'ended' && !s.hibernated) || (s.exited && !s.hibernated)) return { state: 'ended', reason: null, since: 0 };
  const f = s.facts || null;
  const last = (f && f.lastEventAt) || 0;
  if (s.needsYou || PROMPT.has(s.status))
    return yours('prompt', WAITS[s.status] || `esperando você na aba${s.statusLabel ? ` (${s.statusLabel})` : ''}`, last || now);
  // A silent agent is stuck (red); a silent command alone may be a server or a watcher (Sua vez, not red).
  const silent = !PROMPT.has(s.status) && silentBehind(s, now);
  if (silent) return yours('silent', `${behindParts(s)} em segundo plano sem sinal há ${ageText(silent)}`, last, { red: agentsOf(s) > 0 });
  if (running(s) || behindOf(s) || hooksOpen(s, f, now)) return { state: 'running', reason: null, since: (f && f.promptAt) || last || 0 };
  if (continueOf(s)) return yours('continue', s.interrupted.text, s.interrupted.at);
  if (cutOf(s)) return yours('continue', 'hibernou no meio do turno — continuar?', last, { hibernated: true });
  const reply = replyOf(s);
  const since = (reply && reply.at) || (f && f.stopAt) || last;
  if (f && f.error) return yours('error', f.error.text ? `erro: ${f.error.text}` : 'o turno terminou com erro', f.error.at || since);
  const open = ownedPrs(f, s.branch).filter((p) => p.state === 'OPEN');
  if (open.length) {
    const pr = open[open.length - 1];
    return yours('pr', `revisar/mergear PR ${prNumber(pr.url)}`.trim(), since, { pr: { url: pr.url, ci: pr.ci || 'none' } });
  }
  if (concluded(f, s.branch))
    return yours('done', f.task && f.task.state === 'FINISHED' ? `concluiu: ${f.task.number} finalizada` : 'concluiu: PRs mergeados', since);
  const need = reply ? needsYouOf(reply.text) : '';
  if (need) return yours('question', `precisa de você: “${need.replace(/\s+/g, ' ').trim()}”`, since);
  const used = Boolean(reply || (f && f.promptAt) || (s.activity && s.activity.lastPrompt));
  return yours('turn', used ? 'terminou o turno' : 'esperando o primeiro pedido', since);
}

/** Waiting on you for longer than [ms] (0 = never): goes to the folded "paradas" group. A live prompt never is. */
function staleOf(st, ms, now = Date.now()) {
  return Boolean(ms) && st.state === 'yours' && st.reason.code !== 'prompt' && Boolean(st.since) && now - st.since > ms;
}

/** Counts in red: a red reason that is not stale. */
const redOf = (st, ms, now = Date.now()) => st.state === 'yours' && st.reason.red && !staleOf(st, ms, now);

module.exports = {
  RESTING,
  STOPPED,
  PROMPT,
  BUSY_GRACE,
  STALE_READY,
  SILENT_BEHIND,
  REASONS,
  plain,
  unwrap,
  lastAsk,
  asksQuestion,
  needsYouOf,
  agentsOf,
  commandsOf,
  behindOf,
  behind,
  silentBehind,
  running,
  closable,
  concluded,
  ownedPrs,
  cutOf,
  prNumber,
  stateOf,
  staleOf,
  redOf,
};
