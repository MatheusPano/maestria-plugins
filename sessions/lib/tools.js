'use strict';
// main.js wires `tool.call` to handle(). ctx: { request, mark, stateOf, home, cwd, tabId, isDir, links, sent, save, guide, log } (the tests pass a fake).

const path = require('path');
const { tinted, colorOf, isOpen, bare } = require('./links');
const { typeInto } = require('./wake');
const { RESTING, PROMPT, agentsOf, commandsOf, behindOf, behindText, running, plain, ownedPrs } = require('./state');
const modelOf = require('./model');

const CONFIRM_STEPS = 20;
const CONFIRM_STEP_MS = 250;
/** One open question per session: a new ask waits for the manager's answer (sessions_send) or for the user, at most this long. */
const ASK_MS = 60 * 60 * 1000;

const WAITING =
  'Claude is asking the user something at startup in that tab (usually whether to trust the folder). The model and the prompt are kept and typed by themselves once the user answers: do not send them again. You are told here if the tab closes first.';

const ok = (v) => ({ content: [{ type: 'text', text: typeof v === 'string' ? v : JSON.stringify(v) }] });
const fail = (s) => ({ content: [{ type: 'text', text: String(s) }], isError: true });

class ToolError extends Error {}

function resolveCwd(cwd, { home, cwd: base, isDir }) {
  const raw = String(cwd || '').trim();
  if (!raw) throw new ToolError('cwd é obrigatório.');
  const expanded = raw === '~' ? home : raw.startsWith('~/') ? path.join(home, raw.slice(2)) : raw;
  if (!path.isAbsolute(expanded) && !base) throw new ToolError(`cwd precisa ser absoluto ou começar com ~/: ${raw}`);
  const dir = path.resolve(base || '/', expanded);
  if (!isDir(dir)) throw new ToolError(`Pasta não existe: ${dir}`);
  return dir;
}

const sessionsOf = async (ctx) => {
  const list = (await ctx.request('sessions.list')) || [];
  return ctx.mark ? ctx.mark(list) : list;
};

/** [tabId] as the caller gave it, or the tab that replaced it after a Maestria restart (tab ids change; the conversation does not). */
async function currentTab(ctx, tabId) {
  if (!tabId) return tabId;
  const live = await sessionsOf(ctx);
  if (live.some((s) => s.id === tabId)) return tabId;
  if (ctx.links.reconcile(live)) ctx.save();
  return ctx.links.current(tabId) || tabId;
}

const moved = (asked, tabId) => (asked && asked !== tabId ? { tabIdChanged: { from: asked, to: tabId } } : {});

async function liveTab(ctx, tabId) {
  const s = (await sessionsOf(ctx)).find((x) => x.id === tabId && isOpen(x));
  if (!s) throw new ToolError(`Nenhuma sessão aberta com tabId ${tabId}; veja sessions_list.`);
  return s;
}

/** Quem chama vira (ou já é) o nó pai; uma sessão solta ganha a cor nova no nome da aba. */
async function parentOf(ctx) {
  const { links } = ctx;
  if (!ctx.tabId) return null;
  const existing = links.byTab(ctx.tabId);
  if (existing) {
    links.nodes[existing].manager = true;
    return existing;
  }
  const me = (await sessionsOf(ctx)).find((s) => s.id === ctx.tabId);
  const { key } = links.ensure(ctx.tabId, me ? me.title : 'gerente');
  const title = tinted(links.nodes[key].name, links.nodes[key].color, true);
  await ctx.request('session.rename', { tabId: ctx.tabId, title }).catch((e) => ctx.log && ctx.log('rename do gerente:', e.message));
  return key;
}

