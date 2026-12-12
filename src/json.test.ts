import { describe, expect, it } from 'vitest';
import {
  analyzeJson,
  formatJson,
  getErrorSnippet,
  getJsonErrorHint,
  getLineColumn,
  LEADING_BOM_WARNING,
  minifyJson,
  parseJson,
  validateJson,
  type JsonError,
} from './json';

/** Format and return the error, failing the test if the input was accepted. */
function errorOf(input: string): JsonError {
  const result = formatJson(input);
  if (result.ok) throw new Error(`expected an error for: ${input}`);
  return result.error;
}

function outputOf(input: string, indent: 2 | 4 | 'tab' = 2): string {
  const result = formatJson(input, indent);
  if (!result.ok) throw new Error(`unexpected error: ${result.error.message}`);
  return result.output;
}

describe('formatJson: valid input', () => {
  it('formats an object with 2 spaces by default', () => {
    expect(outputOf('{"a":1,"b":true,"c":null}')).toBe('{\n  "a": 1,\n  "b": true,\n  "c": null\n}');
  });

  it('formats an array', () => {
    expect(outputOf('[1, "two" ,false]')).toBe('[\n  1,\n  "two",\n  false\n]');
  });

  it('supports 4 spaces and tabs', () => {
    expect(outputOf('{"a":[1]}', 4)).toBe('{\n    "a": [\n        1\n    ]\n}');
    expect(outputOf('{"a":[1]}', 'tab')).toBe('{\n\t"a": [\n\t\t1\n\t]\n}');
  });

  it('formats nested structures and keeps empty containers compact', () => {
    const input = '{"user":{"tags":[],"meta":{},"items":[{"id":1},{"id":2,"x":[[]]}]}}';
    expect(outputOf(input)).toBe(
      [
        '{',
        '  "user": {',
        '    "tags": [],',
        '    "meta": {},',
        '    "items": [',
        '      {',
        '        "id": 1',
        '      },',
        '      {',
        '        "id": 2,',
        '        "x": [',
        '          []',
        '        ]',
        '      }',
        '    ]',
        '  }',
        '}',
      ].join('\n'),
    );
  });

  it('matches JSON.stringify output for ordinary data', () => {
    const value = { a: [1, 2.5, -3e10], b: { c: 'd', e: [true, false, null] }, f: '' };
    const input = JSON.stringify(value);
    expect(outputOf(input)).toBe(JSON.stringify(value, null, 2));
    expect(outputOf(input, 4)).toBe(JSON.stringify(value, null, 4));
    expect(outputOf(input, 'tab')).toBe(JSON.stringify(value, null, '\t'));
  });

  it('accepts top-level primitives', () => {
    expect(outputOf('  "text"  ')).toBe('"text"');
    expect(outputOf('42')).toBe('42');
    expect(outputOf('null')).toBe('null');
  });

  it('preserves unicode and emoji exactly', () => {
    const input = '{"name":"Zoë 日本語 🚀👩‍💻","κλειδί":"значение"}';
    const out = outputOf(input);
    expect(out).toBe('{\n  "name": "Zoë 日本語 🚀👩‍💻",\n  "κλειδί": "значение"\n}');
    expect(JSON.parse(out)).toEqual(JSON.parse(input));
  });

  it('preserves escaped characters as written', () => {
    const input = String.raw`{"q":"say \"hi\"","path":"C:\\temp\\new","nl":"a\nb\tc","u":"\u00e9\uD83D\uDE80","slash":"a\/b"}`;
    const out = outputOf(input);
    expect(out).toContain(String.raw`"say \"hi\""`);
    expect(out).toContain(String.raw`"C:\\temp\\new"`);
    expect(out).toContain(String.raw`"a\nb\tc"`);
    expect(out).toContain(String.raw`"\u00e9\uD83D\uDE80"`);
    expect(out).toContain(String.raw`"a\/b"`);
    expect(JSON.parse(out)).toEqual(JSON.parse(input));
  });

  it('keeps very large and very precise numbers exactly as written', () => {
    const input = '{"big":12345678901234567890123,"id":9007199254740993,"tiny":1.000000000000000000001,"exp":-1.5E+308}';
    const out = outputOf(input);
    expect(out).toContain('"big": 12345678901234567890123');
    expect(out).toContain('"id": 9007199254740993');
    expect(out).toContain('"tiny": 1.000000000000000000001');
    expect(out).toContain('"exp": -1.5E+308');
  });

  it('keeps duplicate keys and key order', () => {
    expect(outputOf('{"b":1,"a":2,"b":3}')).toBe('{\n  "b": 1,\n  "a": 2,\n  "b": 3\n}');
  });

  it('removes a leading byte order mark', () => {
    expect(outputOf('\uFEFF{"a":1}')).toBe('{\n  "a": 1\n}');
  });

  it('handles deep nesting without a stack overflow', () => {
    const depth = 20000;
    const input = '['.repeat(depth) + ']'.repeat(depth);
    const result = minifyJson(input);
    expect(result.ok).toBe(true);
  });
});

