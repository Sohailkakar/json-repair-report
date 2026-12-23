"use strict";
/**
 * JSON Repair: turns common almost-JSON (LLM output, JavaScript objects, Python literals,
 * config files with comments) into valid JSON and lists every change it made.
 *
 * Rules:
 * - Minimal edits. Everything that needs no repair is copied byte for byte, so the input
 *   layout is kept and repair positions (line, column) refer to the input.
 * - Numbers are always copied as source text, never parsed. After repairing, the output must
 *   pass parseJsonTree() and its number tokens must equal the input's, text for text.
 * - String contents are never changed, except escaping raw line breaks and tabs, escaping a
 *   double quote inside a single or curly quoted string, and unescaping \' in a single quoted one.
 * - A repair that adds data the input did not have (closing a cut string or brackets) is
 *   marked as a guess. Anything that would need an invented value is an error, never a
 *   partial result.
 * - A Windows path whose last backslash escapes the closing quote ("C:\temp\") is an error: closing the
 *   text further on would put the rest of the JSON into it.
 * - One pass over the input; output is collected in chunks and joined once, so time grows
 *   linearly with size (jsonrepair 3.15.0 rebuilds its output per comma repair, which is
 *   quadratic: 1.2 MB with a missing comma per line took 12.9 s in Node).
 *
 * Version 1 repairs: trailing commas, comments (//, block, #), single quotes, unquoted property
 * names, missing commas, Python True/False/None, curly quotes used as delimiters, raw line
 * breaks/tabs in strings, a Markdown code fence around the input, a byte order mark (U+FEFF) at the
 * very start, and a cut end (closes a cut string and open brackets, as guesses).
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.repairJson = repairJson;
const json_1 = require("./json");
const text_position_1 = require("./text-position");
/** Thrown inside the repairer, turned into a JsonRepairError by repairJson(). No parameter properties: Node strips types only. */
class RepairFailure extends Error {
    code;
    offset;
    constructor(code, message, offset) {
        super(message);
        this.code = code;
        this.offset = offset;
    }
}
const LITERALS = ['true', 'false', 'null', 'True', 'False', 'None'];
const PYTHON = { True: 'true', False: 'false', None: 'null' };
const SIMPLE_ESCAPES = '"\\/bfnrt';
const isDigit = (c) => c !== undefined && c >= '0' && c <= '9';
const isIdentStart = (c) => c !== undefined && /[A-Za-z_$]/.test(c);
const isIdentPart = (c) => c !== undefined && /[A-Za-z0-9_$]/.test(c);
const isWordChar = (c) => c !== undefined && /[A-Za-z0-9]/.test(c);
const isJsonWhitespace = (c) => c === ' ' || c === '\t' || c === '\n' || c === '\r';
const isHex = (c) => c !== undefined && /[0-9A-Fa-f]/.test(c);
const closerOf = (frame) => (frame.kind === 'object' ? '}' : ']');
const quoteFor = (c) => c === '"' ? 'double' : c === "'" ? 'single' : c === '“' || c === '”' ? 'curlyDouble' : c === '‘' ? 'curlySingle' : null;
/** Short, printable excerpt of a key or token for messages. */
function excerpt(text) {
    const flat = text.replace(/\s+/g, ' ');
    return flat.length > 40 ? `${flat.slice(0, 40)}…` : flat;
}
/**
 * The whole content of a string so far, when it is one Windows path: a drive (C:\ or C:/) or a network
 * path (\\\\server\\), then no quote, colon, line break, or other character a path cannot have.
 */
