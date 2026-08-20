import { describe, expect, it } from 'vitest';
import { visibleWidth, wrapAnsi } from '../src/index.js';

/**
 * The implementation this library exists to replace: measure with
 * `.length`, slice at character indexes. It is reproduced here so the
 * tests can demonstrate, not just assert, each way it corrupts output;
 * every test in this file first shows the naive failure and then shows
 * that wrapAnsi does not share it.
 */
function naiveWrap(s: string, width: number): string {
  const lines: string[] = [];
  for (let i = 0; i < s.length; i += width) {
    lines.push(s.slice(i, i + width));
  }
  return lines.join('\n');
}

/** Matches only COMPLETE SGR sequences, like every strip-ansi helper. */
const SGR = /\x1b\[[0-9;:]*m/g;
const strip = (s: string) => s.replace(SGR, '');

const ESC = '\x1b';
const RED = '\x1b[31m';
const RED_BG = '\x1b[41m';
const RESET = '\x1b[0m';

describe('failure 1: escape characters counted as visible columns', () => {
  const input = `${RED}error text${RESET}`;

  it('naive: budgets columns for invisible bytes and breaks 10 columns of text at 15', () => {
    const naive = naiveWrap(input, 15);
    // 19 chars total, so naive breaks a string that is only 10 columns wide.
    expect(naive).toContain('\n');
  });

  it('wrapAnsi: 10 visible columns fit in 15, no break', () => {
    expect(wrapAnsi(input, 15)).toBe(input);
  });
});

describe('failure 2: slicing inside an escape sequence', () => {
  const input = `${RED}ABCDEFG${RESET}`;

  it('naive: emits half an escape at one line end and prints the rest as text', () => {
    const naive = naiveWrap(input, 4);
    const lines = naive.split('\n');
    // The first slice is "\x1b[31" : a line that ends mid-sequence.
    expect(lines[0]).toBe(`${ESC}[31`);
    // The "m" lands at the start of the next line, where the terminal
    // prints it as literal text glued to the content.
    expect(lines[1]?.startsWith('m')).toBe(true);
  });

  it('naive: strip-ansi cannot even remove the corpse, because it is not a complete sequence', () => {
    const naive = naiveWrap(input, 4);
    expect(strip(naive)).toContain(ESC);
  });

  it('wrapAnsi: every escape character in the output begins a complete SGR sequence', () => {
    const out = wrapAnsi(input, 4);
    expect(strip(out)).not.toContain(ESC);
  });

  it('wrapAnsi: every line is at most the requested visible width', () => {
    const out = wrapAnsi(input, 4);
    for (const line of out.split('\n')) {
      expect(visibleWidth(line)).toBeLessThanOrEqual(4);
    }
  });
});

describe('failure 3: East Asian wide characters counted as one column', () => {
  const input = 'エラーです';

  it('naive: puts 4 characters (8 columns) on a line meant to hold 4 columns', () => {
    const naive = naiveWrap(input, 4);
    const first = naive.split('\n')[0] ?? '';
    expect(visibleWidth(first)).toBe(8);
  });

  it('wrapAnsi: fits 2 characters per 4-column line', () => {
    expect(wrapAnsi(input, 4)).toBe('エラ\nーで\nす');
  });
});

describe('failure 4: style carryover across the break', () => {
  const input = `${RED_BG}wrapped highlight${RESET}`;

  it('naive: the first line ends with the background still open, painting the next row', () => {
    const naive = naiveWrap(input, 12);
    const first = naive.split('\n')[0] ?? '';
    // The line contains the open sequence and no reset: everything the
    // terminal prints after it, including padding and the next row, is
    // painted red until the reset finally arrives lines later.
    expect(first).toContain(RED_BG);
    expect(first).not.toContain(RESET);
  });

  it('wrapAnsi: closes the style before the newline and reopens it after', () => {
    expect(wrapAnsi(`${RED_BG}wrapped highlight${RESET}`, 12)).toBe(
      `${RED_BG}wrapped${RESET}\n${RED_BG}highlight${RESET}`,
    );
  });
});

describe('failure 5: snapshot tests that strip ANSI stay green through all of it', () => {
  it('a wrapper that leaks styles across breaks is strip-identical to the correct output', () => {
    const correct = wrapAnsi(`${RED}one two three${RESET}`, 7);
    // A "wrapper" that gets layout right but styling wrong: plain
    // newlines, no close, no reopen.
    const leaky = `${RED}one two\nthree${RESET}`;

    // The stripped comparison a snapshot test performs cannot tell them apart.
    expect(strip(leaky)).toBe(strip(correct));

    // The raw bytes are what the terminal executes, and they differ in
    // exactly the way that decides whether color bleeds into the next row.
    expect(correct).toBe(`${RED}one two${RESET}\n${RED}three${RESET}`);
    expect(leaky).not.toBe(correct);
  });

  it('so these tests compare raw output, escapes included', () => {
    // Meta-assertion documenting the policy: the expected values in this
    // suite contain escape bytes, and at least one guards each break.
    const out = wrapAnsi(`${RED}aa bb${RESET}`, 2);
    const lines = out.split('\n');
    expect(lines[0]?.endsWith(RESET)).toBe(true);
    expect(lines[1]?.startsWith(RED)).toBe(true);
  });
});
