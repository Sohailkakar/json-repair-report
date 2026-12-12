import { describe, expect, it } from 'vitest';
import { parseJsonTree, validateJson } from './json';
import { repairJson, type JsonRepair, type JsonRepairErrorCode, type JsonRepairKind } from './json-repair';

function repaired(input: string): { output: string; repairs: JsonRepair[]; guesses: number } {
  const result = repairJson(input);
  if (!result.ok) throw new Error(`unexpected error for ${JSON.stringify(input)}: ${result.error.message}`);
  expect(validateJson(result.output).ok).toBe(true);
  return result;
}

function failure(input: string) {
  const result = repairJson(input);
  if (result.ok) throw new Error(`expected an error for ${JSON.stringify(input)}, got ${result.output}`);
  return result.error;
}

/** One repair of the given kind at line, column; returns the output. */
function single(input: string, kind: JsonRepairKind, line: number, column: number): string {
  const { output, repairs } = repaired(input);
  expect(repairs.map((r) => [r.kind, r.line, r.column, r.guess])).toEqual([[kind, line, column, false]]);
  return output;
}

describe('repairJson: one vector per repair kind, with line and column', () => {
  it('trailing comma before ] and }', () => {
    expect(single('[1, 2,\n]', 'trailing-comma', 1, 6)).toBe('[1, 2\n]');
    expect(single('{\n  "a": 1,\n}', 'trailing-comma', 2, 9)).toBe('{\n  "a": 1\n}');
  });

  it('comments: //, /* */, and #', () => {
    expect(single('{\n  // note\n  "a": 1\n}', 'comment', 2, 3)).toBe('{\n  \n  "a": 1\n}');
    expect(single('[1, /* two */ 2]', 'comment', 1, 5)).toBe('[1,  2]');
    expect(single('{"a": 1 # why\n}', 'comment', 1, 9)).toBe('{"a": 1 \n}');
  });

  it('single quotes on keys and values (one repair per string)', () => {
    const { output, repairs } = repaired("{'a': 'b'}");
    expect(output).toBe('{"a": "b"}');
    expect(repairs.map((r) => [r.kind, r.line, r.column])).toEqual([
      ['single-quotes', 1, 2],
      ['single-quotes', 1, 7],
    ]);
  });

  it('a double quote inside a single quoted string is escaped; \\\' is unescaped', () => {
    const { output, repairs } = repaired(`['say "hi"', 'it\\'s']`);
    expect(output).toBe(`["say \\"hi\\"", "it's"]`);
    expect(JSON.parse(output)).toEqual(['say "hi"', "it's"]);
    expect(repairs[0]!.message).toBe('Changed single quotes to double quotes and escaped 2 double quotes inside');
  });

  it('unquoted property names', () => {
    expect(single('{\n  first_name$2: 1}', 'unquoted-key', 2, 3)).toBe('{\n  "first_name$2": 1}');
  });

  it('missing comma goes right after the value, keeping the layout', () => {
    expect(single('{\n  "a": 1\n  "b": 2\n}', 'missing-comma', 2, 9)).toBe('{\n  "a": 1,\n  "b": 2\n}');
    expect(single('[[1] {"x": null}, "s"]', 'missing-comma', 1, 5)).toBe('[[1], {"x": null}, "s"]');
  });

  it('Python True, False, None', () => {
    const { output, repairs } = repaired('[True, False, None]');
    expect(output).toBe('[true, false, null]');
    expect(repairs.map((r) => [r.kind, r.column, r.message])).toEqual([
      ['python-literal', 2, 'Changed True to true'],
      ['python-literal', 8, 'Changed False to false'],
      ['python-literal', 15, 'Changed None to null'],
    ]);
  });

  it('curly quotes used as delimiters', () => {
    const { output, repairs } = repaired('{“name”: “Ada”}');
    expect(output).toBe('{"name": "Ada"}');
    expect(repairs.map((r) => [r.kind, r.column])).toEqual([
      ['curly-quotes', 2],
      ['curly-quotes', 10],
    ]);
  });

  it('raw line breaks and tabs inside a string, one repair per string', () => {
    const { output, repairs } = repaired('{"a": "x\ny\r\nz\tw"}');
    expect(output).toBe('{"a": "x\\ny\\r\\nz\\tw"}');
    expect(repairs.map((r) => [r.kind, r.line, r.column, r.message])).toEqual([
      ['control-characters', 1, 9, 'Escaped 2 line breaks and 1 tab inside a string'],
    ]);
  });

  it('Markdown code fence around the input (LLM output)', () => {
    const { output, repairs } = repaired('```json\n{"a": 1,}\n```\n');
    expect(output).toBe('{"a": 1}\n');
    expect(repairs.map((r) => [r.kind, r.line, r.column])).toEqual([
      ['code-fence', 1, 1],
      ['trailing-comma', 2, 8],
      ['code-fence', 3, 1],
    ]);
  });

  it('fences with Windows line breaks go with their line breaks too', () => {
    expect(repaired('```json\r\n[1,]\r\n```\r\n').output).toBe('[1]\r\n');
  });

  it('an opening fence without a closing one (cut LLM output)', () => {
    const { output, repairs } = repaired('```\n[1, 2');
    expect(output).toBe('[1, 2]');
    expect(repairs.map((r) => r.kind)).toEqual(['code-fence', 'closed-brackets']);
  });
});

