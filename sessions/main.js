'use strict';

const fs = require('fs');
const { execFile } = require('child_process');
const os = require('os');
const path = require('path');
const mx = require('./maestria');
const tools = require('./lib/tools');
const { Links, tinted, bare, isOpen } = require('./lib/links');
const { awake, typeInto } = require('./lib/wake');
const { sidebar } = require('./lib/tree');
const { ALL, panel, detail, managerKeys, RESTING, PROMPT, behindOf, behind, closable } = require('./lib/cards');
const { deliver, flushPending, dropPending, PENDING_MS } = require('./lib/answers');
const { replies, cwdOf } = require('./lib/replies');
const doctor = require('./lib/doctor');
const { Sent, fromUser } = require('./lib/sent');
const reports = require('./lib/reports');
const reportView = require('./lib/report-view');
const { ReportStore } = require('./lib/report-store');
const { Reporter } = require('./lib/reporter');
const { Revival, CONTINUE, continueOf } = require('./lib/revive');
const { facts } = require('./lib/facts');
const closer = require('./lib/closer');
const { cutOf } = require('./lib/state');
const cleanup = require('./lib/cleanup');
const compact = require('./lib/compact');
const modelOf = require('./lib/model');
const usage = require('./lib/usage');
const manager = require('./lib/manager');
const { Pedidos } = require('./lib/pedidos');
const { PedidoSync, wiboorTasks } = require('./lib/pedido-sync');
const { PedidoNotices, desktop } = require('./lib/pedido-notices');
const reminder = require('./lib/reminder');
const { PedidoWatch } = require('./lib/pedido-watch');
const { judge } = require('./lib/pedido-judge');
const guide = require('./lib/guide');
const pedidosView = require('./lib/pedidos-view');

const MANAGER_BRIEF = [
  'Você é um gerente de sessões na Maestria. Divida o trabalho e delegue: abra uma sessão por frente com sessions_open',
  '(cada pedido se sustenta sozinho, a sessão nova não sabe nada desta conversa) e mande instruções com sessions_send (tabIds manda o mesmo texto a várias).',
  'As sessões que você abre ganham a sua cor. Não faça o trabalho pesado você mesmo: coordene, junte os resultados e reporte.',
  'Você não escreve estado: o painel e os relatórios saem de fatos (hooks, abas, git, gh, Wiboor), e sessions_list traz de cada sessão o estado (Rodando ou Sua vez, com o motivo), o último pedido, a última resposta, PRs, task e branch.',
  'Você só é acordado pelo usuário ou por uma sessão sua que chama sessions_ask_manager: a pergunta chega como "[sessions] <sessão> (tabId …) asks: …"; responda com sessions_send para esse tabId e, se só o usuário pode decidir, pergunte a ele e repasse a resposta do mesmo jeito.',
  'A aba de uma sessão fecha sozinha quando ela conclui por fato (task finalizada no Wiboor, ou os PRs dela mergeados) e está parada; uma sessão que terminou sem nada para mostrar você fecha com sessions_close.',
  'Nunca diga que algo está pronto sem ter conferido. O pedido do usuário chega na próxima mensagem.',
].join(' ');

const state = {
  links: new Links(),
  file: null,
  dataDir: null,
  timer: null,
  refreshing: Promise.resolve(),
  current: ALL,
  open: false,
  showing: Promise.resolve(),
  probed: false,
  modal: null,
  live: {},
  ui: { clears: {}, writing: {}, images: {}, unfoldedStale: {}, showStale: false, staleMs: 0, reportDay: null, reportsToday: 0, focus: null, expanded: null },
  title: undefined,
  doctor: false,
  sent: new Sent(),
  lastSessions: [],
  closeFailed: new Map(),
  cleanup: null,
  flushing: false,
  flushAfter: 0,
  retitled: new Map(),
  tinted: new Map(),
  readySince: {},
  settings: {},
  compacted: new Map(),
  reporter: null,
  revival: null,
  continuing: new Set(),
  pedidos: null,
  pedidoSync: null,
  pedidoWatch: null,
  pedidosOpen: false,
  pedidoNotices: null,
};
const PANEL = 'painel';
const LEGACY_PANEL = 'painel:';
const CARD = 'cartao:';
const DOCTOR = 'diagnostico';
const CLEANUP = 'limpeza';
const PEDIDOS = 'pedidos';
/** Esta subida do plugin: uma resposta pendente de antes do reinício vai pro gerente, não pra aba. */
const BOOT = `${process.pid}-${Date.now()}`;
const LIBRARY = fs.readFileSync(path.join(__dirname, 'ui', 'panel.rfwtxt'), 'utf8');

/** O mx.request, guardando o que o plugin escreve numa aba (e o primeiro prompt de uma sessão que ele abre): isso não é você digitando direto nela. */
async function request(method, params) {
  if (method === 'terminal.sendText' && params && params.tabId) state.sent.note(params.tabId, params.text, Boolean(params.submit));
  if (method === 'session.openClaude' && params && params.prompt) state.sent.expect(params.prompt);
  const r = await mx.request(method, params);
  if (method === 'session.openClaude' && params && params.prompt && r && r.tabId) state.sent.claim(r.tabId, params.prompt);
  return r;
}

const withLive = (sessions) => sessions.map((s) => (state.live[s.id] ? { ...s, activity: { ...(s.activity || {}), lastTool: state.live[s.id] } } : s));
const readReply = replies(os.homedir());
const readUsage = usage.reader(readReply.file);
const readTotal = usage.totals(readReply.file);
const setting = (id, fallback) => (state.settings[id] === undefined ? fallback : state.settings[id]);

/** Takes the settings in: the hours after which a waiting card leaves the red count. */
function applySettings(settings) {
  state.settings = settings || {};
  const h = Number(setting('staleAfter', 24));
  state.ui.staleMs = Number.isFinite(h) && h > 0 ? Math.max(1, Math.round(h)) * 3600 * 1000 : 0;
}

/** Junta a última resposta do Claude às conversas paradas (o cartão compara com ela, e a visão de todas a mostra). */
function withReplies(sessions) {
  return sessions.map((s) =>
    s.kind === 'claude' && s.sessionId && !s.needsYou && (RESTING.has(s.status) || s.hibernated) ? { ...s, reply: readReply(s.sessionId, s.cwd) } : s,
  );
}

/** Tokens per hour and context of the conversations in the tree (the managers and their sessions). */
function withUsage(sessions) {
  return sessions.map((s) => (s.kind === 'claude' && s.sessionId && state.links.byTab(s.id) ? { ...s, usage: readUsage(s.sessionId, s.cwd) } : s));
}

const marked = (sessions) => (state.revival ? state.revival.mark(sessions) : sessions);
/** The draft of each conversation (hooks, PRs, task): the board's state and the card read from it. */
const withFacts = (sessions) =>
  state.reporter ? sessions.map((s) => (s.kind === 'claude' && s.sessionId ? { ...s, facts: state.reporter.factsOf(s.sessionId) } : s)) : sessions;
const listSessions = async () => withFacts(marked(withUsage(withReplies(withLive((await mx.request('sessions.list')) || [])))));

