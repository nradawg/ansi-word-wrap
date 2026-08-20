/**
 * Tokenizer: turns a styled string into units that are safe to move.
 *
 * The naive wrapper slices at character indexes, and a character index
 * knows nothing about structure. Slicing "\x1b[31m" after three chars
 * emits "\x1b[3" at one line end and a literal "1m" at the next line
 * start: the terminal eats the broken escape and prints the leftover as
 * text. Slicing between a base letter and its combining accent, or
 * between the halves of a flag emoji, breaks a glyph the same way.
 *
 * So the tokenizer establishes the only two invariants the wrapper needs:
 *
 *   1. An escape sequence is one token. It can be placed, never cut.
 *   2. Printable text is split into grapheme clusters (Intl.Segmenter),
 *      each carrying its terminal column width. A cluster is one glyph on
 *      screen and is never cut either.
 *
 * Everything the tokenizer cannot classify is a hard error, because every
 * unclassifiable byte is one whose column width this module would have to
 * guess, and a wrong guess is invisible until a terminal renders it.
 */

import { AnsiWrapError, describeChar } from './errors.js';
import { clusterWidth } from './width.js';

export type Token =
  /** One complete SGR sequence; `params` is the text between `\x1b[` and `m`. */
  | { readonly kind: 'sgr'; readonly raw: string; readonly params: string }
  /** One grapheme cluster of printable text and its width in columns. */
  | { readonly kind: 'text'; readonly cluster: string; readonly width: 0 | 1 | 2 }
  /** A single U+0020, the only character wrapping may break at. */
  | { readonly kind: 'space' }
  /** A newline the input already contained. */
  | { readonly kind: 'newline' };

const ESC = 0x1b;
const LF = 0x0a;
const SPACE = 0x20;

// Node has shipped Intl.Segmenter since v16, and this package declares
// node >= 18, so constructing it unconditionally is safe. It is the only
// correct grapheme splitter in the standard library; iterating code
// points instead would cut flags and ZWJ emoji in half.
const segmenter = new Intl.Segmenter('en', { granularity: 'grapheme' });

export function tokenize(input: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const len = input.length;

  while (i < len) {
    const code = input.charCodeAt(i);

    if (code === ESC) {
      i = readEscape(input, i, tokens);
      continue;
    }
    if (code === LF) {
      tokens.push({ kind: 'newline' });
      i += 1;
      continue;
    }
    if (code === SPACE) {
      tokens.push({ kind: 'space' });
      i += 1;
      continue;
    }
    if (code < 0x20 || code === 0x7f) {
      throw controlCharError(input, i);
    }

    // Consume the longest run of plain printable text before segmenting.
    // Segmenting per character would be quadratic and, worse, would split
    // clusters; segmenting the whole run lets Intl.Segmenter see complete
    // glyphs.
    let end = i + 1;
    while (end < len) {
      const c = input.charCodeAt(end);
      if (c === ESC || c === LF || c === SPACE || c < 0x20 || c === 0x7f) break;
      end += 1;
    }
    const run = input.slice(i, end);
    for (const segment of segmenter.segment(run)) {
      const cluster = segment.segment;
      const cp = cluster.codePointAt(0);
      // C1 control characters (0x80-0x9F) survive the charCode screen
      // above only as the first unit of a run; they are as unprintable as
      // C0 and get the same refusal.
      if (cp !== undefined && cp >= 0x80 && cp <= 0x9f) {
        throw controlCharError(input, i + segment.index);
      }
      tokens.push({ kind: 'text', cluster, width: clusterWidth(cluster) });
    }
    i = end;
  }

  return tokens;
}

function controlCharError(input: string, index: number): AnsiWrapError {
  const char = String.fromCodePoint(input.codePointAt(index) ?? 0);
  const hint =
    char === '\t'
      ? ' A tab has no fixed width: it advances to the terminal tab stop, which depends on the column it starts in, and wrapping changes that column. Expand tabs to spaces first.'
      : char === '\r'
        ? ' A carriage return moves the cursor to column zero rather than printing anything, so text containing one has no single well-defined width. If the input uses CRLF line endings, convert them to LF first: text.replace(/\\r\\n/g, "\\n").'
        : ' Control characters move the cursor or change terminal modes instead of occupying columns, so no column arithmetic over them can be correct. Strip them before wrapping.';
  return new AnsiWrapError(
    'UNSUPPORTED_CONTROL',
    `The input contains ${describeChar(char)} at index ${index}, which this module cannot assign a column width.${hint}`,
  );
}

