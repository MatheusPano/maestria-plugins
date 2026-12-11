'use strict';
// Pedidos (ADR-0001): each thing William asked, with its state and what hangs on it (sessions, task, PRs).
// The model and its file only: Wiboor and the facts that move a pedido live in pedido-sync.js.

const fs = require('fs');
const path = require('path');

const STATES = ['queued', 'doing', 'needs_you', 'stuck', 'done'];
const KINDS = ['work', 'question'];
const DONE_BY = ['fact', 'model', 'user'];
const TITLE_MAX = 120;
const TEXT_MAX = 1000;
const TASK = /^(TASK|BUG)#(\d+)$/i;

class PedidoError extends Error {}

const clip = (s, max) => {
  const t = String(s || '').trim();
  return t.length > max ? `${t.slice(0, max)}…` : t;
};

/** "TASK#96571", "bug#1" or "96571" (a task) as the canonical "TASK#96571"; null when it is none of these. */
function taskRef(value) {
  const raw = String(value || '').trim();
  if (/^\d+$/.test(raw)) return `TASK#${raw}`;
  const m = raw.match(TASK);
  return m ? `${m[1].toUpperCase()}#${m[2]}` : null;
}

const copy = (p) => ({ ...p, sessions: [...p.sessions], prs: [...p.prs] });

/**
 * The pedidos of every manager, saved in [file] (dataDir/pedidos.json). Every change is saved at once and told to the
 * listeners of on(): { type: 'registered' | 'updated' | 'attached' | 'transition', pedido, from?, to?, by? }.
 */
class Pedidos {
  constructor({ file, now = Date.now, log = () => {} } = {}) {
    this.file = file || null;
    this.now = now;
    this.log = log;
    this.seq = 0;
    this.items = [];
    this.listeners = new Set();
    this.load();
  }

