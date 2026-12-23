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
export type JsonRepairKind = 'trailing-comma' | 'comment' | 'single-quotes' | 'unquoted-key' | 'missing-comma' | 'python-literal' | 'curly-quotes' | 'control-characters' | 'code-fence' | 'byte-order-mark' | 'closed-string' | 'closed-brackets';
export interface JsonRepair {
    readonly kind: JsonRepairKind;
    /** 1-based line and column in the input (columns count characters, as in the scanner errors). */
    readonly line: number;
    readonly column: number;
    /** UTF-16 offset in the input. */
    readonly offset: number;
    /** Short plain sentence, e.g. "Removed a trailing comma before ]". */
    readonly message: string;
    /** True when the repair adds data the input did not contain (a cut end). */
    readonly guess: boolean;
}
export type JsonRepairErrorCode = 'empty' | 'cut-key' | 'cut-value' | 'cut-literal' | 'cut-number' | 'cut-escape' | 'apostrophe' | 'inner-quote' | 'unquoted-text' | 'invalid-number' | 'invalid-escape' | 'path-backslash' | 'control-character' | 'unclosed-comment' | 'missing-colon' | 'missing-value' | 'invalid-key' | 'mismatched-bracket' | 'unexpected-character' | 'text-after-json' | 'not-repaired';
export interface JsonRepairError {
    readonly code: JsonRepairErrorCode;
    readonly message: string;
    readonly offset: number;
    readonly line: number;
    readonly column: number;
}
export type JsonRepairResult = {
    ok: true;
    output: string;
    repairs: JsonRepair[];
    guesses: number;
} | {
    ok: false;
    error: JsonRepairError;
};
/**
 * Repair almost-JSON. Never throws. Valid JSON is returned unchanged with no repairs. A leading byte
 * order mark is always removed as a repair: validateJson() ignores it (RFC 8259 section 8.1 allows
 * that), but JSON.parse rejects it.
 */
export declare function repairJson(input: string): JsonRepairResult;
