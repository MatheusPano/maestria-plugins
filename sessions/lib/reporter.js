'use strict';
// Keeps a live draft per conversation from hooks and the tab list, and turns it into a report line when the conversation ends.

const { bare, colorOf } = require('./links');
const { taskOf } = require('./cards');
const reports = require('./reports');
const { linksIn } = require('./replies');

const SAVE_EVERY = 60 * 1000;
const FACTS_EVERY = 60 * 1000;
/** A conversation this process never saw alive must stay missing this long: right after a start the tab list can still be filling. */
const UNSEEN_MISSING = 60 * 1000;
const CLOSED = new Set(['done', 'closed', 'stopped']);
/** Hooks that only a conversation running again sends; any other hook of an ended one is a straggler. */
const RESUMING = new Set(['SessionStart', 'UserPromptSubmit']);
const ENDED_TAB_DAYS = 30;

function identity(links, tabId) {
  const key = tabId ? links.byTab(tabId) : null;
  const node = key && links.nodes[key];
  if (!node) return { key: null, root: null, manager: '', mark: '', color: null, isManager: false, inTree: false };
  const root = links.rootOf(key);
  const top = links.nodes[root];
  return {
    key,
    root,
    manager: top ? bare(top.name) : '',
    mark: colorOf(node.color).mark,
    color: node.color,
    isManager: Boolean(node.manager),
    inTree: Boolean(node.parent || node.manager),
  };
}

/** What the board shows from the facts: a change repaints it. */
const factsKey = (d) => JSON.stringify([d.prs.map((p) => [p.state, p.ci, p.head, p.own]), d.task && d.task.state, d.commits && d.commits.hashes.length]);

const startOf = (s, now) => {
  const at = Date.parse(s && s.startedAt);
  return Number.isFinite(at) && at < now ? at : now;
};

class Reporter {
  /**
   * [store] a ReportStore; [links]() the tree; [readReply](sessionId, cwd); [tokens](sessionId, cwd) async total;
   * [facts] from lib/facts; [btime]() the machine's boot time in ms; [changed]() asks for a repaint.
   */
  constructor({
    store,
    links,
    readReply = () => null,
    tokens = async () => 0,
    facts = null,
    btime = () => null,
    now = Date.now,
    changed = () => {},
    log = () => {},
  }) {
    Object.assign(this, { store, links, readReply, tokens, facts, btime, now, changed, log });
    this.drafts = store.loadLive();
    for (const d of Object.values(this.drafts)) {
      if ((d.v || 0) < 2) this.healResumed(d);
      d.v = 2;
    }
    this.seen = new Set();
    this.missing = new Map();
    this.dying = new Set();
    this.endedTabs = new Set();
    this.ended = new Set();
    this.tabs = new Set();
    this.goneTabs = new Set();
    this.factsAt = new Map();
    this.savedAt = 0;
    this.dirty = false;
  }

  save() {
    try {
      this.store.saveLive(this.drafts);
      this.savedAt = this.now();
      this.dirty = false;
    } catch (e) {
      this.log('reports: live.json not saved:', e.message);
    }
  }

  /** On start: every conversation that was alive when the machine booted died in that reboot. */
  sweepReboot() {
    const boot = this.btime();
    if (!boot) return [];
    const out = [];
    for (const d of Object.values(this.drafts)) {
      if (d.hibernated || !(boot > (d.lastEventAt || 0))) continue;
      out.push(this.finish(d, { ...reports.deathOf(d, boot), end: boot }));
    }
    return out;
  }

