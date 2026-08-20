import { describe, expect, it } from 'vitest';
import { visibleWidth, wrapAnsi } from '../src/index.js';

const SGR = /\x1b\[[0-9;:]*m/g;
const strip = (s: string) => s.replace(SGR, '');

/**
 * A grab bag of the shapes that break naive wrappers: styles opening and
 * closing mid-word, wide characters, emoji, combined parameters, nested
 * input newlines, indentation.
 */
const CORPUS = [
  'plain words of assorted lengths accumulate here',
  '\x1b[31mred words\x1b[0m and plain words and \x1b[1;44mbold on blue\x1b[0m tail',
  'log: \x1b[41m内部エラーが発生した\x1b[0m code 500 retry',
  'mixed \x1b[38;5;208mエラー\x1b[0m emoji \u{1f525}\u{1f525} flags \u{1f1fa}\u{1f1f8} done',
  '  indented first line\nsecond \x1b[32mgreen line\x1b[0m here\n\nlast',
  'unclosed \x1b[35mstyle runs to the end of input',
];

const WIDTHS = [2, 3, 4, 5, 7, 10, 13, 21, 80];

describe('invariants across the corpus at every width', () => {
  it('no output line is ever wider than the requested width', () => {
    for (const input of CORPUS) {
      for (const width of WIDTHS) {
        const out = wrapAnsi(input, width);
        for (const line of out.split('\n')) {
          expect(visibleWidth(line), `width ${width} input ${JSON.stringify(input)}`).toBeLessThanOrEqual(width);
        }
      }
    }
  });

  it('every escape character in the output begins a complete SGR sequence', () => {
    for (const input of CORPUS) {
      for (const width of WIDTHS) {
        expect(strip(wrapAnsi(input, width))).not.toContain('\x1b');
      }
    }
  });

  it('no visible character is ever lost or duplicated', () => {
    // Spaces are legitimately consumed at wrap points and newlines are
    // legitimately introduced, so the comparison ignores both; everything
    // else must survive exactly.
    const essence = (s: string) => strip(s).replace(/[ \n]/g, '');
    for (const input of CORPUS) {
      for (const width of WIDTHS) {
        expect(essence(wrapAnsi(input, width))).toBe(essence(input));
      }
    }
  });

  it('wrapping is idempotent: re-wrapping its own output changes nothing', () => {
    // The output's breaks are all input newlines on the second pass, and
    // every line already fits, so a second wrap must be a fixed point.
    // This catches close/reopen sequences that would themselves confuse
    // the tokenizer or shift the column accounting.
    for (const input of CORPUS) {
      for (const width of WIDTHS) {
        const once = wrapAnsi(input, width);
        expect(wrapAnsi(once, width)).toBe(once);
      }
    }
  });
});
