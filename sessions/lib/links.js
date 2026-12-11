'use strict';
// Quem abriu quem: cada gerente tem uma cor (a lã do Minecraft) e as sessões que ele abre herdam a cor.
// O tabId muda quando a Maestria reabre; o sessionId do claude não, e é por ele que um nó se reencontra.

const path = require('path');

/** Aberta é viva ou hibernada: a hibernada tem o processo parado (exited), mas a aba e a conversa continuam. */
const isOpen = (s) => Boolean(s) && (!s.exited || Boolean(s.hibernated));

// A fonte da Maestria não tem emoji colorido: no nome da aba vai a forma da cor e [G] (gerente) ou [S] (sessão de um gerente); a cor de verdade vai na aba pelo session.tint, a cor mais próxima das da Maestria.
const COLORS = [
  { id: 'red', mark: '●', hex: '#E5534B', tint: 'red' },
  { id: 'blue', mark: '▲', hex: '#4FA3F7', tint: 'cyan' },
  { id: 'green', mark: '◆', hex: '#6CC483', tint: 'green' },
  { id: 'yellow', mark: '■', hex: '#EEC05A', tint: 'yellow' },
  { id: 'purple', mark: '★', hex: '#A371F7', tint: 'violet' },
  { id: 'orange', mark: '✚', hex: '#F0883E', tint: 'orange' },
  { id: 'brown', mark: '◉', hex: '#A0714F', tint: 'brown' },
  { id: 'white', mark: '▼', hex: '#D0D7DE', tint: 'grey' },
  { id: 'black', mark: '◈', hex: '#8B949E', tint: 'petrol' },
];
const BY_ID = new Map(COLORS.map((c) => [c.id, c]));
const LEGACY = ['🟥', '🟦', '🟩', '🟨', '🟪', '🟧', '🟫', '⬜', '⬛'];
const PREFIX = new RegExp(`^(?:(?:${[...COLORS.map((c) => c.mark), ...LEGACY].join('|')})\\s*)+(?:\\[[GS]\\]\\s*)?`, 'u');
const FORGET_MS = 3 * 24 * 3600 * 1000;
const SEEN_MS = 3600 * 1000;
const FORMER_TABS = 5;

const colorOf = (id) => BY_ID.get(id) || COLORS[0];
const bare = (name) =>
  String(name || '')
    .replace(PREFIX, '')
    .trim();
const tinted = (name, colorId, manager = false) => `${colorOf(colorId).mark} [${manager ? 'G' : 'S'}] ${bare(name)}`;

/** links.json version 2 (sessions 2.0.0): nodes no longer keep the manager's card, the notice queue or its relay state. */
const VERSION = 2;
const DROPPED = ['card', 'events', 'relayedAt', 'inbox', 'seenPrs', 'interruptedAt'];

/** The nodes of an older links.json without the fields 2.0.0 dropped; [changed] says whether any node had one. */
function migrate(nodes) {
  let changed = false;
  for (const n of Object.values(nodes)) {
    for (const k of DROPPED) {
      if (k in n) {
        delete n[k];
        changed = true;
      }
    }
  }
  return changed;
}

class Links {
  constructor(data = {}, now = Date.now) {
    this.now = now;
    this.nodes = { ...(data.nodes || {}) };
    this.seq = Number(data.seq) || 0;
    this.history = Array.isArray(data.history) ? data.history : [];
    this.migrated = !(Number(data.v) >= VERSION) && migrate(this.nodes);
  }

  /** [history] is only the closed tabs of before the reports, until the reports take them in. */
  toJSON() {
    return { v: VERSION, nodes: this.nodes, seq: this.seq, ...(this.history.length ? { history: this.history } : {}) };
  }

  byTab(tabId) {
    return Object.keys(this.nodes).find((k) => this.nodes[k].tabId === tabId) || null;
  }

  /** The tab a [tabId] stands for now: itself, or the current tab of the node that had it before a Maestria restart; null if unknown. */
  current(tabId) {
    if (!tabId || this.byTab(tabId)) return tabId || null;
    const n = Object.values(this.nodes).find((x) => (x.formerTabs || []).includes(tabId));
    return n ? n.tabId : null;
  }

  node(key) {
    return key ? this.nodes[key] || null : null;
  }

  rootOf(key) {
    let k = key;
    const seen = new Set();
    while (this.nodes[k] && this.nodes[k].parent && !seen.has(k)) {
      seen.add(k);
      k = this.nodes[k].parent;
    }
    return k;
  }

  nextColor(except = null) {
    const used = new Map();
    for (const [k, n] of Object.entries(this.nodes)) {
      if (!n.parent && k !== except) used.set(n.color, (used.get(n.color) || 0) + 1);
    }
    let best = COLORS[0];
    for (const c of COLORS) if ((used.get(c.id) || 0) < (used.get(best.id) || 0)) best = c;
    return best.id;
  }

  add({ tabId, parent = null, name, manager = false }) {
    const key = `n${++this.seq}`;
    const color = parent ? this.nodes[parent].color : this.nextColor();
    this.nodes[key] = { tabId, sessionId: null, parent, color, name: bare(name), manager, seenAt: this.now() };
    return key;
  }

