/**
 * SGR (Select Graphic Rendition) state tracking.
 *
 * This is the half of the problem that survives every test suite that
 * strips ANSI before comparing. A terminal does not scope styles to a
 * line: `\x1b[41m` opened before a line break stays active into the next
 * row, into any padding a layout engine adds there, and into the shell
 * prompt if the sequence is never closed. Wrapping styled text therefore
 * cannot just insert `\n`; at every break it must close whatever is open
 * (`\x1b[0m`) and reopen the exact same state after the newline, or the
 * wrap changes what the terminal displays.
 *
 * To reopen state you must model it. SGR codes are not independent
 * switches: `0` clears everything, `39` clears only the foreground, `22`
 * clears bold AND dim, and the extended color forms (38;5;n and
 * 38;2;r;g;b) consume their arguments from the following parameters. The
 * model here is a set of named slots, each remembering the exact parameter
 * string that set it, so reopening replays what the author wrote instead
 * of a normalized guess.
 */

import { AnsiWrapError } from './errors.js';

export const ESC = '\x1b';
export const RESET = '\x1b[0m';

/**
 * One slot per independently resettable piece of terminal state. Codes
 * that share a reset code share a slot only when a terminal cannot
 * display both at once (a cell has one foreground color); bold and dim
 * CAN combine on many terminals, so they are separate slots even though
 * code 22 clears both.
 */
type Slot =
  | 'bold'
  | 'dim'
  | 'italic'
  | 'underline'
  | 'blink'
  | 'inverse'
  | 'hidden'
  | 'strikethrough'
  | 'fg'
  | 'bg'
  | 'underlineColor'
  | 'overline';

export class SgrState {
  /**
   * Slot to the exact SGR parameter string that set it, in application
   * order. Insertion order matters: reopening must replay styles in the
   * order the author applied them, because later parameters win when two
   * touch the same terminal state.
   */
  private slots = new Map<Slot, string>();

  get active(): boolean {
    return this.slots.size > 0;
  }

  /**
   * The escape sequences that recreate this state from a reset terminal.
   * Each slot is emitted as its own sequence rather than merged into one,
   * so the output contains exactly the parameter strings the author wrote
   * and a reader can diff them against the input.
   */
  reopen(): string {
    let out = '';
    for (const params of this.slots.values()) {
      out += `${ESC}[${params}m`;
    }
    return out;
  }

