'use strict';
// What the plugin typed into a tab (from the manager or the panel), so it does not count as something you typed there.

const SENT_MS = 10 * 60 * 1000;
/** Claude Code runs a slash command without a prompt hook: after this long it counts as delivered. */
const SLASH_MS = 3 * 1000;
const isSlash = (text) => /^\/[a-z][\w:-]*(\s|$)/i.test(text);
const norm = (text) =>
  String(text || '')
    .replace(/\s+/g, ' ')
    .trim();
const { unwrap } = require('./state');
/** The text as you wrote it: without the pasted image marks or the envelope Claude Code puts around pasted text. */
const typed = (text) => norm(unwrap(text).replace(/\[Image #\d+\]\s*/g, ''));
const MACHINE = /^\s*<(?:task-notification|agent-message)\b/;

class Sent {
  constructor(now = Date.now) {
    this.now = now;
    this.byTab = new Map();
    this.delivered = [];
  }

  /** [submit] false is text left in the prompt for you to send: it is not a pending message. */
  note(tabId, text, submit = true) {
    const list = (this.byTab.get(tabId) || []).filter((m) => this.now() - m.at < SENT_MS);
    list.push({ text: norm(text), at: this.now(), ...(submit ? {} : { typed: true }) });
    this.byTab.set(tabId, list);
  }

  /** The app refused [text]: the last note of it goes. */
  drop(tabId, text) {
    const list = this.byTab.get(tabId) || [];
    const i = list.findLastIndex((m) => m.text === norm(text));
    if (i >= 0) list.splice(i, 1);
  }

  /** The first prompt of a tab still opening: its hook can arrive before its tabId is known. */
  expect(text) {
    this.note('', text);
  }

  /** The tab opened as [tabId]: the expected first prompt is now its own. */
  claim(tabId, text) {
    const said = norm(text);
    const list = this.byTab.get('') || [];
    const i = list.findIndex((m) => m.text === said);
    if (i < 0) return;
    list.splice(i, 1);
    this.note(tabId, text);
  }

  /** When the plugin sent [text] to [tabId] (or to a tab that was opening): consumes it, keeps it as delivered and says true. */
  take(tabId, text) {
    const said = typed(text);
    for (const id of [tabId, '']) {
      const list = (this.byTab.get(id) || []).filter((m) => this.now() - m.at < SENT_MS);
      const i = list.findIndex((m) => m.text === said);
      if (i >= 0) {
        const [m] = list.splice(i, 1);
        this.delivered = [
          ...this.delivered.filter((d) => this.now() - d.deliveredAt < SENT_MS),
          { tabId: id || tabId, text: m.text, at: m.at, deliveredAt: this.now() },
        ];
      }
      this.byTab.set(id, list);
      if (i >= 0) return true;
    }
    return false;
  }

  /** The session took [text], sent to [tabId] at or after [since], as a prompt. */
  wasDelivered(tabId, text, since) {
    const said = norm(text);
    return (
      this.delivered.some((d) => d.tabId === tabId && d.text === said && d.at >= since) ||
      (this.byTab.get(tabId) || []).some((m) => m.text === said && m.at >= since && this.ran(m))
    );
  }

  /** A slash command the plugin submitted that had time to run. */
  ran(m) {
    return !m.typed && isSlash(m.text) && this.now() - m.at >= SLASH_MS;
  }

  /** What the plugin submitted to [tabId] that the session has not taken as a prompt yet ([queued]), and what it took ([delivered]). */
  status(tabId) {
    const fresh = (m) => this.now() - m.at < SENT_MS;
    return {
      queued: (this.byTab.get(tabId) || []).filter((m) => fresh(m) && m.text && !m.typed && !this.ran(m)).map((m) => ({ text: m.text, at: m.at })),
      delivered: [
        ...this.delivered
          .filter((m) => m.tabId === tabId && this.now() - m.deliveredAt < SENT_MS)
          .map(({ text, at, deliveredAt }) => ({ text, at, deliveredAt })),
        ...(this.byTab.get(tabId) || []).filter((m) => fresh(m) && this.ran(m)).map((m) => ({ text: m.text, at: m.at, deliveredAt: m.at + SLASH_MS })),
      ],
    };
  }
}

/** What you typed into the tab [tabId], or null when the prompt is not yours: sent by the plugin or a background task notice. */
function fromUser(sent, tabId, prompt) {
  if (!prompt || MACHINE.test(prompt) || sent.take(tabId, prompt)) return null;
  return norm(unwrap(prompt)) || null;
}

module.exports = { Sent, fromUser };
