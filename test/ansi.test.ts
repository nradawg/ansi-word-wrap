import { describe, expect, it } from 'vitest';
import { AnsiWrapError, wrapAnsi } from '../src/index.js';

const RED = '\x1b[31m';
const GREEN = '\x1b[32m';
const RED_BG = '\x1b[41m';
const BOLD = '\x1b[1m';
const RESET = '\x1b[0m';

describe('escape sequences cost zero columns', () => {
  it('does not count escape characters toward the width', () => {
    // "the quick" is 9 visible columns. Naive length-based wrapping sees
    // 9 + 5 escape chars = 14 and breaks after "the", or worse.
    expect(wrapAnsi(`${RED}the quick${RESET}`, 10)).toBe(`${RED}the quick${RESET}`);
  });

  it('returns already-fitting styled text byte for byte unchanged', () => {
    const input = `${RED}ab${RESET}`;
    expect(wrapAnsi(input, 10)).toBe(input);
  });
});

describe('style carryover across breaks', () => {
  it('closes and reopens a foreground color at a soft break', () => {
    expect(wrapAnsi(`${RED}the quick brown fox${RESET}`, 10)).toBe(
      `${RED}the quick${RESET}\n${RED}brown fox${RESET}`,
    );
  });

  it('closes a background color before the newline so it cannot paint the next row', () => {
    expect(wrapAnsi(`${RED_BG}abc def${RESET}`, 3)).toBe(`${RED_BG}abc${RESET}\n${RED_BG}def${RESET}`);
  });

  it('carries styles across newlines the input already contained', () => {
    expect(wrapAnsi(`${GREEN}ab\ncd${RESET}`, 5)).toBe(`${GREEN}ab${RESET}\n${GREEN}cd${RESET}`);
  });

  it('every line with active style ends with a reset, so padding appended to any line is unstyled', () => {
    const out = wrapAnsi(`${RED_BG}one two three four${RESET}`, 5);
    for (const line of out.split('\n')) {
      expect(line.endsWith(RESET)).toBe(true);
    }
  });

  it('reopens multiple styles in the order they were applied', () => {
    expect(wrapAnsi(`${BOLD}${RED}ab cd`, 2)).toBe(`${BOLD}${RED}ab${RESET}\n${BOLD}${RED}cd`);
  });

  it('reopens a combined parameter list as its individual slots', () => {
    expect(wrapAnsi('\x1b[1;31mab cd', 2)).toBe(`\x1b[1;31mab${RESET}\n${BOLD}${RED}cd`);
  });

  it('reopens 256-color sequences exactly', () => {
    expect(wrapAnsi('\x1b[38;5;196mab cd', 2)).toBe(`\x1b[38;5;196mab${RESET}\n\x1b[38;5;196mcd`);
  });

  it('reopens truecolor sequences exactly', () => {
    expect(wrapAnsi('\x1b[48;2;10;20;30mab cd', 2)).toBe(
      `\x1b[48;2;10;20;30mab${RESET}\n\x1b[48;2;10;20;30mcd`,
    );
  });

  it('reopens colon-form underline styles', () => {
    expect(wrapAnsi('\x1b[4:3mab cd', 2)).toBe(`\x1b[4:3mab${RESET}\n\x1b[4:3mcd`);
  });

  it('reopens underline color set via 58', () => {
    expect(wrapAnsi('\x1b[4m\x1b[58;5;100mab cd', 2)).toBe(
      `\x1b[4m\x1b[58;5;100mab${RESET}\n\x1b[4m\x1b[58;5;100mcd`,
    );
  });

  it('does not reopen a style the input closed before the break', () => {
    expect(wrapAnsi(`${RED}red${RESET} plain word`, 6)).toBe(`${RED}red${RESET}\nplain\nword`);
  });

  it('reopens only the latest color when the input overwrote it', () => {
    const out = wrapAnsi(`${RED}${GREEN}ab cd`, 2);
    expect(out).toBe(`${RED}${GREEN}ab${RESET}\n${GREEN}cd`);
    // The overwritten red must not resurface on the continuation line.
    expect(out.indexOf(RED)).toBe(out.lastIndexOf(RED));
  });

  it('carries a color change that happens mid-word across the following break', () => {
    expect(wrapAnsi(`ab${RED}cdef`, 4)).toBe(`ab${RED}cd${RESET}\n${RED}ef`);
  });

  it('emits a style change landing exactly on the wrap point after the break, not before', () => {
    // The naive fix emits the color, then resets it for the break, then
    // reopens it: the first line ends with a dead open-reset pair.
    const out = wrapAnsi(`abcd${RED}efgh`, 4);
    expect(out).toBe(`abcd\n${RED}efgh`);
    expect(out).not.toContain(`${RED}${RESET}`);
  });

  it('treats a bare \\x1b[m as a full reset', () => {
    expect(wrapAnsi(`${RED}a\x1b[mb cd`, 2)).toBe(`${RED}a\x1b[mb\ncd`);
  });

  it('knows that SGR 22 clears both bold and dim, so nothing reopens', () => {
    expect(wrapAnsi('\x1b[1;2mab\x1b[22mcd ef', 4)).toBe('\x1b[1;2mab\x1b[22mcd\nef');
  });

  it('knows that SGR 39 clears only the foreground', () => {
    expect(wrapAnsi(`${RED}ab\x1b[39mcd ef`, 2)).toBe(`${RED}ab${RESET}\ncd\nef`);
  });

  it('paints a space written after a color change and not one written before', () => {
    expect(wrapAnsi(`a${RED} b`, 5)).toBe(`a${RED} b`);
    expect(wrapAnsi(`a ${RED}b`, 5)).toBe(`a ${RED}b`);
  });

  it('leaves the terminal in the same SGR state the input would have left it', () => {
    // The input ends with red still open across a trailing newline; the
    // output closes it at the break (so the newline is safe) and reopens
    // it at the end, exactly restoring the input's final state.
    expect(wrapAnsi(`${RED}ab\n`, 5)).toBe(`${RED}ab${RESET}\n${RED}`);
  });

  it('does not append a reset the input never had', () => {
    expect(wrapAnsi(`${RED}ab`, 5)).toBe(`${RED}ab`);
  });
});

