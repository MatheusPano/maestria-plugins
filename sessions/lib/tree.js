'use strict';
// The sidebar tab: each manager with its sessions below, Sua vez first (red, then the rest), Rodando, and the stale ones folded.

const { colorOf, bare, isOpen } = require('./links');
const cleanup = require('./cleanup');
const { hours, liveOf } = require('./cards');
const { stateOf, staleOf, behindOf, behind, prNumber, unwrap } = require('./state');
const manager = require('./manager');

const STATUS_TONE = {
  working: 'accent',
  tool: 'accent',
  starting: 'purple',
  waitingPermission: 'red',
  waitingAnswer: 'yellow',
  waitingInput: 'yellow',
  idle: 'green',
  ready: 'green',
};
const DOT = { red: 'red', yours: 'yellow', running: 'accent', stale: 'faint' };

function ago(ms, now) {
  const min = Math.max(0, Math.round((now - ms) / 60000));
  if (min < 1) return 'agora';
  if (min < 60) return `${min} min`;
  return min < 24 * 60 ? `${Math.floor(min / 60)} h` : `${Math.floor(min / 1440)} d`;
}

function managersMenu(links, except) {
  const roots = links.roots().filter((k) => !except.includes(k));
  if (!roots.length) return [];
  return [
    {
      action: 'noop',
      label: 'ligar ao gerente',
      icon: 'link',
      children: roots.map((k) => ({ action: `link:${k}`, label: bare(links.nodes[k].name) || k, tone: colorOf(links.nodes[k].color).hex })),
    },
  ];
}

/** The tab's status in words; a hibernated tab reports "ended" but its conversation is only asleep, or was cut by a reboot (`restored`). */
const statusText = (s) => (!s ? '' : s.hibernated && !s.restored ? 'Hibernada' : s.statusLabel || s.status || '');

/** The reason in a few words: an open PR is its number. */
const reasonText = (reason) => (reason.code === 'pr' && reason.pr ? `PR ${prNumber(reason.pr.url)}` : reason.text);

/** What the row says under the name: the state and the reason of Sua vez, or what it is doing now. */
function subtitleOf(st, session) {
  if (st.state === 'yours') return `Sua vez · ${reasonText(st.reason)}`;
  if (behindOf(session)) return `Rodando · ${behind(session)}`;
  const act = session.activity || {};
  const doing = act.lastTool || (session.facts && session.facts.lastTool && session.facts.lastTool.line) || unwrap(act.lastPrompt) || '';
  return doing ? `Rodando · ${doing}` : 'Rodando';
}

/**
 * The row's group: 'running', 'yours' (red or not) or 'stale', Sua vez past [staleMs] or a closed tab, folded. A closed tab
 * cut in the middle of a turn stays in Sua vez, red.
 */
function groupOf(node, live, staleMs, now) {
  const s = live.get(node.tabId) || null;
  const st = s ? stateOf(s, now) : { state: 'ended' };
  if (st.state === 'ended') return node.busy ? { group: 'yours', red: true } : { group: 'stale', red: false };
  if (st.state === 'running') return { group: 'running', red: false };
  if (staleOf(st, staleMs, now)) return { group: 'stale', red: false };
  return { group: 'yours', red: st.reason.red };
}

const RANK = { yours: 1, running: 2, stale: 3 };
const rankOf = (g) => (g.group === 'yours' && g.red ? 0 : RANK[g.group]);

function counts(links, key, live, staleMs, now) {
  const n = { red: 0, yours: 0, running: 0, stale: 0 };
  for (const k of links.subtree(key).slice(1)) {
    const g = groupOf(links.nodes[k], live, staleMs, now);
    n[g.group]++;
    if (g.red) n.red++;
  }
  return n;
}

/** "2 sua vez · 1 rodando · 3 paradas". */
const summaryOf = (n) =>
  [n.yours && `${n.yours} sua vez`, n.running && `${n.running} rodando`, n.stale && `${n.stale} parada${n.stale > 1 ? 's' : ''}`].filter(Boolean);

