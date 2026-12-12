"use strict";
/** Position helpers for error messages. */
Object.defineProperty(exports, "__esModule", { value: true });
exports.getLineColumn = getLineColumn;
exports.countCodePoints = countCodePoints;
exports.describePosition = describePosition;
/** Convert a UTF-16 offset to a 1-based line and column (columns count characters, not code units). */
function getLineColumn(input, offset) {
    const clamped = Math.max(0, Math.min(offset, input.length));
    let line = 1;
    let lineStart = 0;
    let nl = input.indexOf('\n');
    while (nl !== -1 && nl < clamped) {
        line++;
        lineStart = nl + 1;
        nl = input.indexOf('\n', lineStart);
    }
    const column = countCodePoints(input, lineStart, clamped) + 1;
    return { line, column };
}
/** Number of characters between two UTF-16 offsets; a surrogate pair (e.g. an emoji) counts once. */
function countCodePoints(s, start, end) {
    let count = 0;
    for (let i = start; i < end; i++) {
        const c = s.charCodeAt(i);
        if (c >= 0xdc00 && c <= 0xdfff && i > start) {
            const prev = s.charCodeAt(i - 1);
            if (prev >= 0xd800 && prev <= 0xdbff)
                continue;
        }
        count++;
    }
    return count;
}
/** "position 12" or "line 3, column 7" when the text has several lines. Positions are 1-based characters. */
function describePosition(input, offset) {
    const { line, column } = getLineColumn(input, offset);
    if (input.includes('\n'))
        return `line ${line}, column ${column}`;
    return `position ${column}`;
}
