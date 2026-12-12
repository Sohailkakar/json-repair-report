"use strict";
/**
 * Strict JSON scanner used by repairJson() to check its output (internal to this package).
 *
 * Formatting and minifying use a strict RFC 8259 scanner that re-emits the original
 * tokens with new whitespace. Unlike JSON.parse + JSON.stringify this never changes data:
 * large numbers keep every digit, duplicate keys and key order are kept, and string
 * escapes stay as written. The same scanner produces consistent, human readable error
 * messages with line and column numbers in every JavaScript engine.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.getLineColumn = exports.LEADING_BOM_WARNING = void 0;
exports.jsonErrorTitle = jsonErrorTitle;
exports.formatJson = formatJson;
exports.minifyJson = minifyJson;
exports.validateJson = validateJson;
exports.parseJson = parseJson;
exports.analyzeJson = analyzeJson;
exports.isJsonNumber = isJsonNumber;
exports.parseJsonTree = parseJsonTree;
exports.walkJson = walkJson;
exports.stringifyJsonTree = stringifyJsonTree;
exports.getJsonErrorHint = getJsonErrorHint;
exports.getErrorSnippet = getErrorSnippet;
const text_position_1 = require("./text-position");
Object.defineProperty(exports, "getLineColumn", { enumerable: true, get: function () { return text_position_1.getLineColumn; } });
const BOM = '﻿';
/** Heading of a located JSON error, for display above the message. */
function jsonErrorTitle(line, column) {
    return `Invalid JSON at line ${line}, column ${column}`;
}
/** Pretty-print JSON with the given indentation. Values are preserved exactly. */
function formatJson(input, indent = 2) {
    return run(input, indentUnit(indent));
}
/** Remove all insignificant whitespace. Values are preserved exactly. */
function minifyJson(input) {
    return run(input, null);
}
/** Check syntax without producing output. */
function validateJson(input) {
    const result = run(input, undefined);
    return result.ok ? { ok: true } : result;
}
/**
 * Parse JSON into a JavaScript value. Uses the native parser for speed and the strict
 * scanner for error details. Note: numbers beyond Number.MAX_SAFE_INTEGER lose precision
 * here (a JavaScript limitation); use formatJson/minifyJson when exact text matters.
 */
function parseJson(input) {
    const empty = checkEmpty(input);
    if (empty)
        return { ok: false, error: empty };
    const text = input.startsWith(BOM) ? input.slice(1) : input;
    try {
        return { ok: true, value: JSON.parse(text) };
    }
    catch (err) {
        const located = validateJson(input);
        if (!located.ok)
            return located;
        const message = err instanceof Error ? err.message : 'Invalid JSON.';
        return { ok: false, error: { code: 'unexpected-character', message } };
    }
}
/** Warning for a leading byte order mark. */
exports.LEADING_BOM_WARNING = "The text starts with an invisible byte order mark (BOM). JavaScript's JSON.parse rejects it, so remove it before parsing in code. JSON Repair removes it.";
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);
/** Validate and describe JSON in one pass: structure summary, duplicate keys, unsafe numbers. */
function analyzeJson(input) {
    const stack = [];
    let rootType = null;
    let totalKeys = 0;
    let maxDepth = 0;
    const duplicates = new Map();
    const largeNumbers = [];
    const pathOf = (frames) => {
        let path = '$';
        for (const f of frames)
            path += f.object ? keySegment(f.key) : `[${f.index}]`;
        return path;
    };
    const enterValue = () => {
        const top = stack[stack.length - 1];
        if (top && !top.object)
            top.index++;
    };
    const hooks = {
        open(object) {
            enterValue();
            if (rootType === null)
                rootType = object ? 'object' : 'array';
            stack.push({ object, key: '', index: -1, seen: object ? new Map() : null });
            if (stack.length > maxDepth)
                maxDepth = stack.length;
        },
        close() {
            stack.pop();
        },
        key(start, end, escaped) {
            const top = stack[stack.length - 1];
            const key = escaped ? JSON.parse(input.slice(start, end)) : input.slice(start + 1, end - 1);
            top.key = key;
            totalKeys++;
            const seen = top.seen;
            const count = (seen.get(key) ?? 0) + 1;
            seen.set(key, count);
            if (count > 1)
                duplicates.set(pathOf(stack), count);
        },
        value(type, start, end) {
            enterValue();
            if (rootType === null)
                rootType = type === 'true' || type === 'false' ? 'boolean' : type;
            if (type === 'number') {
                const raw = input.slice(start, end);
                const problem = unsafeNumber(raw);
                if (problem !== null)
                    largeNumbers.push({ path: pathOf(stack), raw, parsedAs: problem });
            }
        },
    };
    const empty = checkEmpty(input);
    if (empty)
        return { ok: false, error: empty };
    try {
        scan(input, undefined, hooks);
    }
    catch (err) {
        return { ok: false, error: toJsonError(input, err) };
    }
    return {
        ok: true,
        analysis: {
            rootType: rootType ?? 'null',
            totalKeys,
            maxDepth,
            duplicateKeys: [...duplicates].map(([path, count]) => ({ path, count })),
            largeNumbers,
            leadingBom: input.charCodeAt(0) === 0xfeff,
        },
    };
}
/**
 * Returns how JavaScript would read the number if it cannot represent it exactly
 * (integers beyond ±(2^53 − 1), or values that overflow to Infinity); otherwise null.
 */
