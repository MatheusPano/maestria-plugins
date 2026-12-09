'use strict';
// What you do to a manager as a whole: rename it, close the stale sessions under it, remove it (closing or releasing its tree).

const { bare, isOpen } = require('./links');
const { closable } = require('./cards');

/** The manager menu, the same in the sidebar ([panel] adds "abrir painel") and on the panel. */
function menu(key, { open, panel = false }) {
  return [
    ...(open ? [] : [{ action: `resume:${key}`, label: 'retomar a conversa', icon: 'play' }]),
    ...(panel ? [{ action: `panel:${key}`, label: 'abrir painel', icon: 'stack' }] : []),
    { action: `mrename:${key}`, label: 'renomear…', icon: 'edit' },
    { action: `mclean:${key}`, label: 'fechar as paradas deste gerente…', icon: 'clean' },
    { action: `mremove:${key}`, label: 'remover o gerente…', icon: 'trash' },
  ];
}

/** Removing [key]: [close] the tabs at rest, [release] the ones running or at a prompt, [drop] the ones already closed. */
function plan(links, key, sessions) {
  const live = new Map(sessions.filter(isOpen).map((s) => [s.id, s]));
  const out = { close: [], release: [], drop: [] };
  for (const k of links.subtree(key)) {
    const s = live.get(links.nodes[k].tabId) || null;
    if (!s) out.drop.push({ key: k, session: null });
    else if (s.kind === 'claude' && closable(s)) out.close.push({ key: k, session: s });
    else out.release.push({ key: k, session: s });
  }
  return out;
}

const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const theSessions = (n) => (n === 1 ? 'a sessão' : `as ${n} sessões`);

/** The confirmation of "remover o gerente": close the tree to the history, release it from the tree, or cancel. */
function choices(links, key, p) {
  const name = bare(links.nodes[key].name);
  const sessions = links.subtree(key).length - 1;
  const busy = p.release.length;
  return {
    title: `remover o gerente ${name}`,
    items: [
      {
        value: 'close',
        label: `fechar ${name} e ${theSessions(sessions)} dele`,
        detail: `as paradas vão para os relatórios, com retomar, mesmo com cartão esperando você${busy ? `; ${count(busy, 'rodando ou com pergunta na aba fica aberta', 'rodando ou com pergunta na aba ficam abertas')}, fora da árvore` : ''}`,
      },
      { value: 'release', label: `soltar ${theSessions(sessions)} da árvore e tirar o gerente`, detail: 'as abas continuam abertas, sem a cor e sem gerente' },
      { value: 'cancel', label: 'cancelar' },
    ],
  };
}

/** Takes the whole tree of [key] out of the links. */
function drop(links, key) {
  for (const k of links.subtree(key)) delete links.nodes[k];
}

module.exports = { menu, plan, choices, drop };
