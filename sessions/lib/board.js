'use strict';
// The board (ADR-0014): one pass over the open tabs gives every session one state, and the panel, the sidebar and
// sessions_list all read that pass. Three columns: precisa de você, rodando, feito (today and whatever is not seen yet, or a past day).

const { colorOf, bare, isOpen } = require('./links');
const { stateOf, behindText, behindOf, summaryOf, prNumber, ownedPrs, PROMPT } = require('./state');
const { dayOf } = require('./store');

const hex = (h) => 0xff000000 + parseInt(String(h).replace('#', ''), 16);
const GREY = '#8B949E';

function ago(ms, now) {
  if (!ms) return '';
  const min = Math.max(0, Math.round((now - ms) / 60000));
  if (min < 1) return 'agora';
  if (min < 60) return `${min} min`;
  return min < 24 * 60 ? `${Math.floor(min / 60)} h` : `${Math.floor(min / 1440)} d`;
}

const pad = (n) => String(n).padStart(2, '0');
const hm = (ms) => {
  const d = new Date(ms);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const dm = (day) => `${day.slice(8, 10)}/${day.slice(5, 7)}`;

/** When [at] was: the time, with the date when it was not today. */
const when = (at, now) => (dayOf(at) === dayOf(now) ? hm(at) : `${dm(dayOf(at))} ${hm(at)}`);

/** The managers at the top of the tree: [{ key, node }]. */
const rootManagers = (links) => links.roots().map((key) => ({ key, node: links.nodes[key] }));

/** The tree root of a tab, or of a conversation whose tab closed (by its sessionId); null when loose. */
function rootOf(links, tabId, sessionId) {
  let key = tabId && links.byTab(tabId);
  if (!key && sessionId) key = Object.keys(links.nodes).find((k) => links.nodes[k].sessionId === sessionId) || null;
  return key ? links.rootOf(key) : null;
}

/** Every open Claude tab with its record and state: [{ s, r, st, key, root, manager }]. */
function look(links, sessions, store, now = Date.now()) {
  const out = [];
  for (const s of sessions) {
    if (s.kind !== 'claude' || !isOpen(s) || s.embedded) continue;
    const r = s.sessionId ? store.get(s.sessionId) : null;
    const key = links.byTab(s.id);
    const node = key ? links.nodes[key] : null;
    out.push({ s, r, st: stateOf(s, r, now), key, root: key ? links.rootOf(key) : null, manager: Boolean(node && node.manager) });
  }
  return out;
}

/** A manager is on the board only when it works, has background work or asks you something: its idle tab lives in the header. */
const onBoard = (e) => !e.manager || e.st.col === 'running' || behindOf(e.s) || (e.st.col === 'you' && e.st.red);

const TONE = { you: 'yellow', running: 'accent', done: 'green' };
const toneOf = (st) => (st.col === 'you' && st.red ? 'red' : TONE[st.col]);

/** The small facts under the state: background work, images, PRs, task. */
function chipsOf(s, r, sid) {
  const out = [];
  if (s && behindOf(s)) out.push({ icon: 'terminal', label: behindText(s), act: `go:${s.id}`, tone: 'accent' });
  const shots = r && r.images ? r.images.length : 0;
  if (shots) out.push({ icon: 'image', label: String(shots), act: `shots:${sid}`, tone: 'faint' });
  const own = r ? ownedPrs(r, s ? s.branch : r.branch) : [];
  own.forEach((p) => {
    const i = r.prs.indexOf(p);
    const tone = p.state === 'MERGED' ? 'purple' : p.state === 'CLOSED' ? 'faint' : p.ci === 'failed' ? 'red' : p.ci === 'running' ? 'yellow' : 'green';
    out.push({ icon: 'pull', label: prNumber(p.url), act: `pr:${sid}:${i}`, tone });
  });
  if (r && r.task) out.push({ icon: 'task', label: r.task.number, act: '', tone: r.task.state === 'FINISHED' ? 'purple' : 'faint' });
  return out;
}

/** The proof of the done [d] and when it came. */
const ending = (d, now) => `${d.text} · ${when(d.at, now)}`;

const NO_SUMMARY = { hasSummary: false, summary: '', left: '', hasLeft: false, open: '' };

/** What the card of the done [d] of [r] says: how it ended, the proof and when, the way to the whole reply; green until seen. */
function endingOf(r, d, now) {
  const { lead, left } = summaryOf(d === r.done ? r.reply : d.reply);
  return {
    hasSummary: Boolean(lead),
    summary: lead,
    left,
    hasLeft: Boolean(left),
    open: `reply:${r.sessionId}:${d.at}`,
    line: ending(d, now),
    tone: d.seen || d.reopenedAt ? 'faint' : 'green',
    age: '',
  };
}

const seenItem = (r) => (r && r.done && !r.done.seen ? [{ action: `seen:${r.sessionId}`, label: 'marcar como visto', icon: 'check' }] : []);

/** The card of an open tab. */
function cardOf(e, ui, now) {
  const { s, r, st } = e;
  const sid = s.sessionId || `@${s.id}`;
  const asked = r ? r.asked || r.brief : '';
  const prompt = s.needsYou || PROMPT.has(s.status);
  const writing = Boolean(ui.writing && ui.writing[sid]);
  const showInput = !prompt && (st.col === 'you' || writing);
  const menu = [
    ...(st.code === 'continue' ? [{ action: `continue:${sid}`, label: 'continuar', icon: 'play' }] : []),
    ...(st.col === 'done'
      ? [...seenItem(r), { action: `reopen:${sid}`, label: 'reabrir', icon: 'undo' }]
      : [{ action: `done:${sid}`, label: 'marcar como feito', icon: 'check' }]),
    ...(st.col !== 'you' ? [{ action: `write:${sid}`, label: writing ? 'esconder a mensagem' : 'mandar mensagem', icon: 'edit' }] : []),
    { action: `close:${sid}`, label: 'fechar a aba', icon: 'clear', red: true },
  ];
  return {
    id: sid,
    title: bare(s.title) || (r && r.name) || s.id,
    color: hex(e.key ? colorOf(r && r.color ? r.color : null).hex : GREY),
    manager: r && r.managerName ? r.managerName : '',
    asked: asked || '',
    hasAsked: Boolean(asked),
    line: st.line,
    tone: toneOf(st),
    age: ago(st.since, now),
    ...NO_SUMMARY,
    ...(st.col === 'done' && r && r.done ? endingOf(r, r.done, now) : {}),
    chips: chipsOf(s, r, sid),
    hasChips: false,
    go: `go:${s.id}`,
    goTip: s.hibernated ? 'ir para a aba (hibernada)' : 'ir para a aba',
    menu,
    showInput,
    input: `msg:${sid}`,
    clear: (ui.clears && ui.clears[sid]) || 0,
    hint: s.promptSuggestion ? `↵ ${s.promptSuggestion}` : 'mensagem para a sessão',
    send: `send:${sid}`,
    paste: `paste:${sid}`,
  };
}

/** The card of a done whose tab closed, or of a past day's done. */
function doneCardOf({ record: r, done, current }, open, now) {
  const sid = r.sessionId;
  return {
    id: `${sid}@${done.at}`,
    title: r.name || sid.slice(0, 8),
    color: hex(r.color ? colorOf(r.color).hex : GREY),
    manager: r.managerName || '',
    asked: r.asked || r.brief || '',
    hasAsked: Boolean(r.asked || r.brief),
    ...endingOf(r, done, now),
    chips: chipsOf(null, r, sid),
    hasChips: false,
    go: open ? `go:${open.id}` : `resume:${sid}`,
    goTip: open ? 'ir para a aba' : 'retomar a conversa',
    menu: current ? [...seenItem(r), { action: `reopen:${sid}`, label: 'reabrir', icon: 'undo' }] : [],
    showInput: false,
    input: '',
    clear: 0,
    hint: '',
    send: '',
    paste: '',
  };
}

/** The flags the library switches on: rfw has no test for an empty list. */
const flagged = (c) => ({ ...c, hasChips: c.chips.length > 0, hasMenu: c.menu.length > 0 });

const byRed = (a, b) => Number(b.st.red) - Number(a.st.red) || (b.st.since || 0) - (a.st.since || 0);

/**
 * The panel's data: the manager chips, the three columns and the editor state. [ui]: { filter (a root key), day
 * (a past day, or null for today), writing, clears }.
 */
function panel(links, sessions, store, ui = {}, now = Date.now()) {
  const all = look(links, sessions, store, now);
  const managers = rootManagers(links).filter(({ node }) => node.manager || links.children(links.byTab(node.tabId) || '').length);
  const filter = ui.filter && links.nodes[ui.filter] ? ui.filter : null;
  const inView = (root) => !filter || root === filter;
  const shown = all.filter((e) => onBoard(e) && inView(e.root));
  const you = shown.filter((e) => e.st.col === 'you').sort(byRed);
  const running = shown.filter((e) => e.st.col === 'running').sort((a, b) => (b.st.since || 0) - (a.st.since || 0));
  const today = dayOf(now);
  const day = ui.day && ui.day < today ? ui.day : today;
  const openBySid = new Map(all.filter((e) => e.s.sessionId).map((e) => [e.s.sessionId, e]));
  const onDay = store.doneOn(day);
  const older = day === today ? store.unseen().filter((d) => dayOf(d.done.at) < today) : [];
  const inColumn = (d) =>
    inView(rootOf(links, d.record.tabId, d.record.sessionId)) &&
    !(d.current && openBySid.has(d.record.sessionId) && openBySid.get(d.record.sessionId).st.col !== 'done');
  const late = older.some(inColumn);
  const dones = [...onDay, ...older].filter(inColumn).map((d) => {
    const e = openBySid.get(d.record.sessionId);
    return flagged(d.current && e ? cardOf(e, ui, now) : doneCardOf(d, e && e.s, now));
  });
  const fresh = day === today ? shown.filter((e) => e.st.code === 'proof').map((e) => flagged(cardOf(e, ui, now))) : [];
  dones.unshift(...fresh);
  const earlier = store.daysBefore(day)[0] || null;
  const red = (key) => all.filter((e) => e.root === key && e.st.col === 'you' && e.st.red).length;
  const boss = filter ? links.nodes[filter] : null;
  const bossOpen = boss && sessions.some((s) => s.id === boss.tabId && isOpen(s));
  return {
    managers: [
      { name: 'todas', color: hex(GREY), count: '', active: !filter, act: 'filter:' },
      ...managers.map(({ key, node }) => ({
        name: bare(node.name) || key,
        color: hex(colorOf(node.color).hex),
        count: red(key) ? String(red(key)) : '',
        active: filter === key,
        act: `filter:${key}`,
      })),
    ],
    boss: boss
      ? {
          show: true,
          go: bossOpen ? `go:${boss.tabId}` : `mresume:${filter}`,
          goLabel: bossOpen ? 'aba do gerente' : 'retomar o gerente',
          menu: [
            { action: `mrename:${filter}`, label: 'renomear o gerente', icon: 'edit' },
            { action: `mrelease:${filter}`, label: 'desfazer o gerente (soltar as abas)', icon: 'remove', red: true },
          ],
        }
      : { show: false, go: '', goLabel: '', menu: [] },
    cols: [
      {
        id: 'you',
        title: 'precisa de você',
        count: String(you.length),
        tone: you.some((e) => e.st.red) ? 'red' : 'faint',
        cards: you.map((e) => flagged(cardOf(e, ui, now))),
        empty: 'nada esperando você',
        nav: false,
      },
      {
        id: 'running',
        title: 'rodando',
        count: String(running.length),
        tone: 'accent',
        cards: running.map((e) => flagged(cardOf(e, ui, now))),
        empty: 'nada rodando',
        nav: false,
      },
      {
        id: 'done',
        title: day === today ? (late ? 'feito hoje e não vistos' : 'feito hoje') : `feito em ${dm(day)}`,
        count: String(dones.length),
        tone: 'green',
        cards: dones,
        empty: day === today ? 'nada feito hoje ainda' : 'nada feito nesse dia',
        nav: true,
        prev: 'day:prev',
        hasPrev: Boolean(earlier),
        next: 'day:next',
        hasNext: day !== today,
      },
    ],
  };
}

const DOT = { red: '#E5534B', yellow: '#EEC05A', accent: '#4FA3F7', green: '#6CC483', faint: GREY };

function sessionItem(links, e, depth, now) {
  const { s, st, key } = e;
  const roots = links.roots().filter((k) => !key || !links.subtree(key).includes(k));
  const sid = s.sessionId || `@${s.id}`;
  return {
    title: bare(s.title) || s.id,
    subtitle: st.line,
    subtitleTone: st.red ? undefined : 'faint',
    avatar: { plain: true, icon: 'dot', color: DOT[toneOf(st)], size: 16 },
    indent: depth,
    dim: st.col === 'done',
    meta: st.col === 'done' ? undefined : ago(st.since, now) || undefined,
    metaTone: st.red ? 'red' : undefined,
    action: `go:${s.id}`,
    menu: [
      ...(st.col === 'done'
        ? [{ action: `reopen:${sid}`, label: 'reabrir', icon: 'undo' }]
        : [{ action: `done:${sid}`, label: 'marcar como feito', icon: 'check' }]),
      { action: key ? `promote:${key}` : `manager:${s.id}`, label: 'tornar gerente', icon: 'star' },
      ...(roots.length
        ? [
            {
              action: 'noop',
              label: 'ligar ao gerente',
              icon: 'link',
              children: roots.map((k) => ({
                action: `link:${k}:${s.id}`,
                label: bare(links.nodes[k].name) || k,
                color: hex(colorOf(links.nodes[k].color).hex),
              })),
            },
          ]
        : []),
      ...(key ? [{ action: `unlink:${key}`, label: 'tirar da árvore', icon: 'remove' }] : []),
    ],
  };
}

const RANK = { red: 0, yellow: 1, accent: 2, green: 3 };
const rank = (e) => RANK[toneOf(e.st)];

/** The sidebar: each manager with its sessions (red first, then the rest, running, done), then the loose ones. */
function sidebar(links, sessions, store, now = Date.now()) {
  const all = look(links, sessions, store, now);
  const byKey = new Map(all.filter((e) => e.key).map((e) => [e.key, e]));
  const items = [];
  const walk = (key, depth) => {
    const node = links.nodes[key];
    const e = byKey.get(key);
    const kids = links.children(key);
    if (depth === 0 || kids.length || node.manager) {
      const under = links
        .subtree(key)
        .slice(1)
        .map((k) => byKey.get(k))
        .filter(Boolean);
      const red = under.filter((x) => x.st.col === 'you' && x.st.red).length;
      const parts = [
        red && `${red} precisa${red > 1 ? 'm' : ''} de você`,
        under.filter((x) => x.st.col === 'running').length && `${under.filter((x) => x.st.col === 'running').length} rodando`,
      ].filter(Boolean);
      items.push({
        title: bare(e ? e.s.title : node.name) || node.name,
        subtitle: e ? (e.st.col === 'you' && e.st.red ? e.st.line : parts.join(' · ') || 'parado') : 'aba fechada',
        subtitleTone: red || (e && e.st.red) ? 'red' : 'faint',
        avatar: { plain: true, icon: 'dot', color: colorOf(node.color).hex, size: 18 },
        strong: true,
        indent: depth,
        dim: !e,
        meta: red ? String(red) : undefined,
        metaTone: red ? 'red' : undefined,
        action: e ? `go:${e.s.id}` : `mresume:${key}`,
        actions: [{ action: `panel:${key}`, icon: 'stack', tooltip: 'painel' }],
        menu: [
          { action: `panel:${key}`, label: 'abrir no painel', icon: 'stack' },
          { action: `mrename:${key}`, label: 'renomear', icon: 'edit' },
          ...(depth > 0 ? [{ action: `unlink:${key}`, label: 'tirar da árvore', icon: 'remove' }] : []),
          { action: `mrelease:${key}`, label: 'desfazer o gerente', icon: 'remove', red: true },
        ],
      });
    } else if (e) items.push(sessionItem(links, e, depth, now));
    const sorted = kids.map((k) => ({ k, e: byKey.get(k) })).sort((a, b) => (a.e ? rank(a.e) : 9) - (b.e ? rank(b.e) : 9));
    for (const { k } of sorted) walk(k, depth + 1);
  };
  for (const k of links.roots()) walk(k, 0);
  const loose = all.filter((e) => !e.key).sort((a, b) => rank(a) - rank(b));
  const red = all.filter((e) => onBoard(e) && e.st.col === 'you' && e.st.red).length;
  const blocks = [
    {
      type: 'header',
      title: 'Sessões',
      actions: [
        { action: 'panel:', icon: 'stack', tooltip: 'painel' },
        { action: 'novo', icon: 'add', tooltip: 'novo gerente' },
      ],
    },
    { type: 'list', flat: true, items, empty: 'Nenhum gerente. Crie um no +, ou clique com o botão direito numa sessão abaixo e "tornar gerente".' },
  ];
  if (loose.length) {
    blocks.push({ type: 'section', text: 'outras sessões', count: loose.length });
    blocks.push({ type: 'list', flat: true, items: loose.map((e) => sessionItem(links, e, 0, now)) });
  }
  return { blocks, badge: red ? String(red) : '' };
}

module.exports = { look, panel, sidebar, onBoard, ago, rootOf, ending };
