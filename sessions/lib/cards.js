'use strict';
// The board's data: Sua vez (with the reason) and Rodando, both derived from facts by lib/state.js; what ended is in
// lib/report-view.js. The drawing is ui/panel.rfwtxt.

const { colorOf, bare, isOpen } = require('./links');
const { compact } = require('./usage');
const { RESTING, PROMPT, plain, unwrap, running, closable, agentsOf, commandsOf, behindOf, behind, stateOf, staleOf, redOf, prNumber } = require('./state');

const COLUMNS = [
  { state: 'yours', title: 'Sua vez', tone: 'red', empty: 'Ninguém esperando você.' },
  { state: 'running', title: 'Rodando', tone: 'accent', empty: 'Nenhuma sessão rodando.' },
];
const BADGES = { yours: 'Sua vez', running: 'Rodando' };

const taskOf = (s) => {
  const m = `${s.title || ''} ${s.branch || ''}`.match(/\b(TASK|BUG)#\d+/i);
  return m ? m[0].toUpperCase() : null;
};

const hex = (h) => 0xff000000 + parseInt(String(h).replace('#', ''), 16);
const pad = (n) => String(n).padStart(2, '0');
const clock = (ms) => {
  const d = new Date(ms);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
function ago(ms, now) {
  if (!ms) return '';
  const min = Math.max(0, Math.round((now - ms) / 60000));
  if (min < 1) return 'agora';
  if (min < 60) return `há ${min} min`;
  if (min < 48 * 60) return `há ${Math.floor(min / 60)} h`;
  return `há ${Math.floor(min / 1440)} d`;
}
const liveOf = (sessions) => new Map(sessions.filter(isOpen).map((s) => [s.id, s]));
const ALL = '*';
const FREE = 0xff8b8b8b;
const oneLine = (text) => plain(text).replace(/\s+/g, ' ').trim();
const SAID_CHARS = 160;
const REASON_CHARS = 120;
const CONTEXT_CHARS = 200;
/** [text] cut to [n] characters with an ellipsis: the panel does not clamp texts of more than one line. */
const clip = (text, n) => (text.length > n ? `${text.slice(0, n - 1).trimEnd()}…` : text);

/** "1.2M tokens/h · contexto 80k"; an idle tab shows only its context. */
const tokensOf = (u) =>
  !u ? '' : [u.perHour ? `${compact(u.perHour)} tokens/h` : '', u.context ? `contexto ${compact(u.context)}` : ''].filter(Boolean).join(' · ');

const UI = () => ({ clears: {}, writing: {}, expanded: null, staleMs: 0, showStale: false });

/** The title without the "TASK#123" at its start: the number goes in its own slot. */
function split(title, task) {
  const t = bare(title);
  if (!task) return t;
  const rest = t.replace(new RegExp(`^\\s*${task.replace('#', '#?')}\\s*[-:·]?\\s*`, 'i'), '').trim();
  return rest || t;
}

const short = (task) => (task ? `#${task.split('#')[1]}` : '');

const TRUNK = new Set(['main', 'master', 'develop', 'dev', 'HEAD']);
const PR_WORDS = { MERGED: 'mergeado', CLOSED: 'fechado' };

/** The last reply: the transcript's when the tab rests, else the one the hooks kept in the draft. */
const replyOf = (s) => (s.reply && s.reply.text ? s.reply.text : (s.facts && s.facts.lastReply) || '');

/** The PRs the conversation cited, with the state and CI gh gave; without facts, the PR links of the last reply. */
function prsOf(s) {
  const f = s.facts;
  const list = f && f.prs && f.prs.length ? f.prs : ((s.reply && s.reply.links) || []).filter((l) => /\/pull\/\d+/.test(l.url || ''));
  return list.map((p, i) => ({
    label: [prNumber(p.url) || p.label || p.url, PR_WORDS[p.state] || ''].filter(Boolean).join(' '),
    ci: p.ci || 'none',
    act: `fpr:${s.id}:${i}`,
  }));
}

function commitsOf(f) {
  const c = f && f.commits;
  const n = c && c.hashes ? c.hashes.length : 0;
  if (!n) return '';
  const u = (c.unpushed || []).length;
  return `${n} ${n === 1 ? 'commit' : 'commits'}${u ? `, ${u} sem push` : ''}`;
}

/** What the session said (Sua vez) or is doing (Rodando). */
function saidOf(st, s) {
  if (st.state === 'running') {
    if (behindOf(s)) return { label: 'agora', text: behind(s) };
    const tool = (s.activity && s.activity.lastTool) || (s.facts && s.facts.lastTool && s.facts.lastTool.line) || '';
    return tool ? { label: 'agora', text: clip(oneLine(tool), SAID_CHARS) } : { label: '', text: '' };
  }
  const reply = oneLine(replyOf(s));
  return reply ? { label: 'respondeu', text: clip(reply, SAID_CHARS) } : { label: '', text: '' };
}

/** The data of the card [key] of the open tab [session]; [node] is its tree node, or a stand-in for a loose tab. */
function cardData({ key, node, session: s }, ui, now) {
  const st = stateOf(s, now);
  const f = s.facts || {};
  const task = taskOf(s);
  const free = String(key).startsWith('@');
  const reason = st.reason;
  const asks = Boolean(reason && reason.code === 'prompt');
  const canWrite = !(asks && free);
  const said = saidOf(st, s);
  const prs = prsOf(s);
  const branch = s.branch && !TRUNK.has(s.branch) ? s.branch : '';
  const commits = commitsOf(f);
  const pending = node.pending && node.pending.length ? node.pending : null;
  const stale = staleOf(st, ui.staleMs, now);
  const menu = [
    !free && { action: `detail:${key}`, label: 'abrir o cartão', icon: 'open' },
    Boolean(s.hibernated) && { action: `wake:${key}`, label: 'acordar a aba', icon: 'play' },
    reason && reason.code === 'continue' && !reason.hibernated && { action: `nocontinue:${key}`, label: 'não continuar', icon: 'check' },
    st.state === 'yours' && closable(s) && { action: `close:${key}`, label: 'fechar a aba (vai para os relatórios)', icon: 'close' },
  ].filter(Boolean);
  const suggestion = (!asks && s.promptSuggestion) || '';
  return {
    key,
    state: st.state,
    task: short(task),
    title: split(s.title, task) || node.name || s.id,
    color: node.free ? FREE : hex(colorOf(node.color).hex),
    badge: BADGES[st.state] || '',
    badgeTone: st.state === 'running' ? 'accent' : reason && reason.red ? 'red' : 'faint',
    elapsed: ago(st.since, now),
    since: st.since || 0,
    red: Boolean(reason && reason.red),
    stale,
    asked: oneLine(unwrap(f.lastPrompt || (s.activity && s.activity.lastPrompt) || '')),
    hasAsked: Boolean(f.lastPrompt || (s.activity && s.activity.lastPrompt)),
    resumed: f.resumedFrom ? (f.resumedFrom.outcome === 'reboot' ? 'retomada após reboot' : 'retomada') : '',
    reason: reason ? clip(oneLine(reason.text), REASON_CHARS) : '',
    reasonCode: reason ? reason.code : '',
    reasonTone: reason && reason.red ? 'red' : 'faint',
    hasReason: Boolean(reason),
    saidLabel: said.label,
    said: said.text,
    hasSaid: Boolean(said.text),
    context: pending
      ? `Resposta guardada${pending.length > 1 ? ` (${pending.length})` : ''} às ${clock(pending[0].at)}: “${clip(oneLine(pending[pending.length - 1].text), CONTEXT_CHARS)}”. Vai para a aba quando ela sair do prompt.`
      : '',
    branch,
    commits,
    prs,
    hasFooter: Boolean(branch || commits || prs.length),
    tokens: tokensOf(s.usage),
    canContinue: Boolean(reason && reason.code === 'continue'),
    canWrite,
    writing: canWrite,
    asks,
    boxHint: asks ? 'responda aqui: vai para a aba quando ela sair da pergunta' : suggestion ? `sugestão: ${oneLine(suggestion)}` : 'mensagem para a sessão',
    boxAct: asks ? `answer:${key}` : `message:${key}`,
    canPaste: !asks,
    input: `answer-${key}`,
    clear: (ui.clears && ui.clears[key]) || 0,
    canExpand: true,
    suggestion,
    hasSuggestion: Boolean(suggestion),
    images: ui.images && ui.images[key] ? `${ui.images[key]} ${ui.images[key] === 1 ? 'imagem' : 'imagens'} no prompt da aba` : '',
    hasImages: Boolean(ui.images && ui.images[key]),
    menu,
    hasMenu: menu.length > 0,
    acts: {
      detail: free ? `focus:${s.id}` : `detail:${key}`,
      go: `focus:${s.id}`,
      write: `write:${key}`,
      continue: `continue:${key}`,
      paste: `paste:${key}`,
      suggest: `suggest:${key}`,
      expandAnswer: `expand:answer:${key}`,
    },
  };
}

/** Sua vez: the red reasons first, longest wait first; the calm ones (a question in the reply, the turn ended) at the end, newest first. */
function order(a, b) {
  if (a.state === 'yours' && b.state === 'yours') {
    if (a.red !== b.red) return a.red ? -1 : 1;
    if (a.since !== b.since) return a.red ? a.since - b.since : b.since - a.since;
  }
  return a.rank - b.rank;
}

/** Every open Claude conversation, under a manager or not, in tab order. */
function everyone(links, sessions, u, now) {
  return sessions
    .filter((s) => s.kind === 'claude' && isOpen(s))
    .map((s, rank) => {
      const k = links.byTab(s.id);
      const managed = k && links.nodes[k].parent;
      const node = managed ? links.nodes[k] : { ...(k ? links.nodes[k] : {}), name: s.title, free: !k };
      return { ...cardData({ key: managed ? k : `@${s.id}`, node, session: s }, u, now), rank };
    });
}

/** The open sessions under the manager [key]. */
function subtreeCards(links, key, live, u, now) {
  return links
    .subtree(key)
    .slice(1)
    .map((k, rank) => ({ k, rank, s: live.get(links.nodes[k].tabId) }))
    .filter((x) => x.s && x.s.kind === 'claude')
    .map(({ k, rank, s }) => ({ ...cardData({ key: k, node: links.nodes[k], session: s }, u, now), rank }));
}

/** The board of the manager [key], or of every conversation with [ALL]. */
function board(links, key, sessions, ui = {}, now = Date.now()) {
  const u = { ...UI(), ...ui };
  const live = liveOf(sessions);
  const whole = key === ALL;
  const manager = whole ? { name: 'todas as sessões', color: null, tabId: null } : links.nodes[key];
  const all = (whole ? everyone(links, sessions, u, now) : subtreeCards(links, key, live, u, now)).filter((c) => c.state !== 'ended');
  const me = live.get(manager.tabId);
  const name = bare(manager.name);
  const editor = editorOf(u.expanded, key, all, Boolean(me), name, u);
  const folder = me && me.cwd ? me.cwd.replace(/^\/home\/[^/]+/, '~') : '';
  const tree = whole
    ? 0
    : links
        .subtree(key)
        .slice(1)
        .reduce((n, k) => n + ((live.get(links.nodes[k].tabId) || {}).usage || { perHour: 0 }).perHour, 0);
  const burn = [
    me && me.usage ? `gerente ${compact(me.usage.perHour)} tokens/h, contexto ${compact(me.usage.context)}` : '',
    tree ? `sessões ${compact(tree)} tokens/h` : '',
  ]
    .filter(Boolean)
    .join(' · ');
  return {
    name,
    usage: burn,
    hasUsage: Boolean(burn),
    meta: Boolean(burn) || Boolean(u.parked),
    clean: u.parked ? `fechar ${u.parked} ${u.parked === 1 ? 'parada' : 'paradas'} há mais de ${hours((u.closeDays || 3) * 24 * 3600 * 1000)}…` : '',
    cleanAct: 'cleanup',
    folder: folder === name ? '' : folder,
    total: `${all.length} ${all.length === 1 ? 'sessão' : 'sessões'}`,
    color: whole ? FREE : hex(colorOf(manager.color).hex),
    managerTab: me ? `focus:${me.id}` : '',
    tell: { input: `tell-${key}`, act: `tell:${key}`, clear: u.clears[`tell-${key}`] || 0, focus: u.focus === key, expand: `expand:tell:${key}` },
    canTell: Boolean(me) && !editor.show,
    editor,
    cols: COLUMNS.map((col) => {
      const list = all.filter((c) => c.state === col.state && !c.stale).sort(order);
      const stale = all.filter((c) => c.state === col.state && c.stale).sort(order);
      const red = list.filter((c) => c.red).length;
      const calm = col.state === 'yours' ? list.length - red : 0;
      return {
        ...col,
        count: String(col.state === 'yours' ? red : list.length),
        calm: calm ? String(calm) : '',
        cards: list,
        isEmpty: list.length === 0 && stale.length === 0,
        stale: !stale.length
          ? ''
          : u.showStale
            ? 'esconder as paradas'
            : `${stale.length} ${stale.length === 1 ? 'parada' : 'paradas'} há mais de ${hours(u.staleMs)}`,
        staleAct: 'stale',
        staleCards: u.showStale ? stale : [],
      };
    }),
  };
}

const hours = (ms) =>
  ms % (24 * 3600 * 1000) === 0 ? `${ms / (24 * 3600 * 1000)} ${ms === 24 * 3600 * 1000 ? 'dia' : 'dias'}` : `${Math.round(ms / 3600000)} h`;

const NO_EDITOR = {
  show: false,
  title: '',
  input: '',
  hint: '',
  clear: 0,
  submit: '',
  paste: '',
  canPaste: false,
  images: '',
  hasImages: false,
  close: 'collapse',
};

/** The big editor for [expanded] ("answer:<key>" or "tell:<board key>"): the same field id, so the typed text stays. */
function editorOf(expanded, key, cards, managerLive, managerName, u) {
  if (!expanded) return NO_EDITOR;
  const at = expanded.indexOf(':');
  const mode = expanded.slice(0, at);
  const target = expanded.slice(at + 1);
  if (mode === 'tell') {
    if (target !== key || !managerLive) return NO_EDITOR;
    const input = `tell-${key}`;
    return {
      ...NO_EDITOR,
      show: true,
      title: `mensagem para o gerente ${managerName}`.trim(),
      input,
      hint: 'mensagem para o gerente',
      clear: u.clears[input] || 0,
      submit: `tell:${key}`,
    };
  }
  const c = cards.find((x) => x.key === target);
  if (mode !== 'answer' || !c || !c.canWrite) return NO_EDITOR;
  return {
    ...NO_EDITOR,
    show: true,
    input: c.input,
    clear: c.clear,
    title: `${c.asks ? 'resposta' : 'mensagem'} para ${c.title}`,
    hint: c.boxHint,
    submit: c.boxAct,
    paste: c.acts.paste,
    canPaste: c.canPaste,
    images: c.images,
    hasImages: c.hasImages,
  };
}

/** The open card (modal): the whole last prompt and reply, and where the session lives. */
function detail(links, key, sessions, ui = {}, now = Date.now()) {
  const u = { ...UI(), ...ui };
  const node = links.nodes[key];
  if (!node) return null;
  const session = liveOf(sessions).get(node.tabId) || null;
  if (!session) return null;
  const c = cardData({ key, node, session }, u, now);
  const f = session.facts || {};
  const act = session.activity || {};
  const info = [
    ['Aba', bare(session.title)],
    ['Branch', session.branch || ''],
    ['Pasta', session.cwd || ''],
    ['Atividade', act.prompts ? `${act.prompts} pedidos · ${act.tools || 0} ferramentas` : ''],
    ['Tokens', c.tokens],
  ]
    .filter(([, v]) => v)
    .map(([k, v]) => ({ k, v }));
  const touched = (act.touched || []).slice(-8).map((file) => file.split('/').slice(-2).join('/'));
  const reply = c.state === 'yours' ? plain(replyOf(session)).trim() : c.said;
  return {
    card: { ...c, canExpand: false },
    asked: f.fullPrompt || c.asked,
    reply,
    replyLabel: c.state === 'yours' ? 'RESPONDEU' : 'AGORA',
    hasReply: Boolean(reply),
    info,
    touched,
    hasTouched: touched.length > 0,
    title: `${c.task ? `${c.task} ` : ''}${c.title}`,
  };
}

/** The managers the panel switches between, with how many of their sessions count in red. */
const managerKeys = (links) => links.roots().filter((k) => links.nodes[k].manager || links.children(k).length);

function managers(links, sessions, current, staleMs = 0, now = Date.now()) {
  const live = liveOf(sessions);
  const reds = (list) => list.filter((s) => s && s.kind === 'claude' && redOf(stateOf(s, now), staleMs, now)).length;
  const label = (n) => (n ? String(n) : '');
  const all = { name: 'todas', color: FREE, act: `switch:${ALL}`, active: current === ALL, waiting: label(reds(sessions.filter(isOpen))) };
  return [
    all,
    ...managerKeys(links).map((k) => {
      const under = links
        .subtree(k)
        .slice(1)
        .map((c) => live.get(links.nodes[c].tabId));
      return {
        name: bare(links.nodes[k].name),
        color: hex(colorOf(links.nodes[k].color).hex),
        act: `switch:${k}`,
        active: k === current,
        waiting: label(reds(under)),
      };
    }),
  ];
}

function panel(links, key, sessions, library, ui, now) {
  const data = board(links, key, sessions, ui, now);
  data.managers = managers(links, sessions, key, (ui && ui.staleMs) || 0, now);
  data.hasSwitch = data.managers.length > 1;
  return { title: `painel · ${data.name}`, rfw: { library, root: 'root' }, data };
}

module.exports = {
  hours,
  running,
  closable,
  split,
  agentsOf,
  commandsOf,
  behindOf,
  behind,
  ALL,
  panel,
  managers,
  managerKeys,
  board,
  detail,
  cardData,
  liveOf,
  taskOf,
  PROMPT,
  RESTING,
  plain,
  ago,
};
