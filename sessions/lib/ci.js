'use strict';
// The CI of a PR in one word, from the statusCheckRollup that gh prints.

const FAILED = new Set(['FAILURE', 'ERROR', 'CANCELLED', 'TIMED_OUT', 'STARTUP_FAILURE', 'ACTION_REQUIRED']);
const PASSED = new Set(['SUCCESS', 'NEUTRAL', 'SKIPPED']);

/** ok, running, failed or none, from the statusCheckRollup that gh prints. */
function ciOf(rollup) {
  const checks = Array.isArray(rollup) ? rollup : [];
  if (!checks.length) return 'none';
  const result = (c) => String(c.conclusion || c.state || '').toUpperCase();
  if (checks.some((c) => FAILED.has(result(c)))) return 'failed';
  const done = (c) => (c.status ? String(c.status).toUpperCase() === 'COMPLETED' : PASSED.has(result(c)));
  if (!checks.every(done)) return 'running';
  return checks.every((c) => PASSED.has(result(c))) ? 'ok' : 'running';
}

module.exports = { ciOf };
