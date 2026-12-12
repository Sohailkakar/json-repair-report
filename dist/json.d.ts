/**
 * Strict JSON scanner used by repairJson() to check its output (internal to this package).
 *
 * Formatting and minifying use a strict RFC 8259 scanner that re-emits the original
 * tokens with new whitespace. Unlike JSON.parse + JSON.stringify this never changes data:
 * large numbers keep every digit, duplicate keys and key order are kept, and string
 * escapes stay as written. The same scanner produces consistent, human readable error
 * messages with line and column numbers in every JavaScript engine.
 */
import { getLineColumn } from './text-position';
export type JsonIndent = 2 | 4 | 'tab';
/** Machine readable error category, used to pick hints. */
export type JsonErrorCode = 'empty' | 'trailing-comma' | 'single-quote' | 'unquoted-key' | 'comment' | 'non-json-literal' | 'wrong-case-literal' | 'smart-quote' | 'missing-comma' | 'missing-colon' | 'unexpected-end' | 'unterminated-string' | 'invalid-escape' | 'control-character' | 'invalid-number' | 'mismatched-bracket' | 'extra-content' | 'unexpected-character' | 'too-large';
export interface JsonError {
    code: JsonErrorCode;
    /** Human readable explanation of the problem. */
    message: string;
    /** 1-based line of the problem, when it can be located. */
    line?: number;
    /** 1-based column (in characters) of the problem, when it can be located. */
    column?: number;
    /** 0-based UTF-16 offset into the input, for selecting the position in a text field. */
    offset?: number;
}
export type JsonTextResult = {
    ok: true;
    output: string;
} | {
    ok: false;
    error: JsonError;
};
export type JsonValidateResult = {
    ok: true;
} | {
    ok: false;
    error: JsonError;
};
export type JsonParseResult = {
    ok: true;
    value: unknown;
} | {
    ok: false;
    error: JsonError;
};
/** Heading of a located JSON error, for display above the message. */
export declare function jsonErrorTitle(line: number, column: number): string;
/** Pretty-print JSON with the given indentation. Values are preserved exactly. */
export declare function formatJson(input: string, indent?: JsonIndent): JsonTextResult;
/** Remove all insignificant whitespace. Values are preserved exactly. */
export declare function minifyJson(input: string): JsonTextResult;
/** Check syntax without producing output. */
export declare function validateJson(input: string): JsonValidateResult;
/**
 * Parse JSON into a JavaScript value. Uses the native parser for speed and the strict
 * scanner for error details. Note: numbers beyond Number.MAX_SAFE_INTEGER lose precision
 * here (a JavaScript limitation); use formatJson/minifyJson when exact text matters.
 */
export declare function parseJson(input: string): JsonParseResult;
export type JsonRootType = 'object' | 'array' | 'string' | 'number' | 'boolean' | 'null';
export interface JsonDuplicateKey {
    /** Path of the repeated key, e.g. $.user["first name"] */
    path: string;
    /** How many times the key appears in that object. */
    count: number;
}
export interface JsonLargeNumber {
    path: string;
    /** The number exactly as written. */
    raw: string;
    /** What JavaScript's JSON.parse turns it into. */
    parsedAs: string;
}
export interface JsonAnalysis {
    rootType: JsonRootType;
    /** Total number of object keys at every level. */
    totalKeys: number;
    /** Deepest container nesting; a top-level object or array is depth 1, a primitive is 0. */
    maxDepth: number;
    duplicateKeys: JsonDuplicateKey[];
    largeNumbers: JsonLargeNumber[];
    /**
     * The text starts with U+FEFF. Still valid here (RFC 8259 section 8.1 lets a parser ignore a byte
     * order mark), but JSON.parse rejects it, so the validator warns with LEADING_BOM_WARNING.
     */
    leadingBom: boolean;
}
/** Warning for a leading byte order mark. */
export declare const LEADING_BOM_WARNING = "The text starts with an invisible byte order mark (BOM). JavaScript's JSON.parse rejects it, so remove it before parsing in code. JSON Repair removes it.";
export type JsonAnalyzeResult = {
    ok: true;
    analysis: JsonAnalysis;
} | {
    ok: false;
    error: JsonError;
};
/** Validate and describe JSON in one pass: structure summary, duplicate keys, unsafe numbers. */
export declare function analyzeJson(input: string): JsonAnalyzeResult;
/** A JSON number kept as its exact source text, e.g. "9007199254740993" or "1.50". */
export interface JsonNumberNode {
    readonly kind: 'number';
    readonly raw: string;
}
/** Objects are Maps: key order is first appearance; a repeated key keeps its last value, like JSON.parse. */
export type JsonObjectNode = Map<string, JsonNode>;
export type JsonNode = null | boolean | string | JsonNumberNode | JsonNode[] | JsonObjectNode;
export type JsonTreeResult = {
    ok: true;
    value: JsonNode;
} | {
    ok: false;
    error: JsonError;
};
export declare function isJsonNumber(node: JsonNode): node is JsonNumberNode;
/** Parse JSON into a tree that keeps every number's exact text (no rounding of large numbers). */
export declare function parseJsonTree(input: string): JsonTreeResult;
/** Hooks walkJson() calls in document order. Offsets are UTF-16; string and key spans include their quotes. */
export type JsonWalkHooks = ScanHooks;
/**
 * Run the strict scanner and call the hooks for every container, key, and value, without building a
 * tree (no object per value), for callers that only need to read the data once: a 10 MB file of small
 * arrays is about 5 million containers. An error thrown by a hook is
 * passed through unchanged.
 */
export declare function walkJson(input: string, hooks: JsonWalkHooks): JsonValidateResult;
/** Minified JSON text for a tree, with numbers written exactly as parsed. */
export declare function stringifyJsonTree(node: JsonNode): string;
/** Short, plain English advice for common mistakes; undefined when there is no specific hint. */
export declare function getJsonErrorHint(code: JsonErrorCode): string | undefined;
export interface JsonSnippetLine {
    /** 1-based line number in the input. */
    number: number;
    text: string;
    isErrorLine: boolean;
}
export interface JsonErrorSnippet {
    lines: JsonSnippetLine[];
    /** 0-based character position of the marker within the error line's text. */
    markerColumn: number;
}
/**
 * Lines around an error with a marker position. Long lines are cut to a window around the
 * error (shown with "…"), so a 5 MB single-line document still gives a readable snippet.
 */
export declare function getErrorSnippet(input: string, offset: number, contextLines?: number, width?: number): JsonErrorSnippet;
export { getLineColumn };
/**
 * Optional callbacks for analysis. Tokens are passed as [start, end) offsets into the input
 * (strings include their quotes); escaped is true when a string contains a backslash escape.
 * Offsets instead of slices keep large inputs fast.
 */
interface ScanHooks {
    open(object: boolean): void;
    close(): void;
    key(start: number, end: number, escaped: boolean): void;
    value(type: 'string' | 'number' | 'true' | 'false' | 'null', start: number, end: number, escaped: boolean): void;
}
