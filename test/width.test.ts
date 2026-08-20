import { describe, expect, it } from 'vitest';
import { AnsiWrapError, visibleWidth } from '../src/index.js';

describe('visibleWidth', () => {
  it('measures plain ASCII one column per character', () => {
    expect(visibleWidth('abc')).toBe(3);
  });

  it('measures spaces', () => {
    expect(visibleWidth('a b')).toBe(3);
  });

  it('measures the empty string as zero', () => {
    expect(visibleWidth('')).toBe(0);
  });

  it('does not count SGR escape sequences', () => {
    expect(visibleWidth('\x1b[1m\x1b[31mabc\x1b[0m')).toBe(3);
  });

  it('counts CJK ideographs and kana as two columns', () => {
    expect(visibleWidth('エラー')).toBe(6);
    expect(visibleWidth('漢字')).toBe(4);
  });

  it('counts Hangul syllables as two columns', () => {
    expect(visibleWidth('한글')).toBe(4);
  });

  it('counts fullwidth forms as two and halfwidth katakana as one', () => {
    expect(visibleWidth('ＡＢ')).toBe(4);
    expect(visibleWidth('ｱｲ')).toBe(2);
  });

  it('counts a precomposed accented letter as one column', () => {
    expect(visibleWidth('café')).toBe(4);
  });

  it('counts a combining mark as part of its base cell', () => {
    // e + U+0301 combining acute: two code points, one column.
    expect(visibleWidth('é')).toBe(1);
  });

  it('counts zero width space as zero', () => {
    expect(visibleWidth('a​b')).toBe(2);
  });

  it('counts emoji with default emoji presentation as two columns', () => {
    expect(visibleWidth('\u{1f525}')).toBe(2);
  });

  it('counts a text-presentation symbol as one column and its VS16 form as two', () => {
    expect(visibleWidth('☂')).toBe(1); // umbrella, text presentation
    expect(visibleWidth('☂️')).toBe(2); // same symbol forced to emoji
  });

  it('counts a skin tone modified emoji as two columns, not four', () => {
    expect(visibleWidth('\u{1f44d}\u{1f3fb}')).toBe(2);
  });

  it('counts a ZWJ family sequence as one glyph of two columns', () => {
    expect(visibleWidth('\u{1f468}‍\u{1f469}‍\u{1f467}')).toBe(2);
  });

  it('counts a flag as two columns', () => {
    expect(visibleWidth('\u{1f1fa}\u{1f1f8}')).toBe(2);
  });

  it('counts a keycap sequence as two columns', () => {
    expect(visibleWidth('1️⃣')).toBe(2);
  });

  it('measures mixed styled multilingual text', () => {
    // "err: " is 5, the ideographs are 2 each, the escapes are 0.
    expect(visibleWidth('\x1b[31merr: \x1b[0m内部')).toBe(9);
  });

  it('refuses multi-line input instead of guessing which line to measure', () => {
    let caught: unknown;
    try {
      visibleWidth('ab\ncd');
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(AnsiWrapError);
    expect((caught as AnsiWrapError).code).toBe('MULTILINE_MEASURE');
  });

  it('rejects non-string input', () => {
    let caught: unknown;
    try {
      visibleWidth(null as unknown as string);
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(AnsiWrapError);
    expect((caught as AnsiWrapError).code).toBe('INVALID_ARGUMENT');
  });

  it('validates escape sequences even though they measure zero', () => {
    let caught: unknown;
    try {
      visibleWidth('\x1b[31');
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(AnsiWrapError);
    expect((caught as AnsiWrapError).code).toBe('MALFORMED_ESCAPE');
  });
});
