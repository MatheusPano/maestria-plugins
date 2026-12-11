'use strict';
// What moves an open pedido between doing, needs_you and stuck (ADR-0006), the 24 h nudge to its manager, and done by
// model on the Stop of its session (ADR-0003, ADR-0011). Every input is a fact: hooks, the tab list and lib/state.js.

const fs = require('fs');
const path = require('path');
const { stateOf, needsYouOf } = require('./state');
const { CLEAN_END } = require('./reports');

/** Rodando this long with no PostToolUse is stuck: an endless `until` loop or a hung command. */
const QUIET_MS = 20 * 60 * 1000;
/** Open this long with no done and no needs_you: the manager is asked to resume it or ask William. */
const FORGOTTEN_MS = 24 * 3600 * 1000;
const OPEN = ['doing', 'needs_you', 'stuck'];

const dayOf = (ms) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const squash = (s) =>
  String(s || '')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * Watches the pedidos of [pedidos]. [judge](pedido, reply) resolves { state, quote } (lib/pedido-judge.js); [doneFact](p)
 * resolves the fact that makes p done (PedidoSync.doneFact); [send](tabId, text) types into a manager's tab; [file] keeps
 * the day of each pedido's last nudge.
 */
class PedidoWatch {
  constructor({ pedidos, judge, doneFact = async () => null, send, file = null, now = Date.now, log = () => {} }) {
    Object.assign(this, { pedidos, judge, doneFact, send, file, now, log });
    this.started = now();
    this.toolAt = new Map();
    this.turnOf = new Map();
    this.judging = new Set();
    this.nudged = this.load();
  }

  load() {
    if (!this.file) return {};
    try {
      const data = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
    } catch {
      return {};
    }
  }

