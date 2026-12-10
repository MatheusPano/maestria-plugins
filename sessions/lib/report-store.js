'use strict';
// The reports on disk: reports/YYYY-MM-DD.json is the source, .md the view rewritten whole, live.json the drafts.

const fs = require('fs');
const path = require('path');
const { dayOf, render } = require('./reports');

const DAY_FILE = /^(\d{4}-\d{2}-\d{2})\.json$/;

/** Writes [text] to a temporary file and renames it over [file]: a reader never sees half a file. */
function writeAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}

class ReportStore {
  /** [onError](error) hears a failed write; the line stays in memory and the next write of that day carries it. */
  constructor(dir, onError = () => {}) {
    this.dir = dir;
    this.onError = onError;
    this.cache = new Map();
    this.index = null;
  }

  readDay(day) {
    if (this.cache.has(day)) return this.cache.get(day);
    let lines = [];
    try {
      const j = JSON.parse(fs.readFileSync(path.join(this.dir, `${day}.json`), 'utf8'));
      lines = Array.isArray(j.lines) ? j.lines : [];
    } catch {}
    this.cache.set(day, lines);
    return lines;
  }

  writeDay(day, lines) {
    const sorted = [...lines].sort((a, b) => b.end - a.end);
    this.cache.set(day, sorted);
    try {
      writeAtomic(path.join(this.dir, `${day}.json`), JSON.stringify({ day, lines: sorted }, null, 1));
      writeAtomic(path.join(this.dir, `${day}.md`), render(day, sorted));
    } catch (e) {
      this.onError(e);
    }
  }

  /** The days that have a report, newest first. */
  days() {
    let names = [];
    try {
      names = fs.readdirSync(this.dir);
    } catch {}
    const found = new Set(names.map((n) => (n.match(DAY_FILE) || [])[1]).filter(Boolean));
    for (const [day, lines] of this.cache) if (lines.length) found.add(day);
    return [...found].sort().reverse();
  }

  /** The newest line of each conversation, built once from every day file. */
  latest() {
    if (this.index) return this.index;
    this.index = new Map();
    for (const day of [...this.days()].reverse()) for (const l of this.readDay(day)) this.note(day, l);
    return this.index;
  }

  note(day, line) {
    if (!this.index || !line.sessionId) return;
    const was = this.index.get(line.sessionId);
    if (!was || was.end <= line.end) this.index.set(line.sessionId, { day, id: line.id, end: line.end });
  }

  /** Adds [line] to the day of its end; a line already there (same id) is left as is. */
  add(line) {
    const day = dayOf(line.end);
    const lines = this.readDay(day);
    if (lines.some((l) => l.id === line.id)) return false;
    this.writeDay(day, [...lines, line]);
    this.note(day, line);
    return true;
  }

  /** Adds many lines, one write per day. */
  addAll(list) {
    const byDay = new Map();
    for (const line of list) {
      const day = dayOf(line.end);
      if (!byDay.has(day)) byDay.set(day, []);
      byDay.get(day).push(line);
    }
    let added = 0;
    for (const [day, fresh] of byDay) {
      const lines = this.readDay(day);
      const ids = new Set(lines.map((l) => l.id));
      const missing = fresh.filter((l) => !ids.has(l.id) && ids.add(l.id));
      if (!missing.length) continue;
      this.writeDay(day, [...lines, ...missing]);
      for (const l of missing) this.note(day, l);
      added += missing.length;
    }
    return added;
  }

  remove(line) {
    const day = dayOf(line.end);
    const lines = this.readDay(day);
    if (!lines.some((l) => l.id === line.id)) return;
    this.writeDay(
      day,
      lines.filter((l) => l.id !== line.id),
    );
    if (this.index && line.sessionId && (this.index.get(line.sessionId) || {}).id === line.id) {
      this.index = null;
    }
  }

  find(day, id) {
    return this.readDay(day).find((l) => l.id === id) || null;
  }

  /** Rewrites the line [id] of [day] with [change] (which edits it in place); false if it is gone. */
  update(day, id, change) {
    const lines = this.readDay(day);
    const line = lines.find((l) => l.id === id);
    if (!line) return false;
    change(line);
    this.writeDay(day, lines);
    return true;
  }

  /** The newest line of the conversation [sessionId], with its day. */
  last(sessionId) {
    const at = sessionId && this.latest().get(sessionId);
    const line = at && this.find(at.day, at.id);
    return line ? { day: at.day, line } : null;
  }

  loadLive() {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(this.dir, 'live.json'), 'utf8'));
      return j && typeof j.drafts === 'object' && j.drafts ? j.drafts : {};
    } catch {
      return {};
    }
  }

  saveLive(drafts) {
    writeAtomic(path.join(this.dir, 'live.json'), JSON.stringify({ drafts }));
  }
}

module.exports = { ReportStore, writeAtomic };
