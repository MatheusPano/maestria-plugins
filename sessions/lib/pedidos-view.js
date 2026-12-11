'use strict';
// The Pedidos screen (ADR-0004): Precisa de você, Fazendo and Feito hoje of every manager, the ones open for more than
// 24 h in red on top, and each manager's "Pendente" list on the panel. The drawing is ui/panel.rfwtxt.

const { colorOf, bare, isOpen } = require('./links');

const OLD_MS = 24 * 3600 * 1000;
const PENDING_ROWS = 5;
const NEEDS_CHARS = 300;
const QUOTE_CHARS = 160;
const FREE = 0xff8b8b8b;
const LABEL = { queued: 'na fila', doing: 'fazendo', needs_you: 'precisa de você', stuck: 'travou', done: 'feito ✓' };
const TONE = { queued: 'faint', doing: 'accent', needs_you: 'yellow', stuck: 'red', done: 'green' };
const BY = { fact: 'por fato', model: 'pelo modelo', user: 'por você' };

const hex = (h) => 0xff000000 + parseInt(String(h).replace('#', ''), 16);
const pad = (n) => String(n).padStart(2, '0');
const clock = (ms) => `${pad(new Date(ms).getHours())}:${pad(new Date(ms).getMinutes())}`;
const clip = (text, n) => {
  const t = String(text || '')
    .replace(/\s+/g, ' ')
    .trim();
  return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t;
};
const sameDay = (a, b) => new Date(a).toDateString() === new Date(b).toDateString();

function age(ms, now) {
  const min = Math.max(0, Math.round((now - ms) / 60000));
  if (min < 1) return 'agora';
  if (min < 60) return `${min} min`;
  return min < 48 * 60 ? `${Math.floor(min / 60)} h` : `${Math.floor(min / 1440)} d`;
}

const isOld = (p, now) => p.state !== 'done' && p.state !== 'needs_you' && now - p.createdAt > OLD_MS;

/** The manager a pedido files under: its name and color, or "avulso" for a loose one. */
function bossOf(links, tabId) {
  const key = tabId ? links.byTab(links.current(tabId) || tabId) : null;
  const node = key ? links.node(key) : null;
  return node ? { name: bare(node.name) || node.name, color: hex(colorOf(node.color).hex) } : { name: 'avulso', color: FREE };
}

/** The tab to go to: the newest open session of the pedido, else its manager's tab. */
function tabOf(p, links, live) {
  const tabs = [...p.sessions].reverse().map((t) => links.current(t) || t);
  if (p.manager) tabs.push(links.current(p.manager) || p.manager);
  return tabs.find((t) => live.has(t)) || '';
}

/** What its session is doing now, from the live tool line or the hook facts. */
function nowOf(p, links, live) {
  for (const t of [...p.sessions].reverse()) {
    const s = live.get(links.current(t) || t);
    if (!s) continue;
    const line = (s.activity && s.activity.lastTool) || (s.facts && s.facts.lastTool && s.facts.lastTool.line) || '';
    if (line) return `agora: ${clip(line, 120)}`;
  }
  return p.sessions.length ? '' : 'sem sessão ainda';
}

function item(p, links, live, now) {
  const boss = bossOf(links, p.manager);
  const old = isOld(p, now);
  const done = p.state === 'done';
  const since = done ? p.doneAt : p.state === 'queued' ? p.createdAt : p.startedAt || p.createdAt;
  const text = p.state === 'needs_you' ? clip(p.needs, NEEDS_CHARS) : done ? (p.doneQuote ? `“${clip(p.doneQuote, QUOTE_CHARS)}”` : '') : nowOf(p, links, live);
  const go = tabOf(p, links, live);
  return {
    id: p.id,
    title: p.title,
    manager: boss.name,
    color: boss.color,
    task: p.task ? `#${p.task.split('#')[1]}` : '',
    badge: old ? `aberto há ${age(p.createdAt, now)}` : LABEL[p.state],
    badgeTone: old ? 'red' : TONE[p.state],
    elapsed: done ? `${BY[p.doneBy] || ''} · ${clock(p.doneAt)}`.replace(/^ · /, '') : `há ${age(since, now)}`,
    text,
    hasText: Boolean(text),
    textTone: p.state === 'needs_you' ? 'fg' : 'dim',
    red: old,
    go: go ? `focus:${go}` : '',
    toggle: done ? `preopen:${p.id}` : `pdone:${p.id}`,
    toggleLabel: done ? 'reabrir' : 'feito ✓',
    confirm: done && p.doneBy === 'model' ? `pdone:${p.id}` : '',
  };
}

