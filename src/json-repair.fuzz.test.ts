/**
 * Randomized (fuzz) tests for repairJson(). The generator is seeded, so a failure reproduces exactly:
 * the seed and document number are in the assertion message.
 *
 * 1. Valid JSON comes back unchanged, with no repairs.
 * 2. Valid JSON broken only in ways the repairer promises to fix (trailing and missing commas,
 *    comments, unquoted keys, single quotes, Python literals, raw line breaks and tabs in strings,
 *    a BOM, a code fence) is repaired to exactly the same data, with only the matching kinds of
 *    repair and no guesses.
 * 3. Randomly damaged input (cut, characters deleted or inserted) never throws. It gives either
 *    valid JSON that needs no further repair, or an error with a correct position.
 * In every success, repairing the output again gives 0 repairs and the same text.
 */
import { describe, expect, it } from 'vitest';
import { parseJsonTree, stringifyJsonTree, validateJson } from './json';
import { repairJson, type JsonRepairKind, type JsonRepairResult } from './json-repair';
import { getLineColumn } from './text-position';
import { createRandom, type Random } from './test-random';

const SEED = 0x7e9a1201;
const DOCUMENTS = 5000;

type Mutation =
  | 'trailing-comma'
  | 'missing-comma'
  | 'comment'
  | 'unquoted-key'
  | 'single-quotes'
  | 'python-literal'
  | 'control-characters'
  | 'byte-order-mark'
  | 'code-fence';

const MUTATIONS: readonly Mutation[] = [
  'trailing-comma',
  'missing-comma',
  'comment',
  'unquoted-key',
  'single-quotes',
  'python-literal',
  'control-characters',
  'byte-order-mark',
  'code-fence',
];

type Node = null | boolean | { num: string } | { str: string } | Node[] | { obj: [string, Node][] };

const NUMBERS = ['0', '-0', '7', '-12', '1.5', '1.0', '1e3', '2E-7', '-0.000001', '9007199254740993', '12345678901234567890', '1.000000000000000000001'];
const WORDS = ['id', 'name', 'Ada', 'tags', 'x', 'a_b', '$ref', 'value2', 'ok'];
const ODD_STRINGS = ['', 'with space', 'quote " inside', "it's", 'back\\slash', 'tab\there', 'é ü ß', '日本', '😀', 'a/b', ' ', 'line one\nline two'];
const ODD_KEYS = ['', 'two words', 'kebab-key', '10', '2', 'é', 'key "q"', '__proto__', 'True'];

function genNode(r: Random, depth: number): Node {
  const roll = r.int(0, depth >= 4 ? 5 : 8);
  switch (roll) {
    case 0:
      return null;
    case 1:
      return r.chance(0.5);
    case 2:
    case 3:
      return { num: r.pick(NUMBERS) };
    case 4:
    case 5:
      return { str: r.chance(0.6) ? r.pick(WORDS) : r.pick(ODD_STRINGS) };
    case 6:
      return Array.from({ length: r.int(0, 4) }, () => genNode(r, depth + 1));
    default:
      return { obj: Array.from({ length: r.int(0, 4) }, () => [r.chance(0.7) ? r.pick(WORDS) : r.pick(ODD_KEYS), genNode(r, depth + 1)]) };
  }
}

/** A root that is an array or object, so there is room for every mutation. */
function genRoot(r: Random): Node {
  for (;;) {
    const node = genNode(r, 1);
    if (Array.isArray(node) ? node.length > 0 : node !== null && typeof node === 'object' && 'obj' in node && node.obj.length > 0) return node;
  }
}

/** Writes the node as JSON, applying the chosen mutations at random places. With none, the output is valid JSON. */
class Writer {
  readonly used = new Set<Mutation>();
  constructor(
    private readonly r: Random,
    private readonly on: ReadonlySet<Mutation>,
  ) {}

