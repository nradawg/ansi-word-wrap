/**
 * ansi-word-wrap: wrap terminal text to a column width while keeping ANSI
 * colors intact and counting East Asian wide characters as two columns.
 *
 * The public surface is deliberately two functions. Everything difficult
 * lives behind them:
 *
 *   wrapAnsi(text, width, options?)  wraps styled text to a column width
 *   visibleWidth(text)               measures one row of styled text
 *
 * Both refuse input they cannot handle correctly (tabs, cursor movement
 * sequences, truncated escapes) with an AnsiWrapError carrying a stable
 * `code`, rather than producing output that only looks right until a
 * terminal renders it.
 */

export { wrapAnsi, visibleWidth, type WrapOptions } from './wrap.js';
export { AnsiWrapError, type AnsiWrapErrorCode } from './errors.js';
