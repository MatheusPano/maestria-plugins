'use strict';

const fs = require('fs');
const { execFile } = require('child_process');
const os = require('os');
const path = require('path');
const mx = require('./maestria');
const tools = require('./lib/tools');
const { Links, tinted, bare, isOpen } = require('./lib/links');
const { awake, typeInto } = require('./lib/wake');
const { Sent, fromUser } = require('./lib/sent');
const { Store, dayOf, shiftDay } = require('./lib/store');
const { look, panel, sidebar, ending } = require('./lib/board');
const { stateOf, closable, heldOpen, PROMPT, RESTING } = require('./lib/state');
const { replies, cwdOf } = require('./lib/replies');
const { Revival, CONTINUE } = require('./lib/revive');
const { facts } = require('./lib/facts');
const compact = require('./lib/compact');
const modelOf = require('./lib/model');
const { wasStarted } = require('./lib/started');
const guide = require('./lib/guide');
const reminder = require('./lib/reminder');

const MANAGER_BRIEF = [
  'Você é um gerente de sessões na Maestria. Divida o trabalho e delegue: abra uma sessão por frente com sessions_open',
  '(o prompt se sustenta sozinho, a sessão nova não sabe nada desta conversa) e mande instruções com sessions_send (tabIds manda o mesmo texto a várias).',
  'As sessões que você abre ganham a sua cor. Não faça o trabalho pesado você mesmo: coordene, junte os resultados e reporte.',
  'Você não escreve estado: o painel sai de fatos, e sessions_list traz de cada sessão o estado (needs_you, running, ended ou done), a linha do agora, o que foi pedido, PRs, task e imagens.',
  'Feito só com prova: um PR da sessão mergeado ou a task dela finalizada depois que ela começou, ou o clique do William.',
  'Você só é acordado pelo usuário ou por uma sessão sua que chama sessions_ask_manager: a pergunta chega como "[sessions] <sessão> (tabId …) asks: …"; responda com sessions_send para esse tabId.',
  'Nunca diga que algo está pronto sem ter conferido. O pedido do usuário chega na próxima mensagem.',
].join(' ');

const PANEL = 'painel';
const IMAGES = 'imagens';
const ANSWER = 'resposta';
const LIBRARY = fs.readFileSync(path.join(__dirname, 'ui', 'panel.rfwtxt'), 'utf8');
/** A tab that did not close waits this long before the next try. */
const RETRY_MS = 10 * 60 * 1000;
/** No event tells a focus change: while an open done is unseen, the focused tab is asked this often. */
const FOCUS_MS = 2000;
/** A manager that cannot take the notice of a lost prompt is tried again every [tell.step], for this long. */
const TELL_MS = 60 * 60 * 1000;
const tell = { step: 5000 };

const state = {
  links: new Links(),
  file: null,
  dataDir: null,
  store: null,
  revival: null,
  facts: null,
  sent: new Sent(),
  settings: {},
  lastSessions: [],
  timer: null,
  refreshing: Promise.resolve(),
  open: false,
  probed: false,
  libraryShown: false,
  ui: { filter: null, day: null, ended: false, writing: {}, team: {}, clears: {}, pasted: {} },
  retitled: new Map(),
  tinted: new Map(),
  compacted: new Map(),
  closeFailed: new Map(),
  held: new Set(),
  focused: null,
};

const setting = (id, fallback) => (state.settings[id] === undefined ? fallback : state.settings[id]);
const readReply = replies(os.homedir());
const banner = (text) => mx.request('window.showBanner', { text }).catch(() => {});

/** The mx.request, noting what the plugin types into a tab (and the first prompt of a tab it opens): that is not you typing. */
async function request(method, params) {
  if (method === 'terminal.sendText' && params && params.tabId) state.sent.note(params.tabId, params.text, Boolean(params.submit));
  if (method === 'session.openClaude' && params && params.prompt) state.sent.expect(params.prompt);
  const r = await mx.request(method, params).catch((e) => {
    if (method === 'terminal.sendText' && params && params.tabId) state.sent.drop(params.tabId, params.text);
    throw e;
  });
  if (method === 'session.openClaude' && params && params.prompt && r && r.tabId) state.sent.claim(r.tabId, params.prompt);
  return r;
}

