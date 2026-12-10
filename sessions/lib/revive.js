'use strict';
// The conversations a reboot or a ptyd death left parked (the `restored` field of sessions.list): how each died, waking them
// in batches without a prompt, and the "continuar?" of the ones cut mid-turn.

const BATCH = 4;
const SETTLE_MS = 90 * 1000;
const POLL_MS = 2000;
const CONTINUE = 'continue de onde parou';

const pad = (n) => String(n).padStart(2, '0');
const when = (ms) => {
  const d = new Date(ms);
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

const isRestored = (s) => Boolean(s && s.kind === 'claude' && s.sessionId && s.restored && s.restored.cause);
const keyOf = (s) => `${s.sessionId}@${s.restored.at}`;
const atOf = (r) => Date.parse(r.at) || 0;

/** The status of a restored tab still parked: never "Encerrada" nor "Hibernada". */
const parkedText = (r) => (r.cause === 'reboot' ? `interrompida pelo reboot de ${when(atOf(r))}` : `interrompida em ${when(atOf(r))}`);

/** "interrompida pelo reboot de 05/12 12:39 — continuar?" */
const continueText = (r) => `${parkedText(r)} — continuar?`;

/** The session cut mid-turn and still waiting for its next prompt (the app drops `restored` on the next prompt). */
const continueOf = (s) => Boolean(s && s.interrupted && !s.needsYou && s.status !== 'waitingPermission' && s.status !== 'waitingAnswer');

class Revival {
  /**
   * [request](method, params) and [list]() talk to the app; [midTurn](session) says whether the restored conversation was
   * in a turn when it died (the hooks' busy, kept in the report draft or line); [resumed](sessionId) marks its report line.
   */
  constructor({
    request,
    list,
    midTurn = () => false,
    resumed = () => {},
    wait = (ms) => new Promise((r) => setTimeout(r, ms)),
    now = Date.now,
    batch = BATCH,
    settleMs = SETTLE_MS,
    pollMs = POLL_MS,
    changed = () => {},
    log = () => {},
  }) {
    Object.assign(this, { request, list, midTurn, resumed, wait, now, batch, settleMs, pollMs, changed, log });
    this.known = new Map();
    this.keys = new Map();
    this.queued = new Set();
    this.queue = [];
    this.running = null;
  }

  /** The cut mid-turn get `interrupted` ({cause, at, text}); the parked get a status label that says why they stopped. */
  mark(sessions) {
    return sessions.map((s) => {
      if (!isRestored(s)) return s;
      const k = keyOf(s);
      this.keys.set(s.id, k);
      if (!this.known.has(k)) this.known.set(k, Boolean(this.midTurn(s)));
      const out = s.hibernated ? { ...s, statusLabel: parkedText(s.restored) } : { ...s };
      if (this.known.get(k)) out.interrupted = { cause: s.restored.cause, at: atOf(s.restored), text: continueText(s.restored) };
      return out;
    });
  }

  /** The tab [tabId] no longer asks to continue: it was told to, or you chose not to. */
  drop(tabId) {
    const k = this.keys.get(tabId);
    if (k) this.known.set(k, false);
  }

  /** Queues every parked restored tab once and starts waking them, [batch] at a time. */
  see(sessions) {
    for (const s of sessions) {
      if (!isRestored(s) || !s.hibernated) continue;
      const k = keyOf(s);
      if (this.queued.has(k)) continue;
      this.queued.add(k);
      this.queue.push({ tabId: s.id, sessionId: s.sessionId });
    }
    if (this.queue.length && !this.running) {
      this.running = this.drain()
        .catch((e) => this.log('revive:', e.message))
        .finally(() => {
          this.running = null;
        });
    }
    return this.running;
  }

  async drain() {
    while (this.queue.length) {
      const batch = this.queue.splice(0, this.batch);
      const woke = [];
      for (const { tabId, sessionId } of batch) {
        try {
          const r = await this.request('session.wake', { tabId });
          if (!r || !r.woke) continue;
          woke.push(tabId);
          this.resumed(sessionId);
        } catch (e) {
          this.log('revive: wake', tabId, e.message);
        }
      }
      await this.settle(woke);
      this.changed();
    }
  }

  /** Waits until every tab of [tabIds] left "starting" (or closed), at most [settleMs]. */
  async settle(tabIds) {
    const left = new Set(tabIds);
    const until = this.now() + this.settleMs;
    while (left.size && this.now() < until) {
      await this.wait(this.pollMs);
      const byId = new Map(((await this.list().catch(() => [])) || []).map((s) => [s.id, s]));
      for (const id of [...left]) {
        const s = byId.get(id);
        if (!s || (!s.hibernated && s.status !== 'starting')) left.delete(id);
      }
    }
  }
}

module.exports = { Revival, CONTINUE, BATCH, continueOf, continueText, parkedText, isRestored };
