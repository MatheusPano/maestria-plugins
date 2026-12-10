'use strict';
// O diagnóstico: a árvore salva contra as abas abertas, e o que dá pra arrumar com um clique.

const fs = require('fs');
const path = require('path');
const { bare } = require('./links');
const { liveOf } = require('./cards');

const NAMES = 4;

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const listed = (names) =>
  names
    .slice(0, NAMES)
    .map((n) => `"${n}"`)
    .join(', ') + (names.length > NAMES ? ` e mais ${names.length - NAMES}` : '');

function filesIn(dir) {
  try {
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
}

/** A live Claude tab whose hooks went quiet while it says it is working: without hooks its state cannot be deduced. */
const QUIET_HOOKS = 10 * 60 * 1000;
const ACTIVE = new Set(['working', 'tool']);

/** The last hook of [s]: its draft's last event, or the node's last busy mark. */
const quietSince = (s, node) => Math.max((s.facts && s.facts.lastEventAt) || 0, (node && node.busyAt) || 0) || null;

/** A tool inside an open turn may run for long without a hook (tests, builds): only a tab with no turn open is quiet then. */
const toolRunning = (s) => s.status === 'tool' && Boolean(s.facts && s.facts.busy);

function quietTabs(links, sessions, now) {
  return sessions.filter((s) => {
    if (s.kind !== 'claude' || s.exited || s.hibernated || !s.sessionId || !ACTIVE.has(s.status) || toolRunning(s)) return false;
    const key = links.byTab(s.id);
    const last = quietSince(s, key ? links.nodes[key] : null);
    return Boolean(last) && now - last > QUIET_HOOKS;
  });
}

const brokenCopies = (dataDir) =>
  dataDir
    ? filesIn(dataDir)
        .filter((f) => f.startsWith('links.json.estragado-'))
        .map((f) => path.join(dataDir, f))
    : [];

/** O que está errado ou velho; [auto] diz o que "arrumar tudo" pode fazer sem perguntar. */
function diagnose(links, sessions, { dataDir = null, now = Date.now() } = {}) {
  const live = liveOf(sessions);
  const name = (k) => bare(links.nodes[k].name) || k;
  const out = [];
  for (const k of Object.keys(links.nodes)) {
    const n = links.nodes[k];
    const open = live.has(n.tabId);
    const kids = links.children(k);
    const openKids = kids.filter((c) => live.has(links.nodes[c].tabId)).length;
    if (!open && openKids) {
      out.push({
        tone: 'red',
        title: `O gerente "${name(k)}" está fechado e tem ${plural(openKids, 'sessão aberta', 'sessões abertas')}`,
        detail: n.sessionId
          ? 'Sem ele, ninguém junta os resultados nem responde as perguntas das sessões. Retomar reabre a conversa dele.'
          : 'Ele nunca reportou o sessionId, então não dá pra retomar: torne uma filha gerente ou ligue as filhas a outro gerente.',
        fix: n.sessionId ? `resume:${k}` : '',
        fixLabel: 'retomar',
      });
    }
    if (!open && !kids.length && n.parent) {
      out.push({
        tone: 'faint',
        title: `"${name(k)}" fechou e ficou na árvore`,
        detail: 'Só ocupa a árvore; sai sozinha em 3 dias.',
        fix: `forget:${k}`,
        fixLabel: 'esquecer',
        auto: true,
      });
    }
  }
  const silent = sessions.filter((s) => s.kind === 'claude' && !s.exited && !s.sessionId && s.status !== 'starting');
  if (silent.length) {
    out.push({
      tone: 'yellow',
      title: `${plural(silent.length, 'conversa do Claude não manda', 'conversas do Claude não mandam')} notícias pelos hooks`,
      detail: `${listed(silent.map((s) => bare(s.title) || s.id))}. Sem os hooks, o painel não sabe o estado nem a resposta delas, e uma aba fechada não volta com "retomar". Reabrir a aba costuma resolver; se não, veja se os hooks da Maestria estão instalados no Claude Code.`,
      fix: '',
    });
  }
  const quiet = quietTabs(links, sessions, now);
  if (quiet.length) {
    out.push({
      tone: 'yellow',
      title: `${plural(quiet.length, 'conversa viva', 'conversas vivas')} sem hooks há mais de 10 min`,
      detail: `${listed(quiet.map((s) => bare(s.title) || s.id))}. A aba diz que está trabalhando, mas nenhum hook chegou há mais de 10 min: sem hooks não dá para deduzir o estado (Rodando ou Sua vez) nem a resposta. Veja se os hooks da Maestria continuam instalados no Claude Code; reabrir a aba costuma resolver.`,
      fix: '',
    });
  }
  const broken = brokenCopies(dataDir);
  if (broken.length) {
    out.push({
      tone: 'faint',
      title: `${plural(broken.length, 'cópia estragada', 'cópias estragadas')} do links.json`,
      detail: 'O arquivo estava ilegível ao abrir e a árvore voltou da cópia de segurança; o estragado ficou guardado ao lado.',
      fix: 'sweep:broken',
      fixLabel: 'apagar',
      auto: true,
    });
  }
  return out;
}

/** Deletes the broken copies of links.json ('broken'). */
function sweep(what, dataDir) {
  const files = what === 'broken' ? brokenCopies(dataDir) : [];
  for (const f of files) {
    try {
      fs.unlinkSync(f);
    } catch {}
  }
  return files.length;
}

/** The doctor window's data. */
function report(findings, links, sessions) {
  const auto = findings.filter((f) => f.auto);
  const open = liveOf(sessions);
  const nodes = Object.values(links.nodes);
  return {
    summary: findings.length ? plural(findings.length, 'coisa para olhar', 'coisas para olhar') : 'Tudo certo.',
    counts: `${plural(nodes.length, 'sessão', 'sessões')} na árvore, ${nodes.filter((n) => open.has(n.tabId)).length} abertas`,
    findings: findings.map((f) => ({ ...f, hasFix: Boolean(f.fix), act: f.fix || '' })),
    isEmpty: findings.length === 0,
    canFixAll: auto.length > 1,
    fixAllLabel: `arrumar ${auto.length} automáticas`,
  };
}

module.exports = { QUIET_HOOKS, diagnose, sweep, report };