  /** Moves the history of links.json into the day files once; links.history is empty afterwards. */
  migrate() {
    const links = this.links();
    if (!links.history || !links.history.length) return false;
    const lines = links.history.map((h) => {
      const top = h.root && links.nodes[h.root];
      const draft = {
        sessionId: h.sessionId || null,
        tabId: h.tabId || null,
        name: h.name || '',
        cwd: h.cwd || '',
        branch: h.branch || '',
        lastReply: h.reply || '',
        prs: (h.prs || []).map((p) => ({ url: p.url, label: p.label, state: null })),
        task: h.task ? { number: h.task, state: null } : null,
        key: h.key || null,
        root: h.root || null,
        manager: top ? bare(top.name) : '',
        mark: h.color ? colorOf(h.color).mark : '',
        color: h.color || null,
        isManager: Boolean(h.manager),
        inTree: Boolean(h.key),
        start: null,
      };
      const line = reports.lineOf(draft, { end: h.at || this.now(), outcome: h.state === 'done' ? 'done' : 'legacy', by: h.by || '' });
      const note = [h.why, h.headline].filter(Boolean).join('. ');
      return { ...line, id: `legacy.${h.id || line.id}`, ...(note ? { note } : {}) };
    });
    this.store.addAll(lines);
    links.history = [];
    return true;
  }

  sync(d, s) {
    const id = identity(this.links(), s.id);
    const name = bare(s.title) || d.name;
    const branch = s.branch || d.branch || '';
    const task = taskOf({ title: name, branch });
    const next = { tabId: s.id, name, cwd: s.cwd || d.cwd || '', branch, ...id };
    let changed = Object.keys(next).some((k) => d[k] !== next[k]);
    Object.assign(d, next);
    if (task && (!d.task || d.task.number !== task)) {
      d.task = { number: task, state: null };
      changed = true;
    }
    return changed;
  }

  takeReply(d, reply) {
    if (!reply) return false;
    const prs = d.prs.length;
    reports.addPrs(d, reply.links);
    if (!reply.text || (reply.at && reply.at <= (d.replyAt || 0))) return d.prs.length !== prs;
    d.lastReply = reports.cut(reply.text, reports.TEXT_CHARS);
    d.replyAt = reply.at || this.now();
    return true;
  }

  /** A new draft; [resumed] says it comes from activity, so an earlier line of the same conversation gets "retomada". */
  open(s, sessionId, { resumed, start = this.now() }) {
    const d = reports.draftOf({ sessionId }, start);
    d.lastEventAt = this.now();
    if (s) this.sync(d, s);
    this.drafts[sessionId] = d;
    if (resumed) {
      const last = this.store.last(sessionId);
      if (last) {
        if (!d.goal) d.goal = last.line.goal || '';
        if (!d.lastPrompt) d.lastPrompt = last.line.lastPrompt || '';
        d.resumedFrom = { outcome: last.line.outcome, at: this.now() };
      }
      this.markResumed(sessionId);
    }
    return d;
  }

  /**
   * Once per draft of 2.1.0 or older (no `v`): one born when its tab came back from a reboot with one prompt typed for it: that prompt was
   * not yours, so it shows what you asked before the reboot and marks the resume.
   */
  healResumed(d) {
    if (!d || !d.sessionId || d.resumedFrom || (d.turns || 0) > 1) return;
    const last = this.store.last(d.sessionId);
    if (!last || last.line.outcome !== 'reboot' || last.line.end > d.start || !last.line.lastPrompt) return;
    d.lastPrompt = last.line.lastPrompt;
    if (last.line.goal) d.goal = last.line.goal;
    d.resumedFrom = { outcome: 'reboot', at: d.start };
  }

  markResumed(sessionId, at = this.now()) {
    const last = this.store.last(sessionId);
    if (!last || last.line.outcome === 'legacy' || (last.line.resumedAt || []).some((t) => t >= last.line.end)) return false;
    return this.store.update(last.day, last.line.id, (l) => {
      l.resumedAt = [...(l.resumedAt || []), at];
    });
  }