/**
 * Reads one escape sequence starting at `start` (which points at the ESC),
 * pushes its token, and returns the index just past it.
 *
 * Only CSI ... m (SGR) is accepted. That is a policy decision, not a
 * parser limitation: cursor movement (CSI A/B/C/D/H), erase (CSI J/K),
 * and OSC sequences change where subsequent text lands on screen, which
 * makes "the column this character occupies" unanswerable. A wrapper
 * that carried them through would produce output whose width no longer
 * matches what it computed.
 */
function readEscape(input: string, start: number, tokens: Token[]): number {
  const introducer = input[start + 1];

  if (introducer === undefined) {
    throw new AnsiWrapError(
      'MALFORMED_ESCAPE',
      `The input ends with a bare escape character (\\x1b) at index ${start}. ` +
        `A truncated escape sequence would make the terminal interpret the next output it receives as sequence bytes, corrupting whatever is printed after this text. ` +
        `The input was probably cut at a byte boundary; re-slice it with an ANSI-aware tool or remove the trailing escape.`,
    );
  }

  if (introducer !== '[') {
    const kind =
      introducer === ']'
        ? 'an OSC sequence (\\x1b] ..., used for hyperlinks and window titles)'
        : `a non-CSI escape (\\x1b followed by ${describeChar(introducer)})`;
    throw new AnsiWrapError(
      'UNSUPPORTED_ESCAPE',
      `The input contains ${kind} at index ${start}. ` +
        `This module only understands SGR color and style sequences (\\x1b[...m), because anything else can move the cursor or emit text whose width is unknowable, which breaks the column arithmetic wrapping depends on. ` +
        `Strip these sequences before wrapping, or wrap the text before they are added.`,
    );
  }

  // CSI body: parameter bytes 0x30-0x3F, then intermediate bytes
  // 0x20-0x2F, then one final byte 0x40-0x7E. Scanning by byte class
  // rather than searching for "m" matters: "\x1b[31" followed by plain
  // text has no final byte, and searching for the next "m" would swallow
  // real text into the escape.
  let i = start + 2;
  while (i < input.length) {
    const c = input.charCodeAt(i);
    if (c >= 0x30 && c <= 0x3f) i += 1;
    else break;
  }
  let sawIntermediate = false;
  while (i < input.length) {
    const c = input.charCodeAt(i);
    if (c >= 0x20 && c <= 0x2f) {
      sawIntermediate = true;
      i += 1;
    } else break;
  }

  const final = i < input.length ? input.charCodeAt(i) : undefined;
  if (final === undefined || final < 0x40 || final > 0x7e) {
    throw new AnsiWrapError(
      'MALFORMED_ESCAPE',
      `The escape sequence starting at index ${start} is never terminated: a CSI sequence must end with a final byte in the range 0x40-0x7E, and this one ${final === undefined ? 'runs off the end of the input' : `is interrupted by ${describeChar(input[i] ?? '')}`}. ` +
        `This usually means the string was truncated mid-sequence, exactly the corruption this module exists to prevent. Repair or remove the sequence before wrapping.`,
    );
  }

  const finalChar = input[i];
  if (finalChar !== 'm' || sawIntermediate) {
    throw new AnsiWrapError(
      'UNSUPPORTED_ESCAPE',
      `The input contains the CSI sequence "\\x1b[${input.slice(start + 2, i + 1)}" at index ${start}, which is not an SGR style sequence. ` +
        `Sequences like cursor movement or line erase relocate output on screen, so the width this module computes would not be the width the terminal shows. ` +
        `Strip non-SGR sequences before wrapping.`,
    );
  }

  const params = input.slice(start + 2, i);
  tokens.push({ kind: 'sgr', raw: input.slice(start, i + 1), params });
  return i + 1;
}
