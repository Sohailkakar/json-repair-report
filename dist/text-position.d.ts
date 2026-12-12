/** Position helpers for error messages. */
/** Convert a UTF-16 offset to a 1-based line and column (columns count characters, not code units). */
export declare function getLineColumn(input: string, offset: number): {
    line: number;
    column: number;
};
/** Number of characters between two UTF-16 offsets; a surrogate pair (e.g. an emoji) counts once. */
export declare function countCodePoints(s: string, start: number, end: number): number;
/** "position 12" or "line 3, column 7" when the text has several lines. Positions are 1-based characters. */
export declare function describePosition(input: string, offset: number): string;