  private maybe(m: Mutation, p = 0.35): boolean {
    if (!this.on.has(m) || !this.r.chance(p)) return false;
    this.used.add(m);
    return true;
  }

  /** Whitespace, sometimes with a comment. */
  private gap(): string {
    const ws = this.r.pick(['', ' ', '\n', '\n  ', '\t']);
    if (!this.maybe('comment', 0.2)) return ws;
    const text = this.r.pick(['note', 'TODO', 'x', '']);
    return ws + this.r.pick([`// ${text}\n`, `/* ${text} */`, `# ${text}\n`]) + this.r.pick(['', ' ']);
  }

  private string(s: string, isKey: boolean): string {
    if (isKey && /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(s) && !['true', 'false', 'null', 'True', 'False', 'None'].includes(s) && this.maybe('unquoted-key')) {
      return s;
    }
    if (/^[A-Za-z0-9 _$]*$/.test(s) && this.maybe('single-quotes')) return `'${s}'`;
    const json = JSON.stringify(s);
    if (/^[A-Za-z ]+(\n|\t)[A-Za-z ]+$/.test(s) && this.maybe('control-characters', 0.6)) {
      return `"${s}"`;
    }
    return json;
  }

  private list(open: string, close: string, items: string[]): string {
    if (items.length === 0) return open + this.gap() + close;
    let out = open + this.gap();
    items.forEach((item, k) => {
      out += item;
      if (k < items.length - 1) {
        if (this.maybe('missing-comma', 0.25)) out += this.r.pick([' ', '\n', '\n  ']) + this.gap();
        else out += this.gap() + ',' + this.gap();
      }
    });
    if (this.maybe('trailing-comma', 0.3)) out += this.gap() + ',';
    return out + this.gap() + close;
  }

  write(node: Node): string {
    if (node === null) return this.maybe('python-literal') ? 'None' : 'null';
    if (typeof node === 'boolean') {
      const text = node ? 'true' : 'false';
      return this.maybe('python-literal') ? (node ? 'True' : 'False') : text;
    }
    if (Array.isArray(node)) return this.list('[', ']', node.map((n) => this.write(n)));
    if ('num' in node) return node.num;
    if ('str' in node) return this.string(node.str, false);
    return this.list(
      '{',
      '}',
      node.obj.map(([k, v]) => this.string(k, true) + this.gap() + ':' + this.gap() + this.write(v)),
    );
  }

  wrap(text: string): string {
    if (this.maybe('code-fence', 0.3)) text = `${this.r.pick(['```json', '```'])}\n${text}\n\`\`\``;
    if (this.maybe('byte-order-mark', 0.3)) text = '﻿' + text;
    return text;
  }
}

function canonical(text: string): string {
  const tree = parseJsonTree(text);
  if (!tree.ok) throw new Error(`not valid JSON: ${tree.error.message}`);
  return stringifyJsonTree(tree.value);
}

/** Invariants for every result, whatever the input. */
function checkResult(input: string, result: JsonRepairResult, label: string): void {
  if (result.ok) {
    expect(validateJson(result.output).ok, label).toBe(true);
    const again = repairJson(result.output);
    expect(again.ok && again.repairs.length, label).toBe(0);
    expect(again.ok && again.output, label).toBe(result.output);
    expect(result.guesses, label).toBe(result.repairs.filter((x) => x.guess).length);
    let last = -1;
    for (const repair of result.repairs) {
      expect(repair.offset, label).toBeGreaterThanOrEqual(last);
      expect(repair.offset, label).toBeLessThanOrEqual(input.length);
      expect({ line: repair.line, column: repair.column }, label).toEqual(getLineColumn(input, repair.offset));
      expect(repair.message.length, label).toBeGreaterThan(0);
      if (repair.guess) expect(['closed-string', 'closed-brackets'], label).toContain(repair.kind);
      last = repair.offset;
    }
  } else {
    const { error } = result;
    expect(error.message.length, label).toBeGreaterThan(0);
    expect(error.offset, label).toBeGreaterThanOrEqual(0);
    expect(error.offset, label).toBeLessThanOrEqual(input.length);
    expect({ line: error.line, column: error.column }, label).toEqual(getLineColumn(input, error.offset));
  }
}