/** Como o plugin acorda uma aba hibernada antes de digitar nela: avisa com um banner e relê as abas até ela ficar pronta. */
const wakeIo = {
  request,
  list: () => mx.request('sessions.list'),
  notice: (s) => mx.request('window.showBanner', { text: `acordando ${bare(s.title)}; a mensagem vai quando ela estiver pronta` }).catch(() => {}),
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
    mx.log('não salvou os vínculos:', e.message);
  }
}

function save() {
  writeLinks();
  schedule();
}

/** Lê os vínculos; um arquivo estragado fica guardado ao lado e a cópia da última subida assume. */
function load() {
  const bak = `${state.file}.bak`;
  try {
    state.links = new Links(JSON.parse(fs.readFileSync(state.file, 'utf8')));
    fs.copyFileSync(state.file, bak);
    if (state.links.migrated) writeLinks();
    return;
  } catch (e) {
    if (e.code !== 'ENOENT') {
      mx.log('links.json ilegível, usando a cópia:', e.message);
      try {
        fs.renameSync(state.file, `${state.file}.estragado-${Date.now()}`);
      } catch {}
    }
  }
  try {
    state.links = new Links(JSON.parse(fs.readFileSync(bak, 'utf8')));
  } catch {
    state.links = new Links();
  }
}

/** Manda a cada aba só o conserto que ainda não foi pedido ([value] diz qual); quem já está certo sai de [memo]. */
function sendOnce(memo, wrong, value, send) {
  for (const tabId of [...memo.keys()]) if (!wrong.some((w) => w.tabId === tabId)) memo.delete(tabId);
  const fresh = wrong.filter((w) => memo.get(w.tabId) !== value(w));
  for (const w of fresh) memo.set(w.tabId, value(w));
  return Promise.all(fresh.map(send));
}

/** Conversations that ended since the last look go to the reports; a tab missing from one read is confirmed on the next. */
const CONFIRM_MS = 2000;
function observeEnds(sessions) {
  if (!state.reporter) return [];
  const ended = state.reporter.observe(sessions);
  if (state.reporter.missing.size) setTimeout(schedule, CONFIRM_MS);
  return ended;
}

/** Writes the report of the tab [session] closed on purpose by [by]; undo with state.reporter.undo when the close fails. */
function endTab(session, by, opts) {
  const key = state.links.byTab(session.id);
  if (key) setBusy(state.links.nodes[key], false);
  const reply = session.reply || (session.sessionId ? readReply(session.sessionId, session.cwd) : null);
  const h = state.reporter.close({ ...session, reply }, by, opts);
  return { ...h, key, name: h.line.name || bare(session.title) };
}

const summaryOf = (line) => line.note || `${reports.outcomeText(line)}${line.lastReply ? `. Última resposta: “${line.lastReply}”` : ''}`;

/** Closes the tabs whose conversation concluded by fact and rests unseen; one notification per round. A tab that did not close waits and warns. */
const RETRY_MS = 10 * 60 * 1000;
async function closeDone(sessions) {
  const closed = [];
  const now = Date.now();
  for (const { session, task } of closer.due(state.links, sessions, now)) {
    if (now - (state.closeFailed.get(session.id) || 0) < RETRY_MS) continue;
    const h = endTab(session, 'sozinha: concluiu');
    try {
      await mx.request('session.close', { tabId: session.id });
    } catch (e) {
      state.reporter.undo(h);
      state.closeFailed.set(session.id, now);
      mx.request('window.showBanner', { text: `sessions: não fechou ${h.name} (${e.message}); tento de novo em 10 min` }).catch(() => {});
      continue;
    }
    closed.push({ name: task || h.name });
  }
  if (closed.length)
    await mx
      .request('window.notify', closer.notice(closed))
      .catch(() => mx.request('window.showBanner', { text: closer.notice(closed).title }).catch(() => {}));
  return closed.length > 0;
}

const closeDays = () => cleanup.daysOf(setting('closeAfter', cleanup.DEFAULT_DAYS));

/** The tabs in Sua vez past the cleanup limit, with their last reply and last touch; [within] limits them to one manager's tabs. */
function parkedOf(sessions, within = null) {
  const withReply = sessions.map((s) => (cleanup.eligible(s, within) && !s.reply && s.sessionId ? { ...s, reply: readReply(s.sessionId, s.cwd) } : s));
  return cleanup.candidates(state.links, withReply, { days: closeDays(), within, touched: (s) => readReply.touched(s.sessionId, s.cwd) });
}

/** The tabs of the sessions under the manager [key] (not its own). */
const treeTabs = (key) =>
  new Set(
    state.links
      .subtree(key)
      .slice(1)
      .map((k) => state.links.nodes[k].tabId)
      .filter(Boolean),
  );

const cleanupData = () => cleanup.view(state.cleanup.list, state.cleanup.picked, closeDays());

/** Opens "fechar abas paradas" with all but the held ones picked; with [key], only that manager's sessions. */
async function openCleanup(key = null) {
  if (key && !state.links.nodes[key]) return null;
  const within = key ? treeTabs(key) : null;
  const list = parkedOf(await listSessions(), within);
  state.cleanup = { list, picked: cleanup.defaults(list), within };
  const title = key ? `fechar as paradas de ${bare(state.links.nodes[key].name)}` : 'fechar abas paradas';
  return mx.request('view.open', {
    viewId: CLEANUP,
    title,
    modal: true,
    width: 760,
    height: 640,
    rfw: { library: LIBRARY, root: 'cleanup' },
    data: cleanupData(),
  });
}

async function onCleanup(verb, arg) {
  const c = state.cleanup;
  if (!c) return null;
  if (verb === 'cancel') {
    state.cleanup = null;
    return mx.request('view.close', { viewId: CLEANUP }).catch(() => {});
  }
  if (verb === 'pick') {
    if (!c.list.some((x) => x.tabId === arg)) return null;
    if (c.picked.has(arg)) c.picked.delete(arg);
    else c.picked.add(arg);
  } else if (verb === 'all') {
    const free = cleanup.defaults(c.list);
    c.picked = [...free].every((id) => c.picked.has(id)) ? new Set() : free;
  } else if (verb === 'run') return runCleanup();
  return mx.request('view.update', { viewId: CLEANUP, data: cleanupData() }).catch(() => {});
}

/** Closes the picked tabs still past the limit and not newly held (red since you looked), each one to the reports as closed by you. */
async function runCleanup() {
  const { picked, within, list: seen } = state.cleanup;
  state.cleanup = null;
  await mx.request('view.close', { viewId: CLEANUP }).catch(() => {});
  const sessions = await listSessions();
  const heldSeen = new Map(seen.map((x) => [x.tabId, x.hold]));
  const still = new Set(
    parkedOf(sessions, within)
      .filter((x) => picked.has(x.tabId) && (!x.hold || heldSeen.get(x.tabId)))
      .map((x) => x.tabId),
  );
  let closed = 0;
  let failed = 0;
  for (const s of sessions.filter((x) => still.has(x.id))) {
    const h = endTab(s, 'você, na limpeza', { closed: true });
    try {
      await mx.request('session.close', { tabId: s.id });
      closed++;
    } catch (e) {
      state.reporter.undo(h);
      failed++;
      mx.log('cleanup did not close', s.id, e.message);
    }
  }
  save();
  const skipped = picked.size - still.size;
  const text =
    !closed && !failed
      ? 'nada foi fechado: as marcadas voltaram a rodar ou já fecharam'
      : `${closed} ${closed === 1 ? 'aba fechada e guardada' : 'abas fechadas e guardadas'} nos relatórios${failed ? `; ${failed} não fecharam` : ''}${skipped ? `; ${skipped} mudaram e ficaram` : ''}`;
  return mx.request('window.showBanner', { text }).catch(() => {});
}

