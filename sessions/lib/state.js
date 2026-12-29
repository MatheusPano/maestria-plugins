'use strict';
// The one state of a session, from facts only (ADR-0014, ADR-0017): precisa de você, rodando, terminou or feito. Feito needs proof: a PR
// of its own merged, or a Wiboor task it started finished, after the conversation began; or William's click.

const RESTING = new Set(['ready', 'idle']);
const STOPPED = new Set([...RESTING, 'ended', 'unknown']);
const PROMPT = new Set(['waitingPermission', 'waitingAnswer']);
/** Esc mid-thought sends no hook: a tab seen idle this long after the last hook is out of the turn. */
const BUSY_GRACE = 30 * 1000;
/** "ready" mid-turn is an auto-compact and lasts seconds; a turn "ready" this long ended without a hook. */
const STALE_READY = 10 * 60 * 1000;
/** Background agents with no hook this long, the turn over, are stuck: they need you. */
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

const oneLine = (text) => plain(text).replace(/\s+/g, ' ').trim();
const cut = (text, n) => {
  const t = Array.from(oneLine(text));
  return t.length > n ? `${t.slice(0, n - 1).join('')}…` : t.join('');
};

const QUESTION = /(?<=\S)\?(?=[\s"'”»)\]*_:…]|$)/;
const ITEM = /^\s*(?:[-*•]|\d+[.)]|[a-zA-Z][.)])\s/;
const rowsOf = (text) =>
  plain(text)
    .split('\n')
    .map((r) => r.trim())
    .filter(Boolean);

/** The last sentence of a reply, skipping the list of options that usually follows the question. */
function lastAsk(text) {
  const rows = rowsOf(text);
  let i = rows.length - 1;
  while (i > 0 && ITEM.test(rows[i])) i--;
  const sentences = (rows[i] || '').split(/(?<=[.!?])\s+/);
  return sentences[sentences.length - 1] || '';
}

/** A blocker the reply names: it needs access, a key or something only you can give before it goes on. */
const BLOCKED =
  /(?<!\bn[ãa]o )\b(?:preciso (?:d[aoe]s? |que voc[êe])|falta(?:m)? (?:acesso|permiss[ãa]o|a senha|o token|a chave)|(?:estou|estamos|fiquei|ficamos) (?:sem acesso|bloquead[oa]s?)|(?:est[áa]|est[ãa]o|continua|ficou) trancad[oa]s?|aguardo (?:voc[êe]|seu|sua)|depende de voc[êe])/i;

const sentencesOf = (row) => row.split(/(?<=[.!?])\s+/);
/** The end of a reply: its last rows, up to this many characters. What it asks sits there; a question further up is told, not asked. */
const TAIL_CHARS = 700;
function tailOf(text) {
  const out = [];
  let n = 0;
  for (const row of rowsOf(text).reverse()) {
    if (out.length && n + row.length > TAIL_CHARS) break;
    n += row.length;
    out.unshift(row);
  }
  return out;
}

const YOU = 'voc[êe]s?|vc';
/** It hands the turn over without a question: your OK, your decision, your part, or "tell me when". */
const YOURS = new RegExp(
  `(?<![\\p{L}])(?:${[
    'a vez [ée] sua',
    '(?:o|um|do|de) seu (?:ok|aval|sim|retorno)',
    '(?:ok|aval) (?:seu|do william)',
    'decis(?:[ãa]o|[õo]es) (?:[ée] |s[ãa]o )?suas?',
    `(?:fica(?:m)?|est[áa]|est[ãa]o|[ée]|s[ãa]o) (?:com (?:${YOU})|na sua m[ãa]o)`,
    `(?:s[óo]|falta|basta|depende de|esperando|espero|aguardando|aguardo) (?:${YOU})`,
    '(?:esperando|espero|aguardando|aguardo) (?:o |a )?(?:seu|sua)',
    `(?:${YOU}) (?:precisa|tem que|ter[áa] que|decide|escolhe)`,
    `(?:para|pra) (?:${YOU}) (?:decidir|aprovar|confirmar|escolher|testar|validar|revisar)`,
    `(?:quando|assim que|depois que) (?:${YOU}) (?:confirmar|aprovar|liberar|responder|decidir|escolher|mandar|autorizar|der|disser|testar|terminar)`,
    '(?<=^|[,;:.)*•–—-] *|(?<![\\p{L}])(?:e|ou|a[íi]|ent[ãa]o|depois|favor|s[óo]|and) )me (?:avis[ae]|diga|diz|fala|fale|mand[ae]|confirm[ae]|pass[ae]|respond[ae])|avise-me',
    'quer que eu|posso seguir|prefere que',
    '(?:waiting (?:for|on)|needs?|pending) your (?:ok|approval|go-ahead|decision|reply|input|confirmation|answer)',
    "(?:let me know|tell me) (?:when|which|if you|how)|once you|you(?:[’']ll)? (?:need|have) to|want me to|should i|i need you",
  ].join('|')})(?![\\p{L}])`,
  'iu',
);
/** A promise to wait later, or a closing courtesy: neither is asked now. */
const COURTESY = /qualquer (?:coisa|d[úu]vida)|anything else|(?:sem|s[óo] (?:fa[çc]o )?com) o seu ok|without your ok/i;

