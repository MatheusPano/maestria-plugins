'use strict';
// The only tab that closes by itself: a conversation that concluded by fact (task finished, or every cited PR merged),
// resting, out of focus and off screen. Nothing else closes a tab automatically.

const { isOpen } = require('./links');
const { stateOf, concluded, closable } = require('./state');

/** The turn that concluded it ended in this tab: a conversation resumed already concluded waits for a new turn before it closes. */
function endedHere(s) {
  const opened = Date.parse(s.startedAt);
  const stop = (s.facts && s.facts.stopAt) || 0;
  return !Number.isFinite(opened) || stop >= opened;
}

/** The open tabs that can close now, with what concluded them; a manager never closes by itself. */
function due(links, sessions, now = Date.now()) {
  const out = [];
  for (const s of sessions) {
    if (s.kind !== 'claude' || !isOpen(s) || !s.sessionId || s.focused || s.onScreen || !closable(s)) continue;
    if (!concluded(s.facts) || !endedHere(s)) continue;
    const st = stateOf(s, now);
    if (st.state !== 'yours' || st.reason.code !== 'done') continue;
    const key = links.byTab(s.id);
    if (key && (links.nodes[key].manager || links.children(key).length)) continue;
    out.push({ key, session: s, task: s.facts.task && s.facts.task.state === 'FINISHED' ? s.facts.task.number : null });
  }
  return out;
}

/** The notification of one round: "<task> concluída, aba fechada", or the count when several closed. */
function notice(closed) {
  if (closed.length === 1) return { title: `${closed[0].name} concluída, aba fechada`, body: 'Está nos relatórios do painel, com retomar.' };
  const names = closed.map((c) => c.name);
  const shown = names.slice(0, 5).join(', ');
  return {
    title: `${closed.length} sessões concluídas, abas fechadas`,
    body: names.length > 5 ? `${shown} e mais ${names.length - 5}. Estão nos relatórios do painel.` : `${shown}. Estão nos relatórios do painel.`,
  };
}

module.exports = { due, notice, endedHere };