/** What a tab whose first prompt is still kept needs from you, or '' when it goes by itself. */
function heldLabel(s) {
  if (s.exited || ![...state.held].some((n) => n.tabId === s.id)) return '';
  if (!s.sessionId && !wasStarted(s.id))
    return RESTING.has(s.status) ? 'responda o Claude ou mande um oi: o primeiro pedido vai depois' : 'confia nesta pasta?';
  return s.focused && RESTING.has(s.status) ? 'saia desta aba: o primeiro pedido vai sozinho' : '';
}
const markHeld = (sessions) =>
  sessions.map((s) => {
    const statusLabel = heldLabel(s);
    return statusLabel ? { ...s, needsYou: true, statusLabel } : s;
  });
const mark = (sessions) => markHeld(state.revival ? state.revival.mark(state.store.mark(sessions)) : sessions);

/** Keeps [first] of [tabId] on its node until [late] says it was typed, so a restart of the plugin goes on from it. */
function hold(tabId, first, late) {
  const node = state.links.node(state.links.byTab(tabId)) || { tabId };
  node.first = first;
  state.held.add(node);
  save();
  late
    .catch((e) => {
      mx.log('held prompt:', e.message);
      return false;
    })
    .then((sent) => {
      state.held.delete(node);
      delete node.first;
      save();
      return sent ? null : undelivered(node);
    })
    .catch((e) => mx.log('held prompt:', e.message));
}
const askTrust = () => banner('uma sessão nova está com uma pergunta do Claude (confia na pasta?): responda na aba dela e o pedido vai sozinho');

/** The first prompt of [node] was lost: you are told now, its manager as soon as it can take text. */
async function undelivered(node) {
  const name = bare(node.name) || node.tabId;
  banner(`"${name}" não recebeu o primeiro pedido: a aba fechou ou recusou o texto`);
  const text = `[sessions] ${name} (tabId ${node.tabId}) did NOT get its first prompt: its tab closed or refused the text at startup.`;
  for (const until = Date.now() + TELL_MS; Date.now() < until; await new Promise((r) => setTimeout(r, tell.step).unref())) {
    const boss = state.links.node(node.parent);
    if (!boss) return;
    const m = (await listSessions().catch(() => [])).find((s) => s.id === boss.tabId && isOpen(s));
    const told = m && (await typeInto(wakeIo, m, text).catch((e) => mx.log('manager not told yet:', e.message)));
    if (told) return;
  }
}

/** The prompts still held when the plugin stopped; a Maestria restart may give the tab another id, which reconcile puts on the node. */
function resumeHeld() {
  for (const node of Object.values(state.links.nodes)) {
    if (node.first && node.tabId)
      hold(
        node.tabId,
        node.first,
        modelOf.typeLater(request, () => node.tabId, node.first, { touched: true }),
      );
  }
}
const listSessions = async () => mark((await mx.request('sessions.list')) || []);

const wakeIo = {
  request,
  list: () => mx.request('sessions.list'),
  notice: (s) => banner(`acordando ${bare(s.title)}; a mensagem vai quando ela estiver pronta`),
};

const isDir = (p) => {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
};