const WINDOWS_PATH = /^(?:[A-Za-z]:(?=[\\/]|$)|\\{4}[^\\/"<>|?*:\r\n]+(?=\\))(?:\\[^"]|[^\\"<>|?*:\r\n])*$/;
/** The longest path Windows knows; a longer text is not tested. */
const MAX_PATH = 32_767;
/** A path from the input with every single backslash written twice, and the last one too. */
function doubledBackslashes(path) {
    return `${path.replace(/\\(.)/g, (pair, next) => (next === '\\' || next === '/' ? pair : `\\\\${next}`))}\\\\`;
}
const BOM = '﻿';
function plural(n, one, many) {
    return `${n} ${n === 1 ? one : many}`;
}
/**
 * Repair almost-JSON. Never throws. Valid JSON is returned unchanged with no repairs. A leading byte
 * order mark is always removed as a repair: validateJson() ignores it (RFC 8259 section 8.1 allows
 * that), but JSON.parse rejects it.
 */
function repairJson(input) {
    if (!input.startsWith(BOM) && (0, json_1.validateJson)(input).ok)
        return { ok: true, output: input, repairs: [], guesses: 0 };
    try {
        return new Repairer(input).run();
    }
    catch (err) {
        if (err instanceof RepairFailure) {
            const { line, column } = (0, text_position_1.getLineColumn)(input, err.offset);
            return { ok: false, error: { code: err.code, message: err.message, offset: err.offset, line, column } };
        }
        throw err;
    }
}
class Repairer {
    src;
    /** End of the JSON text: the input length, or the start of a closing code fence. */
    end;
    i = 0;
    out = [];
    copyFrom = 0;
    repairs = [];
    stack = [];
    state = 'value';
    /** Directly after [ or {. */
    justOpened = false;
    /** Output chunk index and input offset of the last comma while a value or key is expected. */
    commaChunk = -1;
    commaOffset = -1;
    /** Output chunk after the last complete value, filled with "," when a comma is missing. */
    valueEndChunk = -1;
    valueEndOffset = -1;
    /** Input offset just after the last significant token, and the last key (for messages). */
    lastSignificant = 0;
    lastKey = '';
    /** Input offsets of the last curly quoted string (open, close), for the inner quote message. */
    lastCurly = null;
    inputNumbers = [];
    /** Code fence lines: the input range removed (with one line break), and where the fence itself is, for the repair position. */
    openFence = null;
    closeFence = null;
    constructor(src) {
        this.src = src;
        this.end = src.length;
        this.findFences();
    }
    run() {
        // Only the first character: a U+FEFF anywhere else is left to the normal rules.
        if (this.src.startsWith(BOM)) {
            this.replace(0, 1, '');
            this.record('byte-order-mark', 0, 'Removed an invisible byte order mark (BOM) at the start');
            this.i = 1;
        }
        this.skipTrivia();
        if (this.i >= this.end)
            throw new RepairFailure('empty', 'There is no JSON to repair.', this.i);
        for (;;) {
            this.skipTrivia();
            if (this.i >= this.end) {
                this.finishAtEnd();
                break;
            }
            switch (this.state) {
                case 'value':
                    this.readValue();
                    break;
                case 'key':
                    this.readKey();
                    break;
                case 'colon':
                    this.readColon();
                    break;
                case 'afterValue':
                    this.readAfterValue();
                    break;
                case 'done':
                    throw new RepairFailure('text-after-json', `Unexpected text after the end of the JSON: ${excerpt(this.src.slice(this.i, this.i + 20))}. The input holds more than one value or extra text, which JSON Repair does not join or remove.`, this.i);
            }
        }
        if (this.closeFence) {
            this.replace(this.closeFence.start, this.closeFence.end, '');
            this.record('code-fence', this.closeFence.at, 'Removed the closing ``` code fence');
        }
        this.flushTo(this.src.length);
        const output = this.out.join('');
        this.verify(output);
        return this.result(output);
    }
    // Output ------------------------------------------------------------------
    flushTo(p) {
        if (p > this.copyFrom)
            this.out.push(this.src.slice(this.copyFrom, p));
        if (p > this.copyFrom)
            this.copyFrom = p;
    }
    /** Replace input [start, end) with text. Calls must come in input order. */
    replace(start, end, text) {
        this.flushTo(start);
        if (text)
            this.out.push(text);
        this.copyFrom = end;
    }
    record(kind, offset, message, guess = false) {
        this.repairs.push({ kind, offset, message, guess });
    }
    // Trivia ------------------------------------------------------------------
    findFences() {
        const s = this.src;
        let p = s.startsWith(BOM) ? 1 : 0;
        while (p < s.length && isJsonWhitespace(s[p]))
            p++;
        if (!s.startsWith('```', p))
            return;
        let lineEnd = s.indexOf('\n', p);
        if (lineEnd === -1)
            lineEnd = s.length;
        if (s[lineEnd - 1] === '\r')
            lineEnd--;
        const label = s.slice(p, lineEnd);
        if (!/^```[A-Za-z0-9_+-]*[ \t]*$/.test(label))
            return;
        // The fence goes with its line break, so the result does not start with an empty line.
        let openEnd = lineEnd;
        if (s[openEnd] === '\r')
            openEnd++;
        if (s[openEnd] === '\n')
            openEnd++;
        this.openFence = { start: p, end: openEnd, at: p, label: label.trim() };
        let q = s.length;
        while (q > lineEnd && isJsonWhitespace(s[q - 1]))
            q--;
        if (q - 3 <= lineEnd || s.slice(q - 3, q) !== '```')
            return;
        const lineStart = s.lastIndexOf('\n', q - 1) + 1;
        if (lineStart <= lineEnd || s.slice(lineStart, q).trim() !== '```')
            return;
        // The closing fence goes with the line break before it; the text after it (a final newline) stays.
        let closeStart = lineStart - 1;
        if (s[closeStart - 1] === '\r')
            closeStart--;
        if (closeStart < openEnd)
            return;
        this.closeFence = { start: closeStart, end: q, at: q - 3, label: '```' };
        this.end = closeStart;
    }
    skipTrivia() {
        const s = this.src;
        while (this.i < this.end) {
            const c = s[this.i];
            if (isJsonWhitespace(c)) {
                this.i++;
            }
            else if (this.openFence && this.i === this.openFence.start) {
                const { start, end, at, label } = this.openFence;
                this.replace(start, end, '');
                this.record('code-fence', at, `Removed the opening ${label} code fence`);
                this.i = end;
            }
            else if (c === '/' && s[this.i + 1] === '/') {
                this.removeComment(this.lineCommentEnd(this.i), 'Removed a // comment');
            }
            else if (c === '#') {
                this.removeComment(this.lineCommentEnd(this.i), 'Removed a # comment');
            }
            else if (c === '/' && s[this.i + 1] === '*') {
                const close = s.indexOf('*/', this.i + 2);
                if (close === -1 || close + 2 > this.end) {
                    throw new RepairFailure('unclosed-comment', 'A /* comment is never closed with */.', this.i);
                }
                this.removeComment(close + 2, 'Removed a /* */ comment');
            }
            else {
                return;
            }
        }
    }
    lineCommentEnd(from) {
        let p = from;
        while (p < this.end && this.src[p] !== '\n' && this.src[p] !== '\r')
            p++;
        return p;
    }
    removeComment(end, message) {
        this.replace(this.i, end, '');
        this.record('comment', this.i, message);
        this.i = end;
    }
    // States ------------------------------------------------------------------
    readValue() {
        const s = this.src;
        const c = s[this.i];
        const top = this.stack[this.stack.length - 1];
        if (c === ']' || c === '}') {
            if (top && c === closerOf(top) && (this.justOpened || this.commaChunk !== -1)) {
                this.removeTrailingComma(`Removed a trailing comma before ${c}`);
                this.closeContainer();
                return;
            }
            if (top?.kind === 'object') {
                throw new RepairFailure('missing-value', `The property "${excerpt(this.lastKey)}" has no value before ${c}.`, this.i);
            }
            if (top)
                throw new RepairFailure('mismatched-bracket', `Expected a value or ${closerOf(top)}, but found ${c}.`, this.i);
            throw new RepairFailure('unexpected-character', `Unexpected ${c}: there is no open bracket to close.`, this.i);
        }
        this.commaChunk = -1;
        this.justOpened = false;
        if (c === '{' || c === '[') {
            this.stack.push({ kind: c === '{' ? 'object' : 'array', open: this.i });
            this.i++;
            this.lastSignificant = this.i;
            this.justOpened = true;
            this.state = c === '{' ? 'key' : 'value';
            return;
        }
        const quote = quoteFor(c);
        if (quote) {
            const cut = this.readString(quote, false);
            this.valueDone(cut);
            return;
        }
        if (c === '-' || isDigit(c)) {
            this.readNumber();
            this.valueDone(false);
            return;
        }
        if (isIdentStart(c)) {
            this.readLiteral();
            this.valueDone(false);
            return;
        }
        if (c === ',' || c === ':') {
            throw new RepairFailure('missing-value', `Expected a value, but found ${c}.`, this.i);
        }
        throw new RepairFailure('unexpected-character', `Unexpected character ${excerpt(c)} where a value should start.`, this.i);
    }
    readKey() {
        const s = this.src;
        const c = s[this.i];
        if (c === '}') {
            this.removeTrailingComma('Removed a trailing comma before }');
            this.closeContainer();
            return;
        }
        this.commaChunk = -1;
        this.justOpened = false;
        const quote = quoteFor(c);
        if (quote) {
            const start = this.i;
            const cut = this.readString(quote, true);
            this.lastKey = this.src.slice(start + 1, this.i - (cut ? 0 : 1));
            if (cut) {
                throw new RepairFailure('cut-key', `The JSON ends inside the property name "${excerpt(this.lastKey)}". No name or value was invented.`, start);
            }
        }
        else if (isIdentStart(c)) {
            const start = this.i;
            let p = start + 1;
            while (p < this.end && isIdentPart(s[p]))
                p++;
            const name = s.slice(start, p);
            this.replace(start, p, `"${name}"`);
            this.record('unquoted-key', start, `Added double quotes around the property name ${name}`);
            this.lastKey = name;
            this.i = p;
        }
        else if (c === ']') {
            throw new RepairFailure('mismatched-bracket', 'Expected a property name or }, but found ].', this.i);
        }
        else {
            throw new RepairFailure('invalid-key', `Unexpected ${excerpt(c)} where a property name should start. Property names must be text in double quotes.`, this.i);
        }
        this.lastSignificant = this.i;
        this.state = 'colon';
    }
    readColon() {
        if (this.src[this.i] !== ':') {
            this.innerQuoteCheck(this.i, true);
            throw new RepairFailure('missing-colon', `Expected : after the property name "${excerpt(this.lastKey)}".`, this.i);
        }
        this.i++;
        this.lastSignificant = this.i;
        this.state = 'value';
    }
    readAfterValue() {
        const s = this.src;
        const c = s[this.i];
        const top = this.stack[this.stack.length - 1];
        if (c === ',') {
            this.flushTo(this.i);
            this.commaChunk = this.out.push(',') - 1;
            this.commaOffset = this.i;
            this.copyFrom = this.i + 1;
            this.i++;
            this.lastSignificant = this.i;
            this.state = top.kind === 'object' ? 'key' : 'value';
            return;
        }
        if (c === ']' || c === '}') {
            if (c !== closerOf(top)) {
                throw new RepairFailure('mismatched-bracket', `Expected , or ${closerOf(top)}, but found ${c}.`, this.i);
            }
            this.closeContainer();
            return;
        }
        if (quoteFor(c) || c === '{' || c === '[' || c === '-' || isDigit(c) || isIdentStart(c)) {
            this.out[this.valueEndChunk] = ',';
            this.record('missing-comma', this.valueEndOffset, 'Added a missing comma');
            this.state = top.kind === 'object' ? 'key' : 'value';
            return;
        }
        throw new RepairFailure('unexpected-character', `Expected , or ${closerOf(top)}, but found ${excerpt(c)}.`, this.i);
    }
    // Values ------------------------------------------------------------------
    /** After a complete value: remember where a missing comma would go. */
    valueDone(cutString) {
        this.lastSignificant = this.i;
        if (!cutString) {
            this.flushTo(this.i);
            this.valueEndChunk = this.out.push('') - 1;
            this.valueEndOffset = this.i;
        }
        this.state = this.stack.length === 0 ? 'done' : 'afterValue';
    }
    closeContainer() {
        this.stack.pop();
        this.i++;
        this.justOpened = false;
        this.valueDone(false);
    }
    removeTrailingComma(message) {
        if (this.commaChunk === -1)
            return;
        this.out[this.commaChunk] = '';
        this.record('trailing-comma', this.commaOffset, message);
        this.commaChunk = -1;
    }
    /**
     * Read a string starting at this.i. Returns true when the input ends inside it (the caller
     * decides whether that is a repairable cut value or an error).
     */
    readString(style, isKey) {
        const s = this.src;
        const open = this.i;
        if (style !== 'double')
            this.replace(open, open + 1, '"');
        let lineBreaks = 0;
        let tabs = 0;
        let firstControl = -1;
        let escapedQuotes = 0;
        /** The backslash of the first escaped quote, when the text before it is a Windows path; -1 when it is not. */
        let pathEnd = null;
        let p = open + 1;
        for (;;) {
            if (p >= this.end) {
                this.pathBackslashCheck(open, pathEnd, -1, isKey);
                this.i = p;
                this.noteStringRepairs(style, open, escapedQuotes, firstControl, lineBreaks, tabs);
                if (isKey)
                    return true;
                this.replace(p, p, '"');
                this.record('closed-string', p, 'The input ends inside a string. Added " to close it; the rest of the text may be missing.', true);
                return true;
            }
            const c = s[p];
            if (this.closes(style, c)) {
                this.pathBackslashCheck(open, pathEnd, p + 1, isKey);
                if (style !== 'double')
                    this.replace(p, p + 1, '"');
                this.i = p + 1;
                if ((style === 'single' || style === 'curlySingle') && isWordChar(s[this.i])) {
                    throw new RepairFailure('apostrophe', `The single quote after ${excerpt(s.slice(open, p + 1))} ends the text early, so it is probably an apostrophe. Put this text in double quotes and run Repair again.`, p);
                }
                if (style === 'curlyDouble')
                    this.lastCurly = { open, close: p };
                this.innerQuoteCheck(this.i);
                this.noteStringRepairs(style, open, escapedQuotes, firstControl, lineBreaks, tabs);
                return false;
            }
            if (c === '\\') {
                const next = s[p + 1];
                if (p + 1 >= this.end) {
                    throw new RepairFailure('cut-escape', 'The JSON ends in the middle of an escape sequence (\\).', p);
                }
                if (pathEnd === null && next === s[open])
                    pathEnd = p - open <= MAX_PATH && WINDOWS_PATH.test(s.slice(open + 1, p)) ? p : -1;
                if (next === 'u') {
                    for (let k = 2; k < 6; k++) {
                        if (p + k >= this.end)
                            throw new RepairFailure('cut-escape', 'The JSON ends in the middle of a \\u escape.', p);
                        if (!isHex(s[p + k]))
                            throw new RepairFailure('invalid-escape', 'A \\u escape needs four hex digits, like \\u00e9.', p);
                    }
                    p += 6;
                    continue;
                }
                if (next === "'" && style === 'single') {
                    this.replace(p, p + 2, "'");
                    p += 2;
                    continue;
                }
                if (next !== undefined && SIMPLE_ESCAPES.includes(next)) {
                    p += 2;
                    continue;
                }
                throw new RepairFailure('invalid-escape', `\\${excerpt(next ?? '')} is not a valid escape in JSON.`, p);
            }
            if (c === '"' && style !== 'double') {
                this.replace(p, p + 1, '\\"');
                escapedQuotes++;
                p++;
                continue;
            }
            if (c === '\n' || c === '\r' || c === '\t') {
                this.replace(p, p + 1, c === '\n' ? '\\n' : c === '\r' ? '\\r' : '\\t');
                if (firstControl === -1)
                    firstControl = p;
                if (c === '\t')
                    tabs++;
                else if (!(c === '\n' && s[p - 1] === '\r'))
                    lineBreaks++;
                p++;
                continue;
            }
            if (c < ' ') {
                throw new RepairFailure('control-character', `A control character (U+${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}) inside a string must be escaped.`, p);
            }
            p++;
        }
    }
    /**
     * "C:\temp\" ends in an escaped quote, so the string runs on into the JSON after it. That is the
     * reason only when all of this holds: the text up to the escaped quote is a path, what follows that
     * quote is what follows a closing quote, and the string then ends in the wrong place: at the end of
     * the input, or before something that cannot follow it. Otherwise the quote is part of the text.
     * `after` is the offset behind the closing quote, or -1 when the input ends inside the string.
     */
    pathBackslashCheck(open, pathEnd, after, isKey) {
        if (pathEnd === null || pathEnd === -1)
            return;
        const s = this.src;
        const skipSpace = (p) => {
            while (p < this.end && isJsonWhitespace(s[p]))
                p++;
            return p;
        };
        const follows = isKey ? ':' : ',]}';
        const behindQuote = skipSpace(pathEnd + 2);
        if (behindQuote < this.end && !follows.includes(s[behindQuote]))
            return;
        if (after !== -1) {
            const next = skipSpace(after);
            if (next >= this.end) {
                // Cut (or complete, when the text is the whole input): wrong only when nothing but JSON signs were swallowed.
                if (/[^\s,:[\]{}]/.test(s.slice(pathEnd + 2, after - 1)))
                    return;
            }
            else if (follows.includes(s[next])) {
                return;
            }
            else if (s[next] === '#' || s[next] === '/') {
                // A comment, unless a quote on its line shows that it is the start of the next text ("#fff").
                if (!s.slice(next, this.lineCommentEnd(next)).includes(s[open]))
                    return;
            }
        }
        throw new RepairFailure('path-backslash', `This text looks like a Windows path, but \\${s[open]} at its end makes the quote part of the text, so the text never closes. Write \\\\ before the closing quote and wherever the path has a backslash: ${excerpt(doubledBackslashes(s.slice(open + 1, pathEnd)))}`, pathEnd);
    }
    /**
     * A curly quote inside curly quoted text ends the string early ("“He said ”hi” today”"). When the
     * next character is a letter, or the next error is on the same line, say so instead of a confusing
     * message about the leftover words. Never repaired: which quote is the inner one is a guess.
     */
    innerQuoteCheck(at, afterError = false) {
        const curly = this.lastCurly;
        if (!curly)
            return;
        const s = this.src;
        const direct = at === curly.close + 1 && isWordChar(s[at]);
        const sameLine = afterError && at > curly.close && !/[\n\r]/.test(s.slice(curly.close, at));
        if (!direct && !sameLine)
            return;
        throw new RepairFailure('inner-quote', `The text ${excerpt(s.slice(curly.open, curly.close + 1))} ends at a curly quote (${s[curly.close]}) that is probably a quote inside the text. Put the text in straight double quotes, write each inner quote as \\", and run Repair again.`, curly.close);
    }
    closes(style, c) {
        switch (style) {
            case 'double':
                return c === '"';
            case 'single':
                return c === "'";
            case 'curlyDouble':
                return c === '”' || c === '“';
            case 'curlySingle':
                return c === '’';
        }
    }
    noteStringRepairs(style, open, escapedQuotes, firstControl, lineBreaks, tabs) {
        if (style !== 'double') {
            const what = style === 'single' ? 'Changed single quotes to double quotes' : 'Changed curly quotes to straight double quotes';
            const extra = escapedQuotes ? ` and escaped ${plural(escapedQuotes, 'double quote', 'double quotes')} inside` : '';
            this.record(style === 'single' ? 'single-quotes' : 'curly-quotes', open, what + extra);
        }
        if (firstControl !== -1) {
            const parts = [];
            if (lineBreaks)
                parts.push(plural(lineBreaks, 'line break', 'line breaks'));
            if (tabs)
                parts.push(plural(tabs, 'tab', 'tabs'));
            this.record('control-characters', firstControl, `Escaped ${parts.join(' and ')} inside a string`);
        }
    }
    readNumber() {
        const s = this.src;
        const start = this.i;
        let p = start;
        const need = (what) => {
            if (p >= this.end) {
                throw new RepairFailure('cut-number', `The JSON ends in the middle of the number ${s.slice(start, p)}. No digits were invented.`, start);
            }
            if (!isDigit(s[p])) {
                throw new RepairFailure('invalid-number', `The number ${excerpt(s.slice(start, p + 1))} is not valid JSON: ${what}.`, start);
            }
        };
        if (s[p] === '-')
            p++;
        need('a digit must follow the minus sign');
        if (s[p] === '0') {
            p++;
            if (isDigit(s[p]))
                throw new RepairFailure('invalid-number', `The number ${excerpt(s.slice(start, p + 1))} has a leading zero, which JSON does not allow.`, start);
        }
        else {
            while (isDigit(s[p]) && p < this.end)
                p++;
        }
        if (s[p] === '.' && p < this.end) {
            p++;
            need('a digit must follow the decimal point');
            while (isDigit(s[p]) && p < this.end)
                p++;
        }
        if ((s[p] === 'e' || s[p] === 'E') && p < this.end) {
            p++;
            if ((s[p] === '+' || s[p] === '-') && p < this.end)
                p++;
            need('the exponent needs digits');
            while (isDigit(s[p]) && p < this.end)
                p++;
        }
        this.inputNumbers.push(s.slice(start, p));
        this.i = p;
    }
    readLiteral() {
        const s = this.src;
        const start = this.i;
        let p = start;
        while (p < this.end && isIdentPart(s[p]))
            p++;
        const word = s.slice(start, p);
        this.i = p;
        if (word === 'true' || word === 'false' || word === 'null')
            return;
        const python = PYTHON[word];
        if (python) {
            this.replace(start, p, python);
            this.record('python-literal', start, `Changed ${word} to ${python}`);
            return;
        }
        if (p >= this.end && LITERALS.some((l) => l.startsWith(word))) {
            throw new RepairFailure('cut-literal', `The JSON ends in the middle of the value ${word}. No value was invented.`, start);
        }
        this.innerQuoteCheck(start, true);
        // Name the whole unquoted text up to the next , } ] or line break ("New York", not "New").
        let q = p;
        while (q < this.end && !/[,}\]\r\n]/.test(s[q]))
            q++;
        const text = excerpt(s.slice(start, q).trimEnd());
        throw new RepairFailure('unquoted-text', `${text} is not a JSON value. Text values need double quotes, like "${text}".`, start);
    }
    // End of input --------------------------------------------------------------
    finishAtEnd() {
        if (this.state === 'done')
            return;
        if (this.state === 'colon') {
            throw new RepairFailure('cut-key', `The JSON ends after the property name "${excerpt(this.lastKey)}". No value was invented.`, this.lastSignificant);
        }
        const top = this.stack[this.stack.length - 1];
        if (this.state === 'value' && top?.kind === 'object') {
            throw new RepairFailure('cut-value', `The JSON ends after "${excerpt(this.lastKey)}": with no value. No value was invented.`, this.lastSignificant);
        }
        if (!top)
            throw new RepairFailure('cut-value', 'The JSON ends before a value starts.', this.lastSignificant);
        this.removeTrailingComma('Removed a trailing comma at the end of the input');
        const closers = this.stack
            .slice()
            .reverse()
            .map(closerOf)
            .join('');
        const at = this.copyFrom <= this.lastSignificant ? this.lastSignificant : this.copyFrom;
        this.replace(at, at, closers);
        this.record('closed-brackets', this.end, `The input ends early. Added ${closers} to close ${plural(closers.length, 'open bracket', 'open brackets')}; data after this point may be missing.`, true);
        this.stack.length = 0;
    }
    // Checks and result ---------------------------------------------------------
    verify(output) {
        const tree = (0, json_1.parseJsonTree)(output);
        if (!tree.ok) {
            throw new RepairFailure('not-repaired', 'This JSON could not be repaired safely.', this.lastSignificant);
        }
        const outNumbers = numberTokens(output);
        const same = outNumbers.length === this.inputNumbers.length && outNumbers.every((n, k) => n === this.inputNumbers[k]);
        if (!same) {
            throw new RepairFailure('not-repaired', 'This JSON could not be repaired without changing a number, so nothing was changed.', 0);
        }
    }
    result(output) {
        const sorted = this.repairs.map((r, k) => ({ r, k })).sort((a, b) => a.r.offset - b.r.offset || a.k - b.k);
        const s = this.src;
        let pos = 0;
        let line = 1;
        let column = 1;
        const repairs = sorted.map(({ r }) => {
            for (; pos < r.offset; pos++) {
                const code = s.charCodeAt(pos);
                if (code === 10) {
                    line++;
                    column = 1;
                }
                else if (!(code >= 0xdc00 && code <= 0xdfff && pos > 0 && s.charCodeAt(pos - 1) >= 0xd800 && s.charCodeAt(pos - 1) <= 0xdbff)) {
                    column++;
                }
            }
            return { kind: r.kind, line, column, offset: r.offset, message: r.message, guess: r.guess };
        });
        return { ok: true, output, repairs, guesses: repairs.filter((r) => r.guess).length };
    }
}
/** Number tokens of valid JSON, in order, as source text. */
function numberTokens(json) {
    const found = [];
    for (let p = 0; p < json.length; p++) {
        const c = json[p];
        if (c === '"') {
            for (p++; p < json.length && json[p] !== '"'; p++)
                if (json[p] === '\\')
                    p++;
        }
        else if (c === '-' || isDigit(c)) {
            const start = p;
            while (p + 1 < json.length && /[0-9eE.+-]/.test(json[p + 1]))
                p++;
            found.push(json.slice(start, p + 1));
        }
    }
    return found;
}