async function open({ cwd, name, prompt, model }, ctx) {
  const dir = resolveCwd(cwd, ctx);
  const label = String(name || '').trim();
  if (!label) throw new ToolError('name é obrigatório.');
  const parent = await parentOf(ctx);
  const color = parent ? ctx.links.nodes[parent].color : null;
  const params = { cwd: dir, label: color ? tinted(label, color) : label, background: true };
  const text = String(prompt || '').trim();
  if (text) params.prompt = text;
  const asked = String(model || '').trim();
  if (asked && !modelOf.valid(asked)) throw new ToolError(`model inválido: ${asked}`);
  const onTab = (id) => {
    if (!parent) return;
    ctx.links.add({ tabId: id, parent, name: label });
    ctx.save();
  };
  const { tabId, model: set, first, late } = (await modelOf.openClaude(ctx.request, params, asked, { sleep: ctx.sleep, onTab })) || {};
  if (!tabId) throw new ToolError('A Maestria não devolveu a aba da sessão nova.');
  if (late && ctx.hold) ctx.hold(tabId, first, late);
  const boss = parent ? ctx.links.nodes[parent] : null;
  const index = boss && !boss.guided && ctx.guide ? ctx.guide() : null;
  if (index) {
    boss.guided = true;
    ctx.save();
  }
  return ok({
    tabId,
    name: params.label,
    cwd: dir,
    prompted: Boolean(text) && !late,
    ...(late ? { waiting: WAITING } : {}),
    ...(asked ? { model: set } : {}),
    color: color ? colorOf(color).id : null,
    ...(index ? { managerGuide: index } : {}),
  });
}

function summary(s, links, sent, ctx) {
  const key = links.byTab(s.id);
  const n = links.node(key);
  const parent = n && links.node(n.parent);
  return {
    tabId: s.id,
    kind: s.kind,
    title: s.title,
    cwd: s.cwd,
    branch: s.branch ?? null,
    status: s.status ?? null,
    statusLabel: s.statusLabel ?? null,
    needsYou: Boolean(s.needsYou),
    hibernated: Boolean(s.hibernated),
    backgroundAgents: agentsOf(s),
    backgroundCommands: commandsOf(s),
    color: n ? colorOf(n.color).id : null,
    parentTabId: parent ? parent.tabId : null,
    manager: Boolean(n && n.manager),
    ...(s.kind === 'claude' ? factsOf(s, n, ctx) : {}),
    ...queuedOf(sent, s.id),
  };
}

/** The messages sent with sessions_send that the session has not taken as a prompt yet (no prompt hook seen for them). */
function queuedOf(sent, tabId) {
  const q = sent ? sent.status(tabId).queued : [];
  return q.length
    ? { unconfirmedSends: q.map((m) => ({ text: m.text.length > 200 ? `${m.text.slice(0, 200)}…` : m.text, at: new Date(m.at).toISOString() })) }
    : {};
}

const TEXT = 300;
const SHORT_TEXT = 120;
const REASON_TEXT = 60;
const TRUNK = new Set(['main', 'master', 'develop', 'dev', 'HEAD']);
const clip = (text, max = TEXT) => {
  const t = Array.from(plain(text).replace(/\s+/g, ' ').trim());
  return t.length > max ? `${t.slice(0, max).join('')}…` : t.join('');
};
const iso = (ms) => (ms ? new Date(ms).toISOString() : null);
const STATES = { you: 'needs_you', running: 'running', ended: 'ended', done: 'done' };

/**
 * What the board shows of the session [s], for the manager: its one state (needs_you, running, ended or done), the state line,
 * what was asked, the PRs (own: created by it, cited in a prompt to it, or on its branch; only those prove a done),
 * the task and the images; [node] adds the question it asked the manager, if unanswered.
 */
function factsOf(s, node, ctx) {
  const { st, r } = ctx.stateOf ? ctx.stateOf(s) : { st: null, r: null };
  if (!st) return {};
  const own = new Set(r ? ownedPrs(r, s.branch).map((p) => p.url) : []);
  const prs = ((r && r.prs) || []).map((p) => ({ url: p.url, state: p.state || null, ci: p.ci || 'none', ...(own.has(p.url) ? { own: true } : {}) }));
  const asked = r ? r.asked || r.brief : '';
  return {
    state: STATES[st.col],
    now: st.line,
    ...(st.since ? { since: iso(st.since) } : {}),
    ...(asked ? { asked: clip(asked) } : {}),
    ...(prs.length ? { prs } : {}),
    ...(r && r.task ? { task: { number: r.task.number, state: r.task.state || null } } : {}),
    ...(r && r.images && r.images.length ? { images: r.images.slice(-5) } : {}),
    ...(node && node.asking ? { asksManager: node.asking.text } : {}),
  };
}