describe('repairJson: cut ends are guesses', () => {
  it('closes open brackets in order and marks it as a guess', () => {
    const { output, repairs, guesses } = repaired('{"a": [1, {"b": 2}');
    expect(output).toBe('{"a": [1, {"b": 2}]}');
    expect(guesses).toBe(1);
    expect(repairs).toEqual([
      expect.objectContaining({ kind: 'closed-brackets', guess: true, line: 1, column: 19 }),
    ]);
    expect(repairs[0]!.message).toContain('Added ]} to close 2 open brackets');
  });

  it('closes a cut string value, then the brackets (two guesses)', () => {
    const { output, repairs, guesses } = repaired('{"name": "Ada", "bio": "Lovel');
    expect(output).toBe('{"name": "Ada", "bio": "Lovel"}');
    expect(guesses).toBe(2);
    expect(repairs.map((r) => [r.kind, r.guess])).toEqual([
      ['closed-string', true],
      ['closed-brackets', true],
    ]);
  });

  it('drops a trailing comma at the cut and keeps trailing whitespace after the closers', () => {
    const { output, repairs } = repaired('[1, 2,\n');
    expect(output).toBe('[1, 2]\n');
    expect(repairs.map((r) => [r.kind, r.guess])).toEqual([
      ['trailing-comma', false],
      ['closed-brackets', true],
    ]);
  });

  it('the "ends too early" sample is a guess', () => {
    expect(repaired('{"items": [1, 2, 3]').guesses).toBe(1);
  });
});

describe('repairJson: errors instead of invented data', () => {
  const cases: [string, string, JsonRepairErrorCode, number][] = [
    ['cut quoted key', '{"name": "Ada", "bi', 'cut-key', 17],
    ['cut unquoted key', '{"name": "Ada", bio', 'cut-key', 20],
    ['key with no value at the end', '{"name": "Ada", "bio":', 'cut-value', 23],
    ['cut true', '{"a": [1, 2, {"b": tr', 'cut-literal', 20],
    ['cut None', '[Non', 'cut-literal', 2],
    ['cut decimal', '[1, 2, 3.', 'cut-number', 8],
    ['cut exponent', '[1e', 'cut-number', 2],
    ['cut minus', '[-', 'cut-number', 2],
    ['apostrophe in single quotes', "{'msg': 'it's ok'}", 'apostrophe', 12],
    ['apostrophe in curly single quotes', '[‘it’s’]', 'apostrophe', 5],
    ['plain text', 'hello world', 'unquoted-text', 1],
    ['unquoted value', '{"city": New York}', 'unquoted-text', 10],
    ['empty', '   ', 'empty', 4],
    ['only a comment', '// nothing', 'empty', 11],
    ['two values', '{"a": 1} {"a": 2}', 'text-after-json', 10],
    ['extra closer', '{"a": 1}}', 'text-after-json', 9],
    ['prose around JSON', 'Here is the JSON: {"a": 1}', 'unquoted-text', 1],
    ['leading zero', '{"z": 007}', 'invalid-number', 7],
    ['missing colon', '{"a" 1}', 'missing-colon', 6],
    ['missing value', '{"a": }', 'missing-value', 7],
    ['mismatched bracket', '[1}', 'mismatched-bracket', 3],
    ['unclosed block comment', '[1 /* x', 'unclosed-comment', 4],
    ['invalid escape', '["a\\x"]', 'invalid-escape', 4],
    ['cut escape', '["a\\', 'cut-escape', 4],
    ['other control character', '["a\u0001"]', 'control-character', 4],
  ];
  for (const [name, input, code, column] of cases) {
    it(`${name}: ${code}`, () => {
      const error = failure(input);
      expect([error.code, error.column]).toEqual([code, column]);
      expect(error.message.length).toBeGreaterThan(10);
    });
  }

  it('a curly quote inside curly quoted text is an error at that quote, never a silent cut', () => {
    for (const [input, column] of [
      ['[“He said ”hi” today”]', 11],
      ['[“He said “hi” today”]', 11],
      ['{“q”: “He said ”hi”.”}', 16],
      ['[“a ” b”]', 5],
    ] as const) {
      const error = failure(input);
      expect([error.code, error.column]).toEqual(['inner-quote', column]);
      expect(error.message).toContain('probably a quote inside the text');
    }
  });

  it('curly quoted strings on separate lines with a missing comma still repair', () => {
    expect(repaired('[“a”\n“b”]').output).toBe('["a",\n"b"]');
  });

  it('the apostrophe error names the problem', () => {
    expect(failure("{'msg': 'it's ok'}").message).toContain('apostrophe');
  });

  it('errors on a later line report that line', () => {
    expect(failure('{\n  "a": 1,\n  "b": tr').line).toBe(3);
  });
});

