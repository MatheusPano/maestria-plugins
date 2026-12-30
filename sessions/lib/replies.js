'use strict';
// A última resposta do Claude numa sessão, lida do fim do transcript (o lastMessage do sessions.list vem cortado).

const fs = require('fs');
const path = require('path');

const TAIL = 512 * 1024;
const MAX = 8000;
const RETRY = 30000;

const LINKS = 4;
const GITHUB = /https:\/\/github\.com\/[\w.-]+\/([\w.-]+)\/(?:pull\/(\d+)|compare\/[^\s)>\]"'`]+)/g;

function linkOf(url, repo, number) {
  return { url, label: number ? `PR #${number} · ${repo}` : `abrir PR · ${repo}` };
}

/** Os PRs da sessão: os que o Claude Code registrou (pr-link) e os links do GitHub na última resposta, mais novos primeiro. */
function linksIn(entries, text) {
  const out = new Map();
  const add = (link) => {
    out.delete(link.url);
    out.set(link.url, link);
  };
  for (const j of entries)
    if (j.type === 'pr-link' && j.prUrl)
      add(
        linkOf(
          j.prUrl,
          String(j.prRepository || '')
            .split('/')
            .pop(),
          j.prNumber,
        ),
      );
  for (const m of String(text || '').matchAll(GITHUB)) add(linkOf(m[0].replace(/[.,;:]+$/, ''), m[1], m[2]));
  return [...out.values()].reverse().slice(0, LINKS);
}

const LAST_LINE = 8 * 1024;

/** The transcript of a subagent: { startedAt, cutAt } in ms, cutAt 0 unless it ends in the interruption of an Esc. */
function agentTimes(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const { size, birthtimeMs, mtimeMs } = fs.fstatSync(fd);
    const buf = Buffer.alloc(Math.min(size, LAST_LINE));
    fs.readSync(fd, buf, 0, buf.length, size - buf.length);
    const last = buf.toString('utf8').trimEnd().split('\n').pop();
    return { startedAt: birthtimeMs, cutAt: /"text":"\[Request interrupted by user/.test(last) && JSON.parse(last).type === 'user' ? mtimeMs : 0 };
  } catch {
    return { startedAt: 0, cutAt: 0 };
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

const slug = (cwd) => String(cwd).replace(/[^a-zA-Z0-9]/g, '-');

function transcriptOf(projects, sessionId, cwd, found) {
  const name = `${sessionId}.jsonl`;
  const guess = cwd && path.join(projects, slug(cwd), name);
  if (guess && fs.existsSync(guess)) return guess;
  const was = found.get(sessionId);
  if (was && (was.file || Date.now() - was.at < RETRY)) return was.file;
  let hit = null;
  try {
    for (const dir of fs.readdirSync(projects)) {
      const p = path.join(projects, dir, name);
      if (fs.existsSync(p)) {
        hit = p;
        break;
      }
    }
  } catch {}
  found.set(sessionId, { file: hit, at: Date.now() });
  return hit;
}

/**
 * The last call of the last turn, { tool_name, tool_input }, when auto mode blocked it, or null. Claude Code then asks
 * "Run anyway?" after the turn, with no hook and the tab idle; `toolDenialAskedLater` on its result is the only sign.
 */
function blockedCallIn(lines) {
  const askedLater = new Map();
  for (let i = lines.length - 1; i >= 0; i--) {
    let j;
    try {
      j = JSON.parse(lines[i]);
    } catch {
      continue;
    }
    if (j.isSidechain || !j.message || (j.type !== 'user' && j.type !== 'assistant')) continue;
    const content = Array.isArray(j.message.content) ? j.message.content : [];
    if (j.type === 'user') {
      const results = content.filter((c) => c && c.type === 'tool_result');
      if (!results.length && !j.isMeta) return null;
      for (const c of results) askedLater.set(c.tool_use_id, Boolean(j.toolDenialAskedLater));
      continue;
    }
    const call = content.filter((c) => c && c.type === 'tool_use').pop();
    if (call) return askedLater.get(call.id) ? { tool_name: call.name, tool_input: call.input } : null;
  }
  return null;
}

/** Texto e hora da última mensagem do assistente no fim do arquivo, fora de subagentes. */
function lastReplyIn(file) {
  const fd = fs.openSync(file, 'r');
  let raw;
  try {
    const size = fs.fstatSync(fd).size;
    const start = Math.max(0, size - TAIL);
    const buf = Buffer.alloc(size - start);
    fs.readSync(fd, buf, 0, buf.length, start);
    raw = buf.toString('utf8');
  } finally {
    fs.closeSync(fd);
  }
  const lines = raw.split('\n');
  let seen = false;
  let id;
  let at = null;
  const parts = [];
  const entries = [];
  let done = false;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].includes('"pr-link"') && done) continue;
    let j;
    try {
      j = JSON.parse(lines[i]);
    } catch {
      continue;
    }
    if (j.type === 'pr-link') entries.unshift(j);
    if (done) continue;
    if (j.type === 'user' && !j.isSidechain && seen) {
      done = true;
      continue;
    }
    if (j.type !== 'assistant' || j.isSidechain || !j.message) continue;
    const texts = (Array.isArray(j.message.content) ? j.message.content : []).filter((c) => c && c.type === 'text' && c.text);
    if (!texts.length) continue;
    if (seen && j.message.id !== id) {
      done = true;
      continue;
    }
    seen = true;
    id = j.message.id;
    at = at || Date.parse(j.timestamp) || null;
    parts.unshift(texts.map((c) => c.text).join('\n'));
  }
  const text = parts.join('\n').trim();
  const links = linksIn(entries, text);
  const blocked = raw.includes('"toolDenialAskedLater":true') && blockedCallIn(lines);
  const extra = blocked ? { blocked } : {};
  if (!parts.length) return links.length || blocked ? { text: '', at: null, links, ...extra } : null;
  return { text: text.length > MAX ? `${text.slice(0, MAX)}…` : text, at, links, ...extra };
}

