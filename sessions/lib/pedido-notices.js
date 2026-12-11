'use strict';
// System notifications of the pedidos (ADR-0005, ADR-0012): started, done, stuck and needs you, each event once.

const fs = require('fs');
const path = require('path');

const EXPIRE_MS = 10 * 60 * 1000;
const KEEP_MS = 7 * 24 * 60 * 60 * 1000;

/** The notification of a pedido event, or null when it has none (a done marked by William included). */
function message({ type, pedido: p, from, to, by }) {
  if (type !== 'transition') return null;
  if (to === 'doing' && from === 'queued') return { title: `começou: ${p.title}`, body: 'saiu da fila e está sendo feito' };
  if (to === 'done' && by !== 'user') {
    const why = by === 'model' ? 'a sessão disse que terminou' : 'task finalizada ou PRs mergeados';
    return { title: `feito ✓: ${p.title}`, body: p.doneQuote || why };
  }
  if (to === 'stuck') return { title: `travou: ${p.title}`, body: 'parou sem concluir; clique para abrir' };
  if (to === 'needs_you') return { title: `precisa de você: ${p.title}`, body: p.needs || 'abra para ver o que ela pergunta' };
  return null;
}

/** The ledger key of one event: the same pedido entering the same state at the same moment is the same event. */
const keyOf = ({ pedido: p, to }) => `${p.id}:${to}:${p.updatedAt}`;

/**
 * Shows a clickable notification: notify-send with a default action where there is one (Linux), else window.notify
 * without a click. Returns { kill } while notify-send waits for the click, null otherwise; SIGINT makes notify-send close
 * its own bubble, so a killed notification leaves the screen.
 */
function desktop({ execFile, request, platform = process.platform, log = () => {} }) {
  let plain = platform !== 'linux';
  const fallback = ({ title, body }) => request('window.notify', { title, body }).catch((e) => log('pedidos: notification failed:', e.message));
  return (note, { click, end }) => {
    if (plain) {
      fallback(note);
      return null;
    }
    let killed = false;
    const args = ['-a', 'maestria', '-t', String(EXPIRE_MS), '-A', 'default=Abrir', '--', note.title, note.body];
    const opts = { timeout: EXPIRE_MS + 30 * 1000, killSignal: 'SIGINT' };
    const child = execFile('notify-send', args, opts, (err, stdout, stderr) => {
      if (killed) return;
      end();
      if (err && !err.killed && !err.signal) {
        log('pedidos: notify-send failed, using window.notify:', err.message);
        if (err.code === 'ENOENT' || /unknown option/i.test(String(stderr || ''))) plain = true;
        return fallback(note);
      }
      if (String(stdout || '').trim() === 'default') click();
    });
    return {
      kill() {
        killed = true;
        child.kill('SIGINT');
      },
    };
  };
}

/**
 * Listens to [pedidos] and shows each event once: [file] keeps what was shown, so a restart does not repeat it. At most
 * one notify-send waits per pedido, and it is killed when that pedido changes state or the plugin stops.
 */
class PedidoNotices {
  constructor({ pedidos, file, show, open, now = Date.now, log = () => {} }) {
    this.file = file || null;
    this.show = show;
    this.open = open;
    this.now = now;
    this.log = log;
    this.live = new Map();
    this.sent = this.load();
    this.off = pedidos.on((event) => this.onEvent(event));
  }

  load() {
    if (!this.file) return {};
    try {
      const data = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      return data && typeof data.sent === 'object' && data.sent ? data.sent : {};
    } catch (e) {
      if (e.code !== 'ENOENT') this.log('pedidos: notices file unreadable, starting empty:', e.message);
      return {};
    }
  }

  save() {
    if (!this.file) return;
    const cut = this.now() - KEEP_MS;
    for (const [k, at] of Object.entries(this.sent)) if (at < cut) delete this.sent[k];
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ version: 1, sent: this.sent }));
      fs.renameSync(tmp, this.file);
    } catch (e) {
      this.log('pedidos: notices not saved:', e.message);
    }
  }

  onEvent(event) {
    if (event.type !== 'transition') return;
    const id = event.pedido.id;
    this.drop(id);
    const note = message(event);
    const key = keyOf(event);
    if (!note || this.sent[key]) return;
    this.sent[key] = this.now();
    this.save();
    let handle = null;
    const end = () => {
      if (this.live.get(id) === handle) this.live.delete(id);
    };
    const click = () => Promise.resolve(this.open(id)).catch((e) => this.log('pedidos: open failed:', e.message));
    handle = this.show(note, { click, end });
    if (handle) this.live.set(id, handle);
  }

  drop(id) {
    const handle = this.live.get(id);
    if (!handle) return;
    this.live.delete(id);
    handle.kill();
  }

  stop() {
    this.off();
    for (const id of [...this.live.keys()]) this.drop(id);
  }
}

module.exports = { PedidoNotices, desktop, message, EXPIRE_MS };