function unsafeNumber(raw) {
    const value = Number(raw);
    if (!Number.isFinite(value))
        return String(value);
    if (!/[.eE]/.test(raw)) {
        const big = BigInt(raw);
        if (big > MAX_SAFE || big < -MAX_SAFE)
            return String(value);
    }
    return null;
}
function keySegment(key) {
    return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key) ? `.${key}` : `[${JSON.stringify(key)}]`;
}
function isJsonNumber(node) {
    return typeof node === 'object' && node !== null && !Array.isArray(node) && !(node instanceof Map);
}
/** Parse JSON into a tree that keeps every number's exact text (no rounding of large numbers). */
function parseJsonTree(input) {
    let root = null;
    let hasRoot = false;
    const stack = [];
    let pendingKey = '';
    const decode = (start, end, escaped) => escaped ? JSON.parse(input.slice(start, end)) : input.slice(start + 1, end - 1);
    const attach = (node) => {
        const parent = stack[stack.length - 1];
        if (!parent) {
            root = node;
            hasRoot = true;
        }
        else if (Array.isArray(parent)) {
            parent.push(node);
        }
        else {
            parent.set(pendingKey, node);
        }
    };
    const hooks = {
        open(object) {
            const node = object ? new Map() : [];
            attach(node);
            stack.push(node);
        },
        close() {
            stack.pop();
        },
        key(start, end, escaped) {
            pendingKey = decode(start, end, escaped);
        },
        value(type, start, end, escaped) {
            if (type === 'string')
                attach(decode(start, end, escaped));
            else if (type === 'number')
                attach({ kind: 'number', raw: input.slice(start, end) });
            else
                attach(type === 'null' ? null : type === 'true');
        },
    };
    const empty = checkEmpty(input);
    if (empty)
        return { ok: false, error: empty };
    try {
        scan(input, undefined, hooks);
    }
    catch (err) {
        return { ok: false, error: toJsonError(input, err) };
    }
    return hasRoot ? { ok: true, value: root } : { ok: false, error: { code: 'empty', message: 'Input is empty.' } };
}
/**
 * Run the strict scanner and call the hooks for every container, key, and value, without building a
 * tree (no object per value), for callers that only need to read the data once: a 10 MB file of small
 * arrays is about 5 million containers. An error thrown by a hook is
 * passed through unchanged.
 */
