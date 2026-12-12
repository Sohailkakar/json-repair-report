// Checks the built package (dist/) with plain Node, no test runner, so it can run on old Node versions.
// Run after `npm run build`: node scripts/smoke.cjs
'use strict';
const assert = require('node:assert/strict');
const { repairJson } = require('../dist/index.js');

const fixed = repairJson("{name: 'Ada', \"tags\": [\"a\", \"b\",], \"ok\": True");
assert.equal(fixed.ok, true);
assert.equal(fixed.output, '{"name": "Ada", "tags": ["a", "b"], "ok": true}');
assert.deepEqual(
  fixed.repairs.map((r) => r.kind),
  ['unquoted-key', 'single-quotes', 'trailing-comma', 'python-literal', 'closed-brackets'],
);
assert.equal(fixed.guesses, 1);

const valid = '{"n": 12345678901234567890}';
assert.deepEqual(repairJson(valid), { ok: true, output: valid, repairs: [], guesses: 0 });

const refused = repairJson('{"a": 1, "b":');
assert.equal(refused.ok, false);
assert.equal(refused.error.code, 'cut-value');

console.log(`smoke test passed on Node ${process.version}`);