describe('formatJson: empty input', () => {
  it('reports empty input', () => {
    const e = errorOf('');
    expect(e.message).toMatch(/empty/i);
    expect(e.line).toBeUndefined();
  });

  it('reports whitespace-only input', () => {
    const e = errorOf('  \n\t  \r\n ');
    expect(e.message).toMatch(/only whitespace/i);
  });
});

describe('formatJson: invalid input with line and column', () => {
  it('trailing comma in an object', () => {
    const e = errorOf('{\n  "a": 1,\n}');
    expect(e.message).toMatch(/trailing comma/i);
    expect(e).toMatchObject({ line: 2, column: 9 });
  });

  it('trailing comma in an array', () => {
    const e = errorOf('[1, 2, ]');
    expect(e.message).toMatch(/trailing comma/i);
    expect(e).toMatchObject({ line: 1, column: 6 });
  });

  it('single-quoted strings and keys', () => {
    expect(errorOf("{\"a\": 'b'}")).toMatchObject({ message: expect.stringMatching(/double quotes/), line: 1, column: 7 });
    expect(errorOf("{'a': 1}")).toMatchObject({ message: expect.stringMatching(/double quotes/), line: 1, column: 2 });
  });

  it('unquoted keys', () => {
    const e = errorOf('{\n  name: "x"\n}');
    expect(e.message).toContain('\'name\' must be in double quotes');
    expect(e).toMatchObject({ line: 2, column: 3 });
  });

  it('missing closing bracket', () => {
    const e = errorOf('{"a": [1, 2}');
    expect(e.message).toMatch(/Mismatched '\}'/);
    expect(e).toMatchObject({ line: 1, column: 12 });
  });

  it('missing closing brace at end of input', () => {
    const e = errorOf('{"a": {"b": [1, 2]}\n');
    expect(e.message).toMatch(/end of input/i);
    expect(e.message).toContain("missing a closing '}'");
    expect(e).toMatchObject({ line: 2, column: 1 });
  });

  it('lists every missing closer in order', () => {
    expect(errorOf('{"a": [1, {"b": 2').message).toContain("'}]}'");
  });

  it('missing comma between items', () => {
    const e = errorOf('{"a": 1\n "b": 2}');
    expect(e.message).toMatch(/comma missing/);
    expect(e).toMatchObject({ line: 2, column: 2 });
  });

  it('unterminated string', () => {
    const e = errorOf('{"a": "abc}');
    expect(e.message).toMatch(/Unterminated string/);
    expect(e).toMatchObject({ line: 1, column: 7 });
  });

  it('raw line break inside a string', () => {
    expect(errorOf('["a\nb"]').message).toMatch(/line break/);
  });

  it('invalid escapes', () => {
    expect(errorOf(String.raw`["\x41"]`).message).toMatch(/Invalid escape/);
    expect(errorOf(String.raw`["\u12G4"]`).message).toMatch(/unicode escape/);
  });

  it('comments', () => {
    expect(errorOf('{\n// note\n"a": 1}')).toMatchObject({ message: expect.stringMatching(/Comments/), line: 2, column: 1 });
  });

  it('JavaScript-only values', () => {
    expect(errorOf('[undefined]').message).toMatch(/not a valid JSON value/);
    expect(errorOf('[NaN]').message).toMatch(/not a valid JSON value/);
    expect(errorOf('[True]').message).toContain("lowercase 'true'");
  });

  it('invalid numbers', () => {
    expect(errorOf('[01]').message).toMatch(/leading zeros/);
    expect(errorOf('[+1]').message).toMatch(/'\+'/);
    expect(errorOf('[.5]').message).toMatch(/0\.5/);
    expect(errorOf('[1.]').message).toMatch(/decimal point/);
    expect(errorOf('[1e]').message).toMatch(/exponent/);
    expect(errorOf('[0x1F]').message).toMatch(/Invalid number/);
  });

  it('content after the top-level value', () => {
    expect(errorOf('{"a":1} {"b":2}')).toMatchObject({ message: expect.stringMatching(/one top-level value/), column: 9 });
  });

  it('names invisible and look-alike characters', () => {
    expect(errorOf('{"a":\u00a01}').message).toMatch(/non-breaking space \(U\+00A0\)/);
    expect(errorOf('{\u201ca\u201d: 1}').message).toMatch(/curly quote/);
  });

  it('counts columns in characters, so emoji before an error count once', () => {
    // 'x' is the 8th character; counting UTF-16 code units would wrongly give 10.
    const e = errorOf('["🚀🚀", x]');
    expect(e).toMatchObject({ line: 1, column: 8 });
  });
});

