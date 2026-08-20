import { describe, expect, it } from 'vitest';
import { AnsiWrapError, wrapAnsi } from '../src/index.js';

/**
 * Strips complete SGR sequences. Used to check the layout invariant
 * (visible line width) separately from the styling invariant. Note this
 * regex only matches COMPLETE sequences, which is exactly why
 * strip-before-compare tests miss half-escapes; see naive.test.ts.
 */
const SGR = /\x1b\[[0-9;:]*m/g;
const strip = (s: string) => s.replace(SGR, '');

describe('plain word wrapping', () => {
  it('wraps at spaces to the column width', () => {
    expect(wrapAnsi('the quick brown fox', 10)).toBe('the quick\nbrown fox');
  });

  it('returns text that already fits unchanged', () => {
    expect(wrapAnsi('short', 10)).toBe('short');
  });

  it('fills a line exactly to the width', () => {
    expect(wrapAnsi('ab cd', 5)).toBe('ab cd');
  });

  it('returns an empty string for empty input', () => {
    expect(wrapAnsi('', 5)).toBe('');
  });

  it('preserves a lone newline', () => {
    expect(wrapAnsi('\n', 5)).toBe('\n');
  });

  it('wraps each input line independently', () => {
    expect(wrapAnsi('aaa bbb\nccc ddd', 3)).toBe('aaa\nbbb\nccc\nddd');
  });

  it('never emits a line wider than the wrap width', () => {
    const out = wrapAnsi('one two three four five six seven eight', 7);
    for (const line of out.split('\n')) {
      expect(line.length).toBeLessThanOrEqual(7);
    }
  });
});

describe('spaces', () => {
  it('preserves interior space runs that fit', () => {
    expect(wrapAnsi('a  b', 5)).toBe('a  b');
  });

  it('consumes separator spaces at a wrap point instead of leaving trailing blanks', () => {
    expect(wrapAnsi('aa  bb', 4)).toBe('aa\nbb');
  });

  it('preserves leading indentation on the first line', () => {
    expect(wrapAnsi('  hello world', 8)).toBe('  hello\nworld');
  });

  it('preserves leading indentation on later input lines', () => {
    expect(wrapAnsi('x\n  y', 5)).toBe('x\n  y');
  });

  it('keeps trailing spaces before an input newline when they fit', () => {
    expect(wrapAnsi('ab \ncd', 5)).toBe('ab \ncd');
  });

  it('caps trailing spaces at the width instead of wrapping them', () => {
    expect(wrapAnsi('ab      \ncd', 4)).toBe('ab  \ncd');
  });

  it('does not treat a no-break space as a wrap point', () => {
    expect(wrapAnsi('a b cc', 3)).toBe('a b\ncc');
  });
});

describe('long words', () => {
  it('hard-breaks a word wider than the width by default', () => {
    expect(wrapAnsi('abcdefgh', 3)).toBe('abc\ndef\ngh');
  });

  it('fills the remainder of the current line before breaking', () => {
    expect(wrapAnsi('see https://example.com/abc', 10)).toBe('see https:\n//example.\ncom/abc');
  });

  it('throws WORD_TOO_WIDE under longWords: error', () => {
    let caught: unknown;
    try {
      wrapAnsi('supercalifragilistic', 5, { longWords: 'error' });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(AnsiWrapError);
    expect((caught as AnsiWrapError).code).toBe('WORD_TOO_WIDE');
  });

  it('still wraps at spaces under longWords: error when every word fits', () => {
    expect(wrapAnsi('one two', 3, { longWords: 'error' })).toBe('one\ntwo');
  });
});

describe('argument validation', () => {
  it.each([0, -1, 2.5, Number.NaN, Number.POSITIVE_INFINITY])('rejects width %s', (w) => {
    let caught: unknown;
    try {
      wrapAnsi('text', w as number);
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(AnsiWrapError);
    expect((caught as AnsiWrapError).code).toBe('INVALID_ARGUMENT');
  });

  it('rejects a non-string first argument', () => {
    let caught: unknown;
    try {
      wrapAnsi(42 as unknown as string, 10);
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(AnsiWrapError);
    expect((caught as AnsiWrapError).code).toBe('INVALID_ARGUMENT');
  });

  it('exposes a stable error shape', () => {
    try {
      wrapAnsi('x', 0);
      expect.unreachable('wrapAnsi(x, 0) must throw');
    } catch (e) {
      expect(e).toBeInstanceOf(Error);
      expect(e).toBeInstanceOf(AnsiWrapError);
      expect((e as AnsiWrapError).name).toBe('AnsiWrapError');
    }
  });
});

describe('East Asian wide characters', () => {
  it('counts CJK as two columns when wrapping', () => {
    // 5 characters, 10 columns. At width 4 each line holds two characters.
    expect(wrapAnsi('エラーです', 4)).toBe('エラ\nーで\nす');
  });

  it('moves a wide character that would straddle the boundary, leaving the line short', () => {
    // "ab" is 2 columns, the ideograph is 2 more; at width 3 it cannot
    // split, so line one ends a column short of the limit.
    expect(wrapAnsi('ab漢', 3)).toBe('ab\n漢');
  });

  it('wraps mixed-width words by visible columns, not character count', () => {
    const out = wrapAnsi('log: 内部エラーが発生した code 500', 8);
    // Independent width check: every character in this input is either
    // ASCII (1 column) or in the kana/CJK blocks (2 columns).
    for (const line of strip(out).split('\n')) {
      let cols = 0;
      for (const ch of line) {
        const cp = ch.codePointAt(0) ?? 0;
        cols += cp >= 0x3000 && cp <= 0x9fff ? 2 : 1;
      }
      expect(cols).toBeLessThanOrEqual(8);
    }
  });

  it('refuses a wide character at width 1, where no correct output exists', () => {
    let caught: unknown;
    try {
      wrapAnsi('漢', 1);
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(AnsiWrapError);
    expect((caught as AnsiWrapError).code).toBe('WIDE_CHAR_DOES_NOT_FIT');
  });

  it('treats emoji as two columns', () => {
    expect(wrapAnsi('\u{1f525}\u{1f525}\u{1f525}', 4)).toBe('\u{1f525}\u{1f525}\n\u{1f525}');
  });

  it('never splits a flag emoji between its two regional indicators', () => {
    expect(wrapAnsi('\u{1f1fa}\u{1f1f8}\u{1f1e9}\u{1f1ea}', 2)).toBe('\u{1f1fa}\u{1f1f8}\n\u{1f1e9}\u{1f1ea}');
  });
});