const untaken = (sent, tabId) => {
  const q = sent ? sent.status(tabId).queued : [];
  return q.length ? { unconfirmedSends: q.map((m) => clip(m.text, SHORT_TEXT)) } : {};
};

/** The fields a manager needs to act on a session, in compact JSON. */
function lean(s, links, sent, ctx) {
  const n = links.node(links.byTab(s.id));
  return {
    tabId: s.id,
    title: bare(s.title),
    ...factsOf(s, n, ctx),
    ...(s.branch && !TRUNK.has(s.branch) ? { branch: s.branch } : {}),
    ...(behindOf(s) ? { background: behindText(s) } : {}),
    ...untaken(sent, s.id),
  };
}

/** One row of `all: true` (ADR-0018): a live session that asks or runs keeps its facts; any other tab is id, title, state and parent, plus what still waits on someone. */
function row(s, ctx) {
  const { links, sent } = ctx;
  const n = links.node(links.byTab(s.id));
  const parent = n && links.node(n.parent);
  const place = { ...(parent ? { parentTabId: parent.tabId } : {}), ...(n && n.manager ? { manager: true } : {}) };
  if (s.kind !== 'claude') return { tabId: s.id, title: bare(s.title), kind: s.kind };
  const full = lean(s, links, sent, ctx);
  if (s.hibernated || full.state === 'ended' || full.state === 'done') {
    const openPrs = (full.prs || []).filter((p) => p.state === 'OPEN');
    return {
      tabId: s.id,
      title: full.title,
      state: full.state,
      ...(s.hibernated ? { hibernated: true } : {}),
      ...(full.state === 'needs_you' ? { now: clip(full.now, REASON_TEXT), ...(openPrs.length ? { prs: openPrs } : {}) } : {}),
      ...place,
      ...(full.background ? { background: full.background } : {}),
      ...(full.asksManager ? { asksManager: full.asksManager } : {}),
      ...untaken(sent, s.id),
    };
  }
  return {
    ...full,
    ...(full.asked ? { asked: clip(full.asked, SHORT_TEXT) } : {}),
    cwd: s.cwd,
    ...place,
  };
}

/** The full summary of each of [tabIds]; a tab that is not open gets an error in its place. */
async function details(tabIds, ctx) {
  if (!Array.isArray(tabIds) || !tabIds.length) throw new ToolError('tabIds precisa ser uma lista com pelo menos um tabId.');
  const sessions = [];
  for (const asked of new Set(tabIds.map(String))) {
    const tabId = await currentTab(ctx, asked);
    try {
      sessions.push({ ...summary(await liveTab(ctx, tabId), ctx.links, ctx.sent, ctx), ...moved(asked, tabId) });
    } catch (e) {
      if (!(e instanceof ToolError)) throw e;
      sessions.push({ tabId: asked, error: e.message });
    }
  }
  return ok({ sessions });
}

/** Default: the live claude sessions under the caller. `all: true`: every open tab (shells, plugin tabs, hibernated ones, other managers' trees), short. `tabIds`: the full summary of those tabs. */
async function list({ all: everything, mine, tabIds }, ctx) {
  const open = (await sessionsOf(ctx)).filter((s) => isOpen(s) && !s.embedded);
  if (ctx.links.reconcile(open)) ctx.save();
  if (tabIds != null) return details(tabIds, ctx);
  const me = ctx.links.byTab(ctx.tabId);
  if (everything) {
    const parentTab = (s) => {
      const n = ctx.links.node(ctx.links.byTab(s.id));
      const parent = n && ctx.links.node(n.parent);
      return parent ? parent.tabId : null;
    };
    const shown = mine ? open.filter((s) => parentTab(s) === ctx.tabId) : open;
    return ok({ sessions: shown.map((s) => row(s, ctx)), note: 'hibernated, ended and done tabs are short; pass tabIds for the full summary of a tab' });
  }
  const tree = new Set(
    me
      ? ctx.links
          .subtree(me)
          .slice(1)
          .map((k) => ctx.links.nodes[k].tabId)
      : [],
  );
  const claude = open.filter((s) => s.kind === 'claude' && tree.has(s.id));
  const awake = claude.filter((s) => !s.hibernated);
  const sleeping = claude.length - awake.length;
  return ok({
    sessions: awake.map((s) => lean(s, ctx.links, ctx.sent, ctx)),
    ...(sleeping ? { hibernated: sleeping, note: 'hibernated sessions are left out; sessions_send wakes one by tabId, `all: true` lists them' } : {}),
  });
}