describe('minifyJson', () => {
  it('removes all insignificant whitespace but keeps string contents', () => {
    const input = '{\n  "a" : [ 1 , 2 ],\n  "s": "keep  these   spaces"\n}';
    const result = minifyJson(input);
    expect(result).toEqual({ ok: true, output: '{"a":[1,2],"s":"keep  these   spaces"}' });
  });

  it('reports the same errors as formatJson', () => {
    const result = minifyJson('[1,]');
    expect(result.ok).toBe(false);
  });
});

describe('validateJson and parseJson', () => {
  it('validate accepts valid and rejects invalid input', () => {
    expect(validateJson('{"a":[1,2]}')).toEqual({ ok: true });
    expect(validateJson('{"a":[1,2]')).toMatchObject({ ok: false, error: { line: 1, column: 11 } });
  });

  it('parse returns the value', () => {
    expect(parseJson('{"a":[1,"x",null]}')).toEqual({ ok: true, value: { a: [1, 'x', null] } });
  });

  it('parse returns located errors', () => {
    expect(parseJson('{"a":1,}')).toMatchObject({ ok: false, error: { line: 1, column: 7 } });
    expect(parseJson('')).toMatchObject({ ok: false, error: { message: expect.stringMatching(/empty/) } });
  });
});

describe('getLineColumn', () => {
  it('converts offsets across LF and CRLF line endings', () => {
    expect(getLineColumn('ab\ncd', 4)).toEqual({ line: 2, column: 2 });
    expect(getLineColumn('ab\r\ncd', 5)).toEqual({ line: 2, column: 2 });
    expect(getLineColumn('', 0)).toEqual({ line: 1, column: 1 });
  });
});