function managerItem(links, key, live, depth, staleMs, now) {
  const node = links.nodes[key];
  const session = live.get(node.tabId) || null;
  const color = colorOf(node.color);
  const n = counts(links, key, live, staleMs, now);
  const parts = summaryOf(n);
  const menu =
    depth > 0
      ? [
          ...(session ? [] : [{ action: `resume:${key}`, label: 'retomar a conversa', icon: 'play' }]),
          { action: `panel:${key}`, label: 'abrir painel', icon: 'stack' },
          { action: `unlink:${key}`, label: 'tirar da árvore', icon: 'remove' },
        ]
      : manager.menu(key, { open: Boolean(session), panel: true });
  return {
    title: bare(session ? session.title : node.name) || node.name,
    subtitle: session ? parts.join(' · ') || statusText(session) : ['fechada', ...parts].join(' · '),
    subtitleTone: n.red ? 'red' : undefined,
    avatar: { plain: true, icon: 'dot', color: color.hex, size: 18 },
    strong: true,
    indent: depth,
    dim: !session,
    status: session ? STATUS_TONE[session.status] || 'faint' : undefined,
    meta: n.red ? String(n.red) : undefined,
    metaTone: n.red ? 'red' : undefined,
    action: session ? `focus:${session.id}` : `resume:${key}`,
    actions: [{ action: `panel:${key}`, icon: 'stack', tooltip: 'painel' }],
    menu,
  };
}

function sessionItem(links, key, live, depth, staleMs, now) {
  const node = links.nodes[key];
  const session = live.get(node.tabId) || null;
  const name = bare(session ? session.title : node.name) || node.name;
  const st = session ? stateOf(session, now) : { state: 'ended' };
  if (!session || st.state === 'ended') {
    const cut = Boolean(node.busy);
    return {
      title: name,
      subtitle: cut ? 'Sua vez · interrompida, clique para retomar' : 'fechada · clique para retomar',
      dim: !cut,
      indent: depth,
      icon: 'dot',
      tone: cut ? 'red' : 'faint',
      action: session ? `focus:${session.id}` : `resume:${key}`,
      menu: [
        { action: `resume:${key}`, label: 'retomar a conversa', icon: 'play' },
        { action: `forget:${key}`, label: 'esquecer', icon: 'trash' },
      ],
    };
  }
  const g = groupOf(node, live, staleMs, now);
  const dot = g.red ? 'red' : g.group;
  return {
    title: name,
    subtitle: subtitleOf(st, session),
    subtitleTone: g.red ? undefined : 'faint',
    avatar: { plain: true, icon: 'dot', color: DOT[dot], size: 16 },
    indent: depth,
    dim: g.group === 'stale',
    meta: st.since ? ago(st.since, now) : undefined,
    metaTone: g.red ? 'red' : undefined,
    action: `focus:${session.id}`,
    menu: [
      { action: `promote:${key}`, label: 'tornar gerente', icon: 'star' },
      ...managersMenu(links, links.subtree(key)).map((m) => ({ ...m, children: m.children.map((c) => ({ ...c, action: `${c.action}:${session.id}` })) })),
      { action: `unlink:${key}`, label: 'tirar da árvore', icon: 'remove' },
    ],
  };
}

/** The rows of the tree: on each level the sub-managers, then Sua vez (red first), Rodando, and the stale ones folded in one row. */
function rows(links, sessions, ui = {}, now = Date.now()) {
  const live = liveOf(sessions);
  const unstaled = ui.unfoldedStale || {};
  const staleMs = ui.staleMs || 0;
  const out = [];
  const rank = (k) => (links.children(k).length ? -1 : rankOf(groupOf(links.nodes[k], live, staleMs, now)));
  const walk = (key, depth) => {
    const kids = links.children(key);
    out.push(depth === 0 || kids.length ? managerItem(links, key, live, depth, staleMs, now) : sessionItem(links, key, live, depth, staleMs, now));
    const sorted = kids.map((k, i) => ({ k, r: rank(k), i })).sort((a, b) => a.r - b.r || a.i - b.i);
    const stale = sorted.filter((x) => x.r === RANK.stale);
    for (const { k, r } of sorted) if (r < RANK.stale) walk(k, depth + 1);
    if (unstaled[key]) for (const { k } of stale) walk(k, depth + 1);
    if (stale.length) {
      out.push({
        title: unstaled[key] ? 'esconder as paradas' : `${stale.length} parada${stale.length > 1 ? 's' : ''}`,
        subtitle: unstaled[key] ? undefined : staleMs ? `Sua vez há mais de ${hours(staleMs)}, ou fechadas` : 'fechadas',
        icon: 'clock',
        tone: 'faint',
        indent: depth + 1,
        expanded: Boolean(unstaled[key]),
        action: `foldstale:${key}`,
      });
    }
  };
  for (const k of links.roots()) walk(k, 0);
  return out;
}