/** Lê as respostas com cache por arquivo (tamanho + mtime), pra não reler a cada refresh. */
function replies(home) {
  const projects = path.join(home, '.claude', 'projects');
  const found = new Map();
  const cache = new Map();
  const read = (sessionId, cwd) => {
    if (!sessionId) return null;
    const file = transcriptOf(projects, sessionId, cwd, found);
    if (!file) return null;
    let st;
    try {
      st = fs.statSync(file);
    } catch {
      found.delete(sessionId);
      return null;
    }
    const was = cache.get(file);
    if (was && was.size === st.size && was.mtime === st.mtimeMs) return was.reply;
    let reply = null;
    try {
      reply = lastReplyIn(file);
    } catch {}
    cache.set(file, { size: st.size, mtime: st.mtimeMs, reply });
    return reply;
  };
  /** The transcript file of the conversation, or null. */
  read.file = (sessionId, cwd) => (sessionId ? transcriptOf(projects, sessionId, cwd, found) : null);
  /** Quando a conversa mexeu no transcript pela última vez (ms), ou null. */
  read.touched = (sessionId, cwd) => {
    const file = sessionId && transcriptOf(projects, sessionId, cwd, found);
    try {
      return file ? fs.statSync(file).mtimeMs : null;
    } catch {
      found.delete(sessionId);
      return null;
    }
  };
  /** The subagent [id] of the conversation, from the file Claude Code keeps on it: { name, startedAt, finishedAt, cut } (ms or 0; cut: stopped by an Esc), or null. */
  read.agent = (sessionId, cwd, id) => {
    const file = /^[\w-]+$/.test(id) && read.file(sessionId, cwd);
    if (!file) return null;
    const meta = path.join(file.replace(/\.jsonl$/, ''), 'subagents', `agent-${id}.meta.json`);
    try {
      const j = JSON.parse(fs.readFileSync(meta, 'utf8'));
      const { startedAt, cutAt } = agentTimes(meta.replace(/\.meta\.json$/, '.jsonl'));
      const finishedAt = Math.max(cutAt, j.finished || j.stoppedByUser ? fs.statSync(meta).mtimeMs : 0);
      return { name: String(j.description || j.name || j.agentType || ''), startedAt, finishedAt, cut: cutAt > 0 || Boolean(j.stoppedByUser && !j.finished) };
    } catch {
      return null;
    }
  };
  return read;
}

/** A pasta onde a conversa [sessionId] rodou, lida do começo do transcript; null se não achar. */
function cwdOf(home, sessionId) {
  const file = sessionId && transcriptOf(path.join(home, '.claude', 'projects'), sessionId, null, new Map());
  if (!file) return null;
  let head;
  try {
    const fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(64 * 1024);
    head = buf.toString('utf8', 0, fs.readSync(fd, buf, 0, buf.length, 0));
    fs.closeSync(fd);
  } catch {
    return null;
  }
  for (const line of head.split('\n')) {
    try {
      const j = JSON.parse(line);
      if (j && typeof j.cwd === 'string' && j.cwd) return j.cwd;
    } catch {}
  }
  return null;
}

module.exports = { replies, lastReplyIn, linksIn, slug, cwdOf };
