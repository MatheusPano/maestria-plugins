'use strict';
// A aba da lateral: cada gerente com as sessões dele embaixo, quem precisa de você primeiro, e as prontas dobradas.

const { colorOf, bare, isOpen } = require('./links');
const cleanup = require('./cleanup');
const { hours, stateOf, staleOf, flagOf, liveOf, waitOf, repliedOf, plain, behindOf, behind } = require('./cards');
const manager = require('./manager');
const { continueOf } = require('./revive');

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
const STATE_TONE = { needs_you: 'red', working: 'accent', done: 'green', stalled: 'yellow', interrupted: 'red' };
const RANK = { needs_you: 0, working: 1, done: 2, stale: 3 };

function ago(ms, now) {
  const min = Math.max(0, Math.round((now - ms) / 60000));
  if (min < 1) return 'agora';
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h`;
}

function managersMenu(links, except) {
  const roots = links.roots().filter((k) => !except.includes(k));
  if (!roots.length) return [];
  return [{
    action: 'noop',
    label: 'ligar ao gerente',
    icon: 'link',
    children: roots.map((k) => ({ action: `link:${k}`, label: bare(links.nodes[k].name) || k, tone: colorOf(links.nodes[k].color).hex })),
  }];
}

/** The tab's status in words; a hibernated tab reports "ended" but its conversation is only asleep, or was cut by a reboot (`restored`). */
const statusText = (s) => (!s ? '' : s.hibernated && !s.restored ? 'Hibernada' : s.statusLabel || s.status || '');

/** O que a linha diz embaixo do nome: o pedido do cartão, o que está fazendo, ou o status. */
function subtitleOf(st, card, session) {
  const act = (session && session.activity) || {};
  if (continueOf(session)) return session.interrupted.text;
  const replied = repliedOf(card, session);
  if (replied) return `Respondeu: ${plain(replied.text).split('\n').find((l) => l.trim()) || ''}`;
  const flag = flagOf(card, session);
  if (flag === 'stalled') return `parou? ${(card && card.headline) || 'o cartão dizia trabalhando'}`;
  if (flag === 'interrupted') return `interrompida: ${(card && card.headline) || 'parou no meio do trabalho'}`;
  if (st === 'needs_you' && card && card.state === 'needs_you') return card.headline || (card.action && card.action.text) || waitOf(session);
  if (st === 'needs_you') return waitOf(session);
  if (st === 'working' && behindOf(session)) return behind(session);
  if (st === 'working') return act.lastTool || (card && card.headline) || act.lastPrompt || statusText(session);
  return (card && card.headline) || statusText(session);
}

/** The state a row counts as: a session waiting on you for longer than [staleMs] is "stale". */
function stateIn(node, live, staleMs, now) {
  const s = live.get(node.tabId) || null;
  return staleOf(node.card || null, s, staleMs, now) ? 'stale' : stateOf(node.card || null, s, now);
}

function counts(links, key, live, staleMs, now) {
  const n = { needs_you: 0, working: 0, done: 0, stale: 0 };
  for (const k of links.subtree(key).slice(1)) n[stateIn(links.nodes[k], live, staleMs, now)]++;
  return n;
}

function managerItem(links, key, live, depth, staleMs, now) {
  const node = links.nodes[key];
  const session = live.get(node.tabId) || null;
  const color = colorOf(node.color);
  const n = counts(links, key, live, staleMs, now);
  const parts = [
    n.needs_you && `${n.needs_you} precisa${n.needs_you > 1 ? 'm' : ''} de você`,
    n.working && `${n.working} rodando`,
    n.done && `${n.done} pronta${n.done > 1 ? 's' : ''}`,
    n.stale && `${n.stale} parada${n.stale > 1 ? 's' : ''}`,
  ].filter(Boolean);
  const menu = depth > 0
    ? [
        ...(session ? [] : [{ action: `resume:${key}`, label: 'retomar a conversa', icon: 'play' }]),
        { action: `panel:${key}`, label: 'abrir painel', icon: 'stack' },
        { action: `unlink:${key}`, label: 'tirar da árvore', icon: 'remove' },
      ]
    : manager.menu(key, { open: Boolean(session), panel: true });
  return {
    title: bare(session ? session.title : node.name) || node.name,
    subtitle: session ? parts.join(' · ') || statusText(session) : ['fechada', ...parts].join(' · '),
    subtitleTone: n.needs_you ? 'red' : undefined,
    avatar: { plain: true, icon: 'dot', color: color.hex, size: 18 },
    strong: true,
    indent: depth,
    dim: !session,
    status: session ? STATUS_TONE[session.status] || 'faint' : undefined,
    meta: n.needs_you ? String(n.needs_you) : undefined,
    metaTone: n.needs_you ? 'red' : undefined,
    action: session ? `focus:${session.id}` : `resume:${key}`,
    actions: [{ action: `panel:${key}`, icon: 'stack', tooltip: 'painel' }],
    menu,
  };
}

function sessionItem(links, key, live, depth, now) {
  const node = links.nodes[key];
  const session = live.get(node.tabId) || null;
  const card = node.card || null;
  const st = stateOf(card, session);
  const name = bare(session ? session.title : node.name) || node.name;
  const replied = repliedOf(card, session);
  const since = replied ? replied.at : card && (st === 'done' ? card.doneAt : card.since);
  const flag = replied ? null : flagOf(card, session);
  if (!session) {
    return {
      title: name,
      subtitle: flag === 'interrupted' ? 'interrompida · clique para retomar' : 'fechada · clique para retomar',
      dim: !flag,
      indent: depth,
      icon: 'dot',
      tone: flag ? 'red' : 'faint',
      action: `resume:${key}`,
      menu: [
        { action: `resume:${key}`, label: 'retomar a conversa', icon: 'play' },
        { action: `forget:${key}`, label: 'esquecer', icon: 'trash' },
      ],
    };
  }
  return {
    title: name,
    subtitle: subtitleOf(st, card, session),
    subtitleTone: st === 'needs_you' ? undefined : 'faint',
    avatar: { plain: true, icon: 'dot', color: STATE_TONE[flag || st], size: 16 },
    indent: depth,
    meta: since ? ago(since, now) : undefined,
    metaTone: st === 'needs_you' ? 'red' : undefined,
    action: `focus:${session.id}`,
    menu: [
      { action: `promote:${key}`, label: 'tornar gerente', icon: 'star' },
      ...managersMenu(links, links.subtree(key)).map((m) => ({ ...m, children: m.children.map((c) => ({ ...c, action: `${c.action}:${session.id}` })) })),
      { action: `unlink:${key}`, label: 'tirar da árvore', icon: 'remove' },
    ],
  };
}

/** As linhas da árvore: em cada nível, quem precisa de você primeiro; as prontas viram uma linha que abre. */
function rows(links, sessions, ui = {}, now = Date.now()) {
  const live = liveOf(sessions);
  const unfolded = ui.unfolded || {};
  const unstaled = ui.unfoldedStale || {};
  const staleMs = ui.staleMs || 0;
  const out = [];
  const rank = (k) => {
    if (links.children(k).length) return -1;
    return RANK[stateIn(links.nodes[k], live, staleMs, now)];
  };
  const walk = (key, depth) => {
    const kids = links.children(key);
    out.push(depth === 0 || kids.length ? managerItem(links, key, live, depth, staleMs, now) : sessionItem(links, key, live, depth, now));
    const sorted = kids.map((k, i) => ({ k, r: rank(k), i })).sort((a, b) => a.r - b.r || a.i - b.i);
    const done = sorted.filter((x) => x.r === RANK.done);
    const stale = sorted.filter((x) => x.r === RANK.stale);
    for (const { k, r } of sorted) if (r < RANK.done) walk(k, depth + 1);
    if (unfolded[key]) for (const { k } of done) walk(k, depth + 1);
    if (done.length) {
      out.push({
        title: unfolded[key] ? 'esconder as prontas' : `${done.length} pronta${done.length > 1 ? 's' : ''}`,
        icon: 'check',
        tone: 'green',
        indent: depth + 1,
        expanded: Boolean(unfolded[key]),
        action: `fold:${key}`,
      });
    }
    if (unstaled[key]) for (const { k } of stale) walk(k, depth + 1);
    if (stale.length) {
      out.push({
        title: unstaled[key] ? 'esconder as paradas' : `${stale.length} parada${stale.length > 1 ? 's' : ''} há mais de ${hours(staleMs)}`,
        subtitle: unstaled[key] ? undefined : 'fora da contagem vermelha',
        icon: 'clock',
        tone: 'yellow',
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

function sidebar(links, sessions, ui = {}, now = Date.now()) {
  const linked = new Set(Object.values(links.nodes).map((n) => n.tabId));
  const loose = sessions.filter((s) => s.kind === 'claude' && isOpen(s) && !s.embedded && !linked.has(s.id));
  const live = liveOf(sessions);
  const waiting = Object.values(links.nodes).filter((n) => {
    const s = live.get(n.tabId) || null;
    return n.parent ? stateIn(n, live, ui.staleMs || 0, now) === 'needs_you' : Boolean(s && s.needsYou);
  }).length;
  const blocks = [
    { type: 'header', title: 'Gerentes', actions: [{ action: 'doctor', icon: 'clean', tooltip: 'diagnóstico' }, { action: 'novo', icon: 'add', tooltip: 'novo gerente' }] },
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
    blocks.push({ type: 'list', flat: true, items: [{ title: cleanup.sidebarLine(ui.parked), subtitle: 'fechar e guardar nos relatórios', icon: 'clean', tone: 'faint', action: 'cleanup' }] });
  }
  blocks.push({ type: 'section', text: 'relatórios' });
  const ended = ui.reportsToday || 0;
  blocks.push({ type: 'list', flat: true, items: [{ title: ended ? `${ended} ${ended === 1 ? 'conversa terminou' : 'conversas terminaram'} hoje` : 'nenhuma conversa terminou hoje', icon: 'report', tone: 'faint', action: 'reports:today:show' }] });
  return { blocks, badge: waiting ? String(waiting) : '' };
}

module.exports = { sidebar, rows, STATUS_TONE };
