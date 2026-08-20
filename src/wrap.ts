/**
 * The wrapping engine.
 *
 * Layout decisions are made entirely in visible columns (token widths),
 * and styling is carried entirely by the SgrState machine. Keeping those
 * two concerns separate is the point of the whole module: the naive
 * implementation mixes them by measuring `s.length`, which counts the
 * five characters of "\x1b[31m" as five visible columns and counts each
 * character of "エラー" as one column instead of two.
 *
 * The engine maintains three invariants, checked directly by the tests:
 *
 *   1. Every output line is at most `width` visible columns.
 *   2. No escape sequence and no grapheme cluster is ever cut.
 *   3. Every emitted newline closes the styles that are open in the
 *      output (\x1b[0m) and the styles logically active carry on after
 *      the break, reopened before the next visible character. The
 *      wrapped output therefore leaves the terminal in exactly the SGR
 *      state the unwrapped input would have left it.
 *
 * Invariant 3 is the one that survives every snapshot test that strips
 * ANSI before comparing: without it, a background color opened before a
 * forced break paints the next terminal row, any padding a layout engine
 * adds there, and eventually the shell prompt.
 */

import { AnsiWrapError } from './errors.js';
import { RESET, SgrState } from './sgr.js';
import { tokenize, type Token } from './tokenize.js';

export interface WrapOptions {
  /**
   * What to do with a single word wider than the wrap width.
   *
   * 'break' (the default) splits the word at the last cluster boundary
   * that fits, which is what terminals need for URLs and hashes.
   * 'error' throws instead, for callers rendering content where a split
   * word is worse than a failure (identifiers a user will copy, for
   * example).
   */
  readonly longWords?: 'break' | 'error';
}

export function wrapAnsi(text: string, width: number, options: WrapOptions = {}): string {
  if (typeof text !== 'string') {
    throw new AnsiWrapError(
      'INVALID_ARGUMENT',
      `wrapAnsi expected its first argument to be a string but received ${typeof text}. ` +
        `Convert the value to a string explicitly; coercing it here would hide bugs like passing a Buffer whose bytes are not valid UTF-8.`,
    );
  }
  if (!Number.isInteger(width) || width < 1) {
    throw new AnsiWrapError(
      'INVALID_ARGUMENT',
      `wrapAnsi expected a wrap width that is a positive integer number of terminal columns but received ${String(width)}. ` +
        `Terminal cells are not divisible, so a fractional, zero, or negative width has no meaning. Pass the column count of the target area, for example process.stdout.columns.`,
    );
  }
  const longWords = options.longWords ?? 'break';

  return new Wrapper(width, longWords).run(tokenize(text));
}

/** Total visible columns of a single row of styled text. */
export function visibleWidth(text: string): number {
  if (typeof text !== 'string') {
    throw new AnsiWrapError(
      'INVALID_ARGUMENT',
      `visibleWidth expected a string but received ${typeof text}. Convert the value to a string explicitly before measuring it.`,
    );
  }
  let total = 0;
  for (const token of tokenize(text)) {
    if (token.kind === 'newline') {
      throw new AnsiWrapError(
        'MULTILINE_MEASURE',
        `visibleWidth was given text containing a newline. A multi-line string occupies several terminal rows of different widths, so it has no single width to return, and silently measuring only the first line or the longest line would each be wrong for half the callers. ` +
          `Split on "\\n" and measure each line separately.`,
      );
    }
    if (token.kind === 'text') total += token.width;
    else if (token.kind === 'space') total += 1;
    // SGR tokens occupy zero columns: they change how cells look, not how many there are.
  }
  return total;
}

interface Word {
  readonly tokens: Token[];
  readonly width: number;
}