function looseItem(links, s) {
  return {
    title: s.title || s.id,
    subtitle: statusText(s),
    icon: 'dot',
    status: STATUS_TONE[s.status] || 'faint',
    action: `focus:${s.id}`,
    menu: [
      { action: `manager:${s.id}`, label: 'tornar gerente', icon: 'star' },
      ...managersMenu(links, []).map((m) => ({ ...m, children: m.children.map((c) => ({ ...c, action: `${c.action}:${s.id}` })) })),
    ],
  };
}

/** The way to the Pedidos screen: what waits on you and what is going on, red when one is open for more than 24 h. */
function pedidosItem(n) {
  const parts = [n.needs && `${n.needs} precisa${n.needs > 1 ? 'm' : ''} de você`, n.doing && `${n.doing} fazendo`].filter(Boolean);
  return {
    title: 'Pedidos',
    subtitle: parts.join(' · ') || 'nada em aberto',
    subtitleTone: n.needs ? undefined : 'faint',
    icon: 'check',
    tone: n.old ? 'red' : n.needs ? 'yellow' : 'faint',
    meta: n.old ? `${n.old} 24h` : undefined,
    metaTone: n.old ? 'red' : undefined,
    action: 'pedidos',
  };
}

function sidebar(links, sessions, ui = {}, now = Date.now()) {
  const linked = new Set(Object.values(links.nodes).map((n) => n.tabId));
  const loose = sessions.filter((s) => s.kind === 'claude' && isOpen(s) && !s.embedded && !linked.has(s.id));
  const live = liveOf(sessions);
  const waiting = Object.values(links.nodes).filter((n) => {
    const s = live.get(n.tabId) || null;
    return n.parent ? groupOf(n, live, ui.staleMs || 0, now).red : Boolean(s && s.needsYou);
  }).length;
  const blocks = [
    ...(ui.pedidos ? [{ type: 'list', flat: true, items: [pedidosItem(ui.pedidos)] }] : []),
    {
      type: 'header',
      title: 'Gerentes',
      actions: [
        { action: 'doctor', icon: 'clean', tooltip: 'diagnóstico' },
        { action: 'novo', icon: 'add', tooltip: 'novo gerente' },
      ],
    },
    {
      type: 'list',
      flat: true,
      items: rows(links, sessions, ui, now),
      empty: 'Nenhum gerente. Crie um no +, ou clique com o botão direito numa sessão abaixo e "tornar gerente".',
    },
  ];
  if (loose.length) {
    blocks.push({ type: 'section', text: 'outras sessões', count: loose.length });
    blocks.push({ type: 'list', flat: true, items: loose.map((s) => looseItem(links, s)) });
  }
  if (ui.parked) {
    blocks.push({ type: 'section', text: 'paradas' });
    blocks.push({
      type: 'list',
      flat: true,
      items: [
        { title: cleanup.sidebarLine(ui.parked, ui.closeDays), subtitle: 'fechar e guardar nos relatórios', icon: 'clean', tone: 'faint', action: 'cleanup' },
      ],
    });
  }
  blocks.push({ type: 'section', text: 'relatórios' });
  const lines = ui.reportsToday || 0;
  blocks.push({
    type: 'list',
    flat: true,
    items: [
      {
        title: lines ? `hoje · ${lines} ${lines === 1 ? 'conversa' : 'conversas'}` : 'hoje · nenhuma conversa',
        icon: 'report',
        tone: 'faint',
        action: 'reports:today:show',
      },
    ],
  });
  return { blocks, badge: waiting ? String(waiting) : '' };
}

module.exports = { sidebar, rows, STATUS_TONE };
