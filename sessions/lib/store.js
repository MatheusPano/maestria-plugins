'use strict';
// One record per Claude conversation, keyed by its sessionId (stable across Maestria restarts and reboots, unlike the
// tabId): what you asked, the turn, the PRs and task it owns, the images it made and its done (ADR-0014).

const fs = require('fs');
const path = require('path');
const { bare } = require('./links');
const { cut, oneLine, unwrap, proofsOf, RESTING } = require('./state');

const KEEP_MS = 14 * 24 * 3600 * 1000;
const SAVE_MS = 500;
const FACTS_MS = 60 * 1000;
const IMAGES = 12;
const PAST = 20;
const TEAM = 40;
const REPLY_HEAD = 8000;
const REPLY_TAIL = 4000;
const TEXT_CHARS = 300;

/** Prompts Claude Code writes itself (a background task ending, an agent message): nobody asked them. */
const MACHINE = /^\s*<(?:task-notification|agent-message)\b/;
/** A question sessions_ask_manager typed into the manager: the PRs in it belong to the session that asked. */
const FRAMED = /^\s*\[sessions\] /;
const PULLS = /https:\/\/github\.com\/[^/\s]+\/[^/\s]+\/pull\/\d+/g;
const CREATES_PR = /\bgh\s+pr\s+create\b/;
const TASK_IN_NAME = /\b(TASK|BUG)#(\d+)/i;
const TASK_START = /\bwtask\.py\s+start\s+--task\s+["']?(?:(TASK|BUG)#)?(\d+)(?![\w-])/i;
const SHOT = /\b(?:grim|scrot|maim|gnome-screenshot|spectacle|flameshot|screencapture)\b/;
const IMAGE_PATHS = /(?:^|[\s'"=:(])(\/[^\s'"()]+\.(?:png|jpe?g|webp))\b/gi;
const IMAGE_FILE = /\.(?:png|jpe?g|webp)$/i;

const IN_TURN = new Set(['UserPromptSubmit', 'PreToolUse', 'PostToolUse']);
/** gh failing on a PR this long is no hiccup: it cannot read it. */
const UNREADABLE_MS = 15 * 60 * 1000;
/** The "Run anyway?" of a blocked call is gone: answered, or its process ended. */
const UNBLOCKS = new Set(['UserPromptSubmit', 'PreToolUse', 'SessionStart', 'SessionEnd']);
/** SessionEnd reasons where the user ended the conversation; any other reason is the process dying. */
const CLEAN_END = new Set(['clear', 'resume', 'logout', 'prompt_input_exit']);
const turnEnded = (name, p) =>
  name === 'Stop' || name === 'StopFailure' || (name === 'PostToolUseFailure' && Boolean(p.is_interrupt)) || (name === 'SessionEnd' && CLEAN_END.has(p.reason));

/** The subagents a Stop says are still running. */
const runningAgents = (p) => (p.background_tasks || []).filter((t) => t.type === 'subagent' && t.status === 'running').map((t) => t.id);

const pad = (n) => String(n).padStart(2, '0');
const dayOf = (ms) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const shiftDay = (day, by) => {
  const [y, m, d] = day.split('-').map(Number);
  return dayOf(new Date(y, m - 1, d + by).getTime());
};

const urlsIn = (text) => [...new Set(String(text || '').match(PULLS) || [])];
const outputOf = (p) => (typeof p.tool_response === 'string' ? p.tool_response : JSON.stringify(p.tool_response || ''));

/** What the session is doing, from a PreToolUse payload. */
function toolLine(p) {
  const name = (p && p.tool_name) || '';
  const input = (p && p.tool_input) || {};
  if (input.description) return cut(input.description, 120);
  if (input.file_path) return `${name} ${path.basename(String(input.file_path))}`;
  if (name === 'Bash' && input.command) return cut(String(input.command).split('\n')[0], 120);
  return name.replace(/^mcp__[^_]+(?:_[^_]+)*__/, '') || 'pensando';
}

/** The PRs a tool call created: `gh pr create` or a create_pull_request tool, with the URL in its output. */
function createdPrs(p) {
  const input = p.tool_input || {};
  const creates = (p.tool_name === 'Bash' && CREATES_PR.test(String(input.command || ''))) || /create_pull_request$/.test(String(p.tool_name || ''));
  return creates ? urlsIn(outputOf(p)) : [];
}

/** The Wiboor task a tool call started: `wtask.py start --task N` or a set_task_status tool asked to start it. */
function startedTask(p) {
  const input = p.tool_input || {};
  if (p.tool_name === 'Bash') {
    const m = String(input.command || '').match(TASK_START);
    return m ? `${m[1] ? m[1].toUpperCase() : ''}#${m[2]}` : null;
  }
  if (/set_task_status$/.test(String(p.tool_name || '')) && /start|inici/i.test(String(input.status || input.state || ''))) {
    const m = String(input.task || input.taskNumber || input.id || '').match(/^(?:(TASK|BUG)#)?(\d+)$/i);
    return m ? `${m[1] ? m[1].toUpperCase() : ''}#${m[2]}` : null;
  }
  return null;
}

/** The image files a tool call made: a screenshot command's output paths, or an image the session wrote. */
function imagesOf(p) {
  const input = p.tool_input || {};
  if (input.file_path && IMAGE_FILE.test(String(input.file_path)) && /^(Write|.*screenshot.*)$/i.test(String(p.tool_name || '')))
    return [String(input.file_path)];
  const command = p.tool_name === 'Bash' ? String(input.command || '') : '';
  const shot = SHOT.test(command) || /screenshot/i.test(String(p.tool_name || ''));
  if (!shot) return [];
  const text = `${command} ${JSON.stringify(input)}`;
  return [...new Set([...text.matchAll(IMAGE_PATHS)].map((m) => m[1]))];
}

/** A reply to keep: a very long one loses its middle, never how it opens or ends. */
const clip = (text) => (text.length > REPLY_HEAD + REPLY_TAIL ? `${text.slice(0, REPLY_HEAD)}\n\n[…]\n\n${text.slice(-REPLY_TAIL)}` : text);

const blank = (sessionId, start) => ({
  sessionId,
  start,
  tabId: null,
  name: '',
  cwd: '',
  branch: '',
  color: null,
  managerName: '',
  isManager: false,
  asked: '',
  brief: '',
  busy: false,
  agents: [],
  team: [],
  lastEventAt: start,
  turnAt: 0,
  promptAt: 0,
  stopAt: 0,
  reply: '',
  replyAt: 0,
  lastTool: '',
  blocked: '',
  error: null,
  prs: [],
  task: null,
  images: [],
  done: null,
  past: [],
  ignore: [],
  seenAt: start,
});

class Store {
  /** [file] the JSON on disk; [links]() the manager tree; [readReply](sessionId, cwd) the transcript's last reply; [readAgent](sessionId, cwd, id) a subagent's file. */
  constructor({ file, links = () => null, readReply = () => null, readAgent = () => null, now = Date.now, changed = () => {}, log = () => {} }) {
    Object.assign(this, { file, links, readReply, readAgent, now, changed, log });
    this.records = {};
    this.timer = null;
    this.factsAt = new Map();
    this.load();
  }

  load() {
    try {
      const j = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      this.records = j && j.records && typeof j.records === 'object' ? j.records : {};
      if (!(j && j.v >= 2)) this.upgrade();
      return;
    } catch (e) {
      if (e.code !== 'ENOENT') this.log('sessions.json unreadable, starting empty:', e.message);
    }
    this.records = {};
    if (this.importDrafts()) this.save();
  }

  /** Once, when sessions.json does not exist yet: the live drafts of the 3.x reports give each conversation its start, PRs and task. */
  importDrafts() {
    let drafts;
    try {
      drafts = JSON.parse(fs.readFileSync(path.join(path.dirname(this.file), 'reports', 'live.json'), 'utf8')).drafts || {};
    } catch {
      return false;
    }
    for (const d of Object.values(drafts)) {
      if (!d || !d.sessionId) continue;
      const r = blank(d.sessionId, Number(d.start) || this.now());
      Object.assign(r, {
        name: d.name || '',
        cwd: d.cwd || '',
        branch: d.branch || '',
        asked: d.lastPrompt || '',
        brief: d.goal || '',
        busy: Boolean(d.busy),
        lastEventAt: Number(d.lastEventAt) || r.start,
        reply: d.lastReply || '',
        replyAt: Number(d.replyAt) || 0,
        prs: (d.prs || [])
          .filter((p) => p && p.url)
          .map((p) => ({ url: p.url, state: p.state || null, ...(p.own ? { own: true } : {}), ...(p.head ? { head: p.head } : {}) })),
        task: d.task && d.task.number ? { number: d.task.number, state: d.task.state || null } : null,
      });
      this.records[r.sessionId] = r;
    }
    return Object.keys(this.records).length > 0;
  }

  /** Once, from a v1 file: it did not track what was seen, so the dones before the last day with one count as seen; and it cut the start of a long reply. */
  upgrade() {
    for (const r of Object.values(this.records)) {
      const whole = r.done && (r.reply || '').length >= REPLY_TAIL && this.readReply(r.sessionId, r.cwd);
      if (whole && whole.text) r.reply = clip(whole.text);
    }
    const last = this.daysBefore(dayOf(this.now()))[0] || '';
    for (const r of Object.values(this.records)) if (r.done && (r.done.by === 'you' || dayOf(r.done.at) < last)) r.done.seen = this.now();
    this.save();
  }

  save() {
    if (this.timer) return;
    this.timer = setTimeout(() => this.flush(), SAVE_MS);
    if (this.timer.unref) this.timer.unref();
  }

  flush() {
    clearTimeout(this.timer);
    this.timer = null;
    const tmp = `${this.file}.tmp`;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(tmp, JSON.stringify({ v: 2, records: this.records }));
      fs.renameSync(tmp, this.file);
    } catch (e) {
      this.log('sessions.json not saved:', e.message);
    }
  }

  get(sessionId) {
    return (sessionId && this.records[sessionId]) || null;
  }

  /** The record of the conversation [sessionId], created with [s] (its tab) for a new one. */
  ensure(sessionId, s = null) {
    let r = this.records[sessionId];
    if (!r) {
      r = blank(sessionId, this.startFor(s, sessionId));
      this.records[sessionId] = r;
    }
    if (s) this.sync(r, s);
    return r;
  }

  /** The tab's start, unless another conversation had that tab (a /clear, a resume in it): then now. */
  startFor(s, sessionId) {
    const now = this.now();
    const at = Date.parse(s && s.startedAt);
    const reused = s && Object.values(this.records).some((r) => r.tabId === s.id && r.sessionId !== sessionId);
    return !reused && Number.isFinite(at) && at < now ? at : now;
  }

  sync(r, s) {
    const links = this.links();
    const key = links && links.byTab(s.id);
    const node = key && links.nodes[key];
    const top = node && links.nodes[links.rootOf(key)];
    r.tabId = s.id;
    r.name = bare(s.title) || r.name;
    r.cwd = s.cwd || r.cwd;
    r.branch = s.branch || '';
    r.color = node ? node.color : null;
    r.managerName = top && top !== node ? bare(top.name) : '';
    r.isManager = Boolean(node && node.manager);
    r.seenAt = this.now();
    const named = `${r.name} ${r.branch}`.match(TASK_IN_NAME);
    if (named && !(r.task && r.task.started)) {
      const number = `${named[1].toUpperCase()}#${named[2]}`;
      if (!r.task || r.task.number !== number) r.task = { number, state: null };
    }
  }

  /** The open Claude tabs of [sessions]: every conversation gets its record, up to date with its tab. */
  see(sessions) {
    for (const s of sessions)
      if (s.kind === 'claude' && s.sessionId && (!s.exited || s.hibernated)) {
        const r = this.ensure(s.sessionId, s);
        this.settleTeam(r);
        if (s.hibernated) this.cutTeam(r);
      }
    this.save();
  }

  /** A hook of the tab [s] (null when the list does not have it yet); [byUser] is false for a prompt the plugin or a manager typed. */
  hook(name, payload, s, { byUser = true } = {}) {
    const p = payload || {};
    const sessionId = p.session_id || (s && s.sessionId);
    if (!sessionId || (name === 'SessionEnd' && !this.records[sessionId])) return null;
    const r = this.ensure(sessionId, s);
    const now = this.now();
    if (!r.cwd && p.cwd) r.cwd = p.cwd;
    r.lastEventAt = now;
    if (name === 'UserPromptSubmit') this.prompt(r, p, byUser);
    if (name === 'Stop' || name === 'StopFailure') {
      r.stopAt = now;
      r.error = name === 'StopFailure' ? { text: cut(p.error || p.message || '', 160), at: now } : null;
      const read = this.readReply(sessionId, r.cwd);
      r.blocked = name === 'Stop' && read && read.blocked ? toolLine(read.blocked) : '';
      const text = p.last_assistant_message || (read && read.text) || '';
      if (text) {
        const reply = clip(String(text));
        if (r.done && reply !== r.reply) delete r.done.seen;
        r.reply = reply;
        r.replyAt = now;
      }
      this.addPrs(r, urlsIn(text), false);
      if (read && read.links)
        this.addPrs(
          r,
          read.links.map((l) => l.url),
          false,
        );
      this.factsAt.delete(sessionId);
    }
    if (name === 'PreToolUse') {
      r.lastTool = toolLine(p);
      const task = startedTask(p);
      if (task) {
        const number = task.startsWith('#') ? `TASK${task}` : task;
        if (!(r.task && r.task.started && r.task.number === number))
          r.task = { number, state: null, started: true, ...(task.startsWith('#') ? { ref: task } : {}) };
      }
    }
    if (name === 'PostToolUse') {
      if (this.addPrs(r, createdPrs(p), true)) this.factsAt.delete(sessionId);
      for (const file of imagesOf(p)) r.images = [...r.images.filter((x) => x !== file), file].slice(-IMAGES);
    }
    if (p.agent_id) this.agent(r, name, p);
    else {
      r.turnAt = now;
      if (UNBLOCKS.has(name)) r.blocked = '';
      if (IN_TURN.has(name)) r.busy = true;
      if (turnEnded(name, p)) r.busy = false;
      if (name === 'Stop') r.agents = runningAgents(p);
      if (name === 'SessionEnd' && !r.busy) r.agents = [];
      if (name === 'Stop') this.keepTeam(r);
      if (name === 'SessionEnd' || (name === 'SessionStart' && p.source !== 'compact')) this.cutTeam(r);
    }
    this.save();
    return r;
  }

  /** A hook of the subagent [id]: at work from its first tool call until it stops. */
  agent(r, name, p) {
    const id = p.agent_id;
    const others = (r.agents || []).filter((x) => x !== id);
    if (name === 'PreToolUse') r.agents = [...others, id];
    if (name === 'SubagentStop') r.agents = others;
    if (name !== 'PreToolUse' && name !== 'SubagentStop') return;
    let since = this.now();
    if (name === 'SubagentStop' && !(r.team || []).some((x) => x.id === id)) {
      const file = this.readAgent(r.sessionId, r.cwd, id);
      if (!file) return;
      since = file.startedAt || since;
    }
    const a = this.member(r, id, p.agent_type, since);
    a.heardAt = this.now();
    if (name === 'PreToolUse') a.doing = toolLine(p);
    a.endAt = name === 'SubagentStop' ? a.heardAt : 0;
    a.cut = false;
  }

  /** The entry of the subagent [id] in the team of [r], the agents since your last prompt; its name is asked until its file has it. */
  member(r, id, type = '', since = this.now()) {
    let a = (r.team || []).find((x) => x.id === id);
    if (!a) {
      a = { id, name: '', doing: '', at: since, heardAt: this.now(), endAt: 0 };
      const team = r.team || [];
      const old = team.length >= TEAM ? team.find((x) => x.endAt) : null;
      r.team = [...team.filter((x) => x !== old), a];
    }
    if (!a.named) {
      const file = this.readAgent(r.sessionId, r.cwd, id);
      a.named = Boolean(file && file.name);
      a.name = cut(oneLine((file && file.name) || type || a.name || 'agente'), 120);
    }
    return a;
  }

  /** The process that ran the agents of [r] is gone: they stopped when last heard. */
  cutTeam(r) {
    for (const a of r.team || []) if (!a.endAt) Object.assign(a, { endAt: a.heardAt, cut: true });
  }

  /** After a Stop: the agents it lists are running, every other one ended. */
  keepTeam(r) {
    for (const id of r.agents) Object.assign(this.member(r, id), { endAt: 0, cut: false });
    for (const a of r.team || []) if (!a.endAt && !r.agents.includes(a.id)) a.endAt = this.now();
  }

  /** An agent cut by an Esc has no SubagentStop: its files say it ended after its last call. */
  settleTeam(r) {
    for (const a of r.team || []) {
      const file = !a.endAt && this.readAgent(r.sessionId, r.cwd, a.id);
      if (file && file.finishedAt >= a.heardAt) Object.assign(a, { endAt: file.finishedAt, cut: Boolean(file.cut) });
    }
  }

  /** The conversation was at work when last heard: in its own turn, or with a subagent running. */
  working(sessionId) {
    const r = this.get(sessionId);
    return Boolean(r && (r.busy || (r.agents || []).length));
  }

  /** [sessions] with `needsYou` and `blocked` (the call) on each idle tab that shows the "Run anyway?" of a blocked call. */
  mark(sessions) {
    return sessions.map((s) => {
      const r = s.kind === 'claude' && !s.hibernated && !s.exited && this.get(s.sessionId);
      return r && r.blocked && RESTING.has(s.status) ? { ...s, needsYou: true, blocked: r.blocked } : s;
    });
  }

  prompt(r, p, byUser) {
    const text = oneLine(unwrap(p.prompt));
    r.promptAt = this.now();
    r.error = null;
    if (MACHINE.test(p.prompt || '')) return;
    if (r.done) this.reopen(r.sessionId);
    r.team = (r.team || []).filter((a) => !a.endAt);
    if (!text) return;
    if (!r.brief) r.brief = cut(text, TEXT_CHARS);
    if (byUser) r.asked = cut(text, TEXT_CHARS);
    if (!FRAMED.test(p.prompt)) this.addPrs(r, urlsIn(p.prompt), true, true);
  }

  /** Adds the PR [urls] to [r]; [own] marks them as its own, [cited] as only named by a prompt. True when something changed. */
  addPrs(r, urls, own, cited = false) {
    let changed = false;
    for (const url of urls || []) {
      const m = String(url).match(/^https:\/\/github\.com\/[^/]+\/[^/]+\/pull\/\d+/);
      if (!m) continue;
      const was = r.prs.find((x) => x.url === m[0]);
      if (was) {
        if (own && !was.own) changed = was.own = true;
        if (own && !cited && was.cited) changed = delete was.cited;
        continue;
      }
      r.prs.push({ url: m[0], state: null, ...(own ? { own: true } : {}), ...(cited ? { cited: true } : {}) });
      changed = true;
    }
    return changed;
  }

  /** Done: by 'fact' (with the proof's [key], so a reopen can set it aside) or by 'you', which is already seen. */
  markDone(sessionId, { by, text, key = null }) {
    const r = this.records[sessionId];
    if (!r || (r.done && !(by === 'you' && r.done.by !== 'you'))) return false;
    const at = this.now();
    r.done = { at, by, text, ...(key ? { key } : {}), ...(by === 'you' ? { seen: at } : {}) };
    this.save();
    return true;
  }

  /** Takes back a done by fact that no longer holds; its proof counts again later. */
  retract(sessionId) {
    const r = this.records[sessionId];
    if (!r || !r.done || r.done.by !== 'fact') return false;
    r.done = null;
    this.save();
    return true;
  }

  /** William saw how the conversation ended. True when it was news. */
  markSeen(sessionId) {
    const r = this.records[sessionId];
    if (!r || !r.done || r.done.seen) return false;
    r.done.seen = this.now();
    this.save();
    return true;
  }

  /** Back to work: the done goes to the past, and the proof behind it no longer counts for this conversation. */
  reopen(sessionId) {
    const r = this.records[sessionId];
    if (!r || !r.done) return false;
    r.past = [...r.past, { ...r.done, reply: r.reply, reopenedAt: this.now() }].slice(-PAST);
    for (const key of [r.done.key, ...proofsOf(r).map((p) => p.key)]) if (key && !r.ignore.includes(key)) r.ignore.push(key);
    r.done = null;
    this.save();
    return true;
  }

  /** The dones of [day]: [{ record, done }], newest first; one reopened the same day was not done that day. */
  doneOn(day) {
    const out = [];
    for (const r of Object.values(this.records))
      for (const d of [...r.past, ...(r.done ? [r.done] : [])])
        if (dayOf(d.at) === day && !(d.reopenedAt && dayOf(d.reopenedAt) === day)) out.push({ record: r, done: d, current: d === r.done });
    return out.sort((a, b) => b.done.at - a.done.at);
  }

  /** The dones of any day William has not seen yet, newest first. */
  unseen() {
    return Object.values(this.records)
      .filter((r) => r.done && !r.done.seen)
      .map((r) => ({ record: r, done: r.done, current: true }))
      .sort((a, b) => b.done.at - a.done.at);
  }

  /** The days before [day] with a done, newest first. */
  daysBefore(day) {
    const days = new Set();
    for (const r of Object.values(this.records)) for (const d of [...r.past, ...(r.done ? [r.done] : [])]) days.add(dayOf(d.at));
    return [...days].filter((d) => d < day).sort((a, b) => b.localeCompare(a));
  }

  /** The image files of [r] still on disk. */
  images(r) {
    return (r.images || []).filter((f) => {
      try {
        return fs.statSync(f).isFile();
      } catch {
        return false;
      }
    });
  }

  /** Asks gh and Wiboor again for the PRs and task of the open conversations, at most once a minute each (sooner after a turn). */
  pollFacts(sessions, facts) {
    const now = this.now();
    const out = [];
    for (const s of sessions) {
      const r = s.kind === 'claude' && s.sessionId && this.records[s.sessionId];
      if (!r || !(r.prs.length || r.task) || now - (this.factsAt.get(r.sessionId) || 0) < FACTS_MS) continue;
      this.factsAt.set(r.sessionId, now);
      out.push(this.gather(r, facts).catch((e) => this.log('facts of', r.sessionId, e.message)));
    }
    return Promise.all(out);
  }

  async gather(r, facts) {
    const asked = r.prs.slice();
    const t = r.task;
    const [prs, task] = await Promise.all([Promise.all(asked.map((p) => facts.pr(p.url))), t ? facts.taskInfo(t.ref || t.number) : null]);
    const before = JSON.stringify([r.prs, r.task]);
    asked.forEach((p, i) => {
      const f = prs[i];
      if (!f) {
        p.failedAt = p.failedAt || this.now();
        p.unreadable = this.now() - p.failedAt > UNREADABLE_MS;
        return;
      }
      delete p.failedAt;
      delete p.unreadable;
      if (p.state === 'OPEN' || f.state === 'OPEN') p.wasOpen = true;
      Object.assign(p, { state: f.state, ci: f.ci }, f.head ? { head: f.head } : {}, f.mergedAt ? { mergedAt: f.mergedAt } : {});
    });
    if (task && t && r.task === t) {
      if ((t.state && t.state !== 'FINISHED') || task.state !== 'FINISHED') t.wasOpen = true;
      Object.assign(t, { state: task.state }, task.finishedAt ? { finishedAt: task.finishedAt } : {});
      if (task.ref && t.ref) {
        t.number = task.ref;
        delete t.ref;
      }
    }
    if (JSON.stringify([r.prs, r.task]) !== before) {
      this.save();
      this.changed();
    }
  }

  /** Forgets the conversations unseen for two weeks that have no done in that time; an unseen done stays. */
  prune(live = new Set()) {
    const old = this.now() - KEEP_MS;
    let gone = 0;
    for (const [id, r] of Object.entries(this.records)) {
      const lastDone = Math.max(0, ...[...r.past, ...(r.done ? [r.done] : [])].map((d) => d.at));
      if (!live.has(id) && !(r.done && !r.done.seen) && r.seenAt < old && lastDone < old) {
        delete this.records[id];
        gone++;
      }
    }
    if (gone) this.save();
    return gone;
  }
}

module.exports = { Store, dayOf, shiftDay, toolLine, createdPrs, startedTask, imagesOf, KEEP_MS };
