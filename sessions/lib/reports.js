'use strict';
// How a conversation ended, from facts: the live draft the hooks keep, the outcome table and the day's markdown.

const path = require('path');
const { plain, split } = require('./cards');
const { concluded, ownedPrs, unwrap } = require('./state');

const GOAL_CHARS = 500;
const TEXT_CHARS = 300;
const PROMPT_CHARS = 4000;
const ERROR_CHARS = 160;
/** Prompts Claude Code writes itself (a background task ending, an agent message): not something you asked. */
const MACHINE = /^\s*<(?:task-notification|agent-message)\b/;
/** A question sessions_ask_manager typed into the manager: the PRs in it belong to the session that asked. */
const FRAMED = /^\s*\[sessions\] /;
const PULL = /^https:\/\/github\.com\/[^/]+\/[^/]+\/pull\/\d+/;

const OUTCOMES = {
  done: { label: 'concluiu', tone: 'green' },
  closed: { label: 'encerrada por você', tone: 'faint' },
  stopped: { label: 'parou sem concluir', tone: 'yellow' },
  interrupted: { label: 'interrompida', tone: 'red' },
  reboot: { label: 'interrompida pelo reboot', tone: 'red' },
  crash: { label: 'crash', tone: 'red' },
  legacy: { label: 'fechada', tone: 'faint' },
};
const COUNT_ORDER = ['done', 'closed', 'stopped', 'interrupted', 'crash', 'legacy'];
const TASK_STATES = {
  NOT_STARTED: 'não iniciada',
  STARTED: 'iniciada',
  PAUSED: 'pausada',
  FINISHED: 'finalizada',
  PENDING: 'pendente',
  CANCELED: 'cancelada',
  REQUESTED: 'solicitada',
};
const PR_STATES = { OPEN: 'aberto', MERGED: 'mergeado', CLOSED: 'fechado' };

/** SessionEnd reasons where the user ended the conversation; any other reason is the process dying. */
const CLEAN_END = new Set(['clear', 'resume', 'logout', 'prompt_input_exit']);
/** A tool running is a turn running (an auto-compact can show the tab "ready" mid-turn). */
const IN_TURN = new Set(['UserPromptSubmit', 'PreToolUse', 'PostToolUse']);
const turnEnded = (name, p) =>
  name === 'Stop' || name === 'StopFailure' || (name === 'PostToolUseFailure' && Boolean(p.is_interrupt)) || (name === 'SessionEnd' && CLEAN_END.has(p.reason));