/** Six common mistakes, the "Common errors" samples of the JSON Validator at devlar.dev. */
const COMMON_ERRORS: { id: string; input: string }[] = [
  { id: 'trailing-comma', input: '{"tags": ["red", "blue",]}' },
  { id: 'unquoted-key', input: '{name: "Ada"}' },
  { id: 'single-quotes', input: "{'name': 'Ada'}" },
  { id: 'missing-comma', input: '{"name": "Ada" "age": 36}' },
  { id: 'unexpected-end', input: '{"items": [1, 2, 3]' },
  { id: 'comment', input: '{"debug": true /* remove later */}' },
];

describe('repairJson: common error samples', () => {
  const expected: Record<string, [string, JsonRepairKind]> = {
    'trailing-comma': ['{"tags": ["red", "blue"]}', 'trailing-comma'],
    'unquoted-key': ['{"name": "Ada"}', 'unquoted-key'],
    'single-quotes': ['{"name": "Ada"}', 'single-quotes'],
    'missing-comma': ['{"name": "Ada", "age": 36}', 'missing-comma'],
    'unexpected-end': ['{"items": [1, 2, 3]}', 'closed-brackets'],
    comment: ['{"debug": true }', 'comment'],
  };
  it('covers all six samples', () => {
    expect(COMMON_ERRORS.map((c) => c.id).sort()).toEqual(Object.keys(expected).sort());
  });
  for (const capture of COMMON_ERRORS) {
    it(capture.id, () => {
      const [output, kind] = expected[capture.id]!;
      const result = repaired(capture.input);
      expect(result.output).toBe(output);
      expect(result.repairs[0]!.kind).toBe(kind);
      expect(result.repairs.every((r) => r.kind === kind)).toBe(true);
    });
  }
});