/**
 * A pending item is a token whose emission is deferred until the engine
 * knows which line it belongs on. Spaces defer because a space run that
 * lands on a wrap point is the separator the wrap consumed, and emitting
 * it eagerly would leave trailing blanks on the line. SGR tokens defer
 * because a style change landing exactly on a wrap point belongs AFTER
 * the break; emitting it before would open a style just to reset it one
 * character later. The queue preserves input order, which is what keeps
 * a space written before a color change unpainted and a space written
 * after it painted.
 *
 * The synthetic 'reopen' item is how styles cross a break: it holds the
 * sequences that recreate the logical style state, and it is queued (not
 * emitted) so that a break immediately followed by another break never
 * opens styles on an empty line.
 */
type PendingItem = Token | { readonly kind: 'reopen'; readonly raw: string };

class Wrapper {
  private readonly width: number;
  private readonly longWords: 'break' | 'error';

  private out = '';
  private column = 0;
  /** True until the first visible character of the current INPUT line is placed. */
  private atInputLineStart = true;

  /** The style state of the input read so far, including pending SGR tokens. */
  private readonly state = new SgrState();
  /**
   * Whether the OUTPUT emitted so far ends with styles still open. This
   * is deliberately not the same thing as `state.active`: an author's
   * reset can be sitting unemitted in the pending queue while the output
   * line still carries an open color, and deciding the break protocol
   * from the logical state in that moment would leak the color into the
   * next row. After every flush the two agree; between flushes only this
   * flag describes what a terminal replaying the output has seen.
   */
  private emittedActive = false;

  private pending: PendingItem[] = [];

  constructor(width: number, longWords: 'break' | 'error') {
    this.width = width;
    this.longWords = longWords;
  }

  run(tokens: Token[]): string {
    let i = 0;
    while (i < tokens.length) {
      const token = tokens[i];
      if (token === undefined) break;

      if (token.kind === 'newline') {
        // Flush first: trailing spaces the author wrote stay (capped at
        // the width), and their styling is preserved because the flush
        // replays spaces and SGR in input order.
        this.flushPending();
        this.break_();
        this.atInputLineStart = true;
        i += 1;
        continue;
      }
      if (token.kind === 'sgr') {
        this.state.apply(token.params);
        this.pending.push(token);
        i += 1;
        continue;
      }
      if (token.kind === 'space') {
        let count = 0;
        while (i < tokens.length && tokens[i]?.kind === 'space') {
          count += 1;
          i += 1;
        }
        if (this.atInputLineStart) {
          // Leading indentation is content, not separator: it is emitted
          // immediately so it survives even when the first word after it
          // has to break. Interior space runs instead wait until the next
          // word's fit decision.
          this.flushPending();
          this.emitSpaces(count);
        } else {
          for (let k = 0; k < count; k++) this.pending.push({ kind: 'space' });
        }
        continue;
      }

      // A word: the run of text and SGR tokens up to the next space or
      // newline, measured as a unit because the fit decision needs the
      // whole word's width before any of it is emitted.
      const word = collectWord(tokens, i);
      i += word.tokens.length;
      this.placeWord(word);
    }

    // Flushing at end of input re-establishes whatever style state the
    // input left open (invariant 3), and keeps trailing spaces the author
    // wrote. There is deliberately no trailing reset: if the author left
    // a style open, they may be composing more styled output after this
    // text, and closing it for them would change what they wrote.
    this.flushPending();
    return this.out;
  }

