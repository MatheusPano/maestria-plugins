'use strict';
// O diagnóstico: a árvore salva contra as abas abertas, e o que dá pra arrumar com um clique.

const fs = require('fs');
const path = require('path');
const { bare } = require('./links');
const { liveOf } = require('./cards');

const NAMES = 4;

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const listed = (names) => names.slice(0, NAMES).map((n) => `"${n}"`).join(', ') + (names.length > NAMES ? ` e mais ${names.length - NAMES}` : '');

function filesIn(dir) {
  try {
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
}

function sizeOf(files) {
  let bytes = 0;
  for (const f of files) {
    try {
      bytes += fs.statSync(f).size;
    } catch {}
  }
  return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** The proof images the manager's cards left behind: since 2.0.0 there are no cards, so every one is stray. */
const strayProofs = (dataDir) => (dataDir ? filesIn(path.join(dataDir, 'proof')).map((f) => path.join(dataDir, 'proof', f)) : []);

const brokenCopies = (dataDir) => (dataDir ? filesIn(dataDir).filter((f) => f.startsWith('links.json.estragado-')).map((f) => path.join(dataDir, f)) : []);

/** O que está errado ou velho; [auto] diz o que "arrumar tudo" pode fazer sem perguntar. */
function diagnose(links, sessions, { dataDir = null } = {}) {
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
      out.push({ tone: 'faint', title: `"${name(k)}" fechou e ficou na árvore`, detail: 'Só ocupa a árvore; sai sozinha em 3 dias.', fix: `forget:${k}`, fixLabel: 'esquecer', auto: true });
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
  const strays = strayProofs(dataDir);
  if (strays.length) {
    out.push({ tone: 'faint', title: `${plural(strays.length, 'imagem de prova', 'imagens de prova')} dos cartões antigos (${sizeOf(strays)})`, detail: 'Ficaram dos cartões do gerente, que saíram na versão 2.0.0.', fix: 'sweep:proof', fixLabel: 'apagar', auto: true });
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

/** Apaga as imagens de prova soltas ('proof') ou as cópias estragadas ('broken'). */
function sweep(what, dataDir) {
  const files = what === 'proof' ? strayProofs(dataDir) : what === 'broken' ? brokenCopies(dataDir) : [];
  for (const f of files) {
    try {
      fs.unlinkSync(f);
    } catch {}
  }
  return files.length;
}

/** Os dados da janela do diagnóstico. */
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

module.exports = { diagnose, sweep, report };