function walkJson(input, hooks) {
    const empty = checkEmpty(input);
    if (empty)
        return { ok: false, error: empty };
    try {
        scan(input, undefined, hooks);
    }
    catch (err) {
        return { ok: false, error: toJsonError(input, err) };
    }
    return { ok: true };
}
/** Minified JSON text for a tree, with numbers written exactly as parsed. */
function stringifyJsonTree(node) {
    if (node === null)
        return 'null';
    if (typeof node === 'boolean')
        return node ? 'true' : 'false';
    if (typeof node === 'string')
        return JSON.stringify(node);
    if (Array.isArray(node))
        return `[${node.map(stringifyJsonTree).join(',')}]`;
    if (node instanceof Map) {
        const parts = [];
        for (const [key, value] of node)
            parts.push(`${JSON.stringify(key)}:${stringifyJsonTree(value)}`);
        return `{${parts.join(',')}}`;
    }
    return node.raw;
}
// ---------------------------------------------------------------------------
// Error presentation helpers
// ---------------------------------------------------------------------------
/** Short, plain English advice for common mistakes; undefined when there is no specific hint. */
function getJsonErrorHint(code) {
    const hints = {
        'trailing-comma': 'Remove the comma after the last item. JSON does not allow a comma before } or ].',
        'single-quote': 'JSON only accepts double quotes. Replace single quotes (\') around strings and property names with double quotes (").',
        'unquoted-key': 'Every property name needs double quotes: write {"name": 1}, not {name: 1}.',
        comment: 'JSON has no comment syntax. Delete // and /* */ comments, or store notes in a regular property.',
        'non-json-literal': 'NaN, Infinity, and undefined exist in JavaScript but not in JSON. Use null or a real number instead.',
        'smart-quote': 'Curly quotes (“ ” ‘ ’) usually come from word processors or chat apps. Replace them with straight double quotes (").',
        'missing-comma': 'Separate items in objects and arrays with commas.',
        'wrong-case-literal': 'true, false, and null must be written in lowercase.',
    };
    return hints[code];
}
/**
 * Lines around an error with a marker position. Long lines are cut to a window around the
 * error (shown with "…"), so a 5 MB single-line document still gives a readable snippet.
 */
function getErrorSnippet(input, offset, contextLines = 2, width = 80) {
    const at = Math.max(0, Math.min(offset, input.length));
    const lineStart = at === 0 ? 0 : input.lastIndexOf('\n', at - 1) + 1;
    const { line } = (0, text_position_1.getLineColumn)(input, at);
    // Horizontal window, in UTF-16 units relative to a line start.
    const errorLineEnd = lineEndAt(input, lineStart);
    let winFrom = 0;
    if (errorLineEnd - lineStart > width) {
        winFrom = Math.max(0, at - lineStart - Math.floor(width / 2));
    }
    const render = (start, number, isErrorLine) => {
        const end = lineEndAt(input, start);
        let from = Math.min(start + winFrom, end);
        let to = Math.min(from + width, end);
        from = avoidSplit(input, from);
        to = avoidSplit(input, to);
        const prefix = from > start ? '…' : '';
        const suffix = to < end ? '…' : '';
        const text = prefix + input.slice(from, to).replace(/\t/g, ' ').replace(/\r$/, '') + suffix;
        return { line: { number, text, isErrorLine }, prefix: prefix.length, from };
    };
    const lines = [];
    // Previous lines
    const before = [];
    let start = lineStart;
    for (let k = 1; k <= contextLines && start > 0; k++) {
        const prevStart = start - 1 === 0 ? 0 : input.lastIndexOf('\n', start - 2) + 1;
        before.unshift(render(prevStart, line - k, false).line);
        start = prevStart;
    }
    lines.push(...before);
    const errorLine = render(lineStart, line, true);
    lines.push(errorLine.line);
    const markerColumn = errorLine.prefix + (0, text_position_1.countCodePoints)(input, errorLine.from, at);
    // Following lines
    let next = errorLineEnd;
    for (let k = 1; k <= contextLines && next < input.length; k++) {
        const nextStart = next + 1;
        lines.push(render(nextStart, line + k, false).line);
        next = lineEndAt(input, nextStart);
    }
    return { lines, markerColumn };
}
function lineEndAt(input, start) {
    const end = input.indexOf('\n', start);
    return end === -1 ? input.length : end;
}
/** Move an index off the low half of a surrogate pair. */
function avoidSplit(s, index) {
    const c = s.charCodeAt(index);
    return c >= 0xdc00 && c <= 0xdfff && index > 0 ? index - 1 : index;
}
// ---------------------------------------------------------------------------
// Implementation
// ---------------------------------------------------------------------------
class ScanError extends Error {
    offset;
    code;
    constructor(code, message, offset) {
        super(message);
        this.code = code;
        this.offset = offset;
    }
}
function indentUnit(indent) {
    return indent === 'tab' ? '\t' : ' '.repeat(indent);
}
function checkEmpty(input) {
    if (input.length === 0)
        return { code: 'empty', message: 'Input is empty. Paste or type some JSON first.' };
    if (/^[\s﻿]*$/.test(input)) {
        return { code: 'empty', message: 'Input contains only whitespace. Paste or type some JSON first.' };
    }
    return null;
}
function toJsonError(input, err) {
    if (err instanceof ScanError) {
        const { line, column } = (0, text_position_1.getLineColumn)(input, err.offset);
        return { code: err.code, message: err.message, line, column, offset: err.offset };
    }
    if (err instanceof RangeError) {
        return { code: 'too-large', message: 'The input is too large to process in this browser.' };
    }
    throw err;
}
/**
 * @param unit indentation string for pretty output, null for minified output,
 *             undefined to validate only (no output is built).
 */