function damage(r: Random, text: string): string {
  const ops = r.int(1, 3);
  for (let k = 0; k < ops && text.length > 0; k++) {
    const at = r.int(0, text.length);
    switch (r.int(0, 2)) {
      case 0:
        text = text.slice(0, at);
        break;
      case 1:
        text = text.slice(0, at) + text.slice(at + 1);
        break;
      default:
        text = text.slice(0, at) + r.pick(['{', '}', '[', ']', ',', ':', '"', "'", '#', '/', '*', 'x', '1', ' ', '\n', '\\', '“', 'True']) + text.slice(at);
    }
  }
  return text;
}

describe(`repairJson fuzz: ${DOCUMENTS} documents per property (seed 0x${SEED.toString(16)})`, () => {
  it('valid JSON is returned unchanged, with no repairs', () => {
    const r = createRandom(SEED);
    for (let n = 0; n < DOCUMENTS; n++) {
      const text = new Writer(r, new Set()).write(genNode(r, 0));
      const result = repairJson(text);
      expect(result, `seed 0x${SEED.toString(16)} doc #${n}: ${text}`).toEqual({ ok: true, output: text, repairs: [], guesses: 0 });
    }
  });

  it('promised repairs keep the data exactly and report only the matching kinds', () => {
    const r = createRandom(SEED ^ 1);
    let mutated = 0;
    const seen = new Set<JsonRepairKind>();
    for (let n = 0; n < DOCUMENTS; n++) {
      const node = genRoot(r);
      const on = new Set(MUTATIONS.filter(() => r.chance(0.6)));
      const writer = new Writer(r, on);
      const clean = new Writer(r, new Set()).write(node);
      const text = writer.wrap(writer.write(node));
      const label = `seed 0x${(SEED ^ 1).toString(16)} doc #${n}: ${JSON.stringify(text)}`;
      const result = repairJson(text);
      checkResult(text, result, label);
      if (!result.ok) throw new Error(`${label}\nnot repaired: ${result.error.code}: ${result.error.message}`);
      expect(canonical(result.output), label).toBe(canonical(clean));
      expect(result.guesses, label).toBe(0);
      for (const repair of result.repairs) {
        seen.add(repair.kind);
        expect(writer.used, label).toContain(repair.kind);
      }
      if (writer.used.size > 0) {
        mutated++;
        expect(result.repairs.length, label).toBeGreaterThan(0);
      }
    }
    expect(mutated).toBeGreaterThan(DOCUMENTS / 2);
    expect([...seen].sort()).toEqual([...MUTATIONS].sort());
  });

  it('damaged input never throws: valid JSON that needs no more repair, or an error with a correct position', () => {
    const r = createRandom(SEED ^ 2);
    let repaired = 0;
    let refused = 0;
    for (let n = 0; n < DOCUMENTS; n++) {
      const on = new Set(MUTATIONS.filter(() => r.chance(0.3)));
      const writer = new Writer(r, on);
      const text = damage(r, writer.wrap(writer.write(genRoot(r))));
      const label = `seed 0x${(SEED ^ 2).toString(16)} doc #${n}: ${JSON.stringify(text)}`;
      let result: JsonRepairResult;
      try {
        result = repairJson(text);
      } catch (err) {
        throw new Error(`${label}\nthrew: ${String(err)}`);
      }
      checkResult(text, result, label);
      if (result.ok) repaired++;
      else refused++;
    }
    // Both outcomes must really occur, or the damage is too mild or too strong to test anything.
    expect(repaired).toBeGreaterThan(DOCUMENTS / 10);
    expect(refused).toBeGreaterThan(DOCUMENTS / 10);
  });
});