  load() {
    if (!this.file) return;
    let data;
    try {
      data = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch (e) {
      if (e.code !== 'ENOENT') this.log('pedidos: unreadable file kept aside:', e.message);
      if (e.code !== 'ENOENT') this.aside();
      return;
    }
    const items = Array.isArray(data && data.items) ? data.items.filter((p) => p && typeof p.id === 'string') : [];
    this.items = items.map((p) => ({ ...p, sessions: Array.isArray(p.sessions) ? p.sessions : [], prs: Array.isArray(p.prs) ? p.prs : [] }));
    const top = Math.max(0, ...this.items.map((p) => Number(p.id.replace(/^p/, '')) || 0));
    this.seq = Math.max(Number(data && data.seq) || 0, top);
  }

  aside() {
    try {
      fs.renameSync(this.file, `${this.file}.broken-${this.now()}`);
    } catch (e) {
      this.log('pedidos: could not move the broken file:', e.message);
    }
  }

  save() {
    if (!this.file) return;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ version: 1, seq: this.seq, items: this.items }));
      fs.renameSync(tmp, this.file);
    } catch (e) {
      this.log('pedidos: not saved:', e.message);
    }
  }

  /** Listens to every change; returns the function that stops listening. */
  on(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit(event) {
    for (const fn of this.listeners) {
      try {
        fn({ ...event, pedido: copy(event.pedido) });
      } catch (e) {
        this.log('pedidos: listener failed:', e.message);
      }
    }
  }

  find(id) {
    const p = this.items.find((x) => x.id === id);
    if (!p) throw new PedidoError(`No pedido ${id}; see the ids sessions_pedidos_register returned.`);
    return p;
  }

  get(id) {
    const p = this.items.find((x) => x.id === id);
    return p ? copy(p) : null;
  }

  /** The pedidos, oldest first; filter by manager (tabId or null for the loose ones), session tabId or states. */
  list({ manager, session, states } = {}) {
    return this.items
      .filter((p) => manager === undefined || p.manager === manager)
      .filter((p) => !session || p.sessions.includes(session))
      .filter((p) => !states || states.includes(p.state))
      .map(copy);
  }

  /**
   * Registers [items] ({ title, text, kind, updates? }) for [manager] (its tabId, null = loose). A pedido registered by
   * the session doing it ([session]) starts in doing; one from a manager waits in queued. `updates: id` corrects that
   * pedido's title, text or kind instead of creating another one.
   */
  register(items, { manager = null, session = null } = {}) {
    if (!Array.isArray(items) || !items.length) throw new PedidoError('items must list at least one pedido.');
    const checked = items.map((it) => this.check(it || {}));
    const out = [];
    for (const it of checked) {
      if (it.updates) out.push(this.update(it));
      else out.push(this.create(it, manager, session));
    }
    this.save();
    for (const [p, type] of out) this.emit({ type, pedido: p });
    return out.map(([p]) => copy(p));
  }

  check({ title, text, kind, updates }) {
    const id = updates ? String(updates).trim() : '';
    if (id) this.find(id);
    const t = clip(title, TITLE_MAX);
    if (!t && !id) throw new PedidoError('title is required.');
    if (kind !== undefined && !KINDS.includes(kind)) throw new PedidoError(`kind must be ${KINDS.join(' or ')}.`);
    if (!kind && !id) throw new PedidoError(`kind is required (${KINDS.join(' or ')}).`);
    return { updates: id, title: t, text: text === undefined ? undefined : clip(text, TEXT_MAX), kind };
  }

  create({ title, text, kind }, manager, session) {
    const now = this.now();
    const p = {
      id: `p${++this.seq}`,
      title,
      text: text || '',
      kind,
      state: session ? 'doing' : 'queued',
      manager: manager || null,
      sessions: session ? [session] : [],
      task: null,
      prs: [],
      createdAt: now,
      startedAt: session ? now : null,
      doneAt: null,
      doneBy: null,
      doneQuote: null,
      needs: null,
      updatedAt: now,
    };
    this.items.push(p);
    return [p, 'registered'];
  }

  update({ updates, title, text, kind }) {
    const p = this.find(updates);
    if (title) p.title = title;
    if (text !== undefined) p.text = text;
    if (kind) p.kind = kind;
    p.updatedAt = this.now();
    return [p, 'updated'];
  }

  /**
   * Hangs a session (tabId), a task ("TASK#n") or a PR (url) on pedido [id]. A queued pedido that gets a session
   * starts: doing. [taskId] is the Wiboor id of a task this plugin created for it (only those it closes).
   */
  attach({ id, session, task, pr, taskId } = {}) {
    const p = this.find(String(id || '').trim());
    if (!session && !task && !pr) throw new PedidoError('attach needs session, task or pr.');
    const ref = task ? taskRef(task) : null;
    if (task && !ref) throw new PedidoError(`task must look like TASK#123 or BUG#123: ${task}`);
    const url = pr ? String(pr).trim() : '';
    if (pr && !/^https?:\/\/\S+\/pull\/\d+/.test(url)) throw new PedidoError(`pr must be a pull request URL: ${pr}`);
    const from = p.state;
    if (session && !p.sessions.includes(session)) p.sessions.push(session);
    if (ref) {
      if (taskId) p.taskId = String(taskId);
      else if (p.task !== ref) delete p.taskId;
      p.task = ref;
    }
    if (url && !p.prs.includes(url)) p.prs.push(url);
    if (session && p.state === 'queued') this.enter(p, 'doing');
    p.updatedAt = this.now();
    this.save();
    this.emit({ type: 'attached', pedido: p });
    if (p.state !== from) this.emit({ type: 'transition', pedido: p, from, to: p.state, by: 'fact' });
    return copy(p);
  }

  /**
   * Moves pedido [id] to state [to]. [by] says who decided (fact, model or user); `needs` is required for needs_you and
   * `quote` keeps the sentence a done was decided on. Once the user decided (doneBy user, or a reopen by the user), a
   * fact or a model does not move it again. Returns { pedido, changed }.
   */
  transition(id, to, { by = 'fact', quote, needs } = {}) {
    if (!STATES.includes(to)) throw new PedidoError(`state must be one of ${STATES.join(', ')}.`);
    if (!DONE_BY.includes(by)) throw new PedidoError(`by must be one of ${DONE_BY.join(', ')}.`);
    const p = this.find(id);
    if (p.userSet && by !== 'user') return { pedido: copy(p), changed: false };
    const asks = to === 'needs_you' ? clip(needs, TEXT_MAX) : null;
    if (to === 'needs_you' && !asks) throw new PedidoError('needs_you needs the exact text of what William must do.');
    if (p.state === to && (to !== 'needs_you' || p.needs === asks) && !(by === 'user' && !p.userSet)) return { pedido: copy(p), changed: false };
    const from = p.state;
    this.enter(p, to, { by, quote, needs: asks });
    if (by === 'user') p.userSet = true;
    p.updatedAt = this.now();
    this.save();
    if (from !== to) this.emit({ type: 'transition', pedido: p, from, to, by });
    return { pedido: copy(p), changed: from !== to };
  }

  enter(p, to, { by = 'fact', quote, needs } = {}) {
    const now = this.now();
    if (to !== 'needs_you') p.needs = null;
    if (to !== 'done') Object.assign(p, { doneAt: null, doneBy: null, doneQuote: null });
    if (to === 'done') Object.assign(p, { doneAt: now, doneBy: by, doneQuote: quote ? clip(quote, TEXT_MAX) : null });
    if (to === 'needs_you') p.needs = needs;
    if (to !== 'queued' && !p.startedAt) p.startedAt = now;
    p.state = to;
  }
}

module.exports = { Pedidos, PedidoError, STATES, KINDS, DONE_BY, taskRef };