describe('large input (~5 MB)', () => {
  const records = Array.from({ length: 24000 }, (_, i) => ({
    id: i,
    uuid: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
    name: `User ${i} ✓`,
    active: i % 2 === 0,
    score: i * 1.25,
    tags: ['alpha', 'beta', 'gamma'],
    address: { street: `${i} Main Street`, city: 'Springfield', zip: String(10000 + (i % 89999)) },
  }));
  const minified = JSON.stringify(records);

  it('is about 5 MB', () => {
    expect(minified.length).toBeGreaterThan(4.5 * 1024 * 1024);
    expect(minified.length).toBeLessThan(6 * 1024 * 1024);
  });

  it('formats and minifies correctly', () => {
    const formatted = formatJson(minified, 2);
    expect(formatted.ok).toBe(true);
    if (!formatted.ok) return;
    expect(formatted.output).toBe(JSON.stringify(records, null, 2));
    expect(minifyJson(formatted.output)).toEqual({ ok: true, output: minified });
  });

  it('locates an error near the end of a large input', () => {
    const broken = minified.slice(0, -1) + ',]';
    const e = errorOf(broken);
    expect(e.message).toMatch(/trailing comma/i);
    expect(e.line).toBe(1);
    expect(e.offset).toBe(broken.length - 2);
  });
});

describe('error codes and hints', () => {
  const codeOf = (input: string) => errorOf(input).code;

  it('classifies common mistakes', () => {
    expect(codeOf('{"a": 1,}')).toBe('trailing-comma');
    expect(codeOf("{'a': 1}")).toBe('single-quote');
    expect(codeOf("{\"a\": 'x'}")).toBe('single-quote');
    expect(codeOf('{a: 1}')).toBe('unquoted-key');
    expect(codeOf('{"a": 1 // note\n}')).toBe('comment');
    expect(codeOf('/* c */ {"a": 1}')).toBe('comment');
    expect(codeOf('{"a": NaN}')).toBe('non-json-literal');
    expect(codeOf('[undefined]')).toBe('non-json-literal');
    expect(codeOf('[Infinity]')).toBe('non-json-literal');
    expect(codeOf('[-Infinity]')).toBe('non-json-literal');
    expect(codeOf('{"a": None}')).toBe('non-json-literal');
    expect(codeOf('{“name”: 1}')).toBe('smart-quote');
    expect(codeOf('{"name": “Ada”}')).toBe('smart-quote');
    expect(codeOf('{"a": 1 “b”: 2}')).toBe('smart-quote');
    expect(codeOf('[1 2]')).toBe('missing-comma');
    expect(codeOf('[True]')).toBe('wrong-case-literal');
    expect(codeOf('{"a": [1}')).toBe('mismatched-bracket');
    expect(codeOf('{"a": 1')).toBe('unexpected-end');
    expect(codeOf('1 2')).toBe('extra-content');
    expect(errorOf('').code).toBe('empty');
  });

  it('has a hint for every mistake the validator promises to explain', () => {
    for (const code of ['trailing-comma', 'single-quote', 'unquoted-key', 'comment', 'non-json-literal', 'smart-quote'] as const) {
      expect(getJsonErrorHint(code)).toMatch(/\w/);
    }
    expect(getJsonErrorHint('unexpected-end')).toBeUndefined();
  });

  it('keeps smart quotes inside strings valid', () => {
    expect(formatJson('{"quote": "“hello”"}').ok).toBe(true);
  });
});