  save() {
    if (!this.file) return;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify(this.nudged));
    } catch (e) {
      this.log('pedidos: nudges not saved:', e.message);
    }
  }

  /** A hook of tab [tabId]: PostToolUse is progress; Stop asks the model about its pedidos. Resolves when that is over. */
  hook(name, tabId, payload, replyOf = () => '') {
    if (!tabId) return Promise.resolve();
    if (name === 'PostToolUse') this.toolAt.set(tabId, this.now());
    if (name === 'UserPromptSubmit' || name === 'PostToolUse') this.turnOf.set(tabId, (this.turnOf.get(tabId) || 0) + 1);
    if (name === 'Stop') return this.stopped(tabId, () => (payload && payload.last_assistant_message) || replyOf());
    return Promise.resolve();
  }

  /** Why session [s] is stuck, or '': its turn failed, its process died mid-turn, or it runs with no tool done for QUIET_MS. */
  stuckOf(s, st) {
    const f = s.facts || {};
    if (f.error) return f.error.text ? `erro: ${f.error.text}` : 'o turno terminou com erro';
    if (s.exited && !s.hibernated && f.busy && !CLEAN_END.has(f.endReason)) return 'a sessão caiu';
    if (st.state !== 'running') return '';
    const since = Math.max(this.started, f.promptAt || 0, this.toolAt.get(s.id) || 0);
    return this.now() - since > QUIET_MS ? `Rodando há ${Math.floor((this.now() - since) / 60000)} min sem nenhuma ferramenta concluir` : '';
  }

  /** What session [s] says of its pedido: { to, needs? }; 'calm' (its turn ended with nothing for William) only lifts a stuck one. */
  verdictOf(s) {
    const st = stateOf(s, this.now());
    const stuck = this.stuckOf(s, st);
    if (stuck) return { to: 'stuck', why: stuck };
    if (st.state === 'running') return { to: 'doing' };
    if (st.state !== 'yours') return null;
    if (st.reason.code === 'prompt') return { to: 'needs_you', needs: s.statusLabel || st.reason.text };
    if (st.reason.code === 'question') return { to: 'needs_you', needs: needsYouOf((s.reply && s.reply.text) || (s.facts && s.facts.lastReply)) };
    return { to: 'calm' };
  }

  /** Moves the open pedidos by the state of their sessions ([sessions] as listSessions gives them) and nudges the forgotten ones. */
  async review(sessions) {
    const byId = new Map((sessions || []).map((s) => [s.id, s]));
    for (const p of this.pedidos.list({ states: OPEN })) {
      if (p.userSet || this.judging.has(p.id)) continue;
      const verdicts = p.sessions
        .map((id) => byId.get(id))
        .filter(Boolean)
        .map((s) => this.verdictOf(s))
        .filter(Boolean);
      const found = ['stuck', 'needs_you', 'doing', 'calm'].map((to) => verdicts.find((v) => v.to === to)).find(Boolean);
      const pick = found && found.to === 'calm' ? (p.state === 'stuck' ? { to: 'doing' } : null) : found;
      if (!pick || (pick.to === 'doing' && p.state === 'doing')) continue;
      if (pick.to === 'needs_you' && !pick.needs) continue;
      try {
        const { changed } = this.pedidos.transition(p.id, pick.to, { by: 'fact', needs: pick.needs });
        if (changed && pick.why) this.log(`pedidos: ${p.id} stuck: ${pick.why}`);
      } catch (e) {
        this.log(`pedidos: ${p.id} not moved:`, e.message);
      }
    }
    return this.nudge(byId);
  }

  /** Asks the manager of every pedido open past FORGOTTEN_MS (no done, no needs_you) to resume it, once a day. */
  async nudge(byId) {
    const now = this.now();
    const today = dayOf(now);
    const open = this.pedidos.list({ states: ['queued', 'doing', 'stuck'] });
    for (const p of open) {
      if (!p.manager || now - p.createdAt <= FORGOTTEN_MS || this.nudged[p.id] === today) continue;
      if (byId && !byId.has(p.manager)) continue;
      this.nudged[p.id] = today;
      const hours = Math.floor((now - p.createdAt) / 3600000);
      try {
        await this.send(p.manager, `[pedidos] ${p.title} está aberto há ${hours}h: retome ou pergunte ao William se ainda vale`);
      } catch (e) {
        delete this.nudged[p.id];
        this.log(`pedidos: nudge of ${p.id} not sent:`, e.message);
      }
    }
    const live = new Set(open.map((p) => p.id));
    for (const id of Object.keys(this.nudged)) if (!live.has(id)) delete this.nudged[id];
    this.save();
  }

  /** The Stop of tab [tabId]: each open pedido of it with no done fact goes to the judge with the last reply ([replyOf]()). */
  async stopped(tabId, replyOf) {
    const mine = this.pedidos.list({ session: tabId, states: OPEN });
    const text = mine.length ? String(replyOf() || '') : '';
    const turn = this.turnOf.get(tabId) || 0;
    for (const p of mine) {
      if (p.userSet || this.judging.has(p.id)) continue;
      this.judging.add(p.id);
      try {
        const fact = await this.doneFact(p);
        if (fact) this.pedidos.transition(p.id, 'done', { by: 'fact', quote: fact });
        else if (squash(text)) {
          const verdict = await this.judge(p, text);
          if ((this.turnOf.get(tabId) || 0) === turn) this.apply(p, verdict);
        }
      } catch (e) {
        this.log(`pedidos: no verdict for ${p.id}:`, e.message);
      } finally {
        this.judging.delete(p.id);
      }
    }
  }

  apply(p, { state, quote }) {
    const now = this.pedidos.get(p.id);
    if (!now || !OPEN.includes(now.state)) return;
    if (state === 'done') this.pedidos.transition(p.id, 'done', { by: 'model', quote });
    else if (state === 'needs_you') this.pedidos.transition(p.id, 'needs_you', { by: 'model', needs: quote });
  }
}

module.exports = { PedidoWatch, QUIET_MS, FORGOTTEN_MS };