describe('repairJson: data is never changed', () => {
  it('keeps large and precise numbers digit for digit', () => {
    const input = "{a: 9007199254740993, 'b': 12345678901234567890, c: 1.000000000000000000001, d: 1e400, e: -0,}";
    const { output } = repaired(input);
    expect(output).toBe('{"a": 9007199254740993, "b": 12345678901234567890, "c": 1.000000000000000000001, "d": 1e400, "e": -0}');
    const tree = parseJsonTree(output);
    expect(tree.ok && tree.value instanceof Map && [...tree.value.values()]).toEqual([
      { kind: 'number', raw: '9007199254740993' },
      { kind: 'number', raw: '12345678901234567890' },
      { kind: 'number', raw: '1.000000000000000000001' },
      { kind: 'number', raw: '1e400' },
      { kind: 'number', raw: '-0' },
    ]);
  });

  it('leaves //, /* and # inside strings alone', () => {
    const { output, repairs } = repaired('{"url": "http://x.com", "tag": "#1 /* not a comment */", }');
    expect(output).toBe('{"url": "http://x.com", "tag": "#1 /* not a comment */" }');
    expect(repairs.map((r) => r.kind)).toEqual(['trailing-comma']);
  });

  it("leaves curly quotes and Python words inside strings alone", () => {
    const { output } = repaired('{"q": "“quoted” it’s True None",}');
    expect(output).toBe('{"q": "“quoted” it’s True None"}');
  });

  it('keeps escapes in double quoted strings as written', () => {
    expect(repaired('["\\u00e9\\n\\"\\/",]').output).toBe('["\\u00e9\\n\\"\\/"]');
  });

  it('valid JSON comes back unchanged with zero repairs', () => {
    for (const input of ['{"a": [1, 2.50, true, null, "x"]}', '  [\n]\n', '"text"', '12345678901234567890', '{"a":1,"a":2}']) {
      expect(repairJson(input)).toEqual({ ok: true, output: input, repairs: [], guesses: 0 });
    }
  });

  it('repairing the output again gives zero repairs', () => {
    const inputs = [
      "```json\n{name: 'Ada', tags: ['a', 'b',], // x\n  ok: True\n  n: None}\n```",
      '{“a”: "x\ny" /* c */ "b": [1 2 3',
      "{'a': {'b': [1, 2,],},}",
    ];
    for (const input of inputs) {
      const first = repaired(input);
      expect(first.repairs.length).toBeGreaterThan(0);
      expect(repairJson(first.output)).toEqual({ ok: true, output: first.output, repairs: [], guesses: 0 });
    }
  });

  it('a mixed LLM style input', () => {
    const input = "```json\n{\n  name: 'Ada',\n  active: True, // flag\n  tags: ['x', 'y',]\n  note: \"line 1\nline 2\"\n}\n```";
    const { output, repairs, guesses } = repaired(input);
    expect(JSON.parse(output)).toEqual({ name: 'Ada', active: true, tags: ['x', 'y'], note: 'line 1\nline 2' });
    expect(guesses).toBe(0);
    expect(repairs.map((r) => `${r.line}:${r.column} ${r.kind}`)).toEqual([
      '1:1 code-fence',
      '3:3 unquoted-key',
      '3:9 single-quotes',
      '4:3 unquoted-key',
      '4:11 python-literal',
      '4:17 comment',
      '5:3 unquoted-key',
      '5:10 single-quotes',
      '5:15 single-quotes',
      '5:18 trailing-comma',
      '5:20 missing-comma',
      '6:3 unquoted-key',
      '6:16 control-characters',
      '9:1 code-fence',
    ]);
  });

  it('columns count characters, not UTF-16 units', () => {
    expect(single('["\u{1F600}", 1,]', 'trailing-comma', 1, 8)).toBe('["\u{1F600}", 1]');
  });
});

describe('repairJson: a leading byte order mark (BOM)', () => {
  const BOM_MESSAGE = 'Removed an invisible byte order mark (BOM) at the start';

  it('valid JSON apart from the BOM gives one listed repair, and JSON.parse accepts the output', () => {
    const result = repaired('﻿{"a": 1}');
    expect(result.output).toBe('{"a": 1}');
    expect(result.guesses).toBe(0);
    expect(result.repairs).toEqual([{ kind: 'byte-order-mark', line: 1, column: 1, offset: 0, message: BOM_MESSAGE, guess: false }]);
    expect(JSON.parse(result.output)).toEqual({ a: 1 });
  });

  it('comes first, before the other repairs, whose columns still count the BOM', () => {
    const { output, repairs } = repaired("﻿{a: 1,}");
    expect(output).toBe('{"a": 1}');
    expect(repairs.map((r) => [r.kind, r.line, r.column])).toEqual([
      ['byte-order-mark', 1, 1],
      ['unquoted-key', 1, 3],
      ['trailing-comma', 1, 7],
    ]);
  });

  it('is removed before a Markdown code fence', () => {
    const { output, repairs } = repaired('﻿```json\n{"a": 1}\n```');
    expect(output).toBe('{"a": 1}');
    expect(repairs.map((r) => r.kind)).toEqual(['byte-order-mark', 'code-fence', 'code-fence']);
  });

  it('only the leading one: a U+FEFF anywhere else stays as it is', () => {
    const inString = '{"a": "x﻿y"}';
    expect(repairJson(inString)).toEqual({ ok: true, output: inString, repairs: [], guesses: 0 });
    const afterSpace = repairJson(' ﻿{}');
    expect(afterSpace.ok).toBe(false);
    const second = repairJson('﻿﻿{}');
    expect(second).toMatchObject({ ok: false, error: { offset: 1, line: 1, column: 2 } });
  });

  it('repairing the output again gives zero repairs', () => {
    for (const input of ['﻿{"a": 1}', "﻿{a: 'b',}", '﻿```json\n[1, 2,]\n```']) {
      const first = repaired(input);
      expect(first.output.startsWith('﻿')).toBe(false);
      expect(repairJson(first.output)).toEqual({ ok: true, output: first.output, repairs: [], guesses: 0 });
    }
  });
});
