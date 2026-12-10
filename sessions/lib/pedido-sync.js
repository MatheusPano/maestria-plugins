'use strict';
// What moves a pedido without a model (ADR-0003, ADR-0009): a work pedido gets a Wiboor task when registered, its
// facts (task finished, every PR merged) make it done, and done by fact closes the task this plugin created.

const { readWiboor, wiboorConfigPath } = require('./facts');

const FETCH_TIMEOUT = 8000;
const CLOSED = new Set(['FINISHED', 'CANCELED']);
/** A work pedido whose task could not be created is tried again after this long (settle() retries it). */
const TASK_RETRY_MS = 10 * 60 * 1000;
const unwrap = (x) => (x && !Array.isArray(x) && x.data && typeof x.data === 'object' ? x.data : x);

async function httpJson(method, url, headers, body) {
  const init = { method, headers: { ...headers }, signal: AbortSignal.timeout(FETCH_TIMEOUT) };
  if (body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const r = await fetch(url, init);
  if (!r.ok) throw new Error(`${method} ${url.replace(/\?.*/, '')}: HTTP ${r.status}`);
  const text = await r.text();
  return text.trim() ? JSON.parse(text) : null;
}

const escapeHtml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * The Wiboor calls a pedido needs, on the key of ~/.config/wiboor/config.json (the one facts.js reads).
 * [http](method, url, headers, body?) resolves JSON. create() and finish() reject when the key or the API fails.
 */
function wiboorTasks({ http = httpJson, auth = () => readWiboor(wiboorConfigPath()) } = {}) {
  const call = (method, route, body) => {
    const a = auth();
    if (!a) throw new Error(`no Wiboor key in ${wiboorConfigPath()}`);
    return http(method, `${a.base}${route}`, { [a.header]: a.value }, body);
  };
  const named = (list, name) => {
    const n = String(name || '').toLowerCase();
    const hits = (list || []).filter((x) => String(x.name || '').toLowerCase() === n);
    return hits.length
      ? hits
      : (list || []).filter((x) =>
          String(x.name || '')
            .toLowerCase()
            .includes(n),
        );
  };

  /** Creates a TASK for [pedido] in space [space], executed by [executor] (names); resolves { ref: 'TASK#n', id }. */
  async function create(pedido, { space, executor }) {
    const deps = unwrap(await call('GET', '/departments'));
    const dep = named(Array.isArray(deps) ? deps : [], space);
    if (dep.length !== 1) throw new Error(`Wiboor space "${space}" matched ${dep.length} spaces`);
    const user = named(dep[0].users, executor);
    if (user.length !== 1) throw new Error(`Wiboor executor "${executor}" matched ${user.length} members of ${dep[0].name}`);
    const description = `<p>${escapeHtml(pedido.text || pedido.title)}</p><p>pedido ${pedido.id} (maestria.sessions)</p>`;
    const t = unwrap(await call('POST', '/tasks', { userExecutorId: user[0].id, title: pedido.title, type: 'TASK', departmentId: dep[0].id, description }));
    if (!t || !t.id || !t.taskNumber) throw new Error('Wiboor did not return the new task');
    return { ref: `TASK#${t.taskNumber}`, id: String(t.id) };
  }

  /** Finishes the task [id] (starting it first when it never started); a finished or canceled one stays as it is. */
  async function finish(id) {
    const t = unwrap(await call('GET', `/tasks/${encodeURIComponent(id)}`));
    const status = String((t && t.status) || '').toUpperCase();
    if (CLOSED.has(status)) return status;
    if (status === 'NOT_STARTED' || status === 'PAUSED' || status === 'REQUESTED' || status === 'PENDING') {
      await call('POST', `/tasks/${encodeURIComponent(id)}/start`, {});
    }
    const r = unwrap(await call('POST', `/tasks/${encodeURIComponent(id)}/end`, {}));
    return String((r && r.status) || 'FINISHED').toUpperCase();
  }

  return { create, finish, available: () => Boolean(auth()) };
}

const prLabel = (url) => {
  const m = String(url).match(/\/pull\/(\d+)/);
  return m ? `PR #${m[1]}` : 'PR';
};

/**
 * Wires [pedidos] to Wiboor and to the facts: [tasks] is wiboorTasks(), [facts] the facts() of facts.js (pr, task),
 * [settings]() gives { space, executor } for new tasks.
 */
class PedidoSync {
  constructor({ pedidos, tasks, facts, settings = () => ({}), log = () => {}, now = Date.now }) {
    Object.assign(this, { pedidos, tasks, facts, settings, log, now });
    this.closing = new Set();
    this.tried = new Map();
    pedidos.on((e) => {
      if (e.type === 'transition' && e.to === 'done' && e.by === 'fact') this.close(e.pedido);
    });
  }

  /** Gives the work pedido [p] its Wiboor task (unless it has one); resolves the task ref, or null with the reason logged. */
  async taskFor(p, { space } = {}) {
    if (p.kind !== 'work' || p.task) return p.task || null;
    if (!this.tasks.available() || (this.tried.has(p.id) && this.now() - this.tried.get(p.id) <= TASK_RETRY_MS)) return null;
    this.tried.set(p.id, this.now());
    const s = this.settings();
    try {
      const t = await this.tasks.create(p, { space: space || s.space, executor: s.executor });
      this.pedidos.attach({ id: p.id, task: t.ref, taskId: t.id });
      return t.ref;
    } catch (e) {
      this.log(`pedidos: no task for ${p.id}:`, e.message);
      return null;
    }
  }

  /** Done by fact closes the task created for it. */
  close(p) {
    if (!p.taskId || this.closing.has(p.taskId)) return null;
    this.closing.add(p.taskId);
    return this.tasks
      .finish(p.taskId)
      .catch((e) => this.log(`pedidos: ${p.task} of ${p.id} not finished:`, e.message))
      .finally(() => this.closing.delete(p.taskId));
  }

  /** The fact that makes [p] done, or null: its task finished, or its PRs merged (one closed unmerged was replaced). */
  async doneFact(p) {
    if (p.task) {
      const state = await this.facts.task(p.task);
      if (state === 'FINISHED') return `${p.task} finalizada`;
    }
    if (!p.prs.length) return null;
    const states = await Promise.all(p.prs.map((url) => this.facts.pr(url)));
    const merged = states.filter((s) => s && s.state === 'MERGED').length;
    if (merged && states.every((s) => s && (s.state === 'MERGED' || s.state === 'CLOSED')))
      return `${p.prs.map(prLabel).join(', ')} ${p.prs.length > 1 ? 'mergeados' : 'mergeado'}`;
    return null;
  }

  /** Looks at the facts of every open pedido and moves the ones that are done; a call during a pass joins it. Resolves the ids it moved. */
  settle() {
    if (!this.settling) this.settling = this.pass().finally(() => (this.settling = null));
    return this.settling;
  }

  async pass() {
    const moved = [];
    for (const p of this.pedidos.list({ states: ['queued', 'doing', 'needs_you', 'stuck'] })) {
      if (p.userSet) continue;
      if (p.kind === 'work' && !p.task) await this.taskFor(p);
      let quote = null;
      try {
        quote = await this.doneFact(p);
      } catch (e) {
        this.log(`pedidos: facts of ${p.id}:`, e.message);
      }
      if (quote && this.pedidos.transition(p.id, 'done', { by: 'fact', quote }).changed) moved.push(p.id);
    }
    return moved;
  }
}

module.exports = { PedidoSync, wiboorTasks, httpJson };