  /** A hook of the tab [session] (null if the list does not have it yet). */
  /** [byUser] is false for a prompt the plugin, a manager or a notice typed: it does not replace what you asked. */
  hook(name, payload, session, { byUser = true } = {}) {
    const p = payload || {};
    const sessionId = p.session_id || (session && session.sessionId);
    if (!sessionId) return;
    let d = this.drafts[sessionId];
    if (!d && (name === 'SessionEnd' || (this.ended.has(sessionId) && !RESUMING.has(name)))) return;
    const created = !d;
    if (!d) d = this.open(session, sessionId, { resumed: true });
    else if (session) this.sync(d, session);
    if (!d.cwd && p.cwd) d.cwd = p.cwd;
    d.hibernated = false;
    let persist = reports.applyHook(d, name, p, this.now(), { byUser }) || created;
    if (name === 'Stop' || name === 'StopFailure') {
      persist = this.takeReply(d, this.readReply(sessionId, d.cwd)) || persist;
      if (p.last_assistant_message)
        persist = this.takeReply(d, { text: p.last_assistant_message, at: this.now(), links: linksIn([], p.last_assistant_message) }) || persist;
      this.refreshFacts(d);
    }
    if (persist || this.now() - this.savedAt > SAVE_EVERY) this.save();
  }

  /**
   * Compares the drafts with the tab list. A conversation missing from two reads in a row, or whose process exited
   * outside a hibernation, ended: closed by someone when it was a tab closed or a /clear, a death otherwise.
   */
  observe(sessions) {
    const ended = [];
    const now = this.now();
    const bySid = new Map(sessions.filter((s) => s.kind === 'claude' && s.sessionId).map((s) => [s.sessionId, s]));
    const tabs = new Set(sessions.filter((s) => s.kind === 'claude').map((s) => s.id));
    for (const [sessionId, s] of bySid) {
      const alive = !s.hibernated && !s.exited;
      let d = this.drafts[sessionId];
      if (!d) {
        if (this.ended.has(sessionId) || (s.exited && !s.hibernated)) continue;
        if (!alive && this.store.last(sessionId)) continue;
        d = this.open(s, sessionId, { resumed: alive, start: startOf(s, now) });
        this.dirty = true;
      } else if (this.sync(d, s)) this.dirty = true;
      this.missing.delete(sessionId);
      this.seen.add(sessionId);
      if (s.restored && s.hibernated && !this.diedOf(s)) {
        ended.push({ line: this.finish(d, { ...this.restoredDeath(d, s.restored), restoredAt: s.restored.at }), closed: false, key: d.key });
        continue;
      }
      if (Boolean(d.hibernated) !== Boolean(s.hibernated)) {
        d.hibernated = Boolean(s.hibernated);
        this.dirty = true;
      }
      if (alive) d.seenAt = now;
      if (this.takeReply(d, s.reply)) this.dirty = true;
      if (s.exited && !s.hibernated) {
        if (this.dying.has(sessionId)) ended.push(this.endOf(d, now, false));
        else this.dying.add(sessionId);
      } else this.dying.delete(sessionId);
    }
    for (const d of Object.values(this.drafts)) {
      if (bySid.has(d.sessionId)) continue;
      const first = this.missing.get(d.sessionId);
      if (first === undefined) this.missing.set(d.sessionId, now);
      else if (this.seen.has(d.sessionId) || now - first >= UNSEEN_MISSING) ended.push(this.endOf(d, now, true, !tabs.has(d.tabId)));
    }
    ended.push(...this.lostTabs(tabs, ended));
    if (this.dirty || now - this.savedAt > SAVE_EVERY) this.save();
    return ended.filter(Boolean);
  }

  /** How the process of a tab the app restored parked died: a reboot at the boot, else a death at the last sign of life. */
  restoredDeath(d, restored) {
    const at = Date.parse(restored.at) || this.now();
    if (restored.cause === 'reboot') return { outcome: 'reboot', midTurn: Boolean(d.busy), rebootAt: at, end: at };
    return { ...reports.deathOf(d, null), end: Math.max(d.seenAt || 0, d.lastEventAt || 0) || at };
  }

  /** The line already written for the death the restored tab [s] reports, if any. */
  diedOf(s) {
    const last = this.store.last(s.sessionId);
    return last && last.line.restoredAt === s.restored.at ? last.line : null;
  }

  /** Whether the restored conversation of [s] was in a turn when it died: the draft of the parked tab, else the line of that death. */
  midTurnOf(s) {
    const d = this.drafts[s.sessionId];
    if (d && s.hibernated) return Boolean(d.busy);
    const last = this.store.last(s.sessionId);
    const line = last && last.line;
    return Boolean(line && line.midTurn && (line.outcome === 'reboot' || line.outcome === 'interrupted'));
  }

