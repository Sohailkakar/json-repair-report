/**
 * Randomized (fuzz) tests for the custom JSON scanner, compared against the engine's JSON.parse.
 * The generator is seeded, so any failure reproduces exactly: the failing seed and document
 * index are included in the assertion message.
 */
import { describe, expect, it } from 'vitest';
import { formatJson, minifyJson, validateJson, type JsonIndent } from './json';

const SEED = 0x5eed2026;
const DOCUMENTS = 2500;

/** mulberry32 (Tommy Ettinger, public domain): small, fast, deterministic PRNG. Tests only. */
function createRandom(seed: number) {
  let a = seed >>> 0;
  const next = (): number => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (min: number, max: number): number => min + Math.floor(next() * (max - min + 1));
  const pick = <T,>(items: readonly T[]): T => items[int(0, items.length - 1)];
  const chance = (p: number): boolean => next() < p;
  return { next, int, pick, chance };
}

type Random = ReturnType<typeof createRandom>;

const WHITESPACE = ['', '', '', ' ', '  ', '\t', '\n', '\r\n', '\n    '];
const ESCAPES = ['\\"', '\\\\', '\\/', '\\b', '\\f', '\\n', '\\r', '\\t'];
const RAW_UNICODE = ['é', 'ß', '日本', 'Ж', 'ğ', '🚀', '👩‍💻', '🇵🇰', ' ', ' ', ' ', '\u007f', '“quoted”', '‘x’', '​', 'á'];
const DIGITS = '0123456789';
const HEX = '0123456789abcdefABCDEF';
const KEY_POOL = ['id', 'name', 'value', 'a', 'b', 'first name', 'ключ', '🚀', '', 'x-y'];

function ws(r: Random): string {
  return r.pick(WHITESPACE);
}

function digits(r: Random, min: number, max: number): string {
  let s = '';
  const len = r.int(min, max);
  for (let k = 0; k < len; k++) s += DIGITS[r.int(0, 9)];
  return s;
}

function genNumber(r: Random): string {
  let s = r.chance(0.3) ? '-' : '';
  // Integer part: 0, a small integer, or a very long one (beyond 2^53).
  if (r.chance(0.2)) s += '0';
  else s += String(r.int(1, 9)) + digits(r, 0, r.chance(0.15) ? 30 : 6);
  if (r.chance(0.35)) s += '.' + digits(r, 1, r.chance(0.1) ? 25 : 4);
  if (r.chance(0.25)) s += r.pick(['e', 'E']) + r.pick(['', '+', '-']) + digits(r, 1, r.chance(0.1) ? 3 : 2);
  return s;
}

function genString(r: Random): string {
  let s = '"';
  const parts = r.int(0, 8);
  for (let k = 0; k < parts; k++) {
    const kind = r.int(0, 5);
    if (kind === 0) s += r.pick(ESCAPES);
    else if (kind === 1) {
      // \uXXXX with random hex case, including surrogate halves
      const hex = r.chance(0.2)
        ? r.pick(['D83D', 'd83d', 'DE80', 'de80', 'DBFF', 'DC00'])
        : Array.from({ length: 4 }, () => HEX[r.int(0, HEX.length - 1)]).join('');
      s += '\\u' + hex;
    } else if (kind === 2) s += r.pick(RAW_UNICODE);
    else {
      // printable ASCII except " and \
      let chunk = '';
      const len = r.int(1, 6);
      for (let j = 0; j < len; j++) {
        let c = r.int(0x20, 0x7e);
        if (c === 0x22 || c === 0x5c) c = 0x61;
        chunk += String.fromCharCode(c);
      }
      s += chunk;
    }
  }
  return s + '"';
}

function genKey(r: Random): string {
  return r.chance(0.5) ? JSON.stringify(r.pick(KEY_POOL)) : genString(r);
}

function genValue(r: Random, depth: number): string {
  const containerWeight = depth < 6 ? 0.45 : 0;
  const roll = r.next();
  if (roll < containerWeight / 2) {
    const count = r.int(0, 5);
    const members: string[] = [];
    for (let k = 0; k < count; k++) members.push(ws(r) + genKey(r) + ws(r) + ':' + ws(r) + genValue(r, depth + 1) + ws(r));
    return '{' + (count === 0 ? ws(r) : members.join(',')) + '}';
  }
  if (roll < containerWeight) {
    const count = r.int(0, 5);
    const items: string[] = [];
    for (let k = 0; k < count; k++) items.push(ws(r) + genValue(r, depth + 1) + ws(r));
    return '[' + (count === 0 ? ws(r) : items.join(',')) + ']';
  }
  const kind = r.int(0, 4);
  if (kind === 0) return genString(r);
  if (kind === 1) return genNumber(r);
  return r.pick(['true', 'false', 'null']);
}

