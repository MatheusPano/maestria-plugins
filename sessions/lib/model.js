'use strict';
// Opens a claude tab on a chosen model: the host's openClaude has no model option, so the plugin types /model into the fresh tab before the first prompt.

const { RESTING } = require('./state');
const { isStarted } = require('./started');

// A tab restored by a Maestria restart is missing from the list for a moment: a kept prompt waits [gone] before it counts as closed.
const limits = { ready: 30 * 1000, gone: 5 * 1000 };
const STEP_MS = 250;
const SETTLE_MS = 1500;
const LATE_STEP_MS = 500;
const OPENING_GONE_MS = 1000;
const MODEL = /^[\w.:[\]-]{1,60}$/;
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

const valid = (model) => MODEL.test(String(model || '').trim());

/** The texts typed into a fresh tab: `/model <model>`, then the first prompt. */
async function typeFirst(request, tabId, { model, prompt }, sleep) {
  await request('terminal.sendText', { tabId, text: `/model ${model}`, submit: true });
  if (!prompt) return;
  await sleep(SETTLE_MS);
  await request('terminal.sendText', { tabId, text: prompt, submit: true });
}

/**
 * Waits for the tab [tabOf]() to take text: { how: 'ready' | 'closed' | 'waiting' (after [forMs]), touched }. Only a sessionId or
 * [isStarted] proves Claude started: "ready" also shows up while it asks something at startup, and Enter would answer for you. Once you may have typed in it
 * ([touched]), it must also be out of focus.
 */
async function untilStarted(request, tabOf, { sleep, step, goneMs, forMs = Infinity, touched = false }) {
  let gone = 0;
  for (let waited = 0; waited < forMs; waited += step) {
    const list = await request('sessions.list').catch(() => null);
    if (list) {
      const now = list.find((s) => s.id === tabOf());
      gone = !now || (now.exited && !now.hibernated) ? gone + step : 0;
      if (gone >= goneMs) return { how: 'closed', touched };
      if (now && !now.exited && (now.sessionId || (RESTING.has(now.status) && (await isStarted(now))))) {
        if (RESTING.has(now.status) && !(touched && now.focused)) return { how: 'ready', touched };
        touched = true;
      }
    }
    await sleep(step);
  }
  return { how: 'waiting', touched };
}

/** Types [first] whenever the tab starts, however long you take to answer it; false when the tab closes before that. */
async function typeLater(request, tabOf, first, { sleep = pause, touched = false } = {}) {
  const { how } = await untilStarted(request, tabOf, { sleep, step: LATE_STEP_MS, goneMs: limits.gone, touched });
  if (how === 'closed') return false;
  await typeFirst(request, tabOf(), first, sleep);
  return true;
}

/**
 * session.openClaude with [params]; with a [model], the prompt goes after `/model <model>` once Claude starts. [onTab](tabId) is told as
 * soon as the tab exists. Returns { tabId, model } where model is the one that was set, or null; a tab still at a startup question
 * (trust this folder?) also brings { first: what is left to type, late: promise of whether it was typed }.
 */
async function openClaude(request, params, model, { sleep = pause, readyMs = limits.ready, onTab = () => {} } = {}) {
  const wanted = String(model || '').trim();
  const typed = Boolean(wanted) && valid(wanted);
  const { prompt, ...rest } = params;
  const opened = await request('session.openClaude', typed ? rest : params);
  const tabId = opened && opened.tabId;
  if (tabId) onTab(tabId);
  if (!typed || !tabId) return { ...opened, model: null };
  const first = { model: wanted, ...(prompt ? { prompt } : {}) };
  const tabOf = () => tabId;
  const { how, touched } = await untilStarted(request, tabOf, { sleep, step: STEP_MS, goneMs: OPENING_GONE_MS, forMs: readyMs });
  if (how === 'closed') throw new Error('a aba fechou antes de receber o pedido');
  if (how === 'waiting') return { ...opened, model: null, first, late: typeLater(request, tabOf, first, { sleep, touched }) };
  await typeFirst(request, tabId, first, sleep);
  return { ...opened, model: wanted };
}

module.exports = { openClaude, typeLater, valid, limits };