/** Entrega as respostas guardadas fora do refresh (acordar uma aba leva até 1 min); uma rodada por vez, e espera 2 min depois de um erro. */
const PENDING_RETRY_MS = 2 * 60 * 1000;
function deliverPending(sessions) {
  if (state.flushing || Date.now() < state.flushAfter) return;
  if (!Object.values(state.links.nodes).some((n) => n.pending && n.pending.length)) return;
  state.flushing = true;
  const closed = (tabId) => Boolean(state.reporter && state.reporter.endedTab(tabId));
  flushPending({ ...wakeIo, links: state.links, sessions, boot: BOOT, closed })
    .then(async (out) => {
      if (!out.length) return;
      save();
      for (const f of out) {
        const text =
          f.via === 'terminal'
            ? `resposta guardada enviada para ${f.title}`
            : f.via === 'manager'
              ? `resposta guardada de ${f.title} enviada para o gerente`
              : `resposta guardada de ${f.title} descartada: nem a aba nem o gerente podem receber; responda na aba`;
        await mx.request('window.showBanner', { text }).catch(() => {});
      }
    })
    .catch((e) => {
      state.flushAfter = Date.now() + PENDING_RETRY_MS;
      mx.log('respostas guardadas:', e.message);
    })
    .finally(() => {
      state.flushing = false;
    });
}

/** Sends /compact to the idle managers whose context passed the setting; one ask per manager every 15 min. */
async function compactIdle(sessions) {
  const threshold = Number(setting('compactAt', 120)) * 1000;
  const tabs = compact.due(state.links, sessions, (s) => readUsage(s.sessionId, s.cwd), { threshold, compacted: state.compacted });
  for (const tabId of tabs) {
    state.compacted.set(tabId, Date.now());
    await request('terminal.sendText', { tabId, text: '/compact', submit: true }).catch((e) => mx.log('compact:', e.message));
  }
}

async function refresh() {
  const sessions = await listSessions();
  const gone = observeEnds(sessions);
  if (state.revival) state.revival.see(sessions);
  state.ui.reportsToday = state.reporter ? state.reporter.todayCount() : 0;
  state.lastSessions = sessions;
  state.ui.closeDays = closeDays();
  state.ui.parked = cleanup.candidates(state.links, sessions, { days: state.ui.closeDays, touched: (s) => readReply.touched(s.sessionId, s.cwd) }).length;
  const settled = settleTurns(sessions);
  await compactIdle(sessions);
  const reconciled = state.links.reconcile(sessions);
  if (state.reporter) state.reporter.pollFacts(sessions).catch((e) => mx.log('facts:', e.message));
  const auto = await closeDone(sessions);
  deliverPending(sessions);
  if (state.pedidoWatch) state.pedidoWatch.review(sessions).catch((e) => mx.log('pedidos:', e.message));
  if (reconciled || gone.length || settled || auto) writeLinks();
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
  if (state.pedidos) state.ui.pedidos = pedidosView.counts(state.pedidos);
  await mx.request('sidebar.update', sidebar(state.links, sessions, state.ui));
  if (!state.probed) {
    state.probed = true;
    await adopt(sessions);
  }
  if (state.current !== ALL && !managerKeys(state.links).includes(state.current)) state.current = ALL;
  const liveTabs = new Set(sessions.filter(isOpen).map((s) => `@${s.id}`));
  for (const bag of [state.ui.writing, state.ui.clears]) for (const k of Object.keys(bag)) if (k.startsWith('@') && !liveTabs.has(k)) delete bag[k];
  const byId = new Map(sessions.map((s) => [s.id, s]));
  for (const k of Object.keys(state.ui.images)) {
    const s = byId.get(k.startsWith('@') ? k.slice(1) : state.links.nodes[k] && state.links.nodes[k].tabId);
    if (!s || !isOpen(s) || s.hibernated || !RESTING.has(s.status)) delete state.ui.images[k];
  }
  if (state.open) {
    const r = await mx.request('view.update', panelUpdate(sessions)).catch(() => ({ open: false }));
    if (!r || r.open === false) {
      state.open = false;
      state.title = undefined;
    }
  }
  if (state.pedidosOpen) {
    const r = await mx.request('view.update', { viewId: PEDIDOS, data: pedidosData(sessions) }).catch(() => ({ open: false }));
    if (!r || r.open === false) state.pedidosOpen = false;
  }
  if (state.doctor) {
    const r = await mx.request('view.update', { viewId: DOCTOR, data: doctorData(sessions) }).catch(() => ({ open: false }));
    if (!r || r.open === false) state.doctor = false;
  }
  if (state.modal) {
    const d = detail(state.links, state.modal, sessions, state.ui);
    const r = d ? await mx.request('view.update', { viewId: CARD + state.modal, data: d }).catch(() => ({ open: false })) : { open: false };
    if (!r || r.open === false) state.modal = null;
  }
}

/** Report lines carry the top manager of their tree: a nested manager shows its tree's. */
const reportRoot = (key) => (key === ALL || !state.links.nodes[key] ? key : state.links.rootOf(key));

/** O template só vai na primeira vez por processo: reenviá-lo reconstrói a janela e zera a rolagem. */
function panelOf(sessions) {
  const p = panel(state.links, state.current, sessions, LIBRARY, state.ui);
  const boss = state.current !== ALL && state.links.nodes[state.current];
  p.data.menu = boss ? manager.menu(state.current, { open: sessions.some((s) => s.id === boss.tabId && isOpen(s)) }) : [];
  p.data.hasMenu = p.data.menu.length > 0;
  p.data.pending = pedidosView.pending(state.pedidos, state.links, boss ? boss.tabId : null);
  if (state.ui.expanded && !state.ui.expanded.startsWith('tell:') && !p.data.editor.show) state.ui.expanded = null;
  p.data.reports = reportView.view(state.reporter.store, { day: state.ui.reportDay, current: reportRoot(state.current) });
  return p;
}

function panelUpdate(sessions) {
  const p = panelOf(sessions);
  const was = state.title;
  state.title = p.title;
  if (was === undefined) return { viewId: PANEL, ...p };
  return { viewId: PANEL, data: p.data, ...(p.title !== was ? { title: p.title } : {}) };
}

/** Na subida: o painel único que ficou aberto continua; na primeira vez, os de antes (um por gerente) viram ele. */
async function adopt(sessions) {
  const keys = managerKeys(state.links);
  if (state.current !== ALL && !keys.includes(state.current)) state.current = ALL;
  const r = await mx.request('view.update', panelUpdate(sessions)).catch(() => ({ open: false }));
  state.open = Boolean(r && r.open !== false);
  if (!state.open) state.title = undefined;
  const mark = state.dataDir && path.join(state.dataDir, 'painel-unico');
  if (!mark || fs.existsSync(mark)) return;
  try {
    fs.writeFileSync(mark, '');
  } catch {}
  for (const key of [state.current, ...keys.filter((k) => k !== state.current)].filter((k) => k && k !== ALL)) {
    const p = panel(state.links, key, sessions, LIBRARY, state.ui);
    p.data.reports = reportView.view(state.reporter.store, { current: reportRoot(key) });
    const r = await mx.request('view.update', { viewId: LEGACY_PANEL + key, ...p }).catch(() => ({ open: false }));
    if (!r || r.open === false) continue;
    await mx.request('view.close', { viewId: LEGACY_PANEL + key }).catch(() => {});
    if (!state.open) await showPanel(key, 'raise');
  }
}