const group = (key, title, tone, items, empty) => ({ key, title, tone, count: String(items.length), items, isEmpty: !items.length, empty });

/** The screen's data: the old ones (red, only when there are some), Precisa de você, Fazendo and Feito hoje. */
function screen(pedidos, links, sessions, now = Date.now()) {
  const live = new Map(sessions.filter(isOpen).map((s) => [s.id, s]));
  const all = pedidos.list();
  const old = all.filter((p) => isOld(p, now)).sort((a, b) => a.createdAt - b.createdAt);
  const needs = all.filter((p) => p.state === 'needs_you').sort((a, b) => (a.updatedAt || 0) - (b.updatedAt || 0));
  const doing = all.filter((p) => ['doing', 'stuck', 'queued'].includes(p.state) && !isOld(p, now));
  const rank = { stuck: 0, doing: 1, queued: 2 };
  doing.sort((a, b) => rank[a.state] - rank[b.state] || a.createdAt - b.createdAt);
  const done = all.filter((p) => p.state === 'done' && p.doneAt && sameDay(p.doneAt, now)).sort((a, b) => b.doneAt - a.doneAt);
  const map = (list) => list.map((p) => item(p, links, live, now));
  const groups = [
    ...(old.length ? [group('old', 'Aberto há mais de 24 h', 'red', map(old), '')] : []),
    group('needs', 'Precisa de você', 'yellow', map(needs), 'Nada esperando você.'),
    group('doing', 'Fazendo', 'accent', map(doing), 'Nenhum pedido em andamento.'),
    group('done', 'Feito hoje', 'green', map(done), 'Nada concluído hoje ainda.'),
  ];
  const summary = [
    old.length && `${old.length} há mais de 24 h`,
    `${needs.length} precisa${needs.length === 1 ? '' : 'm'} de você`,
    `${doing.length} fazendo`,
    `${done.length} feito${done.length === 1 ? '' : 's'} hoje`,
  ].filter(Boolean);
  return { title: 'pedidos', summary: summary.join(' · '), groups };
}

/** A manager's "Pendente" list for the top of its panel: its open pedidos, the old ones first, at most PENDING_ROWS. */
function pending(pedidos, links, managerTab, now = Date.now()) {
  if (!pedidos || !managerTab) return { show: false, rows: [], count: '', more: '' };
  const rank = (p) => (isOld(p, now) ? 0 : { needs_you: 1, stuck: 2, doing: 3, queued: 4 }[p.state]);
  const open = pedidos
    .list()
    .filter((p) => p.manager && (links.current(p.manager) || p.manager) === managerTab && p.state !== 'done')
    .sort((a, b) => rank(a) - rank(b) || a.createdAt - b.createdAt);
  const rows = open.slice(0, PENDING_ROWS).map((p) => {
    const old = isOld(p, now);
    return {
      id: p.id,
      title: p.title,
      badge: old ? `há ${age(p.createdAt, now)}` : LABEL[p.state],
      badgeTone: old ? 'red' : TONE[p.state],
      red: old,
      act: `pdone:${p.id}`,
    };
  });
  const more = open.length > rows.length ? `+${open.length - rows.length} na tela de pedidos` : '';
  return { show: open.length > 0, rows, count: String(open.length), more, hasMore: Boolean(more) };
}

/** The sidebar row's counts. */
function counts(pedidos, now = Date.now()) {
  const all = pedidos.list();
  return {
    needs: all.filter((p) => p.state === 'needs_you').length,
    doing: all.filter((p) => ['doing', 'stuck', 'queued'].includes(p.state)).length,
    old: all.filter((p) => isOld(p, now)).length,
  };
}

module.exports = { screen, pending, counts, isOld, OLD_MS };
