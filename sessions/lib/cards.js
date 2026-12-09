'use strict';
// The board's data (waiting on you, running now; what ended is in lib/report-view.js); the drawing is ui/panel.rfwtxt.

const { colorOf, bare, isOpen } = require('./links');
const { compact } = require('./usage');
const { continueOf } = require('./revive');

const STATES = ['working', 'needs_you', 'done'];
const MAX_BULLETS = 3;
const PROMPT = new Set(['waitingPermission', 'waitingAnswer']);
const COLUMNS = [
  { state: 'needs_you', title: 'Esperam você', tone: 'red', empty: 'Ninguém esperando você.' },
  { state: 'working', title: 'Rodando agora', tone: 'accent', empty: 'Nenhuma sessão rodando.' },
];

const taskOf = (s) => {
  const m = `${s.title || ''} ${s.branch || ''}`.match(/\b(TASK|BUG)#\d+/i);
  return m ? m[0].toUpperCase() : null;
};

/** O estado que vale: a sessão esperando você ganha do que o gerente escreveu. */
const RESTING = new Set(['ready', 'idle']);
const STOPPED = new Set([...RESTING, 'ended', 'unknown']);

const REPLY_LINES = 8;
const LINE_CHARS = 40;
const shownLines = (text) => text.split('\n').reduce((n, l) => n + Math.max(1, Math.ceil(l.length / LINE_CHARS)), 0);

const plain = (text) => String(text || '').replace(/^#{1,6} +/gm, '').replace(/\*\*|__|`/g, '');

/** A sessão fechou o turno depois do último cartão (ou da sua resposta) e ficou parada: está esperando você. */
function repliedOf(card, session) {
  if (!card || !session || session.needsYou || !RESTING.has(session.status)) return null;
  if (card.state !== 'working' && !card.answered) return null;
  const after = Math.max(card.at || 0, (card.answered && card.answered.at) || 0);
  const r = session.reply;
  return r && r.text && r.at > after ? r : null;
}

/** Dá pra fechar sem perder trabalho: hibernada, parada ou encerrada, e sem nada em segundo plano. */
const closable = (s) => Boolean(s) && (s.hibernated || RESTING.has(s.status) || s.status === 'ended') && !behindOf(s);
/** Quantos agentes a sessão ainda tem rodando em segundo plano, com o turno dela já parado. */
const agentsOf = (s) => (s && !s.hibernated && !PROMPT.has(s.status) && Number(s.backgroundAgents)) || 0;
/** Um comando do Bash tool ainda vivo (run_in_background), cujo aviso de fim acorda a sessão de novo. */
const commandsOf = (s) => Boolean(s && !s.hibernated && !PROMPT.has(s.status) && s.backgroundCommands);
const behindOf = (s) => agentsOf(s) > 0 || commandsOf(s);
const behindParts = (s) => {
  const n = agentsOf(s);
  return [n && `${n} ${n === 1 ? 'agente' : 'agentes'}`, commandsOf(s) && 'comando'].filter(Boolean).join(' e ');
};
const behind = (s) => `rodando em segundo plano (${behindParts(s)})`;

/** Quanto tempo a sessão fica parada com o cartão dizendo "working" até virar "parou?". */
const STALL_MS = 3 * 60 * 1000;
const running = (s) => Boolean(s) && !s.hibernated && !STOPPED.has(s.status);
const gone = (s) => !s || s.hibernated || s.status === 'ended';
const idleSince = (card, s) => Math.max(card.at || 0, (card.answered && card.answered.at) || 0, (s && s.reply && s.reply.at) || 0);

/** O que o cartão "working" esconde: a aba fechou ou hibernou no meio de um turno ('interrupted', [card.busy] vem dos hooks), ou está parada há mais de STALL_MS ('stalled'). */
function flagOf(card, session, now = Date.now()) {
  if (!card || card.state !== 'working' || card.dismissed || behindOf(session)) return null;
  if (session && (session.needsYou || PROMPT.has(session.status))) return null;
  if (gone(session)) return card.busy ? 'interrupted' : null;
  if (running(session)) return null;
  return now - idleSince(card, session) > STALL_MS ? 'stalled' : null;
}

/** O estado que vale: o que a aba diz agora ganha do que o gerente escreveu por último. */
function stateOf(card, session, now = Date.now()) {
  if (behindOf(session) && !(card && card.state === 'needs_you' && card.action)) return card && card.dismissed ? 'done' : 'working';
  if (session && session.needsYou) return 'needs_you';
  if (continueOf(session) && !(card && card.dismissed)) return 'needs_you';
  if (repliedOf(card, session)) return 'needs_you';
  if (flagOf(card, session, now)) return 'needs_you';
  if (card && card.state === 'done') return running(session) && !card.dismissed ? 'working' : 'done';
  if (card && card.state === 'working' && gone(session)) return 'done';
  if (card && card.state === 'needs_you' && !card.action && running(session) && !PROMPT.has(session.status)) return 'working';
  if (card && card.state) return card.state;
  return running(session) ? 'working' : 'done';
}

/** Since when the session waits on you: its last reply after the card, or the card's own clock. */
function waitSince(card, session) {
  const replied = repliedOf(card, session);
  return (replied && replied.at) || (card && (card.since || card.at)) || (session && session.reply && session.reply.at) || 0;
}

/** Waiting on you for longer than [ms] (0 = never), from the last needs_you card or the reply after it; a live prompt or a stall never is. */
function staleOf(card, session, ms, now = Date.now()) {
  if (!ms || !card || (session && (session.needsYou || PROMPT.has(session.status))) || stateOf(card, session, now) !== 'needs_you') return false;
  const replied = repliedOf(card, session);
  const since = replied ? replied.at : card.state === 'needs_you' ? card.at || card.since : 0;
  return Boolean(since) && now - since > ms;
}

const loose = (t) => String(t || '').toLowerCase().replace(/[\s.?!:;,…]+/g, ' ').trim();
const sameText = (a, b) => loose(a) === loose(b);

const hex = (h) => 0xff000000 + parseInt(String(h).replace('#', ''), 16);
const pad = (n) => String(n).padStart(2, '0');
const clock = (ms) => {
  const d = new Date(ms);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
function ago(ms, now) {
  const min = Math.max(0, Math.round((now - ms) / 60000));
  if (min < 1) return 'agora';
  if (min < 60) return `há ${min} min`;
  if (min < 48 * 60) return `há ${Math.floor(min / 60)} h`;
  return `há ${Math.floor(min / 1440)} d`;
}
const liveOf = (sessions) => new Map(sessions.filter(isOpen).map((s) => [s.id, s]));
const ALL = '*';
const FREE = 0xff8b8b8b;
const firstLine = (text) => plain(text).split('\n').map((l) => l.trim()).find(Boolean) || '';

/** The hint of the Answer box each card kind shows (ui/panel.rfwtxt); a kind without one has no Answer box. */
const ANSWER_HINTS = { wait: 'responda aqui: vai para a aba quando ela sair da pergunta', question: 'ou responda com suas palavras…', reply: 'sua resposta' };

/** "1.2M tokens/h · contexto 80k"; an idle tab shows only its context. */
const tokensOf = (u) => (!u ? '' : [u.perHour ? `${compact(u.perHour)} tokens/h` : '', u.context ? `contexto ${compact(u.context)}` : ''].filter(Boolean).join(' · '));

const UI = () => ({ picked: {}, rejecting: {}, clears: {}, open: {}, writing: {}, playing: null, expanded: null, staleMs: 0, showStale: false, showRested: false });

/** Tira o "TASK#123" do começo do título: ele já vai na coluna do número. */
function split(title, task) {
  const t = bare(title);
  if (!task) return t;
  const rest = t.replace(new RegExp(`^\\s*${task.replace('#', '#?')}\\s*[-:·]?\\s*`, 'i'), '').trim();
  return rest || t;
}

const short = (task) => (task ? `#${task.split('#')[1]}` : '');

const TRUNK = new Set(['main', 'master', 'develop', 'dev', 'HEAD']);

function proofData(proof, key, limit, session = null) {
  const p = proof || { images: [], prs: [], audio: [], log: '' };
  const posted = new Set(p.prs.map((pr) => pr.url));
  const found = ((session && session.reply && session.reply.links) || []).map((l, i) => ({ ...l, i })).filter((l) => !posted.has(l.url));
  const prs = [
    ...p.prs.map((pr, i) => ({ label: pr.label || pr.url, ci: pr.ci, act: `pr:${key}:${i}` })),
    ...found.map((l) => ({ label: l.label, ci: 'none', act: `url:${session.id}:${l.i}` })),
  ];
  const branch = session && session.branch && !TRUNK.has(session.branch) ? session.branch : '';
  const images = p.images.slice(0, limit).map((im, i) => ({ path: im.rel, act: `image:${key}:${i}` }));
  return {
    images,
    hasImages: images.length > 0,
    more: p.images.length > limit ? `+${p.images.length - limit}` : '',
    prs,
    branch,
    hasPrs: prs.length > 0 || Boolean(branch),
    sounds: p.audio.map((a, i) => ({ label: a.label, act: `play:${key}:proof:${i}` })),
    hasSounds: p.audio.length > 0,
    hasLog: Boolean(p.log),
  };
}

/** Os dados de um cartão; [ui] é o estado da janela (tocando, escolhido, rejeitando, notas abertas). */
const claudeCommand = (text) => /^\s*!/.test(text);

/** Junta "/" e "-" ao que vem em volta, pra quebra de linha cair nos espaços e não no meio de um caminho. */
const shown = (text) => String(text).replace(/[/-]/g, (m) => `\u2060${m}\u2060`);

const isLink = (text) => /^https?:\/\/\S+$/.test(String(text || '').trim());

function howTo(text, canSend) {
  if (isLink(text)) return 'Clique para abrir no navegador';
  if (canSend) return 'Clique em Enviar → na aba, aperte Enter';
  return claudeCommand(text) ? 'Copie e cole no prompt do Claude, depois Enter' : 'Copie e cole no terminal';
}

const WAITS = { waitingAnswer: 'Pergunta na aba.', waitingPermission: 'Permissão na aba.' };
const waitOf = (session) => WAITS[session && session.status] || `Esperando você na aba (${(session && session.statusLabel) || 'pergunta'}).`;

const BADGES = {
  stalled: ['parou?', 'yellow'],
  interrupted: ['interrompida', 'red'],
  continue: ['interrompida', 'red'],
  wait: ['na aba', 'red'],
  question: ['decisão', 'red'],
  approve: ['decisão', 'red'],
  command: ['comando', 'red'],
  reply: ['respondeu', 'red'],
};

/** O selo do cartão: o porquê de ele estar na coluna, quando a coluna sozinha não diz. */
function badgeOf(state, kind, flag, session) {
  let b = null;
  if (state === 'needs_you') b = BADGES[flag] || BADGES[kind] || null;
  else if (state === 'working' && running(session)) b = ['rodando', 'accent'];
  else if (state === 'working' && behindOf(session)) b = [agentsOf(session) ? 'agentes' : 'comando', 'accent'];
  return { badge: b ? b[0] : '', badgeTone: b ? b[1] : '' };
}

function cardData({ key, node, session, card }, live, ui, now, thumbs = null) {
  const state = stateOf(card, session, now);
  const task = session ? taskOf(session) : null;
  const title = split(session ? session.title : node.name, task) || node.name;
  const c = card || {};
  const action = c.action || null;
  const bullets = c.bullets || [];
  const target = action && action.tabId ? live.get(action.tabId) : null;
  const prompt = Boolean(session && PROMPT.has(session.status));
  const tabAsks = Boolean(session && session.needsYou) && c.state !== 'needs_you';
  const replied = repliedOf(c, session);
  const flag = replied ? null : flagOf(card, session, now);
  let kind = action && !tabAsks ? action.kind : 'none';
  if (tabAsks || (state === 'needs_you' && !action)) kind = 'wait';
  const autoReply = c.auto && state === 'needs_you' && !action && Boolean(session && session.reply && session.reply.text);
  if (replied || autoReply || (flag === 'stalled' && session.reply && session.reply.text)) kind = 'reply';
  if (flag === 'interrupted') kind = 'resume';
  if (continueOf(session) && state === 'needs_you') kind = 'continue';
  const shownReply = replied || (kind === 'reply' ? session.reply : null);
  const options = action && action.options && !tabAsks ? action.options : [];
  const audible = options.some((o) => o.audio);
  const picked = ui.picked[key];
  const asks = kind === 'wait' && (tabAsks || prompt);
  const canMessage = Boolean(session) && !asks && !['question', 'approve', 'reply'].includes(kind);
  const playing = ui.playing && ui.playing.key === key ? ui.playing.id : null;
  const headline =
    (kind === 'continue' && session.interrupted.text) ||
    (flag === 'stalled' && `Parada há ${Math.max(3, Math.round((now - idleSince(c, session)) / 60000))} min, mas o cartão dizia que estava trabalhando.`) ||
    (flag === 'interrupted' && (!session ? 'A aba fechou no meio do trabalho.' : session.hibernated ? 'A aba hibernou no meio do trabalho.' : 'A sessão encerrou no meio do trabalho.')) ||
    (tabAsks && waitOf(session)) ||
    (replied && (c.answered ? 'Respondeu, esperando você.' : 'Parou, esperando você.')) ||
    (autoReply && 'Respondeu, esperando você.') ||
    c.headline ||
    (kind === 'question' || kind === 'approve' ? action.text : '') ||
    (kind === 'command' ? (target ? `Rode na aba ${bare(target.title)}.` : 'Rode este comando.') : '') ||
    (kind === 'wait' ? waitOf(session) : '') ||
    (!card && session ? firstLine((session.reply && session.reply.text) || (session.activity && session.activity.lastMessage)) : '');
  const menu = [
    Boolean(card) && state !== 'done' && !String(key).startsWith('@') && { action: `dismiss:${key}`, label: 'dispensar: sai das colunas', icon: 'check' },
    Boolean(session && session.hibernated) && { action: `wake:${key}`, label: 'acordar a aba', icon: 'play' },
    kind === 'continue' && { action: `nocontinue:${key}`, label: 'não continuar: sai de esperam você', icon: 'check' },
    !session && !node.free && !String(key).startsWith('@') && { action: `resume:${key}`, label: 'retomar a conversa', icon: 'play' },
  ].filter(Boolean);
  const lastTurn = session && session.reply ? session.reply.at : null;
  const since = waitSince(card, session) || now;
  const activity = (session && session.activity) || {};
  return {
    state,
    key,
    task: short(task),
    title,
    color: node.free ? FREE : hex(colorOf(node.color).hex),
    waiting: state === 'needs_you' ? ago(since, now) : '',
    waitingSince: since,
    stale: staleOf(card, session, ui.staleMs, now),
    tokens: tokensOf(session && session.usage),
    hasTokens: Boolean(tokensOf(session && session.usage)),
    age: !card && !lastTurn ? '' : state === 'needs_you' ? ago(since, now) : state === 'working' ? `desde ${clock(since)}` : clock(c.doneAt || c.at || lastTurn || now),
    headline,
    context: node.pending && node.pending.length
      ? `Resposta guardada${node.pending.length > 1 ? ` (${node.pending.length})` : ''} às ${clock(node.pending[0].at)}: “${node.pending[node.pending.length - 1].text}”. Vai para a aba quando ela sair do prompt.`
      : flag
      ? c.headline ? `No cartão: ${c.headline}` : ''
      : replied
      ? c.answered ? `${c.answered.message ? 'Você escreveu' : 'Você respondeu'}: ${c.answered.text}` : c.headline || ''
      : state === 'working' && c.answered ? `Enviada às ${clock(c.answered.at)}${c.answered.via === 'manager' ? ' para o gerente: a aba estava num prompt.' : ': a vez é da sessão.'}`
      : c.headline && (kind === 'question' || kind === 'approve') && !sameText(c.headline, action.text) ? action.text : '',
    reply: shownReply ? plain(shownReply.text) : '',
    replyLong: Boolean(shownReply) && shownLines(plain(shownReply.text)) > REPLY_LINES,
    ...badgeOf(state, kind, flag, session),
    hasHeadline: Boolean(headline),
    because: state === 'done' && c.doneBecause ? `feito porque: ${c.doneBecause}` : '',
    kind,
    command: kind === 'command' ? shown(action.text) : '',
    shell: kind === 'command' && !claudeCommand(action.text) && !isLink(action.text),
    link: kind === 'command' && isLink(action.text),
    canSend: kind === 'command' && Boolean(target) && !isLink(action.text),
    sendLabel: 'Enviar para a aba',
    howTo: kind === 'command' ? howTo(action.text, Boolean(target)) : '',
    hasTarget: Boolean(target || (session && kind !== 'command')),
    where: kind === 'command' && action.tabId && !target ? 'aba fechada' : (action && action.where) || '',
    prompt,
    options: audible
      ? []
      : options.map((o, i) => ({ k: o.key, label: o.label, rec: Boolean(o.recommended), act: `option:${key}:${i}` })),
    hasOptions: options.length > 0 && !audible,
    clips: audible
      ? options.map((o, i) => ({
          k: o.key,
          label: o.label,
          rec: Boolean(o.recommended),
          playing: playing === `opt:${i}`,
          picked: picked === i,
          play: `play:${key}:opt:${i}`,
          pick: `pick:${key}:${i}`,
        }))
      : [],
    hasClips: audible,
    useLabel: audible && picked != null && options[picked] ? `Usar ${options[picked].label}` : '',
    canUse: audible && picked != null && Boolean(options[picked]),
    rejecting: Boolean(ui.rejecting[key]),
    input: `answer-${key}`,
    canExpand: true,
    asks,
    answerHint: state === 'done' ? '' : kind === 'approve' && ui.rejecting[key] ? 'por que rejeitar? (enter manda)' : ANSWER_HINTS[kind] || '',
    canDismiss: Boolean(card) && state !== 'done' && !String(key).startsWith('@'),
    goTip: session ? 'ir para a aba' : 'retomar a conversa',
    menu,
    hasMenu: menu.length > 0,
    canMessage,
    canClose: state === 'done' && closable(session),
    writing: Boolean(ui.writing && ui.writing[key]),
    hasMessageBox: state === 'done' ? Boolean(ui.writing && ui.writing[key]) : canMessage,
    clear: ui.clears[key] || 0,
    live: state !== 'working' ? '' : behindOf(session) ? behind(session) : plain(activity.lastTool || activity.lastMessage).slice(0, 140),
    hasLive: state === 'working' && Boolean(behindOf(session) || activity.lastTool || activity.lastMessage),
    suggestion: (session && session.promptSuggestion) || '',
    hasSuggestion: Boolean(session && session.promptSuggestion),
    images: ui.images && ui.images[key] ? `${ui.images[key]} ${ui.images[key] === 1 ? 'imagem' : 'imagens'} no prompt da aba` : '',
    hasImages: Boolean(ui.images && ui.images[key]),
    notes: bullets.length ? `${bullets.length} ${bullets.length === 1 ? 'nota' : 'notas'} da sessão` : '',
    hasNotes: bullets.length > 0,
    open: Boolean(ui.open[key]),
    bullets,
    closed: !session,
    acts: {
      detail: node.free || String(key).startsWith('@') ? (session ? `focus:${session.id}` : '') : `detail:${key}`,
      notes: `notes:${key}`,
      focus: session ? `focus:${session.id}` : '',
      target: target ? `focus:${target.id}` : '',
      send: `send:${key}`,
      copy: `copy:${key}`,
      link: `browse:${key}`,
      dismiss: `dismiss:${key}`,
      answer: `answer:${key}`,
      write: `write:${key}`,
      message: `message:${key}`,
      approve: `approve:${key}`,
      reject: `reject:${key}`,
      use: `use:${key}`,
      suggest: `suggest:${key}`,
      paste: `paste:${key}`,
      expandAnswer: `expand:answer:${key}`,
      expandMessage: `expand:message:${key}`,
      resume: session ? `focus:${session.id}` : `resume:${key}`,
      continue: `continue:${key}`,
      go: session ? `focus:${session.id}` : node.free || String(key).startsWith('@') ? '' : `resume:${key}`,
      close: `close:${key}`,
    },
    ...proofData(c.proof, key, thumbs || (state === 'done' ? 1 : 2), session),
  };
}

const seqOf = (key) => Number(String(key).slice(1)) || 0;

/** Ordem fixa dentro da coluna (a de entrada na árvore), pra um cartão não pular quando você mexe nele. */
function order(a, b) {
  if (a.state !== b.state) return 0;
  if (a.state === 'needs_you' && a.waitingSince !== b.waitingSince) return a.waitingSince - b.waitingSince;
  if (a.rank != null && b.rank != null) return a.rank - b.rank;
  return a.state === 'needs_you' ? seqOf(a.key) - seqOf(b.key) : seqOf(b.key) - seqOf(a.key);
}

/** Todas as conversas do Claude abertas, ligadas a um gerente ou não, na ordem das abas. */
function everyone(links, sessions, live, u, now) {
  const open = sessions
    .filter((s) => s.kind === 'claude' && isOpen(s))
    .map((s, rank) => {
      const k = links.byTab(s.id);
      const managed = k && links.nodes[k].parent;
      const node = k ? links.nodes[k] : { name: s.title, tabId: s.id, free: true };
      const card = (managed && node.card) || null;
      const data = cardData({ key: managed ? k : `@${s.id}`, node: managed ? node : { ...node, free: !k, name: node.name || s.title }, session: s, card }, live, u, now);
      data.rank = rank;
      const used = Boolean(s.reply || (s.activity && s.activity.lastPrompt) || !RESTING.has(s.status));
      data.sinceMs = card ? (card.state === 'done' ? card.doneAt : card.since) || card.at || 0 : (s.reply && s.reply.at) || (used ? now : 1);
      return data;
    });
  const closed = Object.keys(links.nodes)
    .filter((k) => links.nodes[k].parent && links.nodes[k].card && !live.has(links.nodes[k].tabId))
    .map((k) => {
      const card = links.nodes[k].card;
      const data = cardData({ key: k, node: links.nodes[k], session: null, card }, live, u, now);
      data.rank = open.length + seqOf(k);
      data.sinceMs = (card.state === 'done' ? card.doneAt : card.since) || card.at || 0;
      return data;
    });
  return [...open, ...closed];
}

/** Os dados do quadro do gerente [key], ou de todas as conversas com [ALL]. */
function board(links, key, sessions, ui = {}, now = Date.now()) {
  const u = { ...UI(), ...ui };
  const live = liveOf(sessions);
  const whole = key === ALL;
  const manager = whole ? { name: 'todas as sessões', color: null, tabId: null } : links.nodes[key];
  const all = whole
    ? everyone(links, sessions, live, u, now)
    : links.subtree(key).slice(1).map((k) => {
        const node = links.nodes[k];
        const card = node.card || null;
        const data = cardData({ key: k, node, session: live.get(node.tabId) || null, card }, live, u, now);
        data.sinceMs = (card && (card.state === 'done' ? card.doneAt : card.since)) || (card && card.at) || 0;
        return data;
      });
  const cards = all.filter((c) => c.state !== 'done').sort(order);
  const rested = all.filter((c) => c.state === 'done' && !c.closed).sort(order);
  const me = live.get(manager.tabId);
  const name = bare(manager.name);
  const editor = editorOf(u.expanded, key, all, Boolean(me), name, u);
  const folder = me && me.cwd ? me.cwd.replace(/^\/home\/[^/]+/, '~') : '';
  const tree = whole ? 0 : links.subtree(key).slice(1).reduce((n, k) => n + ((live.get(links.nodes[k].tabId) || {}).usage || { perHour: 0 }).perHour, 0);
  const burn = [me && me.usage ? `gerente ${compact(me.usage.perHour)} tokens/h, contexto ${compact(me.usage.context)}` : '', tree ? `sessões ${compact(tree)} tokens/h` : ''].filter(Boolean).join(' · ');
  return {
    name,
    usage: burn,
    hasUsage: Boolean(burn),
    meta: Boolean(burn) || Boolean(u.archivable),
    archive: u.archivable ? `arquivar ${u.archivable} ${u.archivable === 1 ? 'parada' : 'paradas'} há mais de 3 dias` : '',
    archiveAct: 'archive',
    folder: folder === name ? '' : folder,
    total: `${all.length} ${all.length === 1 ? 'sessão' : 'sessões'}`,
    color: whole ? FREE : hex(colorOf(manager.color).hex),
    managerTab: me ? `focus:${me.id}` : '',
    tell: { input: `tell-${key}`, act: `tell:${key}`, clear: u.clears[`tell-${key}`] || 0, focus: u.focus === key, expand: `expand:tell:${key}` },
    canTell: Boolean(me) && !editor.show,
    editor,
    cols: COLUMNS.map((col) => {
      const list = cards.filter((c) => c.state === col.state && !c.stale);
      const stale = cards.filter((c) => c.state === col.state && c.stale);
      const rests = col.state === 'needs_you' ? rested : [];
      return {
        ...col,
        count: String(list.length),
        cards: list,
        isEmpty: list.length === 0 && stale.length === 0 && rests.length === 0,
        stale: !stale.length ? '' : u.showStale ? 'esconder as paradas' : `${stale.length} ${stale.length === 1 ? 'parada' : 'paradas'} há mais de ${hours(u.staleMs)}`,
        staleAct: 'stale',
        staleCards: u.showStale ? stale : [],
        rested: !rests.length ? '' : u.showRested ? 'esconder as sem pendência' : `${rests.length} ${rests.length === 1 ? 'aberta' : 'abertas'} sem pendência`,
        restedAct: 'rested',
        restedCards: u.showRested ? rests : [],
      };
    }),
    rested,
  };
}

const hours = (ms) => (ms % (24 * 3600 * 1000) === 0 ? `${ms / (24 * 3600 * 1000)} ${ms === 24 * 3600 * 1000 ? 'dia' : 'dias'}` : `${Math.round(ms / 3600000)} h`);

const NO_EDITOR = { show: false, title: '', input: '', hint: '', clear: 0, submit: '', paste: '', canPaste: false, images: '', hasImages: false, close: 'collapse' };

/** The big editor for [expanded] ("answer:<key>", "message:<key>" or "tell:<board key>"): the same field id, so the typed text stays. */
function editorOf(expanded, key, cards, managerLive, managerName, u) {
  if (!expanded) return NO_EDITOR;
  const at = expanded.indexOf(':');
  const mode = expanded.slice(0, at);
  const target = expanded.slice(at + 1);
  if (mode === 'tell') {
    if (target !== key || !managerLive) return NO_EDITOR;
    const input = `tell-${key}`;
    return { ...NO_EDITOR, show: true, title: `mensagem para o gerente ${managerName}`.trim(), input, hint: 'mensagem para o gerente', clear: u.clears[input] || 0, submit: `tell:${key}` };
  }
  const c = cards.find((x) => x.key === target);
  if (!c) return NO_EDITOR;
  const base = { ...NO_EDITOR, show: true, input: c.input, clear: c.clear };
  if (mode === 'answer' && c.answerHint) return { ...base, title: `resposta para ${c.title}`, hint: c.answerHint, submit: c.acts.answer };
  if (mode === 'message' && c.hasMessageBox) return { ...base, title: `mensagem para ${c.title}`, hint: 'mensagem para a sessão', submit: c.acts.message, paste: c.acts.paste, canPaste: true, images: c.images, hasImages: c.hasImages };
  return NO_EDITOR;
}

/** O cartão aberto (modal): tudo do cartão, o log inteiro e de onde a sessão é. */
function detail(links, key, sessions, ui = {}, now = Date.now()) {
  const u = { ...UI(), ...ui };
  const node = links.nodes[key];
  if (!node) return null;
  const live = liveOf(sessions);
  const session = live.get(node.tabId) || null;
  const card = node.card || null;
  const c = cardData({ key, node, session, card }, live, u, now, 12);
  const act = (session && session.activity) || {};
  const info = [
    ['Aba', session ? bare(session.title) : 'fechada'],
    ['Branch', (session && session.branch) || ''],
    ['Pasta', (session && session.cwd) || ''],
    ['Atividade', act.prompts ? `${act.prompts} pedidos · ${act.tools || 0} ferramentas` : ''],
  ].filter(([, v]) => v).map(([k, v]) => ({ k, v }));
  const touched = (act.touched || []).slice(-8).map((f) => f.split('/').slice(-2).join('/'));
  return {
    card: { ...c, open: true, canExpand: false },
    info,
    touched,
    hasTouched: touched.length > 0,
    log: card && card.proof && card.proof.log ? card.proof.log.split('\n').slice(-40) : [],
    hasLog: Boolean(card && card.proof && card.proof.log),
    title: `${c.task ? `${c.task} ` : ''}${c.title}`,
  };
}

/** A janela do gerente [key]: título, a biblioteca rfw e os dados. */
/** Os gerentes que o painel alterna, com quantas sessões de cada um esperam você. */
const managerKeys = (links) => links.roots().filter((k) => links.nodes[k].manager || links.children(k).length);

function managers(links, sessions, current, staleMs = 0, now = Date.now()) {
  const live = liveOf(sessions);
  const waitingAll = everyone(links, sessions, live, { ...UI(), staleMs }, now).filter((c) => c.state === 'needs_you' && !c.stale).length;
  const all = { name: 'todas', color: FREE, act: `switch:${ALL}`, active: current === ALL, waiting: waitingAll ? String(waitingAll) : '' };
  return [all, ...managerKeys(links)
    .map((k) => {
      const waiting = links
        .subtree(k)
        .slice(1)
        .filter((c) => {
          const card = links.nodes[c].card || null;
          const s = live.get(links.nodes[c].tabId) || null;
          return stateOf(card, s, now) === 'needs_you' && !staleOf(card, s, staleMs, now);
        }).length;
      return { name: bare(links.nodes[k].name), color: hex(colorOf(links.nodes[k].color).hex), act: `switch:${k}`, active: k === current, waiting: waiting ? String(waiting) : '' };
    })];
}

function panel(links, key, sessions, library, ui, now) {
  const data = board(links, key, sessions, ui, now);
  data.managers = managers(links, sessions, key, (ui && ui.staleMs) || 0, now);
  data.hasSwitch = data.managers.length > 1;
  return { title: `painel · ${data.name}`, rfw: { library, root: 'root' }, data };
}

module.exports = { sameText, hours, staleOf, waitSince, running, closable, split, flagOf, STALL_MS, agentsOf, commandsOf, behindOf, behind, ALL, panel, managers, managerKeys, board, detail, cardData, liveOf, stateOf, taskOf, STATES, MAX_BULLETS, PROMPT, RESTING, waitOf, repliedOf, plain };