function writeLinks() {
  if (!state.file) return;
  const tmp = `${state.file}.tmp`;
  try {
    fs.mkdirSync(path.dirname(state.file), { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify(state.links.toJSON()));
    fs.renameSync(tmp, state.file);
  } catch (e) {
    mx.log('links.json not saved:', e.message);
  }
}

function save() {
  writeLinks();
  schedule();
}

/** Reads the tree; a broken file is kept aside and the copy of the last start takes over. */
function loadLinks() {
  const bak = `${state.file}.bak`;
  try {
    state.links = new Links(JSON.parse(fs.readFileSync(state.file, 'utf8')));
    fs.copyFileSync(state.file, bak);
    if (state.links.migrated) writeLinks();
    return;
  } catch (e) {
    if (e.code !== 'ENOENT') {
      mx.log('links.json unreadable, using the copy:', e.message);
      try {
        fs.renameSync(state.file, `${state.file}.broken-${Date.now()}`);
      } catch {}
    }
  }
  try {
    state.links = new Links(JSON.parse(fs.readFileSync(bak, 'utf8')));
  } catch {
    state.links = new Links();
  }
}

/** Sends each tab only the fix not asked yet ([value] says which); a tab already right leaves [memo]. */
function sendOnce(memo, wrong, value, send) {
  for (const tabId of [...memo.keys()]) if (!wrong.some((w) => w.tabId === tabId)) memo.delete(tabId);
  const fresh = wrong.filter((w) => memo.get(w.tabId) !== value(w));
  for (const w of fresh) memo.set(w.tabId, value(w));
  return Promise.all(fresh.map(send));
}

/** A done backed by a proof is written down the first time the board sees it, and taken back when a PR of its own is open. */
function settleDone(sessions, now) {
  for (const s of sessions) if (s.sessionId && heldOpen(state.store.get(s.sessionId), s.branch)) state.store.retract(s.sessionId);
  for (const e of look(state.links, sessions, state.store, now))
    if (e.st.code === 'proof' && e.s.sessionId) state.store.markDone(e.s.sessionId, { by: 'fact', text: e.st.proof.text, key: e.st.proof.key });
}

/**
 * William saw a done when he left its tab or came to it. The tab focused at the start is no sign (a restart restores
 * it), nor one that got the focus because the focused tab closed, nor is a done that landed after he left: [seeLeft] runs before the new dones are settled, [seeCame] after.
 */
const focusedOf = (sessions) => sessions.find((s) => s.focused) || null;
const movedFrom = (sessions, was, at) => Boolean(was && at && at.id !== was.id && sessions.some((s) => s.id === was.id));
function seeLeft(sessions) {
  const was = state.focused;
  if (movedFrom(sessions, was, focusedOf(sessions)) && was.sessionId) state.store.markSeen(was.sessionId);
}
function seeCame(sessions) {
  const at = focusedOf(sessions);
  if (movedFrom(sessions, state.focused, at) && at.sessionId) state.store.markSeen(at.sessionId);
  if (at) state.focused = { id: at.id, sessionId: at.sessionId || null };
}

/** A done tab he has seen, off screen, closes by itself (never a manager's): the done stays in "feito", with retomar. */
async function closeDone(sessions, now) {
  for (const e of look(state.links, sessions, state.store, now)) {
    const { s, r, st } = e;
    if (st.col !== 'done' || !r || !r.done || !r.done.seen || s.focused || s.onScreen || !closable(s) || e.manager) continue;
    if (e.key && state.links.children(e.key).length) continue;
    const opened = Date.parse(s.startedAt);
    if (Number.isFinite(opened) && r.done.at < opened) continue;
    if (now - (state.closeFailed.get(s.id) || 0) < RETRY_MS) continue;
    try {
      await mx.request('session.close', { tabId: s.id });
    } catch (err) {
      state.closeFailed.set(s.id, now);
      mx.log('done tab not closed', s.id, err.message);
    }
  }
}

/** Sends /compact to the idle managers whose context passed the setting; one ask per manager every 15 min. */
async function compactIdle(sessions) {
  const threshold = Number(setting('compactAt', 120)) * 1000;
  const tabs = compact.due(state.links, sessions, (s) => ({ context: s.context ? s.context.tokens : 0 }), { threshold, compacted: state.compacted });
  for (const tabId of tabs) {
    state.compacted.set(tabId, Date.now());
    await request('terminal.sendText', { tabId, text: '/compact', submit: true }).catch((e) => mx.log('compact:', e.message));
  }
}

const panelData = (sessions) => panel(state.links, sessions, state.store, state.ui);

/** The library goes once per process: sending it again rebuilds the view and loses the scroll. */
function panelUpdate(sessions) {
  const data = panelData(sessions);
  return state.libraryShown ? { viewId: PANEL, data } : { viewId: PANEL, title: 'sessões', rfw: { library: LIBRARY, root: 'root' }, data };
}

async function refresh() {
  const now = Date.now();
  const sessions = await listSessions();
  state.lastSessions = sessions;
  state.store.see(sessions);
  state.revival.see(sessions);
  seeLeft(sessions);
  settleDone(sessions, now);
  seeCame(sessions);
  await closeDone(sessions, now);
  await compactIdle(sessions);
  if (state.links.reconcile(sessions)) writeLinks();
  state.store.pollFacts(sessions, state.facts).catch((e) => mx.log('facts:', e.message));
  await sendOnce(
    state.retitled,
    state.links.retitles(sessions),
    (w) => w.title,
    ({ tabId, title }) => mx.request('session.rename', { tabId, title }).catch((e) => mx.log('rename:', e.message)),
  );
  await sendOnce(
    state.tinted,
    state.links.tints(sessions),
    (w) => w.tint,
    ({ tabId, tint }) => mx.request('session.tint', { tabId, tint }).catch((e) => mx.log('tint:', e.message)),
  );
  await mx.request('sidebar.update', sidebar(state.links, sessions, state.store, now));
  if (state.ui.filter && !state.links.nodes[state.ui.filter]) state.ui.filter = null;
  if (state.open || !state.probed) {
    state.probed = true;
    const r = await mx.request('view.update', panelUpdate(sessions)).catch(() => ({ open: false }));
    state.open = Boolean(r && r.open !== false);
    state.libraryShown = state.libraryShown || state.open;
  }
}

function schedule() {
  if (state.timer) return;
  state.timer = setTimeout(() => {
    state.timer = null;
    state.refreshing = state.refreshing.then(refresh).catch((e) => mx.log('refresh:', e.message));
  }, 300);
}

/** Opens the board; [key] filters it to that manager's tree ('' shows every session). */
async function showPanel(key) {
  state.ui.filter = key && state.links.nodes[key] ? key : null;
  const sessions = await listSessions();
  await mx.request('view.open', { viewId: PANEL, title: 'sessões', rfw: { library: LIBRARY, root: 'root' }, data: panelData(sessions) });
  state.open = true;
  state.libraryShown = true;
  return null;
}

const OTHER = ':outra-pasta';

/** Asks for a path until it is a folder that exists; null when cancelled. */
async function askFolder() {
  let value = '';
  for (;;) {
    const typed = await mx.request('window.input', { title: 'novo gerente: caminho da pasta', placeholder: '~/projetos/x ou /var/www/x', value });
    value = String(typed || '').trim();
    if (!value) return null;
    const dir = path.resolve(os.homedir(), value.replace(/^~(?=$|\/)/, os.homedir()));
    if (isDir(dir)) return dir;
    await banner(`não é uma pasta: ${dir}`);
  }
}

async function createManager(context = {}) {
  const folders = (await mx.request('folders.list').catch(() => [])) || [];
  const items = folders.map((f) => ({ value: f.root, label: f.name || path.basename(f.root), detail: f.root }));
  if (context.cwd && !items.some((i) => i.value === context.cwd)) items.unshift({ value: context.cwd, label: path.basename(context.cwd), detail: context.cwd });
  items.push({ value: OTHER, label: 'outra pasta…', detail: 'digitar o caminho' });
  const picked = await mx.request('window.pick', { title: 'novo gerente: pasta', items });
  const cwd = picked === OTHER ? await askFolder() : picked;
  if (!cwd) return null;
  const name = await mx.request('window.input', { title: 'novo gerente: nome', placeholder: 'ex.: tarefas do Wiboor' });
  if (!name) return null;
  const key = state.links.add({ tabId: null, name, manager: true });
  const node = state.links.nodes[key];
  const index = guide.text();
  node.guided = Boolean(index);
  const params = { cwd, label: tinted(name, node.color, true), prompt: index ? `${MANAGER_BRIEF}\n\n${index}` : MANAGER_BRIEF };
  try {
    const wanted = String(setting('managerModel', 'sonnet') || '').trim();
    const { tabId, model, first, late } = await modelOf.openClaude(request, params, wanted, { onTab: (id) => (node.tabId = id) });
    node.tabId = tabId;
    if (late) {
      hold(tabId, first, late);
      askTrust();
    } else if (wanted && !model) banner(`modelo inválido nas configurações: "${wanted}"; o gerente abriu no modelo padrão`);
    save();
  } catch (e) {
    delete state.links.nodes[key];
    return banner(`não abriu o gerente: ${e.message}`);
  }
  return showPanel(key);
}

const exec = (cmd, args) =>
  new Promise((resolve) => {
    execFile(cmd, args, { timeout: 8000 }, (err, stdout) =>
      resolve({ code: err ? (Number.isInteger(err.code) ? err.code : 1) : 0, stdout: String(stdout || '') }),
    );
  });

const ctx = ({ tabId, cwd }) => ({
  request,
  mark,
  stateOf: (s) => {
    const r = s.sessionId ? state.store.get(s.sessionId) : null;
    return { st: stateOf(s, r), r };
  },
  home: os.homedir(),
  cwd,
  tabId,
  isDir,
  links: state.links,
  sent: state.sent,
  save,
  hold: (...a) => {
    hold(...a);
    askTrust();
  },
  guide: () => guide.text(),
  log: (...a) => mx.log(...a),
});

/** The manager's guide on SessionStart in, the 3.x pedidos reminder out (ADR-0014). */
function installHooks() {
  const file = reminder.settingsPath();
  try {
    if (reminder.removePedidos(file) === 'removed') mx.log(`pedidos reminder hook removed from ${file}`);
    const how = reminder.installHook(file, { event: 'SessionStart', matcher: guide.MATCHER, command: guide.command(state.file), mark: guide.MARK });
    if (how !== 'present') mx.log(`guide: SessionStart hook ${how} in ${file}`);
  } catch (e) {
    mx.log('settings hooks:', e.message);
  }
}

mx.onRequest('initialize', (params) => {
  state.dataDir = params.dataDir || path.join(os.homedir(), '.maestria-rs', 'plugin-data', 'maestria.sessions');
  state.settings = params.settings || {};
  state.file = path.join(state.dataDir, 'links.json');
  state.focused = null;
  loadLinks();
  state.facts = facts({ exec });
  state.store = new Store({
    file: path.join(state.dataDir, 'sessions.json'),
    links: () => state.links,
    readReply,
    readAgent: readReply.agent,
    changed: schedule,
    log: (...a) => mx.log(...a),
  });
  state.revival = new Revival({
    request,
    list: () => mx.request('sessions.list'),
    midTurn: (s) => state.store.working(s.sessionId),
    changed: schedule,
    log: (...a) => mx.log(...a),
  });
  process.on('exit', () => state.store.flush());
  installHooks();
  resumeHeld();
  mx.request('view.close', { viewId: 'pedidos' }).catch(() => {});
  return {};
});

mx.onNotification('settings.changed', ({ settings }) => {
  state.settings = settings || {};
  schedule();
});

mx.onRequest('tool.call', ({ tool, args, tabId, cwd }) => tools.handle(tool, args, ctx({ tabId, cwd })));

mx.onRequest('command.invoke', ({ command, context }) => {
  if (command === 'gerente') createManager(context).catch((e) => mx.log('gerente:', e.message));
  if (command === 'painel') showPanel('').catch((e) => mx.log('painel:', e.message));
  return null;
});

/** The Stop hook comes before Claude Code shows its suggestion: the board looks again a little later. */
const SUGGESTION_WAIT = [1500, 4000];

mx.onNotification('event', ({ type, tabId, name, payload }) => {
  if (type === 'hook' && tabId && state.store) {
    const s = state.lastSessions.find((x) => x.id === tabId) || null;
    const own = name === 'UserPromptSubmit' ? fromUser(state.sent, tabId, (payload || {}).prompt) : null;
    state.store.hook(name, payload, s, { byUser: Boolean(own) });
    const key = own ? state.links.byTab(tabId) : null;
    if (key && state.links.nodes[key].asking) {
      delete state.links.nodes[key].asking;
      writeLinks();
    }
    if (name === 'Stop') for (const ms of SUGGESTION_WAIT) setTimeout(schedule, ms);
  }
  if (type === 'sidebar.shown' || type === 'hook' || String(type).startsWith('session.')) schedule();
});

/** The open tab of the card [sid] (a sessionId, or "@<tabId>" for a tab without one). */
async function tabOf(sid) {
  const sessions = await listSessions();
  const s = String(sid).startsWith('@') ? sessions.find((x) => x.id === sid.slice(1) && isOpen(x)) : sessions.find((x) => x.sessionId === sid && isOpen(x));
  if (!s) throw new Error('essa aba fechou');
  return s;
}

/** The tab of [sid] awake and out of a prompt: ready for what the card sends. */
async function readyTab(sid) {
  const s = await awake(wakeIo, await tabOf(sid));
  if (s.needsYou || PROMPT.has(s.status)) throw new Error(`"${bare(s.title)}" está esperando você na aba: responda lá`);
  return s;
}

/** Sends the card's text to its session; empty sends the pasted images, or else Claude's suggestion. */
async function send(sid, text) {
  const s = await tabOf(sid);
  const pasted = Boolean(state.ui.pasted[sid]);
  const body = String(text || '').trim() || (pasted ? '' : s.promptSuggestion || '');
  if (!body && !pasted) return null;
  if (body) await typeInto(wakeIo, s, body);
  else await request('terminal.sendText', { tabId: (await readyTab(sid)).id, text: '', submit: true });
  delete state.ui.pasted[sid];
  delete state.ui.writing[sid];
  state.ui.clears[sid] = (state.ui.clears[sid] || 0) + 1;
  schedule();
  return banner(`enviado para ${bare(s.title)}`);
}

/** Pastes the clipboard image into the card's tab: it waits in the tab's prompt until the message goes. */
async function paste(sid) {
  const s = await readyTab(sid);
  await request('terminal.pasteClipboard', { tabId: s.id });
  state.ui.pasted[sid] = (state.ui.pasted[sid] || 0) + 1;
  return banner(`imagem colada no prompt de ${bare(s.title)}; ela vai com a próxima mensagem`);
}

/** "continuar" on a conversation cut mid-turn: wakes it if needed and asks it to go on. */
async function resumeTurn(sid) {
  const s = await readyTab(sid);
  await request('terminal.sendText', { tabId: s.id, text: CONTINUE, submit: true });
  state.revival.drop(s.id);
  return schedule();
}

/** "fechar a aba": refused while it works, so nothing is lost. */
async function closeTab(sid) {
  const s = await tabOf(sid);
  if (!closable(s)) throw new Error(`"${bare(s.title)}" está trabalhando; feche quando o turno acabar`);
  await mx.request('session.close', { tabId: s.id });
  state.store.markSeen(s.sessionId);
  return schedule();
}

/** Opens the conversation [sessionId] again (claude --resume) in a new tab, in its folder, with its name and color. */
async function reopenConversation({ sessionId, name, cwd: was, color = null, manager = false }) {
  if (!sessionId) throw new Error(`não sei qual conversa era "${name}"`);
  const cwd = (was && isDir(was) && was) || cwdOf(os.homedir(), sessionId);
  if (!cwd || !isDir(cwd)) throw new Error(`não achei a pasta da conversa "${name}"`);
  const label = color ? tinted(name, color, manager) : name;
  const r = await mx.request('session.openClaude', { cwd, label, resume: sessionId });
  if (!r || !r.resumed) {
    if (r && r.tabId) await mx.request('session.close', { tabId: r.tabId }).catch(() => {});
    throw new Error('esta Maestria ainda não retoma conversas por plugin; atualize a Maestria');
  }
  return r.tabId;
}

/** Focuses the tab [tabId]; from the board, that is William going to see it. */
async function goTo(tabId) {
  await mx.request('session.focus', { tabId });
  const s = state.lastSessions.find((x) => x.id === tabId);
  if (s && state.store.markSeen(s.sessionId)) schedule();
  return null;
}

/** "retomar" a done whose tab closed: focuses it when it is open again, else resumes it in a new tab. */
async function resume(sid) {
  const open = (await listSessions()).find((s) => s.sessionId === sid && isOpen(s));
  if (open) return goTo(open.id);
  const r = state.store.get(sid);
  if (!r) return null;
  const key = Object.keys(state.links.nodes).find((k) => state.links.nodes[k].sessionId === sid);
  const node = key ? state.links.nodes[key] : null;
  const tabId = await reopenConversation({ sessionId: sid, name: r.name, cwd: r.cwd, color: node ? node.color : null, manager: Boolean(node && node.manager) });
  if (node) node.tabId = tabId;
  state.store.markSeen(sid);
  return save();
}

/** A manager whose tab closed, back in a new tab. */
async function resumeManager(key) {
  const n = state.links.nodes[key];
  if (!n) return null;
  n.tabId = await reopenConversation({ sessionId: n.sessionId, name: n.name, cwd: n.cwd, color: n.color, manager: true });
  return save();
}

async function renameManager(key) {
  const n = state.links.nodes[key];
  if (!n) return null;
  const typed = await mx.request('window.input', { title: 'renomear o gerente', placeholder: 'nome do gerente', value: bare(n.name) });
  const name = bare(String(typed || '').trim());
  if (!name || !state.links.nodes[key]) return null;
  n.name = name;
  save();
  const s = (await listSessions()).find((x) => x.id === n.tabId && isOpen(x));
  if (s) await mx.request('session.rename', { tabId: s.id, title: tinted(name, n.color, true) }).catch((e) => mx.log('rename:', e.message));
  return null;
}

/** Takes an open tab out of the tree's look: its title without the color mark, and no tint. */
async function release(s) {
  await mx.request('session.rename', { tabId: s.id, title: bare(s.title) }).catch(() => {});
  await mx.request('session.tint', { tabId: s.id, tint: null }).catch(() => {});
}

/** "desfazer o gerente": the tree of [key] leaves the links; its tabs stay open, plain. */
async function releaseManager(key) {
  if (!state.links.nodes[key]) return null;
  const keys = state.links.subtree(key);
  const tabs = new Set(keys.map((k) => state.links.nodes[k].tabId));
  for (const k of keys.reverse()) state.links.remove(k);
  if (state.ui.filter === key) state.ui.filter = null;
  save();
  for (const s of (await listSessions()).filter((x) => tabs.has(x.id) && isOpen(x))) await release(s);
  return null;
}

async function retitle(keys) {
  const sessions = (await mx.request('sessions.list')) || [];
  for (const key of keys) {
    const n = state.links.nodes[key];
    const s = n && sessions.find((x) => x.id === n.tabId);
    if (s) await mx.request('session.rename', { tabId: s.id, title: tinted(s.title, n.color, n.manager) }).catch((e) => mx.log('rename:', e.message));
  }
}

/** The images the session [sid] made, one at a time, copied into the data folder where the view can draw them. */
async function showShots(sid, i = null) {
  const r = state.store.get(sid);
  const files = r ? state.store.images(r) : [];
  if (!files.length) return banner('as imagens dessa sessão não estão mais no disco');
  const at = i === null ? files.length - 1 : Math.max(0, Math.min(files.length - 1, i));
  const shown = path.join('shots', `shot-${Date.now()}${path.extname(files[at]).toLowerCase()}`);
  const dir = path.join(state.dataDir, 'shots');
  fs.mkdirSync(dir, { recursive: true });
  for (const old of fs.readdirSync(dir)) fs.rmSync(path.join(dir, old), { force: true });
  fs.copyFileSync(files[at], path.join(state.dataDir, shown));
  const data = {
    path: shown,
    label: `${at + 1} de ${files.length} · ${path.basename(files[at])}`,
    many: files.length > 1,
    hasPrev: at > 0,
    hasNext: at < files.length - 1,
    prev: `shot:${sid}:${at - 1}`,
    next: `shot:${sid}:${at + 1}`,
  };
  const title = `imagens · ${r.name}`;
  const was = await mx.request('view.update', { viewId: IMAGES, title, data }).catch(() => ({ open: false }));
  if (was && was.open !== false) return null;
  return mx.request('view.open', { viewId: IMAGES, title, modal: true, width: 1240, height: 820, rfw: { library: LIBRARY, root: 'image' }, data });
}

/** The whole last reply of the conversation [sid] at the done of [at], which counts as seen once it is on screen. */
async function showReply(sid, at) {
  const r = state.store.get(sid);
  const done = r && [r.done, ...r.past].find((d) => d && d.at === at);
  if (!done) return null;
  const open = state.lastSessions.find((s) => s.sessionId === sid && isOpen(s));
  const data = {
    text: (done === r.done ? r.reply : done.reply) || 'A última resposta dessa sessão não ficou guardada.',
    proof: ending(done, Date.now()),
    go: `resume:${sid}`,
    goLabel: open ? 'ir para a aba' : 'retomar a conversa',
  };
  await mx.request('view.open', {
    viewId: ANSWER,
    title: `como ficou · ${r.name}`,
    modal: true,
    width: 860,
    height: 720,
    rfw: { library: LIBRARY, root: 'answer' },
    data,
  });
  if (done === r.done) state.store.markSeen(sid);
  return schedule();
}

/** The PR [i] of the session [sid]. */
function openPr(sid, i) {
  const r = state.store.get(sid);
  const pr = r && r.prs[Number(i)];
  return pr ? mx.request('window.openUrl', { url: pr.url }) : null;
}

/** The day the "feito" column shows: the previous day with a done, or the next day up to today. */
function moveDay(where) {
  const today = dayOf(Date.now());
  const day = state.ui.day || today;
  if (where === 'prev') state.ui.day = state.store.daysBefore(day)[0] || state.ui.day;
  else {
    const next = shiftDay(day, 1);
    state.ui.day = next >= today ? null : next;
  }
  return schedule();
}

/** The tree edits of the sidebar's menus. */
async function onTree(verb, a, b) {
  const links = state.links;
  const titleOf = async (tabId) => ((await mx.request('sessions.list')) || []).find((s) => s.id === tabId)?.title || tabId;
  if (verb === 'manager') {
    const { key } = links.ensure(a, await titleOf(a));
    save();
    return retitle([key]);
  }
  if (verb === 'promote') {
    links.promote(a);
    save();
    return retitle(links.subtree(a));
  }
  if (verb === 'link') {
    const key = links.link(b, a, await titleOf(b));
    save();
    return retitle(links.subtree(key));
  }
  if (verb === 'unlink') {
    const n = links.nodes[a];
    links.remove(a);
    save();
    const s = n && (await listSessions()).find((x) => x.id === n.tabId && isOpen(x));
    if (s) await release(s);
  }
  return null;
}

async function onAction(act, values) {
  const [verb, a = '', ...rest] = act.split(':');
  const b = rest.join(':');
  if (verb === 'go') return goTo(a);
  if (verb === 'send') return send(a, values && values.text);
  if (verb === 'paste') return paste(a);
  if (verb === 'done') {
    state.store.markDone(a, { by: 'you', text: 'marcado por você' });
    return schedule();
  }
  if (verb === 'reopen') {
    state.store.reopen(a);
    return schedule();
  }
  if (verb === 'seen') {
    state.store.markSeen(a);
    return schedule();
  }
  if (verb === 'reply') return showReply(a, Number(b));
  if (verb === 'write') {
    state.ui.writing[a] = !state.ui.writing[a];
    return schedule();
  }
  if (verb === 'team') {
    state.ui.team[a] = !state.ui.team[a];
    return schedule();
  }
  if (verb === 'continue') return resumeTurn(a);
  if (verb === 'close') return closeTab(a);
  if (verb === 'resume') return resume(a);
  if (verb === 'pr') return openPr(a, b);
  if (verb === 'shots') return showShots(a);
  if (verb === 'shot') return showShots(a, Number(b));
  if (verb === 'filter') {
    state.ui.filter = a && state.links.nodes[a] ? a : null;
    return schedule();
  }
  if (verb === 'ended') {
    state.ui.ended = !state.ui.ended;
    return schedule();
  }
  if (verb === 'day') return moveDay(a);
  if (verb === 'panel') return showPanel(a);
  if (verb === 'novo') return createManager();
  if (verb === 'mrename') return renameManager(a);
  if (verb === 'mrelease') return releaseManager(a);
  if (verb === 'mresume') return resumeManager(a);
  return onTree(verb, a, b);
}

/** A maestria://maestria.sessions/<card|panel>/<tabId> link clicked in a terminal: the board, filtered to that tree. */
async function onLink(where) {
  const [, asked] = String(where || '').split('/');
  if (asked && !state.links.current(asked) && state.links.reconcile(await listSessions())) save();
  const tabId = asked && state.links.current(asked);
  const key = tabId ? state.links.byTab(tabId) : null;
  return showPanel(key ? state.links.rootOf(key) : '');
}

mx.onNotification('view.action', ({ viewId, action, values }) => {
  const id = String(viewId);
  if (id === 'link') {
    onLink(action).catch((e) => mx.log('link', action, e.message));
    return;
  }
  if (id !== 'sidebar' && id !== PANEL && id !== IMAGES && id !== ANSWER) return;
  const act = String(action === 'act' ? (values && (values.a || values.action)) || '' : action || (values && values.action) || '');
  const leave = id === ANSWER ? mx.request('view.close', { viewId: ANSWER }).catch(() => {}) : Promise.resolve();
  leave
    .then(() => onAction(act, values))
    .catch((e) => {
      mx.log('action', act, e.message);
      banner(e.message);
    });
});

setInterval(async () => {
  const waiting = (s) => s.kind === 'claude' && isOpen(s) && state.store.unseen().some((d) => d.record.sessionId === s.sessionId);
  if (!state.store || !state.lastSessions.some(waiting)) return;
  const s = await mx.request('sessions.focused').catch(() => null);
  if (s && s.id !== (state.focused && state.focused.id)) schedule();
}, FOCUS_MS).unref();

/** The state changes with time alone (a turn without its Stop hook, the wait clock): look again every 30 s. */
setInterval(() => {
  if (state.lastSessions.some((s) => s.kind === 'claude' && isOpen(s))) schedule();
}, 30 * 1000).unref();

/** Once a day: the conversations unseen for two weeks are forgotten. */
setInterval(() => state.store && state.store.prune(new Set(state.lastSessions.map((s) => s.sessionId).filter(Boolean))), 24 * 3600 * 1000).unref();

mx.start();