/** Words of someone else: a question in them is not asked of you. */
const QUOTED = /["“][^"”]*["”]|\([^()]*\)|[^"“]*\?["”]/g;
/** Only if something else happens: nothing waits on you now. "If it is ok" is a request for your OK. */
const IN_CASE =
  /^(?:[-*•] *)?(?:se|caso|if)(?![\p{L}])(?! (?:(?:voc[êe]|vc|you) )?(?:(?:estiver|esteja|ficou|tiver) (?:tudo )?(?:ok|certo|bom|de acordo)|aprov|concord|autoriz|agree|approve|(?:it|this|that)(?: is|[’']s| looks) (?:ok|good|fine)))/iu;
/** Right before a hand-over, it says the opposite: "não está com você". */
const DENIED = /(?<![\p{L}])(?:n[ãa]o|nada|ningu[ée]m|nenhuma?|not|nothing)(?: [\p{L}]+)? $/iu;
/** A question the same paragraph goes on to answer. */
const TOLD = /^(?:[-*•] *)?(?:e )?(?:por ?qu[eê]|o que|como|why|how|what)(?![\p{L}])/iu;

/** The sentence of the reply that asks you something (a question or a blocker), or ''. */
function needsYouOf(text) {
  if (!text) return '';
  const own = (x) => x.replace(QUOTED, 'x');
  const asks = (x) => QUESTION.test(own(x));
  const hands = (x) => {
    const said = own(x);
    if (BLOCKED.test(said)) return true;
    const yours = YOURS.exec(said);
    return Boolean(yours) && !DENIED.test(said.slice(0, yours.index)) && !IN_CASE.test(said) && !COURTESY.test(said);
  };
  const told = (x, i, row) => i < row.length - 1 && TOLD.test(x) && asks(x);
  const tail = tailOf(text)
    .flatMap((row) => sentencesOf(row).filter((x, i, all) => !told(x, i, all)))
    .reverse();
  return [lastAsk(text), ...tail].find(asks) || tail.find(hands) || '';
}

const SUMMARY_LEAD = 150;
const SUMMARY_LEFT = 90;
/** A sentence that says what was left open, unchecked or out, in Portuguese or English. */
const LEFT_OPEN =
  /(?<![\p{L}])(?:pend[êe]n\p{L}*|falt(?:a|am|ou|aram|ando)|n[ãa]o (?:conferi|verifiquei|testei|rodei)|ficou (?:de fora|sem)|pending|remaining|unexplained|still (?:needs?|open|missing)|(?:did|have|has|could)n['’]t|not (?:checked|verified|tested|merged|deployed))(?![\p{L}])/iu;

/** The same words saying that nothing is open. */
const NOTHING_OPEN =
  /(?<![\p{L}])(?:sem|nenhum\p{L}*|nada|n[ãa]o|zero|no|nothing|none|without)(?: \p{L}+){0,2} (?:pend[êe]n\p{L}*|falt\p{L}+|pending|remaining|unexplained)(?![\p{L}])/iu;

/** How a session ended, from its last reply: { lead: its opening, left: the first later sentence naming an open end, or '' }. */
function summaryOf(reply) {
  const rows = rowsOf(String(reply || '').replace(/!?\[([^\]]*)\]\([^)\s]*\)/g, '$1')).map((r) => r.replace(ITEM, '').trim());
  const lead = cut(rows.join(' '), SUMMARY_LEAD);
  const shown = lead.replace(/…$/, '');
  const left = rows.flatMap((r) => r.split(/(?<=[.!?])\s+/)).find((x) => LEFT_OPEN.test(x) && !NOTHING_OPEN.test(x) && !shown.includes(oneLine(x)));
  return { lead, left: left ? cut(left, SUMMARY_LEFT) : '' };
}

/** Background agents still running with the session's own turn stopped. */
const agentsOf = (s) => (s && !s.hibernated && !PROMPT.has(s.status) && Number(s.backgroundAgents)) || 0;
/** A Bash tool command still alive (run_in_background). */
const commandsOf = (s) => Boolean(s && !s.hibernated && !PROMPT.has(s.status) && s.backgroundCommands);
const behindOf = (s) => agentsOf(s) > 0 || commandsOf(s);
/** "2 agentes", "shell", "1 agente + shell". */
function behindText(s) {
  const n = agentsOf(s);
  return [n && `${n} ${n === 1 ? 'agente' : 'agentes'}`, commandsOf(s) && 'shell'].filter(Boolean).join(' + ');
}
/** Closing loses no work: hibernated, stopped or ended, and nothing in the background. */
const closable = (s) => Boolean(s) && !s.needsYou && (s.hibernated || RESTING.has(s.status) || s.status === 'ended') && !behindOf(s);

const PULL = /\/pull\/(\d+)/;
const prNumber = (url) => {
  const m = String(url || '').match(PULL);
  return m ? `#${m[1]}` : '';
};

/** [at] (ms) is at or after [start]: a stale branch's old task or PR is not. */
const after = (at, start) => Boolean(start) && Number.isFinite(at) && at >= start;

/** A PR merged before the conversation began and never seen open: a reference, not its work. */
const older = (p, r) => p.state === 'MERGED' && !p.wasOpen && Number.isFinite(p.mergedAt) && !after(p.mergedAt, r.start);

/** The PRs that are the session's own: it created them, a prompt to it cited them, or their head is its branch. */
const ownedPrs = (r, branch = '') => {
  const mine = branch || (r && r.branch) || '';
  return ((r && r.prs) || []).filter((p) => (p.own || (Boolean(p.head) && p.head === mine)) && !older(p, r));
};

/**
 * The PRs that hold a done back: open, or not read yet (one gh cannot read holds nothing). One only cited in a prompt,
 * such as a PR to review, is not its work to merge.
 */
const holding = (r, branch = '') =>
  ownedPrs(r, branch).filter((p) => (!p.cited || p.head === (branch || r.branch)) && (p.state === 'OPEN' || (!p.state && !p.unreadable)));

/**
 * The proof that the session [r] (a store record) is done, or null: its task finished after it began (or it saw the
 * task open first) and no PR of its own is open, or every PR of its own merged after it began (or it saw the PR open
 * first). A proof the session was reopened past is ignored.
 */
function proofOf(r, branch = '') {
  if (holding(r, branch).length) return null;
  const ignored = new Set((r && r.ignore) || []);
  return proofsOf(r, branch).find((p) => !ignored.has(p.key)) || null;
}

/** An open PR of its own takes back even a done already recorded; one not read yet only delays a new one. */
const heldOpen = (r, branch) => holding(r, branch).some((p) => p.state === 'OPEN');

/** Every proof [r] holds now, set aside or not: a reopen sets them all aside. */
function proofsOf(r, branch = '') {
  if (!r) return [];
  const out = [];
  const t = r.task;
  const prs = ownedPrs(r, branch);
  if (t && t.state === 'FINISHED' && (after(t.finishedAt, r.start) || t.wasOpen)) out.push({ key: `task:${t.number}`, text: `${t.number} finalizada` });
  if (prs.length && prs.every((p) => p.state === 'MERGED' && (after(p.mergedAt, r.start) || p.wasOpen)))
    out.push({ key: `pr:${prs.map((p) => p.url).join(' ')}`, text: prs.length === 1 ? `PR ${prNumber(prs[0].url)} mergeado` : `${prs.length} PRs mergeados` });
  return out;
}

/** The hooks still hold the turn open while the tab looks stopped, for as long as that can be true. */
function hooksOpen(s, r, now) {
  if (!r || !r.busy || s.hibernated) return false;
  const quiet = now - (r.turnAt || r.lastEventAt || 0);
  if (s.status === 'idle') return quiet < BUSY_GRACE;
  if (s.status === 'ready') return quiet < STALE_READY;
  return false;
}

const running = (s) => Boolean(s) && !s.hibernated && !STOPPED.has(s.status);
/** The tab hibernated while the hooks still held its turn open: the work was cut off. */
const cutOf = (s, r) => Boolean(s && s.hibernated && r && r.busy);

const WAITS = { waitingAnswer: 'pergunta na aba', waitingPermission: 'permissão na aba' };

const you = (code, line, since) => ({ col: 'you', code, line, since: since || 0, red: true });
/** The turn is over and nothing is asked of William: no proof of done either. */
const over = (code, line, since) => ({ col: 'ended', code, line, since: since || 0, red: false });

const works = (line, r) => ({ col: 'running', code: 'running', line, since: (r && (r.promptAt || r.lastEventAt)) || 0, red: false });

/**
 * Where the open tab [s] (a sessions.list entry, with `interrupted` from lib/revive) of the record [r] goes: col 'you',
 * 'running', 'ended' or 'done', with the one-line state, its code and since when. Code 'proof' is a done the caller records.
 * A turn that ended is over even with background work still counted; a done waits for it (ADR-0016).
 */
function stateOf(s, r, now = Date.now()) {
  const last = (r && r.lastEventAt) || 0;
  const dismissed = s.blocked && r && r.done && r.done.by === 'you';
  if ((s.needsYou && !dismissed) || PROMPT.has(s.status))
    return you(
      'prompt',
      (s.blocked && `rodar mesmo assim? ${s.blocked}`) || WAITS[s.status] || `esperando você na aba${s.statusLabel ? ` (${s.statusLabel})` : ''}`,
      last || now,
    );
  if (running(s) || hooksOpen(s, r, now)) return works((r && r.busy && r.lastTool) || 'pensando', r);
  const rest = restOf(s, r, now);
  if (!behindOf(s) || rest.code === 'continue') return rest;
  const ended = Boolean(r && r.stopAt) && r.stopAt >= (r.promptAt || 0);
  if (ended && rest.red && rest.code !== 'pr') return rest;
  const quiet = r && last ? now - last : 0;
  if (agentsOf(s) && quiet > SILENT_BEHIND) return you('silent', `${behindText(s)} sem sinal há ${Math.floor(quiet / 3600000)} h`, last);
  return (ended && rest.col !== 'done') || quiet > SILENT_BEHIND ? rest : works(`esperando ${behindText(s)}`, r);
}

/** The state of a tab whose turn is over, background work aside. */
function restOf(s, r, now) {
  const last = (r && r.lastEventAt) || 0;
  const since = (r && (r.stopAt || r.replyAt)) || last;
  const later = r && r.done && (r.stopAt || 0) > r.done.at;
  const open = ownedPrs(r, s.branch).filter((p) => p.state === 'OPEN');
  const marked = Boolean(r && r.done && r.done.by === 'you');
  const reopened = (!marked && heldOpen(r, s.branch)) || s.interrupted || cutOf(s, r) || (later && (r.error || needsYouOf(r.reply)));
  if (r && r.done && !reopened) return { col: 'done', code: r.done.by === 'you' ? 'you' : 'fact', line: r.done.text, since: r.done.at, red: false };
  if (s.interrupted) return you('continue', s.interrupted.text, s.interrupted.at);
  if (cutOf(s, r)) return you('continue', 'hibernou no meio do turno — continuar?', last);
  if (r && r.error) return you('error', r.error.text ? `erro: ${r.error.text}` : 'o turno terminou com erro', r.error.at || since);
  const ask = needsYouOf(r && r.reply);
  if (ask) return you('question', ask, since);
  const proof = proofOf(r, s.branch);
  if (proof) return { col: 'done', code: 'proof', line: proof.text, since: now, red: false, proof };
  if (open.length) return you('pr', `PR ${prNumber(open[open.length - 1].url)} aberto: revisar e mergear`, since);
  if (r && r.reply) return over('turn', `terminou: ${cut(r.reply, 160)}`, since);
  return over('idle', r && (r.asked || r.brief) ? 'terminou o turno' : 'esperando o primeiro pedido', since);
}

module.exports = {
  RESTING,
  STOPPED,
  PROMPT,
  BUSY_GRACE,
  STALE_READY,
  SILENT_BEHIND,
  plain,
  unwrap,
  oneLine,
  cut,
  lastAsk,
  needsYouOf,
  summaryOf,
  agentsOf,
  commandsOf,
  behindOf,
  behindText,
  closable,
  heldOpen,
  running,
  prNumber,
  ownedPrs,
  proofOf,
  proofsOf,
  stateOf,
};