function run(input, unit) {
    const empty = checkEmpty(input);
    if (empty)
        return { ok: false, error: empty };
    try {
        return { ok: true, output: scan(input, unit) };
    }
    catch (err) {
        return { ok: false, error: toJsonError(input, err) };
    }
}
const Ch = {
    Tab: 9,
    LF: 10,
    CR: 13,
    Space: 32,
    Quote: 34,
    Apostrophe: 39,
    Plus: 43,
    Comma: 44,
    Minus: 45,
    Dot: 46,
    Slash: 47,
    Zero: 48,
    Nine: 57,
    Colon: 58,
    OpenBracket: 91,
    Backslash: 92,
    CloseBracket: 93,
    OpenBrace: 123,
    CloseBrace: 125,
};
const SMART_QUOTES = new Set([0x201c, 0x201d, 0x2018, 0x2019]);
function scan(input, unit, hooks) {
    const n = input.length;
    const build = unit !== undefined;
    const pretty = typeof unit === 'string';
    const out = [];
    const indents = [''];
    const newline = (depth) => {
        while (indents.length <= depth)
            indents.push(indents[indents.length - 1] + unit);
        return '\n' + indents[depth];
    };
    let i = input.charCodeAt(0) === 0xfeff ? 1 : 0;
    const stack = [];
    const skipWs = () => {
        while (i < n) {
            const c = input.charCodeAt(i);
            if (c === Ch.Space || c === Ch.LF || c === Ch.CR || c === Ch.Tab)
                i++;
            else
                break;
        }
    };
    const endOfInput = (expected) => {
        throw new ScanError('unexpected-end', `Unexpected end of input: ${expected}.${missingCloser(stack)}`, n);
    };
    /** Generic "unexpected X" error, recognising pasted curly quotes. */
    const unexpected = (at, message, code = 'unexpected-character') => {
        const smart = SMART_QUOTES.has(input.charCodeAt(at));
        throw new ScanError(smart ? 'smart-quote' : code, message, at);
    };
    skipWs();
    // Each iteration parses one value, then consumes separators/closers until the next value is due.
    for (;;) {
        // ---- value ----
        if (i >= n)
            endOfInput('expected a value');
        const c = input.charCodeAt(i);
        if (c === Ch.OpenBrace || c === Ch.OpenBracket) {
            const object = c === Ch.OpenBrace;
            const closer = object ? Ch.CloseBrace : Ch.CloseBracket;
            hooks?.open(object);
            i++;
            skipWs();
            if (i < n && input.charCodeAt(i) === closer) {
                i++;
                hooks?.close();
                if (build)
                    out.push(object ? '{}' : '[]');
            }
            else {
                stack.push({ object });
                if (build)
                    out.push(object ? '{' : '[', pretty ? newline(stack.length) : '');
                if (object)
                    scanKey();
                continue;
            }
        }
        else if (c === Ch.Quote) {
            const start = i;
            const escaped = scanString();
            if (build)
                out.push(input.slice(start, i));
            hooks?.value('string', start, i, escaped);
        }
        else if (c === Ch.Minus || (c >= Ch.Zero && c <= Ch.Nine)) {
            const start = i;
            scanNumber();
            if (build)
                out.push(input.slice(start, i));
            hooks?.value('number', start, i, false);
        }
        else {
            const start = i;
            const word = scanLiteral();
            if (build)
                out.push(word);
            hooks?.value(word, start, i, false);
        }
        // ---- after a value: separators and closers ----
        for (;;) {
            skipWs();
            const frame = stack[stack.length - 1];
            if (!frame) {
                if (i < n) {
                    unexpected(i, `Unexpected ${describe(input, i)} after the end of the JSON value. Only one top-level value is allowed; wrap multiple values in an array.`, 'extra-content');
                }
                return build ? out.join('') : '';
            }
            if (i >= n)
                endOfInput(frame.object ? "expected ',' or '}'" : "expected ',' or ']'");
            const d = input.charCodeAt(i);
            const closer = frame.object ? Ch.CloseBrace : Ch.CloseBracket;
            if (d === Ch.Comma) {
                const commaAt = i;
                i++;
                skipWs();
                const next = i < n ? input.charCodeAt(i) : -1;
                if (next === Ch.CloseBrace || next === Ch.CloseBracket) {
                    throw new ScanError('trailing-comma', `Trailing comma before '${String.fromCharCode(next)}'. JSON does not allow a comma after the last item.`, commaAt);
                }
                if (build)
                    out.push(',', pretty ? newline(stack.length) : '');
                if (frame.object)
                    scanKey();
                break;
            }
            if (d === closer) {
                i++;
                stack.pop();
                hooks?.close();
                if (build) {
                    if (pretty)
                        out.push(newline(stack.length));
                    out.push(frame.object ? '}' : ']');
                }
                continue;
            }
            if (d === Ch.CloseBrace || d === Ch.CloseBracket) {
                throw new ScanError('mismatched-bracket', `Mismatched '${String.fromCharCode(d)}': expected '${String.fromCharCode(closer)}' to close the ${frame.object ? 'object' : 'array'}.`, i);
            }
            if (d === Ch.Slash)
                throw new ScanError('comment', 'Comments are not allowed in JSON.', i);
            const missingComma = likelyMissingComma(input, i);
            unexpected(i, `Unexpected ${describe(input, i)}. Expected ',' or '${String.fromCharCode(closer)}' after ${frame.object ? 'a property value' : 'an array item'}${missingComma ? ' (is a comma missing?)' : ''}.`, missingComma ? 'missing-comma' : 'unexpected-character');
        }
    }
    // Object key followed by ':'; leaves i at the start of the value.
    function scanKey() {
        skipWs();
        if (i >= n)
            endOfInput('expected a property name');
        const c = input.charCodeAt(i);
        if (c === Ch.Quote) {
            const start = i;
            const escaped = scanString();
            if (build)
                out.push(input.slice(start, i));
            hooks?.key(start, i, escaped);
        }
        else if (c === Ch.Apostrophe) {
            throw new ScanError('single-quote', 'Property names must use double quotes ("), not single quotes.', i);
        }
        else if (isIdentifierStart(c)) {
            const end = scanWordEnd(i);
            throw new ScanError('unquoted-key', `Property name '${input.slice(i, end)}' must be in double quotes, like "${input.slice(i, end)}".`, i);
        }
        else if (c === Ch.Slash) {
            throw new ScanError('comment', 'Comments are not allowed in JSON.', i);
        }
        else {
            unexpected(i, `Unexpected ${describe(input, i)}. Expected a property name in double quotes.`);
        }
        skipWs();
        if (i >= n)
            endOfInput("expected ':' after the property name");
        if (input.charCodeAt(i) !== Ch.Colon) {
            unexpected(i, `Unexpected ${describe(input, i)}. Expected ':' after the property name.`, 'missing-colon');
        }
        i++;
        if (build)
            out.push(pretty ? ': ' : ':');
        skipWs();
    }
    /** Scan a string token; returns true if it contains a backslash escape. */
    function scanString() {
        const start = i;
        let escaped = false;
        i++; // opening quote
        for (;;) {
            if (i >= n)
                throw new ScanError('unterminated-string', 'Unterminated string: missing closing double quote (").', start);
            const c = input.charCodeAt(i);
            if (c === Ch.Quote) {
                i++;
                return escaped;
            }
            if (c === Ch.Backslash) {
                escaped = true;
                const e = input.charCodeAt(i + 1);
                if (e === 117 /* u */) {
                    for (let k = 2; k < 6; k++) {
                        if (!isHex(input.charCodeAt(i + k))) {
                            throw new ScanError('invalid-escape', 'Invalid unicode escape: \\u must be followed by exactly 4 hex digits.', i);
                        }
                    }
                    i += 6;
                }
                else if (e === Ch.Quote || e === Ch.Backslash || e === Ch.Slash ||
                    e === 98 || e === 102 || e === 110 || e === 114 || e === 116 // b f n r t
                ) {
                    i += 2;
                }
                else {
                    if (i + 1 >= n)
                        throw new ScanError('unterminated-string', 'Unterminated string: missing closing double quote (").', start);
                    throw new ScanError('invalid-escape', `Invalid escape sequence '\\${input[i + 1]}'. Valid escapes are \\" \\\\ \\/ \\b \\f \\n \\r \\t and \\uXXXX.`, i);
                }
                continue;
            }
            if (c < 0x20) {
                const name = c === Ch.LF ? 'line break' : c === Ch.Tab ? 'tab' : `control character U+${hex4(c)}`;
                const hint = c === Ch.LF ? ' Use \\n instead, or check for a missing closing quote.' : c === Ch.Tab ? ' Use \\t instead.' : '';
                throw new ScanError('control-character', `Unescaped ${name} inside a string.${hint}`, i);
            }
            i++;
        }
    }
    function scanNumber() {
        const start = i;
        if (input.charCodeAt(i) === Ch.Minus)
            i++;
        const first = input.charCodeAt(i);
        if (first === Ch.Zero) {
            i++;
            if (isDigit(input.charCodeAt(i)))
                throw new ScanError('invalid-number', 'Numbers cannot have leading zeros.', start);
        }
        else if (isDigit(first)) {
            while (isDigit(input.charCodeAt(i)))
                i++;
        }
        else {
            if (input.startsWith('Infinity', i)) {
                throw new ScanError('non-json-literal', "'-Infinity' is not a valid JSON value. Use null or a number instead.", start);
            }
            throw new ScanError('invalid-number', `Invalid number: expected a digit after '-'.`, i);
        }
        if (input.charCodeAt(i) === Ch.Dot) {
            i++;
            if (!isDigit(input.charCodeAt(i)))
                throw new ScanError('invalid-number', 'Invalid number: expected a digit after the decimal point.', i);
            while (isDigit(input.charCodeAt(i)))
                i++;
        }
        const e = input.charCodeAt(i);
        if (e === 101 || e === 69 /* e E */) {
            i++;
            const s = input.charCodeAt(i);
            if (s === Ch.Plus || s === Ch.Minus)
                i++;
            if (!isDigit(input.charCodeAt(i)))
                throw new ScanError('invalid-number', 'Invalid number: expected a digit in the exponent.', i);
            while (isDigit(input.charCodeAt(i)))
                i++;
        }
        if (isIdentifierStart(input.charCodeAt(i)) || input.charCodeAt(i) === Ch.Dot) {
            throw new ScanError('invalid-number', `Invalid number '${input.slice(start, scanWordEnd(i))}'.`, start);
        }
    }
    function scanLiteral() {
        const c = input.charCodeAt(i);
        if (isIdentifierStart(c)) {
            const end = scanWordEnd(i);
            const word = input.slice(i, end);
            if (word === 'true' || word === 'false' || word === 'null') {
                i = end;
                return word;
            }
            const lower = word.toLowerCase();
            if (lower === 'true' || lower === 'false' || lower === 'null') {
                throw new ScanError('wrong-case-literal', `'${word}' is not valid JSON. Use lowercase '${lower}'.`, i);
            }
            if (word === 'undefined' || word === 'NaN' || word === 'Infinity') {
                throw new ScanError('non-json-literal', `'${word}' is not a valid JSON value. Use null or a number instead.`, i);
            }
            if (word === 'None') {
                throw new ScanError('non-json-literal', "'None' is not a valid JSON value. Use null instead.", i);
            }
            throw new ScanError('unexpected-character', `Unexpected word '${word}'. Strings must be in double quotes; the only bare words allowed are true, false and null.`, i);
        }
        if (c === Ch.Apostrophe)
            throw new ScanError('single-quote', 'Strings must use double quotes ("), not single quotes.', i);
        if (c === Ch.Slash)
            throw new ScanError('comment', 'Comments are not allowed in JSON.', i);
        if (c === Ch.Plus)
            throw new ScanError('invalid-number', "Numbers cannot start with '+'.", i);
        if (c === Ch.Dot)
            throw new ScanError('invalid-number', 'Numbers must have a digit before the decimal point (use 0.5, not .5).', i);
        if (c === Ch.Comma)
            throw new ScanError('unexpected-character', "Unexpected ','. Expected a value.", i);
        if (c === Ch.CloseBrace || c === Ch.CloseBracket) {
            throw new ScanError('unexpected-character', `Unexpected '${String.fromCharCode(c)}'. Expected a value.`, i);
        }
        return unexpected(i, `Unexpected ${describe(input, i)}. Expected a value.`);
    }
    function scanWordEnd(from) {
        let j = from;
        while (j < n && isWordChar(input.charCodeAt(j)))
            j++;
        return j;
    }
}
function missingCloser(stack) {
    if (stack.length === 0)
        return '';
    const closers = stack
        .slice()
        .reverse()
        .map((f) => (f.object ? '}' : ']'))
        .join('');
    return ` The JSON is incomplete; it is missing ${closers.length === 1 ? 'a closing' : 'closing'} '${closers}'.`;
}
function likelyMissingComma(input, i) {
    const c = input.charCodeAt(i);
    return c === Ch.Quote || c === Ch.OpenBrace || c === Ch.OpenBracket || isDigit(c);
}
function describe(input, i) {
    const cp = input.codePointAt(i) ?? 0;
    if (cp === Ch.Quote)
        return 'string';
    if (cp > 0x20 && cp < 0x7f)
        return `'${String.fromCodePoint(cp)}'`;
    const names = {
        0xa0: 'non-breaking space',
        0x200b: 'zero-width space',
        0xfeff: 'byte order mark',
        0x2028: 'line separator',
        0x2029: 'paragraph separator',
        0x201c: 'curly quote “',
        0x201d: 'curly quote ”',
        0x2018: "curly quote ‘",
        0x2019: "curly quote ’",
    };
    const name = names[cp];
    const code = `U+${cp.toString(16).toUpperCase().padStart(4, '0')}`;
    if (name)
        return `${name} (${code})`;
    if (cp < 0x20)
        return `control character (${code})`;
    return `character '${String.fromCodePoint(cp)}' (${code})`;
}
function isDigit(c) {
    return c >= Ch.Zero && c <= Ch.Nine;
}
function isHex(c) {
    return (c >= 48 && c <= 57) || (c >= 65 && c <= 70) || (c >= 97 && c <= 102);
}
function isIdentifierStart(c) {
    return (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c === 36;
}
function isWordChar(c) {
    return isIdentifierStart(c) || isDigit(c) || c === Ch.Dot || c === Ch.Plus || c === Ch.Minus;
}
function hex4(c) {
    return c.toString(16).toUpperCase().padStart(4, '0');
}
