// Times repairJson() and, when given its folder, jsonrepair on the same inputs in the same process.
//
//   npm run build
//   node scripts/bench.mjs                          # this package only
//   node scripts/bench.mjs <folder>                 # also jsonrepair, from <folder>/node_modules/jsonrepair
//   node scripts/bench.mjs <folder> --only=small    # one case: small, missing-comma, worst-10mb
//
// jsonrepair is never a dependency of this package: install it in a separate folder
// (npm install jsonrepair@3.15.0) and pass that folder.
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const { repairJson } = require('../dist/index.js');

const args = process.argv.slice(2);
const folder = args.find((a) => !a.startsWith('--'));
const only = args.find((a) => a.startsWith('--only='))?.slice('--only='.length);
const RUNS = 3;

let jsonrepair = null;
let jsonrepairVersion = null;
if (folder) {
  const base = `${folder}/node_modules/jsonrepair`;
  ({ jsonrepair } = await import(pathToFileURL(`${base}/lib/esm/index.js`).href));
  jsonrepairVersion = JSON.parse(readFileSync(`${base}/package.json`, 'utf8')).version;
}

/** A short model reply: a fenced block with a comment, single quotes, a trailing comma and a Python literal. */
const SMALL = [
  '```json',
  '{',
  '  "name": "Ada Lovelace",',
  '  "born": 1815,',
  "  'skills': ['math', 'poetry',],",
  '  // the model added a comment',
  '  "active": True',
  '}',
  '```',
].join('\n');

/** 20,000 records, pretty printed, with the comma removed at the end of every line (about 1.2 MB). */
function missingComma() {
  const records = Array.from({ length: 20000 }, (_, i) => ({ id: i, name: `item ${i}`, ok: true }));
  return JSON.stringify(records, null, 2).replace(/,\n/g, '\n');
}

/** Just under 10 MB: one record per line with a trailing comma in its tags and after its last property. */
function worst10mb() {
  const parts = ['['];
  let size = 1;
  for (let i = 0; size < 10 * 1024 * 1024 - 200; i++) {
    const line = `{"id": ${i}, "name": "User ${i}", "tags": ["a", "b",],},\n`;
    parts.push(line);
    size += line.length;
  }
  parts.push('{"end": true}]');
  return parts.join('');
}

const CASES = [
  { id: 'small', label: 'small model reply', input: SMALL, calls: 10000 },
  { id: 'missing-comma', label: 'missing comma on every line', input: missingComma(), calls: 1 },
  { id: 'worst-10mb', label: '10 MB, two trailing commas per line', input: worst10mb(), calls: 1 },
].filter((c) => !only || c.id === only);

const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

function time(fn, input, calls) {
  const runs = [];
  let out;
  for (let run = 0; run < RUNS; run++) {
    const start = performance.now();
    for (let k = 0; k < calls; k++) out = fn(input);
    runs.push((performance.now() - start) / calls);
  }
  return { runs, median: median(runs), out };
}

const fmt = (ms) => (ms < 1 ? `${(ms * 1000).toFixed(1)} µs` : ms < 1000 ? `${ms.toFixed(0)} ms` : `${(ms / 1000).toFixed(2)} s`);

console.log(`Node ${process.version}, ${cpus()[0]?.model ?? 'unknown CPU'}, ${RUNS} runs each, median`);
for (const c of CASES) {
  const size = `${(c.input.length / 1048576).toFixed(2)} MB`;
  const ours = time((s) => repairJson(s), c.input, c.calls);
  if (!ours.out.ok) throw new Error(`json-repair-report refused ${c.id}: ${ours.out.error.message}`);
  let line = `${c.label} (${c.input.length < 10000 ? `${c.input.length} characters` : size}): json-repair-report ${fmt(ours.median)} [${ours.runs.map(fmt).join(', ')}], ${ours.out.repairs.length} repairs listed`;
  if (jsonrepair) {
    const theirs = time((s) => jsonrepair(s), c.input, c.calls);
    const same = JSON.stringify(JSON.parse(theirs.out)) === JSON.stringify(JSON.parse(ours.out.output));
    line += `; jsonrepair ${jsonrepairVersion} ${fmt(theirs.median)} [${theirs.runs.map(fmt).join(', ')}], same data: ${same ? 'yes' : 'no'}`;
  }
  console.log(line);
}