/** Runs [one] for each of [tabIds] (or the single [tabId]); a failure on one tab is reported and does not stop the others. */
async function each({ tabIds, ...args }, ctx, one) {
  if (tabIds == null) {
    if (!args.tabId) throw new ToolError('tabId é obrigatório (ou tabIds).');
    return one(args, ctx);
  }
  if (!Array.isArray(tabIds) || !tabIds.length) throw new ToolError('tabIds precisa ser uma lista com pelo menos um tabId.');
  if (args.tabId) throw new ToolError('passe tabId ou tabIds, não os dois.');
  const results = [];
  for (const tabId of [...new Set(tabIds.map(String))]) {
    try {
      results.push({ tabId, ...JSON.parse((await one({ ...args, tabId }, ctx)).content[0].text) });
    } catch (e) {
      if (!(e instanceof ToolError) && ctx.log) ctx.log('tabIds:', e.message);
      results.push({ tabId, error: e && e.message ? e.message : String(e) });
    }
  }
  return ok({ results });
}

async function send({ tabId: asked, text }, ctx) {
  const body = String(text || '').trim();
  if (!body) throw new ToolError('text é obrigatório.');
  const tabId = await currentTab(ctx, asked);
  if (tabId === ctx.tabId) throw new ToolError('Não dá pra mandar mensagem pra própria sessão.');
  const s = await liveTab(ctx, tabId);
  if (s.kind !== 'claude') throw new ToolError(`A aba ${tabId} não é uma sessão do claude.`);
  const before = ctx.sent ? ctx.sent.status(tabId).queued : [];
  const sentAt = Date.now();
  let ready;
  try {
    ready = await typeInto({ request: ctx.request, list: () => sessionsOf(ctx) }, s, body);
  } catch (e) {
    throw new ToolError(e.message);
  }
  const busy = running(ready);
  const node = ctx.links.node(ctx.links.byTab(tabId));
  if (node && node.asking) {
    delete node.asking;
    ctx.save();
  }
  const delivered = await confirmed(ctx, tabId, body, sentAt);
  return ok({
    ...moved(asked, tabId),
    delivered,
    ...(delivered && busy ? { intoRunningTurn: true } : {}),
    ...(s.hibernated ? { woke: true } : {}),
    ...(before.length ? { earlierUnconfirmed: before.map((m) => m.text) } : {}),
  });
}

/** Waits for the prompt hook that shows the session took [text], which fires at once even mid-turn (Claude Code 2.1.33, 2026-11-27, docs/technical/mensagem-com-sessao-ocupada.md); null without a sent log. */
async function confirmed(ctx, tabId, text, since) {
  if (!ctx.sent) return null;
  const sleep = ctx.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  for (let i = 0; i < CONFIRM_STEPS; i++) {
    if (ctx.sent.wasDelivered(tabId, text, since)) return true;
    await sleep(CONFIRM_STEP_MS);
  }
  return ctx.sent.wasDelivered(tabId, text, since);
}

async function rename({ tabId: asked, name }, ctx) {
  const tabId = await currentTab(ctx, asked);
  const label = String(name || '').trim();
  if (!label) throw new ToolError('name é obrigatório.');
  await liveTab(ctx, tabId);
  const n = ctx.links.node(ctx.links.byTab(tabId));
  const title = n ? tinted(label, n.color, n.manager) : label;
  const r = await ctx.request('session.rename', { tabId, title });
  if (n) {
    n.name = label;
    ctx.save();
  }
  return ok({ tabId, ...moved(asked, tabId), title: (r && r.title) || title });
}