describe('styled wide characters', () => {
  it('handles color plus East Asian width in the same break', () => {
    expect(wrapAnsi(`${RED}エラーです${RESET}`, 4)).toBe(
      `${RED}エラ${RESET}\n${RED}ーで${RESET}\n${RED}す${RESET}`,
    );
  });
});

describe('refusals', () => {
  function codeOf(fn: () => unknown): string {
    try {
      fn();
    } catch (e) {
      expect(e).toBeInstanceOf(AnsiWrapError);
      return (e as AnsiWrapError).code;
    }
    return expect.unreachable('expected the call to throw') as never;
  }

  it('refuses cursor movement sequences, which break column arithmetic', () => {
    expect(codeOf(() => wrapAnsi('\x1b[2Afoo', 10))).toBe('UNSUPPORTED_ESCAPE');
  });

  it('refuses erase-line sequences', () => {
    expect(codeOf(() => wrapAnsi('\x1b[2Kfoo', 10))).toBe('UNSUPPORTED_ESCAPE');
  });

  it('refuses OSC hyperlink sequences', () => {
    expect(codeOf(() => wrapAnsi('\x1b]8;;https://example.invalid\x07text', 10))).toBe(
      'UNSUPPORTED_ESCAPE',
    );
  });

  it('refuses an escape sequence truncated by the end of input', () => {
    expect(codeOf(() => wrapAnsi('\x1b[31', 10))).toBe('MALFORMED_ESCAPE');
  });

  it('refuses a bare trailing escape character', () => {
    expect(codeOf(() => wrapAnsi('red\x1b', 10))).toBe('MALFORMED_ESCAPE');
  });

  it('refuses an escape sequence interrupted by a newline', () => {
    expect(codeOf(() => wrapAnsi('\x1b[3\nx', 10))).toBe('MALFORMED_ESCAPE');
  });

  it('refuses SGR codes it cannot carry across a break', () => {
    // 51 (framed) is valid SGR but unmodeled; silently dropping it at a
    // break would change rendering, so it is refused up front.
    expect(codeOf(() => wrapAnsi('\x1b[51mfoo', 10))).toBe('UNSUPPORTED_SGR');
  });

  it('refuses a 256-color sequence missing its palette index', () => {
    expect(codeOf(() => wrapAnsi('\x1b[38;5mfoo', 10))).toBe('MALFORMED_SGR');
  });

  it('refuses a truecolor sequence missing a channel', () => {
    expect(codeOf(() => wrapAnsi('\x1b[38;2;255;0mfoo', 10))).toBe('MALFORMED_SGR');
  });

  it('refuses color channels outside 0-255', () => {
    expect(codeOf(() => wrapAnsi('\x1b[38;2;300;0;0mfoo', 10))).toBe('MALFORMED_SGR');
  });

  it('refuses extended color without a mode argument', () => {
    expect(codeOf(() => wrapAnsi('\x1b[38mfoo', 10))).toBe('MALFORMED_SGR');
  });

  it('refuses tabs, whose width depends on terminal tab stops', () => {
    expect(codeOf(() => wrapAnsi('a\tb', 10))).toBe('UNSUPPORTED_CONTROL');
  });

  it('names the tab problem and the fix in the message', () => {
    try {
      wrapAnsi('a\tb', 10);
      expect.unreachable('tab input must throw');
    } catch (e) {
      expect((e as AnsiWrapError).message).toMatch(/tab stop/);
      expect((e as AnsiWrapError).message).toMatch(/index 1/);
    }
  });

  it('refuses carriage returns and points at CRLF conversion', () => {
    try {
      wrapAnsi('a\r\nb', 10);
      expect.unreachable('CR input must throw');
    } catch (e) {
      expect((e as AnsiWrapError).code).toBe('UNSUPPORTED_CONTROL');
      expect((e as AnsiWrapError).message).toMatch(/CRLF/);
    }
  });

  it('refuses C0 controls like backspace', () => {
    expect(codeOf(() => wrapAnsi('a\bb', 10))).toBe('UNSUPPORTED_CONTROL');
  });

  it('refuses DEL', () => {
    expect(codeOf(() => wrapAnsi('a\x7fb', 10))).toBe('UNSUPPORTED_CONTROL');
  });

  it('refuses C1 controls', () => {
    expect(codeOf(() => wrapAnsi('ab', 10))).toBe('UNSUPPORTED_CONTROL');
  });
});