  /** Tabs this run listed that are gone for two reads with no draft to end (their conversation already has a line): closed all the same. */
  lostTabs(tabs, ended) {
    const done = new Set(ended.map((e) => e.line && e.line.tabId));
    const out = [];
    for (const id of this.goneTabs) {
      if (tabs.has(id)) continue;
      if (!done.has(id) && !this.endedTabs.has(id)) {
        this.endedTabs.add(id);
        out.push({ line: null, closed: true, key: this.links().byTab(id) });
      }
    }
    this.goneTabs = new Set([...this.tabs].filter((id) => !tabs.has(id) && !this.endedTabs.has(id) && !done.has(id)));
    this.tabs = tabs;
    return out;
  }

  /** The end of a conversation whose tab left the list ([vanished]) or whose process exited; a tab this run listed and then lost was closed. */
  endOf(d, now, vanished, tabGone = vanished) {
    this.missing.delete(d.sessionId);
    this.dying.delete(d.sessionId);
    const byUser = reports.CLEAN_END.has(d.endReason) || (vanished && this.seen.has(d.sessionId));
    if (byUser) return { line: this.finish(d, { outcome: reports.closedOutcome(d), end: now, by: 'você, na aba' }), closed: tabGone, key: d.key };
    return {
      line: this.finish(d, { ...reports.deathOf(d, this.btime()), end: Math.max(d.seenAt || 0, d.lastEventAt || 0) || now }),
      closed: false,
      key: d.key,
    };
  }

  /**
   * Closes the conversation of [session] on purpose (panel, manager, cleanup); [undo] puts it back if the tab did not close.
   * With [closed], the line says "encerrada por você" unless the facts say it concluded.
   */
  close(session, by, { closed = false } = {}) {
    const links = this.links();
    const key = session.id ? links.byTab(session.id) : null;
    const node = key ? links.nodes[key] : null;
    const sessionId = session.sessionId || (node && node.sessionId) || null;
    if (sessionId && !this.drafts[sessionId]) {
      const last = this.store.last(sessionId);
      if (last && last.line.outcome !== 'legacy') {
        if (session.id) this.endedTabs.add(session.id);
        return { line: last.line, was: null, existing: true };
      }
    }
    const was = sessionId && this.drafts[sessionId] ? JSON.parse(JSON.stringify(this.drafts[sessionId])) : null;
    const d = (sessionId && this.drafts[sessionId]) || reports.draftOf({ sessionId }, startOf(session, this.now()));
    this.sync(d, { ...session, title: session.title || (node && node.name), cwd: session.cwd || (node && node.cwd) });
    this.takeReply(d, session.reply);
    const outcome = reports.closedOutcome(d);
    const line = this.finish(d, { outcome: closed && outcome !== 'done' ? 'closed' : outcome, end: this.now(), by });
    return { line, was };
  }

  undo({ line, was, existing }) {
    if (existing) return;
    this.store.remove(line);
    if (line.sessionId) this.ended.delete(line.sessionId);
    if (line.tabId) this.endedTabs.delete(line.tabId);
    if (was && was.sessionId) {
      this.drafts[was.sessionId] = was;
      this.save();
    }
  }

  finish(d, { outcome, midTurn = false, rebootAt = null, end, by = '', restoredAt = null }) {
    const line = reports.lineOf(d, { end, outcome, midTurn, rebootAt, by });
    if (restoredAt) line.restoredAt = restoredAt;
    this.store.add(line);
    if (d.sessionId) this.ended.add(d.sessionId);
    if (d.tabId) this.endedTabs.add(d.tabId);
    if (d.sessionId && this.drafts[d.sessionId] === d) {
      delete this.drafts[d.sessionId];
      this.save();
    }
    this.enrich(line).catch((e) => this.log('reports: facts of', line.id, e.message));
    return line;
  }