/**
 * Mostra o gerente [key] no painel único. [how]: 'card' (um cartão novo: não tira o painel de quem você olha),
 * 'switch' (um chip do painel: troca no lugar) ou 'raise' (a lateral: troca e traz o painel pra frente).
 */
function showPanel(key, how = 'card') {
  const run = state.showing.then(() => showPanelNow(key, how));
  state.showing = run.catch(() => {});
  return run;
}

async function showPanelNow(key, how) {
  if (key !== ALL && !state.links.nodes[key]) return null;
  const sessions = await listSessions();
  if (state.open) {
    if (how !== 'card') state.current = key;
    const r = await mx.request('view.update', panelUpdate(sessions)).catch(() => ({ open: false }));
    if (r && r.open !== false && how !== 'raise') return null;
    if (!r || r.open === false) state.open = false;
  }
  if (state.open && how === 'card') return null;
  if (how !== 'card') state.current = key;
  else if (state.current !== key) state.current = ALL;
  state.open = true;
  const p = panelOf(sessions);
  state.title = p.title;
  await mx.request('view.open', { viewId: PANEL, ...p }).catch((e) => {
    state.open = false;
    state.title = undefined;
    throw e;
  });
  return null;
}

/** Um refresh por vez: um mais velho que terminasse por último mostraria a lista de antes. */
/** A sugestão do Claude Code aparece um pouco depois do fim do turno, sem evento: o painel olha de novo nesses tempos. */
const SUGGESTION_WAIT = [1500, 4000];

function schedule() {
  if (state.timer) return;
  state.timer = setTimeout(() => {
    state.timer = null;
    state.refreshing = state.refreshing.then(refresh).catch((e) => mx.log('lateral:', e.message));
  }, 300);
}

const OTHER = ':outra-pasta';

/** Pede um caminho até ser uma pasta que existe; null se cancelar. */
async function askFolder() {
  let value = '';
  for (;;) {
    const typed = await mx.request('window.input', { title: 'novo gerente: caminho da pasta', placeholder: '~/projetos/x ou /var/www/x', value });
    value = String(typed || '').trim();
    if (!value) return null;
    const dir = path.resolve(os.homedir(), value.replace(/^~(?=$|\/)/, os.homedir()));
    if (isDir(dir)) return dir;
    await mx.request('window.showBanner', { text: `não é uma pasta: ${dir}` }).catch(() => {});
  }
}

async function createManager(context = {}) {
  const folders = (await mx.request('folders.list').catch(() => [])) || [];
  const items = folders.map((f) => ({ value: f.root, label: f.name || path.basename(f.root), detail: f.root }));
  if (context.cwd && !items.some((i) => i.value === context.cwd)) items.unshift({ value: context.cwd, label: path.basename(context.cwd), detail: context.cwd });
  items.push({ value: OTHER, label: 'outra pasta…', detail: 'digitar o caminho' });
  const picked = await mx.request('window.pick', { title: 'novo gerente: pasta', items });
  const cwd = picked === OTHER ? await askFolder() : picked;
  if (!cwd) return;
  const name = await mx.request('window.input', { title: 'novo gerente: nome', placeholder: 'ex.: tarefas do Wiboor' });
  if (!name) return;
  const key = state.links.add({ tabId: null, name, manager: true });
  const node = state.links.nodes[key];
  const index = guide.text();
  node.guided = Boolean(index);
  const params = { cwd, label: tinted(name, node.color, true), prompt: index ? `${MANAGER_BRIEF}\n\n${index}` : MANAGER_BRIEF };
  try {
    const wanted = String(setting('managerModel', 'sonnet') || '').trim();
    const { tabId, model } = await modelOf.openClaude(request, params, wanted);
    node.tabId = tabId;
    if (wanted && !model)
      await mx
        .request('window.showBanner', { text: `sessions: o gerente abriu no modelo padrão: a aba não ficou pronta a tempo para /model ${wanted}` })
        .catch(() => {});
    state.ui.focus = key;
    save();
  } catch (e) {
    delete state.links.nodes[key];
    await mx.request('window.showBanner', { text: `sessions: não abriu o gerente: ${e.message}` }).catch(() => {});
    return;
  }
  await showPanel(key, 'raise').catch((e) => mx.log('painel:', e.message));
}

const exec = (cmd, args) =>
  new Promise((resolve) => {
    execFile(cmd, args, { timeout: 8000 }, (err, stdout) =>
      resolve({ code: err ? (Number.isInteger(err.code) ? err.code : 1) : 0, stdout: String(stdout || '') }),
    );
  });

const ctx = ({ tabId, cwd }) => ({
  request,
  withFacts,
  replyOf: (s) => (s && s.sessionId ? readReply(s.sessionId, s.cwd) : null),
  home: os.homedir(),
  cwd,
  tabId,
  isDir,
  links: state.links,
  report: { close: endTab, undo: (h) => state.reporter.undo(h), summary: summaryOf },
  sent: state.sent,
  save,
  guide: () => guide.text(),
  pedidos: state.pedidos,
  sync: state.pedidoSync,
  log: (...a) => mx.log(...a),
});

mx.onRequest('initialize', (params) => {
  state.dataDir = params.dataDir || null;
  applySettings(params.settings);
  state.file = path.join(state.dataDir || path.join(os.homedir(), '.maestria-rs', 'plugin-data', 'maestria.sessions'), 'links.json');
  load();
  dropProofs(path.dirname(state.file));
  startReports();
  startPedidos();
  return {};
});

/** The proof images of the manager's cards, gone since 2.0.0: removed once at start. */
function dropProofs(dir) {
  try {
    fs.rmSync(path.join(dir, 'proof'), { recursive: true, force: true });
  } catch (e) {
    mx.log('proof:', e.message);
  }
}

/** The machine's boot time, from /proc/stat (null where there is none). */
function bootTime() {
  try {
    const m = fs.readFileSync('/proc/stat', 'utf8').match(/^btime (\d+)$/m);
    return m ? Number(m[1]) * 1000 : null;
  } catch {
    return null;
  }
}

/** Opens the reports: moves the old links.history into the day files once, then ends what died in a reboot. */
function startReports() {
  state.reporter = new Reporter({
    store: new ReportStore(path.join(path.dirname(state.file), 'reports'), (e) => mx.log('reports: day file not saved:', e.message)),
    links: () => state.links,
    readReply,
    tokens: readTotal,
    facts: facts({ exec }),
    btime: bootTime,
    changed: schedule,
    log: (...a) => mx.log(...a),
  });
  state.revival = new Revival({
    request,
    list: () => mx.request('sessions.list'),
    midTurn: (s) => state.reporter.midTurnOf(s),
    resumed: (sessionId) => state.reporter.markResumed(sessionId),
    changed: schedule,
    log: (...a) => mx.log(...a),
  });
  try {
    if (state.reporter.migrate()) writeLinks();
    state.reporter.sweepReboot();
  } catch (e) {
    mx.log('reports:', e.message);
  }
}

