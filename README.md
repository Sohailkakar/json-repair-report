# json-repair-report

Repairs nearly valid JSON and tells you every change it made.

Language models, JavaScript code, Python scripts and config files often produce text that is nearly JSON but not quite: a trailing comma, a comment, single quotes, `True` instead of `true`, or an answer that was cut off. `repairJson()` turns that text into valid JSON and returns a list of every repair, each with its line, its column and a flag that says whether the repair was a guess.

You can try the same engine in your browser at [devlar.dev/tools/json-repair](https://devlar.dev/tools/json-repair/). Nothing you paste there is uploaded.

## What it repairs

| Kind | Example input | Repaired |
|---|---|---|
| `trailing-comma` | `[1, 2,]` | `[1, 2]` |
| `comment` | `{"a": 1 /* note */}` | `{"a": 1 }` (also `//` and `#` comments) |
| `single-quotes` | `{'a': 'x'}` | `{"a": "x"}` |
| `unquoted-key` | `{name: "Ada"}` | `{"name": "Ada"}` |
| `missing-comma` | `{"a": 1 "b": 2}` | `{"a": 1, "b": 2}` |
| `python-literal` | `True`, `False`, `None` | `true`, `false`, `null` |
| `curly-quotes` | `{“a”: 1}` | `{"a": 1}` |
| `control-characters` | a raw line break or tab inside a string | escaped as `\n` or `\t` |
| `code-fence` | a Markdown code fence around the JSON | fence removed |
| `byte-order-mark` | an invisible BOM at the very start | BOM removed |
| `closed-string` | input that ends inside a string | `"` added, marked as a guess |
| `closed-brackets` | input that ends with open brackets | `]` and `}` added, marked as a guess |

## The rules

- It never invents a value: if a repair would need a value that is not in the input (a property with no value, a cut `tr` that might have been `true`), you get an error instead of a result. The only repairs that add something are closing a cut string and closing open brackets, and both are marked as guesses.
- It lists every change: each repair has a kind, a line, a column, an offset, a short message and a `guess` flag. Lines and columns count from 1 and point into your input.
- It changes as little as possible: text that needs no repair is copied as it is, so your layout stays the same. Numbers are copied as written, never parsed, so `12345678901234567890` and `1.0` stay exactly as they are. String contents are not changed, except for escaping raw line breaks and tabs and fixing quotes inside single or curly quoted strings.
- Valid JSON comes back unchanged, with an empty list of repairs.
- Every result is checked: the output is parsed again before it is returned, and its numbers must match the input's number for number. If that check fails, you get an error and no output.
- It runs in one pass, so time grows in a straight line with the size of the input.
- It never throws: errors come back as a result with a code, a message and a position.

## Install

The package is not on npm yet. Install it from GitHub:

```sh
npm install github:Sohailkakar/json-repair-report
```

The built JavaScript is committed in `dist/`, so nothing is built or run on install. The package has no runtime dependencies, ships TypeScript types, and works with both `import` and `require`. It needs Node 18 or later; tests run on Node 22, 24 and 26, and the built package is also checked on Node 18 and 20.

## Usage

```js
import { repairJson } from 'json-repair-report';

const reply = `\`\`\`json
{
  "name": "Ada Lovelace",
  'born': 1815,
  "skills": ["math", "poetry",],
  // added by the model
  "active": True,
  "notes": "first programmer`;

const result = repairJson(reply);
if (result.ok) {
  console.log(result.output);
  for (const r of result.repairs) {
    console.log(`${r.line}:${r.column} ${r.kind}${r.guess ? ' (guess)' : ''}: ${r.message}`);
  }
} else {
  console.error(`${result.error.line}:${result.error.column} ${result.error.message}`);
}
```

This prints:

```text
{
  "name": "Ada Lovelace",
  "born": 1815,
  "skills": ["math", "poetry"],
  
  "active": true,
  "notes": "first programmer"}
1:1 code-fence: Removed the opening ```json code fence
4:3 single-quotes: Changed single quotes to double quotes
5:30 trailing-comma: Removed a trailing comma before ]
6:3 comment: Removed a // comment
7:13 python-literal: Changed True to true
8:29 closed-string (guess): The input ends inside a string. Added " to close it; the rest of the text may be missing.
8:29 closed-brackets (guess): The input ends early. Added } to close 1 open bracket; data after this point may be missing.
```

`result.guesses` is 2 here. When the count is above 0, part of the data may be missing, so you may want to ask for the text again instead of using it.

When a repair would need an invented value, you get an error:

```js
repairJson('{"user": "Ada", "age":');
// {
//   ok: false,
//   error: {
//     code: 'cut-value',
//     message: 'The JSON ends after "age": with no value. No value was invented.',
//     offset: 22,
//     line: 1,
//     column: 23
//   }
// }
```

### Result types

```ts
type JsonRepairResult =
  | { ok: true; output: string; repairs: JsonRepair[]; guesses: number }
  | { ok: false; error: JsonRepairError };

interface JsonRepair {
  kind: JsonRepairKind; // one of the kinds in the table above
  line: number;         // counts from 1, in the input
  column: number;       // counts from 1, in characters
  offset: number;       // UTF-16 offset in the input
  message: string;
  guess: boolean;       // true when the repair adds data the input did not have
}

interface JsonRepairError {
  code: JsonRepairErrorCode; // for example 'cut-value', 'unquoted-text', 'text-after-json'
  message: string;
  offset: number;
  line: number;
  column: number;
}
```

## Limits

These inputs give an error, by design:

- Text around the JSON, such as `Here is the JSON: {...}`. Only a Markdown code fence is removed.
- More than one value, such as two lines of NDJSON. Values are never joined into an array.
- Values JSON does not have: `NaN`, `Infinity`, `undefined`, `ObjectId("...")`, regular expressions, and string concatenation such as `"a" + "b"`.
- Numbers JSON does not allow, such as `007`, and numbers or literals that are cut off (`3.`, `tr`). Digits and words are never completed.
- Input that is cut inside a property name, or after a property name with no value.
- A Windows path whose last backslash escapes the closing quote, such as `{"p": "C:\\temp\"}`. Closing the text further on would put the rest of the JSON into it, so the error (`path-backslash`) shows the path to write instead.
- A quote that may end a string early, such as `"hello, "b": 2`. Guessing where a string ends could silently change your data.

Other limits:

- It works on a whole string in memory. There is no streaming interface.
- It runs on the thread that calls it. On large inputs in a browser, call it from a Web Worker so the page does not freeze.

## Comparison with jsonrepair

[jsonrepair](https://github.com/josdejong/jsonrepair) is the best known package for this job. It repairs more kinds of input than this package, because it guesses more: it joins NDJSON lines into an array, turns `NaN` and unknown words into strings, turns `undefined` into `null`, and completes cut values. If you want the most inputs to come out as some JSON, use jsonrepair. If you need to know exactly what changed, and want an error instead of a guess, use this package.

Behaviour, checked on 2026-12-12 with jsonrepair 3.15.0:

| Input | jsonrepair 3.15.0 | json-repair-report |
|---|---|---|
| `{"name": "Ada", "bi` | `{"name": "Ada", "bi":null}` | error `cut-key` |
| `{"a": [1, 2, {"b": tr` | `"b": "tr"` | error `cut-literal` |
| `{"z": 007}` | `"z": "007"` (a string) | error `invalid-number` |
| `[1, 2, 3.` | `[1, 2, 3.0]` | error `cut-number` |
| `hello world` | `"hello world"` | error `unquoted-text` |
| `{"a": "hello, "b": 2}` | `{"a": "hello", "b": 2}` | error `missing-colon` |
| two NDJSON lines | joined into an array | error `text-after-json` |
| `{"a": 1 # note` + line break + `}` | throws "Colon expected" | `{"a": 1 ` + line break + `}`, one `comment` repair |
| any repair | returns only the repaired text | returns the text and a list of repairs |

Speed, measured with `scripts/bench.mjs` on the same machine and in the same process (Node 26.14.0, Intel Core 7 240H, Windows 11, three runs each, median):

| Input | jsonrepair 3.15.0 | json-repair-report |
|---|---|---|
| Small model reply, 138 characters (average of 10,000 calls) | 3.5 µs | 6.2 µs |
| 1.20 MB, a comma missing on every line | 10.72 s | 52 ms |
| 10 MB, two trailing commas on every line | 336 s (5.6 minutes) | 381 ms |

On small inputs jsonrepair is faster. On large inputs with many repairs it slows down sharply, because each removed or inserted comma rebuilds the output text. This package collects the output in pieces and joins them once. Both packages gave the same data for all three inputs.

To run the timing yourself, install jsonrepair in a separate folder (`npm install jsonrepair@3.15.0`), then run `npm run build` and `node scripts/bench.mjs <that folder>` here.

## Development

```sh
npm install
npm run typecheck
npm test
npm run build   # rebuilds dist/, commit it with your change
npm run smoke   # checks the built package with plain Node
```

The tests include seeded fuzz tests: valid JSON must come back unchanged, valid JSON broken in the ways listed above must be repaired to exactly the same data, and randomly damaged input must give either valid JSON that needs no further repair or an error with a correct position.

## Licence

MIT. See [LICENSE](LICENSE).