  /**
   * Applies the parameter section of one SGR sequence (the text between
   * `\x1b[` and `m`) to this state. Throws on anything this module could
   * not faithfully carry across a line break, because carrying it wrongly
   * would silently change the output's appearance.
   */
  apply(params: string): void {
    // An empty parameter list (`\x1b[m`) is a reset by long terminal
    // convention: missing SGR parameters default to 0.
    const parts = params === '' ? ['0'] : params.split(';');

    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      if (part === undefined) continue;

      // Colon-delimited forms (4:3, 38:2::r:g:b) arrive as one part and
      // carry their arguments with them, so only the lead number routes.
      const lead = part.split(':', 1)[0] ?? '';
      const code = lead === '' ? 0 : Number(lead);

      if (!Number.isInteger(code) || code < 0) {
        throw new AnsiWrapError(
          'MALFORMED_SGR',
          `The SGR sequence \\x1b[${params}m contains the parameter "${part}", which is not a non-negative integer. ` +
            `This module cannot track what it does to the terminal, and untracked state would leak across line breaks. ` +
            `Remove or correct the sequence before wrapping.`,
        );
      }

      if (part.includes(':')) {
        this.applyColonForm(code, part, params);
        continue;
      }

      // 38;5;n and 38;2;r;g;b spread their arguments across the following
      // semicolon-separated parts; consume them here so the loop does not
      // misread a color argument as a style code.
      if (code === 38 || code === 48 || code === 58) {
        i += this.applyLegacyColor(code, parts, i, params);
        continue;
      }

      this.applySimple(code, part, params);
    }
  }

  private set(slot: Slot, params: string): void {
    // Re-applying a slot moves it to the end of the order, mirroring what
    // the terminal saw: the most recent write is the one in effect.
    this.slots.delete(slot);
    this.slots.set(slot, params);
  }

  private clear(...slotNames: Slot[]): void {
    for (const slot of slotNames) this.slots.delete(slot);
  }

  private applySimple(code: number, part: string, params: string): void {
    if (code === 0) {
      this.slots.clear();
    } else if (code === 1) {
      this.set('bold', part);
    } else if (code === 2) {
      this.set('dim', part);
    } else if (code === 3) {
      this.set('italic', part);
    } else if (code === 4 || code === 21) {
      // 21 is double underline per ECMA-48; both live in the underline
      // slot because 24 clears both and a cell shows one underline style.
      this.set('underline', part);
    } else if (code === 5 || code === 6) {
      this.set('blink', part);
    } else if (code === 7) {
      this.set('inverse', part);
    } else if (code === 8) {
      this.set('hidden', part);
    } else if (code === 9) {
      this.set('strikethrough', part);
    } else if (code === 22) {
      this.clear('bold', 'dim');
    } else if (code === 23) {
      this.clear('italic');
    } else if (code === 24) {
      this.clear('underline');
    } else if (code === 25) {
      this.clear('blink');
    } else if (code === 27) {
      this.clear('inverse');
    } else if (code === 28) {
      this.clear('hidden');
    } else if (code === 29) {
      this.clear('strikethrough');
    } else if ((code >= 30 && code <= 37) || (code >= 90 && code <= 97)) {
      this.set('fg', part);
    } else if (code === 39) {
      this.clear('fg');
    } else if ((code >= 40 && code <= 47) || (code >= 100 && code <= 107)) {
      this.set('bg', part);
    } else if (code === 49) {
      this.clear('bg');
    } else if (code === 53) {
      this.set('overline', part);
    } else if (code === 55) {
      this.clear('overline');
    } else if (code === 59) {
      this.clear('underlineColor');
    } else {
      throw new AnsiWrapError(
        'UNSUPPORTED_SGR',
        `The SGR sequence \\x1b[${params}m uses code ${code}, which this module does not model. ` +
          `Wrapping styled text requires closing and reopening every active style at each line break, ` +
          `and an unmodeled code would be silently dropped from the reopened state, changing how the text renders. ` +
          `If the code matters, open an issue naming it; otherwise strip it before wrapping.`,
      );
    }
  }

  /** Colon-delimited underline styles (4:n) and colors (38:2::r:g:b, 38:5:n). */
  private applyColonForm(code: number, part: string, params: string): void {
    if (code === 4) {
      // 4:0 is "no underline"; anything else selects an underline style.
      const arg = part.split(':')[1];
      if (arg === '0') this.clear('underline');
      else this.set('underline', part);
      return;
    }
    if (code === 38 || code === 48 || code === 58) {
      const slot: Slot = code === 38 ? 'fg' : code === 48 ? 'bg' : 'underlineColor';
      this.set(slot, part);
      return;
    }
    throw new AnsiWrapError(
      'UNSUPPORTED_SGR',
      `The SGR sequence \\x1b[${params}m uses the colon-delimited parameter "${part}", which this module does not model. ` +
        `Unmodeled parameters cannot be reopened after a line break, so their styling would silently vanish mid-text. ` +
        `Strip the sequence before wrapping, or open an issue naming the parameter.`,
    );
  }

  /**
   * Legacy semicolon-spread extended color. Returns how many extra parts
   * were consumed, so the caller's loop can skip the color arguments.
   */
  private applyLegacyColor(code: number, parts: string[], i: number, params: string): number {
    const slot: Slot = code === 38 ? 'fg' : code === 48 ? 'bg' : 'underlineColor';
    const mode = parts[i + 1];

    const fail = (why: string): never => {
      throw new AnsiWrapError(
        'MALFORMED_SGR',
        `The SGR sequence \\x1b[${params}m uses extended color code ${code} ${why}. ` +
          `Terminals disagree about how to recover from a malformed color, so this module refuses to pick an interpretation. ` +
          `Fix the sequence to the form ${code};5;n (256-color) or ${code};2;r;g;b (truecolor) before wrapping.`,
      );
    };

    const colorArg = (value: string | undefined, name: string): number => {
      if (value === undefined || value === '' || !/^\d+$/.test(value)) {
        return fail(`with a missing or non-numeric ${name} argument`);
      }
      const n = Number(value);
      if (n > 255) return fail(`with ${name} argument ${n}, which is outside 0-255`);
      return n;
    };

    if (mode === '5') {
      const n = colorArg(parts[i + 2], 'palette index');
      this.set(slot, `${code};5;${n}`);
      return 2;
    }
    if (mode === '2') {
      const r = colorArg(parts[i + 2], 'red');
      const g = colorArg(parts[i + 3], 'green');
      const b = colorArg(parts[i + 4], 'blue');
      this.set(slot, `${code};2;${r};${g};${b}`);
      return 4;
    }
    return fail(`without a color mode argument (expected 5 or 2 after the ${code})`);
  }
}