const PEDIDO_SETTLE_MS = 60 * 1000;

/** Opens the pedidos (dataDir/pedidos.json), their Wiboor tasks and facts, and puts the UserPromptSubmit reminder and the manager's guide hook in place. */
function startPedidos() {
  const dir = path.dirname(state.file);
  const log = (...a) => mx.log(...a);
  state.pedidos = new Pedidos({ file: path.join(dir, 'pedidos.json'), log });
  state.pedidoSync = new PedidoSync({
    pedidos: state.pedidos,
    tasks: wiboorTasks(),
    facts: state.reporter ? state.reporter.facts : facts({ exec }),
    settings: () => ({ space: setting('pedidosSpace', 'Maestria'), executor: setting('pedidosExecutor', 'William') }),
    log,
  });
  state.pedidoWatch = new PedidoWatch({
    pedidos: state.pedidos,
    judge: judge(),
    doneFact: (p) => state.pedidoSync.doneFact(p),
    send: nudgeManager,
    file: path.join(dir, 'pedido-nudges.json'),
    log,
  });
  try {
    const how = reminder.install();
    if (how !== 'present') mx.log(`pedidos: reminder hook ${how} in ${reminder.settingsPath()}`);
  } catch (e) {
    mx.log('pedidos: reminder hook not installed:', e.message);
  }
  try {
    const how = reminder.installHook(reminder.settingsPath(), {
      event: 'SessionStart',
      matcher: guide.MATCHER,
      command: guide.command(state.file),
      mark: guide.MARK,
    });
    if (how !== 'present') mx.log(`guide: SessionStart hook ${how} in ${reminder.settingsPath()}`);
  } catch (e) {
    mx.log('guide: SessionStart hook not installed:', e.message);
  }
  state.pedidos.on((e) => {
    const p = e.pedido;
    if (e.type === 'attached' && p.state === 'done' && p.doneBy === 'user' && p.taskId) state.pedidoSync.close(p);
    schedule();
  });
  state.pedidoNotices = new PedidoNotices({
    pedidos: state.pedidos,
    file: path.join(dir, 'pedido-notices.json'),
    show: desktop({ execFile, request: mx.request, log }),
    open: openPedido,
    log,
  });
  process.on('exit', () => state.pedidoNotices.stop());
  setInterval(() => state.pedidoSync.settle().catch((e) => mx.log('pedidos:', e.message)), PEDIDO_SETTLE_MS).unref();
}

/** The last reply of tab [tabId], read from its conversation (the Stop payload may not carry it). */
function lastReplyOf(tabId) {
  const s = state.lastSessions.find((x) => x.id === tabId);
  const r = s && s.sessionId ? readReply(s.sessionId, s.cwd) : null;
  return (r && r.text) || '';
}

/** The 24 h nudge goes into the manager's tab, woken first when it hibernated. */
async function nudgeManager(tabId, text) {
  const s = ((await mx.request('sessions.list')) || []).find((x) => x.id === tabId);
  if (!s) throw new Error(`no tab ${tabId}`);
  await typeInto(wakeIo, s, text);
}

/** A notification click: the Pedidos screen; when it does not open, the pedido's latest open tab or its manager. */
async function openPedido(id) {
  try {
    if (await openPedidos()) return null;
  } catch (e) {
    mx.log('pedidos: screen not opened:', e.message);
  }
  const p = state.pedidos.get(id);
  const open = new Set(((await mx.request('sessions.list')) || []).filter(isOpen).map((s) => s.id));
  const tabs = p ? [...p.sessions].reverse().concat(p.manager || []) : [];
  const tabId = tabs.map((t) => state.links.current(t) || t).find((t) => open.has(t));
  if (tabId) return mx.request('session.focus', { tabId });
  return showPanel(ALL, 'raise');
}

mx.onNotification('settings.changed', ({ settings }) => {
  applySettings(settings);
  schedule();
});

mx.onRequest('tool.call', ({ tool, args, tabId, cwd }) => tools.handle(tool, args, ctx({ tabId, cwd })));

mx.onRequest('command.invoke', ({ command, context }) => {
  if (command === 'gerente') createManager(context).catch((e) => mx.log('gerente:', e.message));
  if (command === 'pedidos') openPedidos().catch((e) => mx.log('pedidos:', e.message));
  return null;
});

const { IN_TURN, turnEnded } = reports;

function setBusy(node, busy) {
  if (Boolean(node.busy) === busy) return false;
  node.busy = busy;
  return true;
}

/** Esc no meio do pensamento não manda hook: a aba vista parada um tempo depois do último pedido não está mais no turno. */
const BUSY_GRACE = 30 * 1000;
/** "ready" mid-turn is an auto-compact and lasts seconds; a turn "ready" this long ended without a hook. */
const STALE_READY = 10 * 60 * 1000;
function settleTurns(sessions, now = Date.now()) {
  const byId = new Map(sessions.map((s) => [s.id, s]));
  let changed = false;
  for (const n of Object.values(state.links.nodes)) {
    const s = n.busy && byId.get(n.tabId);
    if (!s || !isOpen(s) || s.hibernated) continue;
    if (s.status === 'idle' && now - (n.busyAt || 0) > BUSY_GRACE && setBusy(n, false)) changed = true;
    else if (s.status !== 'ready') delete state.readySince[n.tabId];
    else if (!state.readySince[n.tabId] || state.readySince[n.tabId] < (n.busyAt || 0)) state.readySince[n.tabId] = now;
    else if (now - state.readySince[n.tabId] > STALE_READY && setBusy(n, false)) changed = true;
  }
  return changed;
}

/** The session's turn by the hooks: [node.busy] (saved, survives a restart) says whether it was mid-turn when its tab went away. */
function trackTurn(node, name, p) {
  const busy = IN_TURN.has(name) ? true : turnEnded(name, p) ? false : null;
  if (busy) node.busyAt = Date.now();
  return busy !== null && setBusy(node, busy);
}

/** A hook of a tab in the tree: the turn of a managed session, and what you typed straight into it (it drops a held answer and clears the question it asked its manager). */
function nodeHook(name, tabId, payload, text) {
  const p = payload || {};
  const key = state.links.byTab(tabId);
  if (!key) return;
  const node = state.links.nodes[key];
  let changed = Boolean(node.parent) && trackTurn(node, name, p);
  if (text && dropPending(node)) changed = true;
  if (text && node.asking) {
    delete node.asking;
    changed = true;
  }
  if (changed) writeLinks();
}

mx.onNotification('event', ({ type, tabId, name, payload }) => {
  if (type === 'hook' && tabId) {
    if (name === 'PreToolUse') state.live[tabId] = reports.toolLine(payload);
    else if (name === 'Stop' || name === 'SessionEnd') delete state.live[tabId];
    if (name === 'Stop') for (const ms of SUGGESTION_WAIT) setTimeout(schedule, ms);
    const own = name === 'UserPromptSubmit' ? fromUser(state.sent, tabId, (payload || {}).prompt) : null;
    if (state.reporter)
      state.reporter.hook(name, payload, state.lastSessions.find((s) => s.id === tabId) || null, { byUser: name !== 'UserPromptSubmit' || Boolean(own) });
    nodeHook(name, tabId, payload, own);
    if (state.pedidoWatch) state.pedidoWatch.hook(name, tabId, payload, () => lastReplyOf(tabId)).catch((e) => mx.log('pedidos:', e.message));
  }
  if (type === 'sidebar.shown' || type === 'hook' || String(type).startsWith('session.')) schedule();
});