  /** Commits, PR states, task state and tokens of [x] (a draft or a line); what fails stays as it was. */
  async gather(x) {
    const out = {};
    const task = x.task && typeof x.task === 'object' ? x.task.number : x.task;
    if (this.facts) {
      const [commits, prStates, taskState] = await Promise.all([
        this.facts.commits(x.cwd, x.branch, x.start).catch(() => null),
        Promise.all((x.prs || []).map((p) => this.facts.pr(p.url))),
        task ? this.facts.task(task) : null,
      ]);
      if (commits) out.commits = commits;
      out.prs = (x.prs || []).map((p, i) =>
        prStates[i]
          ? { ...p, state: prStates[i].state, ci: prStates[i].ci, ...(prStates[i].head ? { head: prStates[i].head } : {}) }
          : { ...p, state: p.state || null },
      );
      if (taskState) out.taskState = taskState;
    }
    if (x.sessionId) {
      const tokens = await this.tokens(x.sessionId, x.cwd).catch(() => 0);
      if (tokens) out.tokens = tokens;
    }
    return out;
  }

  /** Brings the facts of the live draft up to date, at most once a minute per conversation unless it cited a new PR; a new PR or task state repaints. */
  refreshFacts(d) {
    const was = this.factsAt.get(d.sessionId);
    if (was && this.now() - was.at < FACTS_EVERY && was.prs === d.prs.length) return null;
    this.factsAt.set(d.sessionId, { at: this.now(), prs: d.prs.length });
    return this.gather(d)
      .then((f) => {
        const live = this.drafts[d.sessionId];
        if (!live) return;
        const before = factsKey(live);
        if (f.commits) live.commits = f.commits;
        if (f.prs)
          live.prs = f.prs
            .map((p, i) => ((live.prs[i] && live.prs[i].own) || (p.head && p.head === live.branch) ? { ...p, own: true } : p))
            .concat(live.prs.slice(f.prs.length));
        if (f.taskState && live.task) live.task = { ...live.task, state: f.taskState };
        if (f.tokens) live.tokens = f.tokens;
        this.save();
        if (factsKey(live) !== before) this.changed();
      })
      .catch((e) => this.log('reports: facts of', d.sessionId, e.message));
  }

  /** The facts of the conversations open in [sessions] that cite a PR or a task: gh and Wiboor are asked again (cached for 3 min). */
  pollFacts(sessions) {
    const out = [];
    for (const s of sessions) {
      const d = s.kind === 'claude' && s.sessionId && this.drafts[s.sessionId];
      if (d && (d.prs.length || d.task)) out.push(this.refreshFacts(d));
    }
    return Promise.all(out.filter(Boolean));
  }

  /** The live draft of the conversation [sessionId]: what the board reads its state from. */
  factsOf(sessionId) {
    return (sessionId && this.drafts[sessionId]) || null;
  }

  /** The facts at the end, written into the line; a closed conversation's outcome follows them. */
  async enrich(line) {
    const f = await this.gather({ ...line, task: line.task });
    const day = reports.dayOf(line.end);
    const updated = this.store.update(day, line.id, (l) => {
      if (f.commits) l.commits = f.commits;
      if (f.prs) l.prs = f.prs;
      if (f.taskState) l.taskState = f.taskState;
      if (f.tokens) l.tokens = f.tokens;
      if (CLOSED.has(l.outcome)) l.outcome = reports.closedOutcome({ prs: l.prs, task: l.task ? { state: l.taskState } : null, branch: l.branch });
    });
    if (updated) this.changed();
  }

  /** True when the tab [tabId] closed in this run or a report line of the last 30 days ended it. */
  endedTab(tabId) {
    if (!tabId) return false;
    if (this.endedTabs.has(tabId)) return true;
    const since = reports.shiftDay(reports.dayOf(this.now()), -ENDED_TAB_DAYS);
    return this.store
      .days()
      .filter((day) => day >= since)
      .some((day) => this.store.readDay(day).some((l) => l.tabId === tabId));
  }

  todayCount() {
    return this.store.readDay(reports.dayOf(this.now())).length;
  }
}

module.exports = { Reporter, identity };
