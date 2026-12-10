'use strict';
// "Fechar abas paradas": one criterion, a tab waiting on you (Sua vez) for more than N days. Every one is listed and
// picked, except a red reason, a manager with open sessions below and a turn cut in the middle. Each one closed goes to the reports.

const { bare, isOpen } = require('./links');
const { taskOf, split, plain, agentsOf } = require('./cards');
const { stateOf, PROMPT } = require('./state');

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;
const DAYS = [1, 3, 7];
const DEFAULT_DAYS = 3;

/** The setting's value as one of the offered choices. */
const daysOf = (value) => {
  const n = Number(value);
  return DAYS.includes(n) ? n : DEFAULT_DAYS;
};
const daysText = (n) => `${n} ${n === 1 ? 'dia' : 'dias'}`;

/**
 * A Claude tab nobody is looking at, with no background work and no live prompt (closing it would drop the pending call);
 * with [within] (one manager's tabs), only those.
 */
const eligible = (s, within) =>
  s.kind === 'claude' &&
  Boolean(s.sessionId) &&
  !s.focused &&
  !s.onScreen &&
  !agentsOf(s) &&
  !s.needsYou &&
  !PROMPT.has(s.status) &&
  (!within || within.has(s.id));

/**
 * When the conversation last moved: its transcript, its reply, its last Stop or error. Not the draft's own clock, which a
 * plugin restart resets for every tab.
 */
function lastMove(s, touched) {
  const f = s.facts || {};
  return Math.max(touched(s) || 0, (s.reply && s.reply.at) || 0, f.stopAt || 0, (f.error && f.error.at) || 0);
}

function age(ms) {
  const h = Math.floor(ms / HOUR);
  return h < 24 ? `${h} h` : `${Math.floor(h / 24)} d`;
}

/** What the row says: why it waits, the last reply for a plain end of turn, or why it stays unpicked. */
function subOf(st, s, { boss, midTurn, node }) {
  if (boss) return 'gerente com sessões abertas embaixo';
  if (midTurn) return 'parou no meio do turno';
  if (st.state === 'ended') return 'a conversa já terminou';
  const reply = s.reply && s.reply.text ? plain(s.reply.text).replace(/\s+/g, ' ').trim().slice(0, 140) : '';
  if (st.reason.code === 'turn' && reply) return `última resposta: “${reply}”`;
  if (st.reason.code === 'turn' && node && node.manager) return 'gerente';
  return st.reason.text;
}

/**
 * The tabs in Sua vez for more than [days] days (and the open tabs whose conversation already ended), the longest first;
 * [touched] says when the transcript last changed.
 */
function candidates(links, sessions, { days = DEFAULT_DAYS, now = Date.now(), touched = () => null, within = null } = {}) {
  const out = [];
  const byId = new Map(sessions.map((s) => [s.id, s]));
  const leads = (key) =>
    links
      .subtree(key)
      .slice(1)
      .some((k) => {
        const t = byId.get(links.nodes[k].tabId);
        return Boolean(t && isOpen(t));
      });
  for (const s of sessions.filter((x) => eligible(x, within))) {
    const st = stateOf(s, now);
    if (st.state === 'running') continue;
    const at = lastMove(s, touched) || Date.parse(s.startedAt) || 0;
    if (!at || now - at <= days * DAY) continue;
    const key = links.byTab(s.id);
    const node = key ? links.nodes[key] : null;
    const boss = Boolean(key && leads(key));
    const midTurn = Boolean(node && node.busy);
    const red = st.state === 'yours' && st.reason.red;
    const name = bare((node && node.name) || s.title) || s.id;
    const task = taskOf({ title: name, branch: s.branch }) || '';
    out.push({
      tabId: s.id,
      key,
      task,
      title: split(name, task),
      sub: subOf(st, s, { boss, midTurn, node }),
      hold: red || boss || midTurn,
      red,
      idleMs: now - at,
      age: age(now - at),
    });
  }
  return out.sort((a, b) => b.idleMs - a.idleMs);
}

/** What comes picked, and what "all" picks: all but the ones held (red reason, manager with open sessions, cut mid-turn). */
const defaults = (list) => new Set(list.filter((c) => !c.hold).map((c) => c.tabId));

/** The modal's data. [picked] are the picked tabIds. */
function view(list, picked, days = DEFAULT_DAYS) {
  const on = list.filter((c) => picked.has(c.tabId));
  const left = list.length - on.length;
  return {
    criterion: `Sua vez há mais de ${daysText(days)}`,
    note: 'O prazo muda nas configurações do plugin. As que têm motivo vermelho, os gerentes com sessões abertas e as cortadas no meio do turno vêm desmarcadas.',
    all: list.some((c) => !c.hold) && list.every((c) => c.hold || picked.has(c.tabId)),
    allLabel: `${list.length} ${list.length === 1 ? 'aba' : 'abas'}`,
    items: list.map((c) => ({ ...c, checked: picked.has(c.tabId), act: `clean-pick:${c.tabId}` })),
    isEmpty: list.length === 0,
    empty: `Nenhuma aba em Sua vez há mais de ${daysText(days)}.`,
    summary: `${on.length} ${on.length === 1 ? 'marcada' : 'marcadas'} · ${left === 1 ? 'fica 1 aberta' : `ficam ${left} abertas`}`,
    run: on.length ? `Fechar ${on.length} e guardar nos relatórios` : 'Nada marcado',
    canRun: on.length > 0,
  };
}

/** The sidebar and panel line: how many wait past the limit. */
function sidebarLine(count, days = DEFAULT_DAYS) {
  return count ? `${count} ${count === 1 ? 'parada' : 'paradas'} há mais de ${daysText(days)}` : '';
}

module.exports = { DAYS, DEFAULT_DAYS, daysOf, eligible, candidates, defaults, view, sidebarLine };