const pedidosData = (sessions) => pedidosView.screen(state.pedidos, state.links, sessions);

/** The Pedidos screen (ADR-0004): every manager's pedidos, repainted on each change and every refresh. */
async function openPedidos() {
  if (!state.pedidos) return null;
  const sessions = await listSessions();
  state.pedidosOpen = true;
  return mx.request('view.open', { viewId: PEDIDOS, title: 'pedidos', rfw: { library: LIBRARY, root: 'pedidos' }, data: pedidosData(sessions) }).catch((e) => {
    state.pedidosOpen = false;
    throw e;
  });
}

/** ✓ or reopen by a click: doneBy user, which a fact or the model no longer overrides (ADR-0003); ✓ closes the task created for it (ADR-0011), also one created after the click, and confirms a done by the model. */
function markPedido(id, done) {
  const p = state.pedidos && state.pedidos.get(id);
  if (!p) return null;
  const confirm = done && p.state === 'done' && p.doneBy === 'model';
  if ((p.state === 'done') === done && !confirm) return null;
  const to = done ? 'done' : p.sessions.length ? 'doing' : 'queued';
  const { pedido } = state.pedidos.transition(id, to, { by: 'user', quote: confirm ? p.doneQuote : undefined });
  if (done && state.pedidoSync) state.pedidoSync.close(pedido);
  return schedule();
}

const findings = (sessions) => doctor.diagnose(state.links, sessions, { dataDir: state.dataDir });
const doctorData = (sessions) => doctor.report(findings(sessions), state.links, sessions);

async function openDoctor() {
  const sessions = await listSessions();
  state.doctor = true;
  return mx.request('view.open', {
    viewId: DOCTOR,
    title: 'diagnóstico das sessões',
    modal: true,
    width: 760,
    height: 560,
    rfw: { library: LIBRARY, root: 'doctor' },
    data: doctorData(sessions),
  });
}

/** "Arrumar tudo": only what the doctor marks safe (forget closed sessions, delete loose files). */
async function fixAll() {
  for (const f of findings(await listSessions()).filter((x) => x.auto)) await onAction(f.fix);
  return schedule();
}

async function openCard(key) {
  const d = detail(state.links, key, await listSessions(), state.ui);
  if (!d) return null;
  state.modal = key;
  return mx.request('view.open', {
    viewId: CARD + key,
    title: d.title,
    modal: true,
    width: 980,
    height: 720,
    rfw: { library: LIBRARY, root: 'detail' },
    data: d,
  });
}

/** Empties the field [id] (a card key or "tell-<key>") and closes the big editor that was showing it. */
function emptied(id) {
  state.ui.clears[id] = (state.ui.clears[id] || 0) + 1;
  const shown = state.ui.expanded || '';
  const target = shown.slice(shown.indexOf(':') + 1);
  if (shown && (shown.startsWith('tell:') ? `tell-${target}` : target) === id) state.ui.expanded = null;
}

async function answer(key, text, message = false) {
  const { via, title } = await deliver(key, text, { ...wakeIo, links: state.links, sessions: await listSessions(), message, boot: BOOT });
  if (via !== 'manager' && state.links.nodes[key]) delete state.links.nodes[key].asking;
  delete state.ui.writing[key];
  if (via === 'terminal') delete state.ui.images[key];
  emptied(key);
  save();
  if (via === 'pending') {
    schedule();
    setTimeout(schedule, PENDING_MS + 1000).unref();
    return mx.request('window.showBanner', { text: `resposta guardada: vai para ${title} quando ela sair do prompt` }).catch(() => {});
  }
  const where = via === 'terminal' ? title : 'o gerente (a aba fechou)';
  return mx.request('window.showBanner', { text: `enviado para ${where}` }).catch(() => {});
}

/** Reabre a conversa de um nó cuja aba fechou (com --resume), na pasta e com o nome dele; se a aba está aberta, vai pra ela. */
async function resume(key) {
  const n = state.links.nodes[key];
  if (!n) return null;
  const open = (await listSessions()).find((s) => s.id === n.tabId && isOpen(s));
  if (open) return mx.request('session.focus', { tabId: open.id });
  const r = await reopenConversation(n);
  n.tabId = r.tabId;
  n.cwd = r.cwd;
  save();
  return null;
}

/** Abre de novo a conversa [sessionId] (com --resume) numa aba nova, na pasta e com o nome dela. */
async function reopenConversation({ name, color, manager, sessionId, cwd: was }) {
  if (!sessionId) throw new Error(`não sei qual conversa era "${name}": ela nunca reportou o sessionId`);
  const cwd = (was && isDir(was) && was) || cwdOf(os.homedir(), sessionId);
  if (!cwd || !isDir(cwd)) throw new Error(`não achei a pasta da conversa "${name}"`);
  const label = color ? tinted(name, color, manager) : name;
  const r = await mx.request('session.openClaude', { cwd, label, resume: sessionId });
  if (!r || !r.resumed) {
    if (r && r.tabId) await mx.request('session.close', { tabId: r.tabId }).catch(() => {});
    throw new Error('esta Maestria ainda não retoma conversas por plugin; atualize a Maestria');
  }
  if (state.reporter && state.reporter.markResumed(sessionId)) schedule();
  return { tabId: r.tabId, cwd };
}

/** Resumes a report line: through its node when the node still holds that conversation, otherwise as a loose tab. */
async function reopen(day, id) {
  const line = day && id ? state.reporter.store.find(day, id) : null;
  if (!line || !line.sessionId) return null;
  const h = { ...line, manager: line.isManager };
  const n = h.key && state.links.nodes[h.key];
  if (n && n.sessionId === h.sessionId) return resume(h.key);
  const open = (await listSessions()).find((s) => s.sessionId === h.sessionId && isOpen(s));
  if (open) return mx.request('session.focus', { tabId: open.id });
  const root = !n && h.root && h.root !== h.key ? state.links.nodes[h.root] : null;
  const r = await reopenConversation({ ...h, color: root ? root.color : null });
  if (root) {
    const key = state.links.add({ tabId: r.tabId, parent: h.root, name: h.name, manager: h.manager });
    Object.assign(state.links.nodes[key], { sessionId: h.sessionId, cwd: r.cwd });
    save();
  }
  return null;
}

/** "Fechar a aba" on a card: writes the report and closes. */
async function closeTab(key) {
  const tabId = key.startsWith('@') ? key.slice(1) : state.links.nodes[key] && state.links.nodes[key].tabId;
  const s = tabId && (await listSessions()).find((x) => x.id === tabId && isOpen(x));
  if (!s) return null;
  if (!closable(s)) throw new Error(`"${bare(s.title)}" está ${behindOf(s) ? behind(s) : s.statusLabel || s.status}; espere o turno acabar`);
  const h = endTab(s, 'você, no painel');
  try {
    await mx.request('session.close', { tabId: s.id });
  } catch (e) {
    state.reporter.undo(h);
    throw e;
  }
  save();
  return mx.request('window.showBanner', { text: `fechada e guardada nos relatórios: ${h.name}` }).catch(() => {});
}