  /** O nó de quem chama; uma sessão solta que abre outra vira gerente de uma cor nova. */
  ensure(tabId, name) {
    const key = this.byTab(tabId);
    if (key) {
      this.nodes[key].manager = true;
      return { key, created: false };
    }
    return { key: this.add({ tabId, name, manager: true }), created: true };
  }

  /** Acerta os nós com a lista viva: tabId trocado, sessionId novo (o /clear troca na mesma aba), e esquece o que sumiu há dias. */
  reconcile(sessions) {
    const byTab = new Map(sessions.map((s) => [s.id, s]));
    const bySession = new Map(sessions.filter((s) => s.sessionId).map((s) => [s.sessionId, s]));
    const owned = new Set(
      Object.values(this.nodes)
        .map((n) => n.sessionId)
        .filter(Boolean),
    );
    let changed = false;
    for (const [key, n] of Object.entries(this.nodes)) {
      let s = byTab.get(n.tabId);
      if (s && n.sessionId && s.sessionId && s.sessionId !== n.sessionId) {
        if (bySession.has(n.sessionId) || owned.has(s.sessionId)) s = null;
        else {
          n.sessionId = s.sessionId;
          delete n.guided;
          owned.add(s.sessionId);
          changed = true;
        }
      }
      if (!s && n.sessionId) s = bySession.get(n.sessionId);
      if (s) {
        const now = this.now();
        if (n.tabId !== s.id || (!n.sessionId && s.sessionId) || (s.cwd && n.cwd !== s.cwd) || now - (n.seenAt || 0) > SEEN_MS) changed = true;
        if (n.tabId && n.tabId !== s.id) n.formerTabs = [...(n.formerTabs || []).filter((t) => t !== s.id), n.tabId].slice(-FORMER_TABS);
        n.tabId = s.id;
        if (!n.sessionId && s.sessionId) n.sessionId = s.sessionId;
        if (s.cwd) n.cwd = s.cwd;
        n.seenAt = now;
      } else if (sessions.length && this.now() - (n.seenAt || 0) > FORGET_MS) {
        delete this.nodes[key];
        for (const m of Object.values(this.nodes)) if (m.parent === key) m.parent = n.parent;
        changed = true;
      }
    }
    return changed;
  }

  /** As abas vivas cujo título perdeu a marca da cor (ou a dupla, de gerente); um título que é só a pasta volta ao nome do nó. */
  retitles(sessions) {
    const live = new Map(sessions.filter(isOpen).map((x) => [x.id, x]));
    const out = [];
    for (const n of Object.values(this.nodes)) {
      const s = live.get(n.tabId);
      if (!s || !s.title) continue;
      const shown = bare(s.title);
      const generic = shown === '~' || (s.cwd && shown === path.basename(s.cwd));
      const title = tinted(generic && n.name ? n.name : s.title, n.color, n.manager);
      if (title !== s.title) out.push({ tabId: s.id, title });
    }
    return out;
  }

  /** As abas vivas cuja cor na Maestria não é a do nó; uma Maestria sem session.tint não manda "tint" e fica de fora. */
  tints(sessions) {
    const out = [];
    for (const s of sessions.filter((x) => isOpen(x) && 'tint' in x)) {
      const key = this.byTab(s.id);
      const tint = key ? colorOf(this.nodes[key].color).tint : null;
      if (key && s.tint !== tint) out.push({ tabId: s.id, tint });
    }
    return out;
  }

  /** Pendura a sessão de [tabId] em [parent] (ou a move pra lá); a subárvore dela passa pra cor do pai. */
  link(tabId, parent, name) {
    let key = this.byTab(tabId);
    if (key === parent) return key;
    for (let k = parent; k; k = this.nodes[k] && this.nodes[k].parent) if (k === key) throw new Error('isso faria um ciclo');
    if (!key) key = this.add({ tabId, parent, name });
    this.nodes[key].parent = parent;
    this.paint(key, this.nodes[parent].color);
    return key;
  }

  /** Solta o nó da árvore como gerente de uma cor nova (os filhos vão junto). */
  promote(key) {
    const n = this.nodes[key];
    n.parent = null;
    n.manager = true;
    this.paint(key, this.nextColor(key));
    return key;
  }

  /** Tira o nó; os filhos sobem pro pai dele. */
  remove(key) {
    const n = this.nodes[key];
    if (!n) return;
    delete this.nodes[key];
    for (const m of Object.values(this.nodes)) if (m.parent === key) m.parent = n.parent;
  }

  paint(key, color) {
    this.nodes[key].color = color;
    for (const k of this.children(key)) this.paint(k, color);
  }

  /** O nó e todos os de baixo, em ordem. */
  subtree(key) {
    return [key, ...this.children(key).flatMap((k) => this.subtree(k))];
  }

  children(key) {
    return Object.keys(this.nodes).filter((k) => this.nodes[k].parent === key);
  }

  roots() {
    return Object.keys(this.nodes).filter((k) => !this.nodes[k].parent || !this.nodes[this.nodes[k].parent]);
  }
}

module.exports = { Links, COLORS, colorOf, bare, tinted, isOpen };