function genDocument(r: Random): string {
  // Mostly containers at the top level, sometimes a bare primitive.
  let body = genValue(r, r.chance(0.9) ? 0 : 6);
  if (!body.startsWith("{") && !body.startsWith("[") && r.chance(0.9)) {
    body = "[" + ws(r) + body + ws(r) + "," + ws(r) + genValue(r, 1) + ws(r) + "]";
  }
  return ws(r) + body + ws(r);
}

function nativeAccepts(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

// ---- Invalid variants ----

function positionsOf(text: string, chars: string): number[] {
  const out: number[] = [];
  for (let k = 0; k < text.length; k++) if (chars.includes(text[k])) out.push(k);
  return out;
}

function removeBracket(r: Random, doc: string): string | null {
  const positions = positionsOf(doc, '{}[]');
  if (positions.length === 0) return null;
  const at = r.pick(positions);
  return doc.slice(0, at) + doc.slice(at + 1);
}

function extraComma(r: Random, doc: string): string | null {
  // Half the time right before a closer (a trailing comma), otherwise anywhere.
  const closers = positionsOf(doc, '}]');
  const at = closers.length > 0 && r.chance(0.5) ? r.pick(closers) : r.int(0, doc.length);
  return doc.slice(0, at) + ',' + doc.slice(at);
}

function singleQuote(r: Random, doc: string): string | null {
  const quotes = positionsOf(doc, '"');
  if (quotes.length === 0) return null;
  const at = r.pick(quotes);
  return doc.slice(0, at) + "'" + doc.slice(at + 1);
}

describe(`fuzz: ${DOCUMENTS} random documents (seed 0x${SEED.toString(16)})`, () => {
  const r = createRandom(SEED);
  const docs = Array.from({ length: DOCUMENTS }, () => genDocument(r));
  const indents: JsonIndent[] = [2, 4, 'tab'];

  it('generator only produces documents that JSON.parse accepts', () => {
    docs.forEach((doc, index) => {
      expect(nativeAccepts(doc), `doc #${index}: ${doc.slice(0, 200)}`).toBe(true);
    });
  });

  it('accepts every valid document, and format/minify round-trip to the same value', () => {
    docs.forEach((doc, index) => {
      const label = `seed 0x${SEED.toString(16)} doc #${index}: ${doc.slice(0, 200)}`;
      const expected = JSON.parse(doc);

      expect(validateJson(doc).ok, label).toBe(true);

      const indent = indents[index % indents.length];
      const formatted = formatJson(doc, indent);
      expect(formatted.ok, label).toBe(true);
      if (!formatted.ok) return;
      expect(JSON.parse(formatted.output), label).toEqual(expected);

      const minified = minifyJson(doc);
      expect(minified.ok, label).toBe(true);
      if (!minified.ok) return;
      expect(JSON.parse(minified.output), label).toEqual(expected);

      // Formatting is lossless: minifying the formatted text gives the same text as minifying the input.
      expect(minifyJson(formatted.output), label).toEqual(minified);
      // Minified output contains no whitespace outside strings.
      expect(formatJson(minified.output, indent), label).toEqual(formatted);
    });
  });

  it('agrees with JSON.parse on invalid variants (removed bracket, extra comma, single quote)', () => {
    const mutators = { removeBracket, extraComma, singleQuote };
    const stats: Record<string, { variants: number; rejectedByNative: number }> = {};
    for (const [name, mutate] of Object.entries(mutators)) {
      const m = createRandom(SEED ^ name.length);
      const s = { variants: 0, rejectedByNative: 0 };
      docs.forEach((doc, index) => {
        const variant = mutate(m, doc);
        if (variant === null) return;
        s.variants++;
        const native = nativeAccepts(variant);
        if (!native) s.rejectedByNative++;
        const ours = validateJson(variant).ok;
        expect(ours, `${name} on doc #${index}: native=${native} ours=${ours}: ${variant.slice(0, 200)}`).toBe(native);
      });
      stats[name] = s;
    }
    // Make sure the mutations actually produce plenty of invalid input to compare.
    for (const s of Object.values(stats)) expect(s.rejectedByNative).toBeGreaterThan(500);
    console.info('fuzz invalid-variant stats', JSON.stringify(stats));
  });
});