/** Manda [text] direto pro gerente do painel [key]. */
async function tell(key, text) {
  const body = String(text || '').trim();
  const node = state.links.nodes[key];
  if (!body || !node) return null;
  const m = (await listSessions()).find((s) => s.id === node.tabId && isOpen(s));
  if (!m) throw new Error('a aba do gerente está fechada');
  await typeInto(wakeIo, m, body);
  if (state.ui.focus === key) delete state.ui.focus;
  emptied(`tell-${key}`);
  schedule();
  return mx.request('window.showBanner', { text: `enviado para ${bare(m.title)}` }).catch(() => {});
}

/** A aba que recebe o que se escreve no cartão [key]: a da sessão, ou a conversa solta "@<tabId>". */
async function tabOfCard(key) {
  const node = state.links.nodes[key];
  const id = String(key).startsWith('@') ? key.slice(1) : node && node.tabId;
  const s = id && ((await mx.request('sessions.list')) || []).find((x) => x.id === id && isOpen(x));
  if (!s) throw new Error('essa aba fechou');
  return s;
}

/** A aba do cartão [key] acordada e fora de pergunta: pronta pra receber o que vem do cartão. */
async function readyTabOf(key) {
  const s = await awake(wakeIo, await tabOfCard(key));
  if (PROMPT.has(s.status)) throw new Error(`"${bare(s.title)}" está esperando você na aba: responda lá`);
  return s;
}

/** "continuar" on a conversation cut mid-turn by a reboot or a hibernation: wakes it if needed and asks it to go on. */
async function continueCard(key) {
  const tab = await tabOfCard(key);
  const before = (await listSessions()).find((x) => x.id === tab.id);
  if (!(continueOf(before) || cutOf(before)) || state.continuing.has(tab.id)) return null;
  const s = await readyTabOf(key);
  state.continuing.add(s.id);
  try {
    await request('terminal.sendText', { tabId: s.id, text: CONTINUE, submit: true });
    state.revival.drop(s.id);
  } finally {
    state.continuing.delete(s.id);
  }
  return schedule();
}

/** "não continuar": the conversation cut mid-turn leaves Sua vez without a prompt. */
async function dropContinue(key) {
  const s = await tabOfCard(key);
  if (state.revival) state.revival.drop(s.id);
  return schedule();
}

/** Acorda a aba hibernada do cartão [key]. */
async function wakeCard(key) {
  await awake(wakeIo, await tabOfCard(key));
  return schedule();
}

/** Cola na aba do cartão [key] a imagem da área de transferência: ela fica no prompt da aba até a mensagem ir. */
async function pasteImage(key) {
  const s = await readyTabOf(key);
  await request('terminal.pasteClipboard', { tabId: s.id });
  state.ui.images[key] = (state.ui.images[key] || 0) + 1;
  return schedule();
}

/** Só as imagens coladas, sem texto: manda o prompt da aba como está. */
async function sendImages(key) {
  const s = await readyTabOf(key);
  await request('terminal.sendText', { tabId: s.id, text: '', submit: true });
  delete state.ui.images[key];
  delete state.ui.writing[key];
  emptied(key);
  return save();
}

/** Manda a sugestão que o Claude Code mostra no prompt da aba do cartão [key], como se você a tivesse escrito. */
async function useSuggestion(key) {
  const s = await tabOfCard(key);
  if (!s.promptSuggestion) return null;
  if (PROMPT.has(s.status)) throw new Error(`"${bare(s.title)}" está esperando você na aba: responda lá`);
  return String(key).startsWith('@') ? onFree('message', key, { text: s.promptSuggestion }) : answer(key, s.promptSuggestion, true);
}

/** Uma conversa sem gerente (cartão "@<tabId>" na visão de todas): só abre a caixa e manda mensagem. */
async function onFree(verb, key, values) {
  if (verb === 'write') {
    state.ui.writing[key] = !state.ui.writing[key];
    return schedule();
  }
  if (verb === 'paste') return pasteImage(key);
  if (verb === 'suggest') return useSuggestion(key);
  if (verb !== 'message') return null;
  const body = String((values && values.text) || '').trim();
  if (!body) return state.ui.images[key] ? sendImages(key) : null;
  const s = await tabOfCard(key);
  await typeInto(wakeIo, s, body);
  delete state.ui.writing[key];
  delete state.ui.images[key];
  emptied(key);
  schedule();
  return mx.request('window.showBanner', { text: `enviado para ${bare(s.title)}` }).catch(() => {});
}

/** The actions of a card; [values] carries the text of a field. */
async function onCard(verb, key, values) {
  if (String(key).startsWith('@')) return onFree(verb, key, values);
  if (verb === 'detail') return openCard(key);
  if (verb === 'write') {
    state.ui.writing[key] = !state.ui.writing[key];
    return schedule();
  }
  if (verb === 'tell') return tell(key, values && values.text);
  if (verb === 'paste') return pasteImage(key);
  if (verb === 'suggest') return useSuggestion(key);
  const text = String((values && values.text) || '').trim();
  if (verb === 'message') return text ? answer(key, text, true) : state.ui.images[key] ? sendImages(key) : null;
  if (verb === 'answer') return text ? answer(key, text) : null;
  return null;
}

/** The PR [i] the conversation of the tab [tabId] cited (the footer of its card). */
async function openCitedPr(tabId, i) {
  const s = (await listSessions()).find((x) => x.id === tabId);
  const prs =
    (s && s.facts && s.facts.prs && s.facts.prs.length
      ? s.facts.prs
      : ((s && s.reply && s.reply.links) || []).filter((l) => /\/pull\/\d+/.test(l.url || ''))) || [];
  return prs[i] ? mx.request('window.openUrl', { url: prs[i].url }) : null;
}

async function retitle(keys) {
  const sessions = (await mx.request('sessions.list')) || [];
  for (const key of keys) {
    const n = state.links.nodes[key];
    const s = n && sessions.find((x) => x.id === n.tabId);
    if (s) await mx.request('session.rename', { tabId: s.id, title: tinted(s.title, n.color, n.manager) }).catch((e) => mx.log('rename:', e.message));
  }
}

const CARD_VERBS = ['paste', 'suggest', 'detail', 'write', 'tell', 'message', 'answer'];