  private placeWord(word: Word): void {
    const pendingSpaces = this.pending.reduce((n, p) => n + (p.kind === 'space' ? 1 : 0), 0);

    if (word.width <= this.width) {
      if (this.column + pendingSpaces + word.width > this.width) {
        // The separator spaces are consumed by the wrap, exactly like the
        // source newline of a reflowed paragraph.
        this.break_();
      } else {
        this.flushPending();
      }
      this.emitWordTokens(word.tokens);
      return;
    }

    if (this.longWords === 'error') {
      const visible = word.tokens
        .filter((t): t is Token & { kind: 'text' } => t.kind === 'text')
        .map((t) => t.cluster)
        .join('');
      throw new AnsiWrapError(
        'WORD_TOO_WIDE',
        `The word "${visible.length > 40 ? visible.slice(0, 40) + '...' : visible}" is ${word.width} columns wide, which cannot fit in the wrap width of ${this.width}, and longWords: 'error' forbids splitting it. ` +
          `Either raise the width, shorten the word, or allow splitting with longWords: 'break'.`,
      );
    }

    // Hard break: the word fills the remainder of the current line and
    // continues on fresh lines, breaking between clusters, never inside
    // one. First decide whether even its first cluster fits after the
    // pending spaces; if not, the spaces are consumed and the word starts
    // on a fresh line.
    const firstCluster = word.tokens.find((t) => t.kind === 'text');
    const firstWidth = firstCluster !== undefined && firstCluster.kind === 'text' ? firstCluster.width : 0;
    if (this.column + pendingSpaces + firstWidth > this.width) {
      this.break_();
    } else {
      this.flushPending();
    }

    for (const token of word.tokens) {
      if (token.kind === 'sgr') {
        this.state.apply(token.params);
        this.pending.push(token);
        continue;
      }
      if (token.kind !== 'text') continue;

      if (token.width > this.width) {
        throw new AnsiWrapError(
          'WIDE_CHAR_DOES_NOT_FIT',
          `The character "${token.cluster}" is ${token.width} columns wide but the wrap width is only ${this.width}, so no line can ever contain it. ` +
            `East Asian wide characters and emoji occupy two terminal cells; wrap to a width of at least 2.`,
        );
      }
      // Zero-width clusters (a combining mark separated from its base by
      // an escape sequence) must never start a line: alone at a line
      // start they would attach to nothing. They glue to the current
      // line even when it is full.
      if (token.width > 0 && this.column + token.width > this.width) {
        this.break_();
      }
      this.emitCluster(token);
    }
  }

  private emitWordTokens(tokens: Token[]): void {
    for (const token of tokens) {
      if (token.kind === 'sgr') {
        this.state.apply(token.params);
        this.pending.push(token);
      } else if (token.kind === 'text') {
        this.emitCluster(token);
      }
    }
  }

  private emitCluster(token: Token & { kind: 'text' }): void {
    this.flushPending();
    this.out += token.cluster;
    this.column += token.width;
    this.atInputLineStart = false;
  }

  private emitSpaces(count: number): void {
    for (let k = 0; k < count; k++) {
      // Spaces past the width are dropped rather than wrapped: a line
      // consisting of carried-over blanks is layout the author never
      // wrote, and it would push real content down by a row.
      if (this.column + 1 > this.width) return;
      this.out += ' ';
      this.column += 1;
      this.atInputLineStart = false;
    }
  }

  /**
   * Emits everything deferred, in input order. After this returns, the
   * output stream has replayed the exact SGR parameter stream the input
   * carried (a reopen item replays state that crossed a break), so the
   * terminal state of the output equals the logical state.
   */
  private flushPending(): void {
    if (this.pending.length === 0) return;
    const items = this.pending;
    this.pending = [];
    for (const item of items) {
      if (item.kind === 'space') this.emitSpaces(1);
      else if (item.kind === 'sgr' || item.kind === 'reopen') this.out += item.raw;
    }
    this.emittedActive = this.state.active;
  }

  /**
   * The break protocol, identical for breaks this engine introduces and
   * newlines the input already had: close what the output has open,
   * newline, queue a reopen of what is logically active. Pending spaces
   * die here (they are the separator the break consumed) and pending SGR
   * tokens are subsumed by the reopen, which reflects their effect
   * because they were applied to the state machine when first seen.
   */
  private break_(): void {
    if (this.emittedActive) this.out += RESET;
    this.out += '\n';
    this.column = 0;
    this.emittedActive = false;
    this.pending = this.state.active ? [{ kind: 'reopen', raw: this.state.reopen() }] : [];
  }
}

function collectWord(tokens: Token[], start: number): Word {
  const collected: Token[] = [];
  let width = 0;
  for (let i = start; i < tokens.length; i++) {
    const token = tokens[i];
    if (token === undefined || token.kind === 'space' || token.kind === 'newline') break;
    collected.push(token);
    if (token.kind === 'text') width += token.width;
  }
  return { tokens: collected, width };
}