async function close({ tabId: asked }, ctx) {
  const { links } = ctx;
  const tabId = await currentTab(ctx, asked);
  if (!tabId) throw new ToolError('tabId é obrigatório.');
  if (tabId === ctx.tabId) throw new ToolError('Não dá pra fechar a própria sessão.');
  const me = links.byTab(ctx.tabId);
  const key = links.byTab(tabId);
  if (!me || !key || !links.subtree(me).includes(key)) throw new ToolError(`A aba ${tabId} não está na sua árvore; só fecha quem você abriu ou ligou.`);
  const s = await liveTab(ctx, tabId);
  if (s.kind !== 'claude') throw new ToolError(`A aba ${tabId} não é uma sessão do claude.`);
  if (!s.hibernated && (s.needsYou || (!RESTING.has(s.status) && s.status !== 'ended'))) {
    throw new ToolError(`A sessão ${tabId} está ${s.statusLabel || s.status}; só fecha quando ela termina o turno e não está esperando o usuário.`);
  }
  if (behindOf(s)) throw new ToolError(`A sessão ${tabId} ainda está rodando em segundo plano (${behindText(s)}); espere terminar.`);
  await ctx.request('session.close', { tabId });
  return ok({ ...moved(asked, tabId), closed: true });
}

const hm = (ms) => new Date(ms).toTimeString().slice(0, 5);

/**
 * A managed session asks its manager: types a framed question into the manager's tab. Refused without a manager, with
 * the manager's tab closed or waiting on the user, and while an earlier question of the same session is unanswered.
 */
async function askManager({ question, context }, ctx) {
  const body = String(question || '').trim();
  if (!body) throw new ToolError('question is required.');
  const { links } = ctx;
  const node = links.node(links.byTab(ctx.tabId));
  const boss = node && links.node(node.parent);
  if (!boss) throw new ToolError('This session has no manager: end your turn with the question to the user instead.');
  const now = Date.now();
  if (node.asking && now - node.asking.at < ASK_MS) {
    throw new ToolError(
      `You already asked your manager at ${hm(node.asking.at)} and it has not answered yet: its answer arrives typed into this session. Wait for it, or end your turn with the question to the user.`,
    );
  }
  const sessions = await sessionsOf(ctx);
  const m = sessions.find((x) => x.id === boss.tabId && isOpen(x));
  if (!m || m.kind !== 'claude') throw new ToolError("Your manager's tab is closed: end your turn with the question to the user instead.");
  if (m.needsYou || PROMPT.has(m.status))
    throw new ToolError('Your manager is waiting on the user (a permission or a question in its tab): end your turn with the question to the user instead.');
  const me = sessions.find((x) => x.id === ctx.tabId);
  const title = bare(me ? me.title : node.name) || node.name;
  const extra = String(context || '').trim();
  const text = [`[sessions] ${title} (tabId ${ctx.tabId}) asks: ${body}`, extra && `context: ${extra}`, `Answer with sessions_send to tabId ${ctx.tabId}.`]
    .filter(Boolean)
    .join('\n');
  node.asking = { at: now, text: body.length > TEXT ? `${body.slice(0, TEXT)}…` : body };
  ctx.save();
  const sentAt = Date.now();
  try {
    await typeInto({ request: ctx.request, list: () => sessionsOf(ctx) }, m, text);
  } catch (e) {
    delete node.asking;
    ctx.save();
    throw new ToolError(e.message);
  }
  const delivered = await confirmed(ctx, m.id, text, sentAt);
  return ok({ manager: bare(m.title), delivered, ...(delivered && running(m) ? { intoRunningTurn: true } : {}) });
}

const HANDLERS = {
  sessions_open: open,
  sessions_list: list,
  sessions_send: (a, ctx) => each(a, ctx, send),
  sessions_rename: rename,
  sessions_close: (a, ctx) => each(a, ctx, close),
  sessions_ask_manager: askManager,
};

async function handle(name, args, ctx) {
  const fn = HANDLERS[name];
  if (!fn) return fail(`ferramenta desconhecida: ${name}`);
  try {
    return await fn(args || {}, ctx);
  } catch (e) {
    const msg = e && e.message ? e.message : String(e);
    if (!(e instanceof ToolError) && ctx.log) ctx.log(`ferramenta ${name} falhou:`, msg);
    return fail(msg);
  }
}

module.exports = { handle, resolveCwd, ToolError, ASK_MS };