async function onAction(act, values) {
  const [verb, a, b, ...more] = act.split(':');
  if (verb === 'expand' || verb === 'collapse') {
    const id = verb === 'expand' ? act.slice('expand:'.length) : null;
    state.ui.expanded = id && state.ui.expanded !== id ? id : null;
    return schedule();
  }
  if (CARD_VERBS.includes(verb)) return onCard(verb, a, values);
  if (verb === 'fpr') return openCitedPr(a, Number(b));
  const links = state.links;
  const titleOf = async (tabId) => ((await mx.request('sessions.list')) || []).find((s) => s.id === tabId)?.title || tabId;
  if (verb === 'novo') return createManager();
  if (verb === 'focus') return mx.request('session.focus', { tabId: a });
  if (verb === 'resume') return resume(a);
  if (verb === 'wake') return wakeCard(a);
  if (verb === 'continue') return continueCard(a);
  if (verb === 'nocontinue') return dropContinue(a);
  if (verb === 'reopen') return reopen(a, b);
  if (verb === 'close') return closeTab(a);
  if (verb === 'rpr') {
    const line = state.reporter.store.find(a, b);
    const pr = line && line.prs[Number(more[0])];
    return pr ? mx.request('window.openUrl', { url: pr.url }) : null;
  }
  if (verb === 'reports') return onReports(a, b);
  if (verb === 'doctor') return openDoctor();
  if (verb === 'pedidos') return openPedidos();
  if (verb === 'pdone' || verb === 'preopen') return markPedido(a, verb === 'pdone');
  if (verb === 'cleanup') return openCleanup();
  if (verb.startsWith('clean-')) return onCleanup(verb.slice(6), a);
  if (verb === 'doctor-all') return fixAll();
  if (verb === 'sweep') {
    doctor.sweep(a, state.dataDir);
    return schedule();
  }
  if (verb === 'panel') return showPanel(a, 'raise');
  if (verb === 'switch') return showPanel(a, 'switch');
  if (verb === 'foldstale') {
    state.ui.unfoldedStale[a] = !state.ui.unfoldedStale[a];
    return schedule();
  }
  if (verb === 'stale') {
    state.ui.showStale = !state.ui.showStale;
    return schedule();
  }
  if (verb === 'mrename') return renameManager(a);
  if (verb === 'mclean') return openCleanup(a);
  if (verb === 'mremove') return removeManager(a);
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
    if (n) await mx.request('session.rename', { tabId: n.tabId, title: bare(await titleOf(n.tabId)) }).catch(() => {});
    if (n) await mx.request('session.tint', { tabId: n.tabId, tint: null }).catch(() => {});
    return null;
  }
  if (verb === 'forget') {
    links.remove(a);
    save();
  }
  return null;
}

/** The day the Relatórios lane shows: the previous or next day, today, or one picked from the days that have a report. */
async function onReports(verb, extra) {
  const today = reports.dayOf(Date.now());
  const shown = state.ui.reportDay || today;
  let day = shown;
  if (verb === 'prev') day = reports.shiftDay(shown, -1);
  else if (verb === 'next') day = reports.shiftDay(shown, 1);
  else if (verb === 'today') day = today;
  else if (verb === 'pick') {
    const items = reportView.pickItems(state.reporter.store);
    if (!items.length) return mx.request('window.showBanner', { text: 'nenhum relatório ainda' }).catch(() => {});
    const picked = await mx.request('window.pick', { title: 'relatórios: escolher o dia', items });
    if (!picked) return null;
    day = String(picked);
  }
  state.ui.reportDay = day >= today ? null : day;
  if (extra === 'show') return showPanel(ALL, 'raise');
  return schedule();
}

/** Renames the manager [key]: the node and, if open, its tab (with the color mark). */
async function renameManager(key) {
  const n = state.links.nodes[key];
  if (!n) return null;
  const typed = await mx.request('window.input', { title: 'renomear o gerente', placeholder: 'nome do gerente', value: bare(n.name) });
  const name = bare(String(typed || '').trim());
  if (!name || !state.links.nodes[key]) return null;
  n.name = name;
  save();
  const s = ((await mx.request('sessions.list')) || []).find((x) => x.id === n.tabId && isOpen(x));
  if (s) await mx.request('session.rename', { tabId: s.id, title: tinted(name, n.color, true) }).catch((e) => mx.log('rename:', e.message));
  return schedule();
}

/** Takes an open tab out of the tree's look: its title without the color mark, and no tint. */
async function release(s) {
  await mx.request('session.rename', { tabId: s.id, title: bare(s.title) }).catch(() => {});
  await mx.request('session.tint', { tabId: s.id, tint: null }).catch(() => {});
}

/** "Remover o gerente": after the confirmation, closes the tree to the reports (what is busy stays open, released) or releases it all. */
async function removeManager(key) {
  const busy = (p) => p.release.some((x) => x.key === key);
  if (!state.links.nodes[key]) return null;
  const first = manager.plan(state.links, key, await listSessions());
  if (busy(first)) throw new Error(`o gerente ${bare(state.links.nodes[key].name)} está trabalhando ou esperando você na aba; remova quando ele parar`);
  const choice = await mx.request('window.pick', manager.choices(state.links, key, first));
  if ((choice !== 'close' && choice !== 'release') || !state.links.nodes[key]) return null;
  const name = bare(state.links.nodes[key].name);
  const p = manager.plan(state.links, key, await listSessions());
  if (busy(p)) throw new Error(`o gerente ${name} voltou a trabalhar; nada foi removido`);
  const loose = choice === 'release' ? [...p.close, ...p.release] : [...p.release];
  const closing = choice === 'close' ? p.close.map(({ session: s }) => ({ s, h: endTab(s, 'você, removendo o gerente') })) : [];
  manager.drop(state.links, key);
  if (state.current === key) state.current = ALL;
  save();
  let closed = 0;
  for (const { s, h } of closing) {
    try {
      await mx.request('session.close', { tabId: s.id });
      closed++;
    } catch (e) {
      state.reporter.undo(h);
      loose.push({ session: s });
      mx.log('remove manager: close failed', s.id, e.message);
    }
  }
  if (closing.length) save();
  for (const { session: s } of loose) await release(s);
  const text =
    choice === 'close'
      ? `gerente ${name} removido: ${closed} ${closed === 1 ? 'aba fechada e guardada' : 'abas fechadas e guardadas'} nos relatórios${loose.length ? `; ${loose.length} ${loose.length === 1 ? 'ficou aberta' : 'ficaram abertas'}, fora da árvore` : ''}`
      : `gerente ${name} removido: ${loose.length} ${loose.length === 1 ? 'aba solta' : 'abas soltas'} da árvore`;
  return mx.request('window.showBanner', { text }).catch(() => {});
}

/** Um link maestria://maestria.sessions/<card|panel>/<tabId> clicado num terminal. */
async function onLink(path) {
  const [what, asked] = String(path || '').split('/');
  if (asked && !state.links.current(asked) && state.links.reconcile(await listSessions())) save();
  const tabId = asked && state.links.current(asked);
  const key = tabId ? state.links.byTab(tabId) : null;
  if (!key) {
    await showPanel(ALL, 'raise');
    return what === 'card' ? mx.request('window.showBanner', { text: 'essa sessão não está mais na árvore' }).catch(() => {}) : null;
  }
  await showPanel(state.links.rootOf(key), 'raise');
  return what === 'card' && state.links.nodes[key].parent ? openCard(key) : null;
}

mx.onNotification('view.action', ({ viewId, action, values }) => {
  const id = String(viewId);
  if (id === 'link') {
    onLink(action).catch((e) => mx.log('link', action, e.message));
    return;
  }
  if (id !== 'sidebar' && id !== PANEL && id !== DOCTOR && id !== CLEANUP && id !== PEDIDOS && !id.startsWith(CARD)) return;
  const act = String(action === 'act' ? (values && (values.a || values.action)) || '' : action || (values && values.action) || '');
  onAction(act, values).catch((e) => {
    mx.log('ação', act, e.message);
    mx.request('window.showBanner', { text: `sessions: ${e.message}` }).catch(() => {});
  });
});

/** Rodando and Sua vez change with time alone (a turn without its Stop hook, the wait clock, the paradas group): look again every 30 s. */
setInterval(() => {
  if (state.lastSessions.some((s) => s.kind === 'claude' && isOpen(s))) schedule();
}, 30 * 1000).unref();

mx.start();