const oneLine = (text) => plain(text).replace(/\s+/g, ' ').trim();
const cut = (text, n) => {
  const t = oneLine(text);
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

/** What the session is doing now, from a PreToolUse payload. */
function toolLine(payload) {
  const name = (payload && payload.tool_name) || '';
  const input = (payload && payload.tool_input) || {};
  if (input.description) return String(input.description);
  if (input.file_path) return `${name} ${path.basename(String(input.file_path))}`;
  if (name === 'Bash' && input.command) return String(input.command).split('\n')[0].slice(0, 100);
  return name;
}

function draftOf({ sessionId, tabId = null, name = '', cwd = '', branch = '' }, now) {
  return {
    v: 2,
    sessionId,
    tabId,
    name,
    cwd,
    branch,
    start: now,
    lastEventAt: now,
    turns: 0,
    busy: false,
    goal: '',
    lastPrompt: '',
    lastReply: '',
    lastTool: null,
    tokens: 0,
    prs: [],
    task: null,
    commits: null,
  };
}

/** Folds one hook into the draft ([byUser] false: a prompt you did not type keeps the one you did); true when the change is worth persisting now (a turn opened or closed). */
function applyHook(draft, name, p, now, { byUser = true } = {}) {
  draft.lastEventAt = now;
  const wasBusy = draft.busy;
  if (name === 'UserPromptSubmit') {
    const text = oneLine(unwrap(p.prompt));
    if (text) {
      if (!MACHINE.test(p.prompt)) {
        if (!draft.goal) draft.goal = cut(text, GOAL_CHARS);
        if (byUser || !draft.lastPrompt) draft.lastPrompt = cut(text, TEXT_CHARS);
        if (byUser) delete draft.resumedFrom;
        draft.fullPrompt = plain(p.prompt).trim().slice(0, PROMPT_CHARS);
        if (!FRAMED.test(p.prompt)) addPrs(draft, urlsIn(p.prompt), true);
      }
      draft.promptAt = now;
      draft.turns = (draft.turns || 0) + 1;
    }
    delete draft.error;
  }
  if (name === 'Stop') {
    draft.stopAt = now;
    delete draft.error;
  }
  if (name === 'StopFailure') {
    draft.stopAt = now;
    draft.error = { text: cut(p.error || p.message || '', ERROR_CHARS), at: now };
  }
  if (name === 'PreToolUse') draft.lastTool = { name: p.tool_name || '', line: toolLine(p), at: now };
  const created = name === 'PostToolUse' && addPrs(draft, createdPrs(p), true);
  if (name === 'SessionEnd') draft.endReason = p.reason || 'other';
  else if (IN_TURN.has(name)) delete draft.endReason;
  if (IN_TURN.has(name)) draft.busy = true;
  else if (turnEnded(name, p)) draft.busy = false;
  return name !== 'PreToolUse' && name !== 'PostToolUse' ? true : created || draft.busy !== wasBusy;
}

/** The PR links of a reply, added to the draft without repeating (compare links are not PRs); [own] marks them as the conversation's own. */
function addPrs(draft, links, own = false) {
  const byUrl = new Map(draft.prs.map((p) => [p.url, p]));
  let changed = false;
  for (const l of links || []) {
    const m = String(l.url || '').match(PULL);
    if (!m) continue;
    const was = byUrl.get(m[0]);
    if (was) {
      if (own && !was.own) {
        was.own = true;
        changed = true;
      }
      continue;
    }
    const pr = { url: m[0], label: l.label || m[0].replace('https://github.com/', ''), state: null, ...(own ? { own: true } : {}) };
    byUrl.set(m[0], pr);
    draft.prs.push(pr);
    changed = true;
  }
  return changed;
}

const PULLS = /https:\/\/github\.com\/[^/\s]+\/[^/\s]+\/pull\/\d+/g;
const urlsIn = (text) => [...new Set(String(text || '').match(PULLS) || [])].map((url) => ({ url }));
const CREATES_PR = /\bgh\s+pr\s+create\b/;

/** The PRs a tool call created: `gh pr create` in a Bash command, or a create_pull_request tool, with the URL in its output. */
function createdPrs(p) {
  const input = p.tool_input || {};
  const creates = (p.tool_name === 'Bash' && CREATES_PR.test(String(input.command || ''))) || /create_pull_request$/.test(String(p.tool_name || ''));
  if (!creates) return [];
  const out = p.tool_response;
  return urlsIn(typeof out === 'string' ? out : JSON.stringify(out || ''));
}

/** Closed by someone (tab, panel, manager, cleanup, /clear): done, stopped or closed by the task and PR facts. */
function closedOutcome({ prs = [], task = null, branch = '' }) {
  if (concluded({ prs, task, branch })) return 'done';
  const open = ownedPrs({ prs, branch }).some((p) => p.state === 'OPEN');
  if (open || (task && task.state === 'STARTED')) return 'stopped';
  return 'closed';
}

/** The process died: a boot newer than the last event is a reboot; otherwise mid-turn is interrupted and idle a crash. */
function deathOf(draft, btime) {
  const midTurn = Boolean(draft.busy);
  if (btime && btime > (draft.lastEventAt || 0)) return { outcome: 'reboot', midTurn, rebootAt: btime };
  return { outcome: midTurn ? 'interrupted' : 'crash', midTurn };
}

const pad = (n) => String(n).padStart(2, '0');
const dayOf = (ms) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const msOfDay = (day) => {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(y, m - 1, d).getTime();
};
const shiftDay = (day, by) => {
  const [y, m, d] = day.split('-').map(Number);
  return dayOf(new Date(y, m - 1, d + by).getTime());
};
const hm = (ms) => {
  const d = new Date(ms);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const dm = (ms) => {
  const d = new Date(ms);
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}`;
};
const WEEKDAYS = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];
const weekday = (day) => WEEKDAYS[new Date(msOfDay(day)).getDay()];

function lineOf(draft, { end, outcome, midTurn = false, rebootAt = null, by = '' }) {
  return {
    id: `${draft.sessionId || draft.tabId || 'x'}.${end}`,
    end,
    outcome,
    midTurn,
    rebootAt,
    by,
    sessionId: draft.sessionId || null,
    tabId: draft.tabId || null,
    name: draft.name || '',
    task: draft.task ? draft.task.number : null,
    taskState: draft.task ? draft.task.state || null : null,
    manager: draft.manager || '',
    mark: draft.mark || '',
    color: draft.color || null,
    key: draft.key || null,
    root: draft.root || null,
    isManager: Boolean(draft.isManager),
    inTree: Boolean(draft.inTree),
    cwd: draft.cwd || '',
    branch: draft.branch || '',
    goal: draft.goal || '',
    lastPrompt: draft.lastPrompt || '',
    lastReply: draft.lastReply || '',
    lastTool: draft.lastTool || null,
    commits: draft.commits || null,
    prs: (draft.prs || []).map((p) => ({ ...p })),
    start: draft.start || null,
    turns: draft.turns || 0,
    tokens: draft.tokens || 0,
    resumedAt: [],
    ...(draft.note ? { note: draft.note } : {}),
  };
}

function outcomeText(line) {
  if (line.outcome === 'reboot') return `interrompida pelo reboot, ${line.midTurn ? 'no meio do turno' : 'ociosa'}`;
  if (line.outcome === 'interrupted') return 'interrompida no meio do turno';
  if (line.outcome === 'closed' && /^gerente\b/.test(line.by || '')) return 'encerrada pelo gerente';
  return (OUTCOMES[line.outcome] || OUTCOMES.legacy).label;
}

/** "concluiu 3 · parou sem concluir 1 · interrompida 4 (reboot 12:39)": reboots count as interrupted. */
function countsOf(lines) {
  const n = {};
  const reboots = new Set();
  for (const l of lines) {
    const k = l.outcome === 'reboot' ? 'interrupted' : OUTCOMES[l.outcome] ? l.outcome : 'legacy';
    n[k] = (n[k] || 0) + 1;
    if (l.outcome === 'reboot' && l.rebootAt) reboots.add(hm(l.rebootAt));
  }
  return COUNT_ORDER.filter((k) => n[k]).map((k) => ({
    outcome: k,
    n: n[k],
    text: `${OUTCOMES[k].label} ${n[k]}${k === 'interrupted' && reboots.size ? ` (reboot ${[...reboots].sort().join(', ')})` : ''}`,
  }));
}

function duration(ms) {
  const min = Math.max(0, Math.round(ms / 60000));
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${pad(min % 60)}`;
}

function tokensText(n) {
  if (!n) return '';
  if (n >= 1e6) return `${(n / 1e6).toFixed(1).replace('.', ',').replace(/,0$/, '')} M tokens`;
  if (n >= 1e3) return `${Math.round(n / 1e3)} mil tokens`;
  return `${n} tokens`;
}

function commitsText(c) {
  if (!c || !c.hashes || !c.hashes.length) return '—';
  const shown = c.hashes.slice(0, 5).join(', ');
  const more = c.hashes.length > 5 ? `, +${c.hashes.length - 5}` : '';
  const out = c.unpushed && c.unpushed.length;
  const tail = !out ? '' : out === c.hashes.length ? ', não enviados' : `, ${out} não ${out === 1 ? 'enviado' : 'enviados'}`;
  return `${c.hashes.length} (${shown}${more})${tail}`;
}

const prText = (p) => `${p.label}${PR_STATES[p.state] ? ` (${PR_STATES[p.state]})` : ''}`;
const taskText = (line) => (line.task ? `${line.task}${TASK_STATES[line.taskState] ? ` (${TASK_STATES[line.taskState]})` : ''}` : '—');

function tabText(line) {
  const tag = line.inTree ? (line.isManager ? '[G] ' : '[S] ') : '';
  return `${tag}${line.name || '—'}`;
}

/** The title of a line: the task, then the tab name without it. */
const titleOf = (line) => split(line.name || '', line.task) || line.name || line.sessionId || '—';

function timesText(line) {
  const start = line.start ? `início ${dayOf(line.start) === dayOf(line.end) ? hm(line.start) : `${dm(line.start)} ${hm(line.start)}`}` : '';
  return [
    start,
    `fim ${hm(line.end)}`,
    line.start ? duration(line.end - line.start) : '',
    line.turns ? `${line.turns} ${line.turns === 1 ? 'turno' : 'turnos'}` : '',
    tokensText(line.tokens),
  ]
    .filter(Boolean)
    .join(' · ');
}

function section(line) {
  const head = [line.mark, line.task, titleOf(line)].filter(Boolean).join(' ');
  const tool = line.lastTool;
  const bullets = [
    `gerente: ${line.manager || '—'} · aba: ${tabText(line)} · sessionId: ${line.sessionId ? `${line.sessionId.slice(0, 8)}…` : '—'}`,
    `pasta: ${line.cwd || '—'} · branch: ${line.branch || '—'}`,
    `objetivo: ${line.goal || '—'}`,
    `último pedido: ${line.lastPrompt || '—'}`,
    `última ação: ${tool ? `${[tool.name, tool.line && tool.line !== tool.name ? tool.line : ''].filter(Boolean).join(' · ')} (${hm(tool.at)})` : '—'}`,
    `última resposta: ${line.lastReply ? `"${line.lastReply}"` : '—'}`,
    `commits: ${commitsText(line.commits)}`,
    `PRs: ${line.prs && line.prs.length ? line.prs.map(prText).join(', ') : '—'}`,
    `task: ${taskText(line)}`,
    timesText(line),
    ...(line.note ? [`cartão: ${line.note}`] : []),
    ...(line.resumedAt && line.resumedAt.length ? [`retomada: ${line.resumedAt.map((at) => `${dm(at)} ${hm(at)}`).join(', ')}`] : []),
  ];
  return [`## ${hm(line.end)} · ${head} — ${outcomeText(line)}`, ...bullets.map((b) => `- ${b}`)].join('\n');
}

/** The day's markdown: header with the counts, then one section per end, newest first. */
function render(day, lines) {
  const sorted = [...lines].sort((a, b) => b.end - a.end);
  const counts = countsOf(sorted)
    .map((c) => c.text)
    .join(' · ');
  return [`# Sessões · ${day} (${weekday(day)})`, counts || 'nenhuma conversa terminou', '', ...sorted.map((l) => `${section(l)}\n`)].join('\n');
}

module.exports = {
  OUTCOMES,
  TASK_STATES,
  PR_STATES,
  CLEAN_END,
  IN_TURN,
  turnEnded,
  toolLine,
  draftOf,
  applyHook,
  addPrs,
  closedOutcome,
  deathOf,
  lineOf,
  outcomeText,
  countsOf,
  render,
  titleOf,
  commitsText,
  prText,
  taskText,
  cut,
  dayOf,
  msOfDay,
  shiftDay,
  weekday,
  hm,
  dm,
  TEXT_CHARS,
};
