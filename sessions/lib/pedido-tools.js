'use strict';
// sessions_pedidos_register and sessions_pedidos_attach (ADR-0002), open to every session. ctx: { tabId, links, pedidos, sync }.

const { PedidoError } = require('./pedidos');

const brief = (p) => ({ id: p.id, title: p.title, kind: p.kind, state: p.state, ...(p.task ? { task: p.task } : {}) });

/** The nearest manager above (a session opened by a session files under the manager on top), or the root. */
function managerOf(links, key) {
  let node = links.node(key);
  while (node && !node.manager && node.parent && links.node(node.parent)) node = links.node(node.parent);
  return node;
}

/** Who registers: a manager files for itself; a session of a manager files for that manager and is the one doing it; a loose session is both. */
function callerOf(ctx) {
  const { links, tabId } = ctx;
  const key = links && tabId ? links.byTab(tabId) : null;
  const node = key ? links.node(key) : null;
  if (node && node.manager) return { manager: tabId, session: null };
  const boss = node && node.parent ? managerOf(links, node.parent) : null;
  if (boss) return { manager: boss.tabId, session: tabId || null };
  return { manager: null, session: tabId || null };
}

async function register({ items }, ctx) {
  const list = Array.isArray(items) ? items : [];
  const by = callerOf(ctx);
  const done = ctx.pedidos.register(
    list.map((it) => ({ title: it && it.title, text: it && it.text, kind: it && it.kind, updates: it && it.updates })),
    by,
  );
  const out = [];
  for (const [i, p] of done.entries()) {
    const task = ctx.sync ? await ctx.sync.taskFor(p, { space: list[i].space }) : p.task;
    out.push(brief({ ...p, task }));
  }
  return { pedidos: out, ...(by.manager && !by.session ? { next: 'sessions_pedidos_attach each pedido to the session you open for it.' } : {}) };
}

function attach({ id, session, task, pr }, ctx) {
  return brief(ctx.pedidos.attach({ id, session: session ? String(session).trim() : undefined, task, pr }));
}

const HANDLERS = { sessions_pedidos_register: register, sessions_pedidos_attach: attach };

module.exports = { HANDLERS, callerOf, PedidoError };