describe('analyzeJson', () => {
  const analysisOf = (input: string) => {
    const r = analyzeJson(input);
    if (!r.ok) throw new Error(r.error.message);
    return r.analysis;
  };

  it('summarises structure', () => {
    expect(analysisOf('{"a": {"b": [1, {"c": null}]}, "d": []}')).toEqual({
      rootType: 'object',
      totalKeys: 4,
      maxDepth: 4,
      duplicateKeys: [],
      largeNumbers: [],
      leadingBom: false,
    });
    expect(analysisOf('[]')).toMatchObject({ rootType: 'array', totalKeys: 0, maxDepth: 1 });
    expect(analysisOf('"text"')).toMatchObject({ rootType: 'string', maxDepth: 0 });
    expect(analysisOf('false')).toMatchObject({ rootType: 'boolean' });
    expect(analysisOf('null')).toMatchObject({ rootType: 'null' });
    expect(analysisOf('-1.5e3')).toMatchObject({ rootType: 'number' });
  });

  it('reports duplicate keys with paths', () => {
    const a = analysisOf('{"id": 1, "user": {"name": "a", "name": "b", "name": "c"}, "list": [{"x": 1, "x": 2}], "id": 2, "first name": 0, "first name": 1}');
    expect(a.duplicateKeys).toEqual([
      { path: '$.user.name', count: 3 },
      { path: '$.list[0].x', count: 2 },
      { path: '$.id', count: 2 },
      { path: '$["first name"]', count: 2 },
    ]);
  });

  it('treats keys that differ only by escapes as the same key', () => {
    expect(analysisOf('{"a": 1, "\u0061": 2}').duplicateKeys).toEqual([{ path: '$.a', count: 2 }]);
  });

  it('reports numbers JavaScript cannot represent exactly', () => {
    const a = analysisOf('{"ok": 9007199254740991, "big": 9007199254740993, "items": [1, -12345678901234567890], "huge": 1e400, "fine": 1e20, "dec": 0.5}');
    expect(a.largeNumbers).toEqual([
      { path: '$.big', raw: '9007199254740993', parsedAs: '9007199254740992' },
      { path: '$.items[1]', raw: '-12345678901234567890', parsedAs: '-12345678901234567000' },
      { path: '$.huge', raw: '1e400', parsedAs: 'Infinity' },
    ]);
  });

  it('a leading byte order mark stays valid (RFC 8259 section 8.1) but is reported for the warning', () => {
    const a = analysisOf('﻿{"a": 1}');
    expect(a.leadingBom).toBe(true);
    expect(a).toMatchObject({ rootType: 'object', totalKeys: 1, duplicateKeys: [], largeNumbers: [] });
    expect(analysisOf('{"a": 1}').leadingBom).toBe(false);
    expect(analysisOf('{"a": "x﻿y"}').leadingBom).toBe(false);
    expect(LEADING_BOM_WARNING).toBe(
      "The text starts with an invisible byte order mark (BOM). JavaScript's JSON.parse rejects it, so remove it before parsing in code. JSON Repair removes it.",
    );
  });

  it('returns errors like validateJson', () => {
    expect(analyzeJson('{"a":1,}')).toMatchObject({ ok: false, error: { code: 'trailing-comma', line: 1, column: 7 } });
  });
});

describe('getErrorSnippet', () => {
  it('shows two lines of context and a marker', () => {
    const input = '[\n  1,\n  2,\n  3,\n]\n\n';
    const e = errorOf(input);
    const s = getErrorSnippet(input, e.offset as number);
    expect(s.lines.map((l) => l.number)).toEqual([2, 3, 4, 5, 6]);
    expect(s.lines.find((l) => l.isErrorLine)?.text).toBe('  3,');
    expect(s.markerColumn).toBe(e.column! - 1);
  });

  it('handles errors on the first and last line', () => {
    const first = getErrorSnippet('x\n2\n3\n4', 0);
    expect(first.lines.map((l) => l.number)).toEqual([1, 2, 3]);
    const input = '{\n"a": 1';
    const last = getErrorSnippet(input, input.length);
    expect(last.lines.map((l) => l.number)).toEqual([1, 2]);
    expect(last.markerColumn).toBe(6);
  });

  it('cuts very long lines to a window around the error', () => {
    const input = '[' + '1,'.repeat(100000) + ']';
    const e = errorOf(input);
    const s = getErrorSnippet(input, e.offset as number, 2, 80);
    const line = s.lines[0];
    expect(line.text.length).toBeLessThanOrEqual(82);
    expect(line.text.startsWith('…')).toBe(true);
    expect(line.text[s.markerColumn]).toBe(',');
  });

  it('counts emoji as one column for the marker', () => {
    const input = '["🚀", x]';
    const e = errorOf(input);
    const s = getErrorSnippet(input, e.offset as number);
    expect(Array.from(s.lines[0].text)[s.markerColumn]).toBe('x');
  });
});
