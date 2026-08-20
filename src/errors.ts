/**
 * Every refusal in this module goes through AnsiWrapError with a stable
 * machine-readable code. Callers should branch on `code`, never on the
 * message text: the messages are written for humans and may be reworded,
 * while the codes are part of the public contract.
 *
 * The module refuses instead of guessing because every ambiguity here is
 * the kind that stays invisible until a real terminal renders it. A tab,
 * a cursor-movement escape, or an unrecognized SGR code does not crash a
 * unit test; it silently makes the column arithmetic wrong, and the bug
 * ships as a misaligned table or a color that bleeds into the prompt.
 */

export type AnsiWrapErrorCode =
  /** `width` is not a positive integer, or `text` is not a string. */
  | 'INVALID_ARGUMENT'
  /** The text contains a control character this module cannot measure (tab, carriage return, backspace, and friends). */
  | 'UNSUPPORTED_CONTROL'
  /** The text contains an escape sequence that is not an SGR color/style sequence (cursor movement, OSC, and friends). */
  | 'UNSUPPORTED_ESCAPE'
  /** The text ends, or resumes plain text, in the middle of an escape sequence. */
  | 'MALFORMED_ESCAPE'
  /** An SGR sequence uses a code this module does not know how to carry across a line break. */
  | 'UNSUPPORTED_SGR'
  /** An SGR extended color (38/48/58) is missing or exceeding its arguments. */
  | 'MALFORMED_SGR'
  /** A two-column character cannot fit on a one-column line, so no correct wrapping exists. */
  | 'WIDE_CHAR_DOES_NOT_FIT'
  /** A single word is wider than the wrap width and `longWords: 'error'` was requested. */
  | 'WORD_TOO_WIDE'
  /** `visibleWidth` was given text containing a newline, which does not have a single-row width. */
  | 'MULTILINE_MEASURE';

export class AnsiWrapError extends Error {
  readonly code: AnsiWrapErrorCode;

  constructor(code: AnsiWrapErrorCode, message: string) {
    super(message);
    this.name = 'AnsiWrapError';
    this.code = code;
  }
}

/**
 * Renders a character as something a human can find in their input.
 * Control characters and escapes are invisible in most editors and
 * terminals, so an error that prints them literally reads as an empty
 * string and helps nobody.
 */
export function describeChar(char: string): string {
  const cp = char.codePointAt(0);
  if (cp === undefined) return 'an empty string';
  const hex = 'U+' + cp.toString(16).toUpperCase().padStart(4, '0');
  if (cp === 0x09) return `a tab character (${hex})`;
  if (cp === 0x0d) return `a carriage return (${hex})`;
  if (cp === 0x1b) return `an escape character (${hex})`;
  if (cp < 0x20 || (cp >= 0x7f && cp < 0xa0)) return `a control character (${hex})`;
  return `"${char}" (${hex})`;
}
