'use strict';
// The "Relatórios" lane of the panel: one day of report lines, with the day's counts and resume on each line.

const reports = require('./reports');
const { ALL } = require('./cards');

const MAX_ROWS = 100;
const GOAL_CHARS = 140;
const REPLY_CHARS = 200;

function dayLabel(day, today) {
  const date = `${reports.weekday(day)} ${reports.dm(reports.msOfDay(day))}`;
  if (day === today) return `hoje · ${date}`;
  if (day === reports.shiftDay(today, -1)) return `ontem · ${date}`;
  return day.slice(0, 4) === today.slice(0, 4) ? date : `${date}/${day.slice(0, 4)}`;
}

function factsOf(line, day) {
  const out = [];
  const c = line.commits;
  if (c && c.hashes && c.hashes.length) {
    const unpushed = c.unpushed && c.unpushed.length ? ', não enviados' : '';
    out.push({ icon: 'commit', label: `${c.hashes.length} ${c.hashes.length === 1 ? 'commit' : 'commits'}${unpushed}`, act: '' });
  }
  (line.prs || []).forEach((p, i) => out.push({ icon: 'branch', label: reports.prText(p), act: `rpr:${day}:${line.id}:${i}` }));
  if (line.task) out.push({ icon: 'task', label: reports.taskText(line), act: '' });
  return out;
}

function rowOf(line, day) {
  const o = reports.OUTCOMES[line.outcome] || reports.OUTCOMES.legacy;
  const facts = factsOf(line, day);
  const resumed = (line.resumedAt || []).length ? `retomada ${line.resumedAt.map((at) => `${reports.dm(at)} ${reports.hm(at)}`).join(', ')}` : '';
  return {
    time: reports.hm(line.end),
    badge: reports.outcomeText(line),
    tone: o.tone,
    task: line.task ? `#${line.task.split('#')[1]}` : '',
    title: reports.titleOf(line),
    mark: line.mark || '',
    by: [line.by, line.manager && !line.by.includes(line.manager) ? `gerente ${line.manager}` : '', resumed].filter(Boolean).join(' · '),
    goal: line.goal ? reports.cut(line.goal, GOAL_CHARS) : '',
    hasGoal: Boolean(line.goal),
    reply: reports.cut(line.lastReply || line.note || '', REPLY_CHARS),
    hasReply: Boolean(line.lastReply || line.note),
    facts,
    hasFacts: facts.length > 0,
    canResume: Boolean(line.sessionId),
    resume: `reopen:${day}:${line.id}`,
  };
}

/** The empty lane in words; [others] lines of the day belong to other managers and are filtered out. */
function emptyText(today, others) {
  const base = today ? 'Nenhuma conversa deste gerente terminou hoje ainda.' : 'Nenhuma conversa deste gerente terminou nesse dia.';
  if (others) return `${base} ${others} de outros gerentes: veja em “todas”.`;
  return today ? 'Nenhuma conversa terminou hoje ainda.' : 'Nenhuma conversa terminou nesse dia.';
}

/** The lane's data for [day] (null is today), only the lines of the manager [current] unless it is ALL. */
function view(store, { day = null, current = ALL, now = Date.now() } = {}) {
  const today = reports.dayOf(now);
  const shown = day && day < today ? day : today;
  const all = store.readDay(shown);
  const lines = current === ALL ? all : all.filter((l) => l.root === current);
  const rows = lines.slice(0, MAX_ROWS).map((l) => rowOf(l, shown));
  const counts = reports.countsOf(lines).map((c) => ({ text: c.text, tone: (reports.OUTCOMES[c.outcome] || reports.OUTCOMES.legacy).tone }));
  return {
    title: 'Relatórios',
    count: String(lines.length),
    day: dayLabel(shown, today),
    prev: 'reports:prev',
    prevLabel: shown === today ? '‹ ontem' : '‹ dia anterior',
    next: 'reports:next',
    hasNext: shown < today,
    nextLabel: reports.shiftDay(shown, 1) === today ? 'hoje ›' : 'próximo dia ›',
    pick: 'reports:pick',
    counts,
    hasCounts: counts.length > 0,
    rows,
    isEmpty: rows.length === 0,
    empty: emptyText(shown === today, current === ALL ? 0 : all.length - lines.length),
    more: lines.length > MAX_ROWS ? `mostrando as ${MAX_ROWS} mais recentes de ${lines.length}` : '',
  };
}

/** The items of the day picker: every day with a report, newest first, with its counts. */
function pickItems(store, now = Date.now()) {
  const today = reports.dayOf(now);
  return store.days().map((day) => ({
    value: day,
    label: dayLabel(day, today),
    detail:
      reports
        .countsOf(store.readDay(day))
        .map((c) => c.text)
        .join(' · ') || 'nenhuma',
  }));
}

module.exports = { view, pickItems, dayLabel };
