# ansi-word-wrap

Wrap terminal text to a column width while keeping ANSI colors intact and counting East Asian wide characters as two columns.

```ts
import { wrapAnsi, visibleWidth } from 'ansi-word-wrap';

const wrapped = wrapAnsi('\x1b[31mthe quick brown fox\x1b[0m', 10);
// '\x1b[31mthe quick\x1b[0m\n\x1b[31mbrown fox\x1b[0m'

visibleWidth('\x1b[31mエラー\x1b[0m'); // 6, not 14
```

Zero runtime dependencies. Node 18 or later.

## The naive version is three lines and wrong three ways

Measure with `s.length`, slice at an index, join with `\n`:

```ts
for (let i = 0; i < s.length; i += width) lines.push(s.slice(i, i + width));
```

Each of these failures ships regularly, because each one is invisible until a real terminal renders the output:

**1. Escape characters are counted as visible columns.** `\x1b[31m` is five characters and zero columns. The naive wrapper budgets five columns for it and breaks a 10-column string that fits comfortably in 15.

**2. The slice lands inside an escape.** Cutting `\x1b[31m` after three characters emits `\x1b[3` at one line end and a literal `1m` at the next line start. The terminal eats the broken sequence and prints `1m` as text glued to your content. Worse, `strip-ansi` style regexes only match complete sequences, so the corpse cannot even be cleaned up afterward.

**3. Wide characters are counted as one column.** `エラー` is three characters and six columns. A "4-column" line of naive output holds eight visible columns of katakana and destroys every table drawn around it.

There is a fourth failure that survives even wrappers that fix the first three, and it is the reason this library exists.

## Style carryover: the bug your snapshot tests cannot see

A terminal does not scope styles to a line. `\x1b[41m` (red background) stays active across `\n`, into the next row, into any padding a layout engine adds there, and eventually into the shell prompt. So a wrapper that breaks a line mid-highlight with a bare `\n` produces output where the highlight paints everything that follows the break.

The trap is that snapshot tests almost always strip ANSI before comparing, and the stripped output of the leaky wrapper is **identical** to the stripped output of the correct one. The suite stays green through the exact failure users see. `test/naive.test.ts` demonstrates this with a literal strip-and-compare.

Correct output follows a break protocol at every emitted newline:

```
\x1b[41mwrapped\x1b[0m        <- close everything that is open
\x1b[41mhighlight\x1b[0m      <- reopen the exact state, then continue
```

`wrapAnsi` guarantees three invariants, and the tests check them directly:

1. Every output line is at most `width` visible columns.
2. No escape sequence and no grapheme cluster is ever cut.
3. Every emitted newline closes the styles open in the output and reopens the logically active styles before the next visible character. The wrapped output leaves the terminal in exactly the SGR state the unwrapped input would have left it.

Invariant 3 has consequences worth knowing: every output line is self-contained (you can pad it, prefix it with a timestamp, or print it alone without bleeding color), and a style the input left open at its end is still open at the output's end, because closing it would change what the author wrote.

## How the internals attack it

**Tokenize first, never index.** `src/tokenize.ts` parses the input into three kinds of atoms: complete SGR sequences, grapheme clusters (via `Intl.Segmenter`, so flags and ZWJ emoji are single atoms), and spaces. Escapes are recognized by CSI grammar (parameter bytes, then a final byte), not by searching for `m`, so `\x1b[31` followed by plain text is detected as truncated instead of swallowing text into the escape. All layout decisions happen on atoms; an index into the raw string is never used again, which makes failure 2 structurally impossible.

**Measure in columns, not characters.** `src/width.ts` implements the wcwidth model: each cluster is 0, 1, or 2 columns. Wide is the Unicode East Asian Wide and Fullwidth ranges plus `\p{Emoji_Presentation}` (the engine's own tables, so new emoji do not rot a hand-copied list). Combining marks, zero width joiners, and format controls are 0. Cluster rules handle the shapes where summing code point widths is wrong: a ZWJ family renders as one two-column glyph, a skin tone modifier recolors instead of adding, VS16 forces a one-column symbol to two.

**Model SGR state, do not scan for it.** `src/sgr.ts` is a state machine with one slot per independently resettable style. It knows that `0` clears everything, `39` clears only the foreground, `22` clears bold and dim together, and that `38;5;n` and `38;2;r;g;b` consume their arguments from the following parameters. Each slot stores the exact parameter string that set it, so reopening replays what the author wrote. The wrapper additionally tracks the output's emitted state separately from the logical state: if the author's reset is still sitting in a queue when a break happens, the break protocol must be decided by what a terminal replaying the output has actually seen.

**Defer what the break might consume.** Spaces and style changes between words are queued, in input order, until the next word's fit decision. A space run landing on a wrap point is the separator the wrap consumed; a color change landing exactly on a wrap point is emitted after the break, not opened and immediately reset before it. Input order in the queue is what keeps a space written before a color change unpainted and one written after it painted.

## Refusals

The module throws `AnsiWrapError` (with a stable `code` property to branch on) rather than guess:

| code | trigger |
| --- | --- |
| `UNSUPPORTED_CONTROL` | tabs (width depends on tab stops), carriage returns (convert CRLF to LF first), other C0/C1 controls |
| `UNSUPPORTED_ESCAPE` | cursor movement, erase, OSC hyperlinks: anything that relocates output and breaks column arithmetic |
| `MALFORMED_ESCAPE` | input truncated mid-sequence, the corruption this module exists to prevent |
| `UNSUPPORTED_SGR` | valid but unmodeled SGR codes that could not be faithfully reopened after a break |
| `MALFORMED_SGR` | `38;5` without an index, color channels outside 0-255 |
| `WIDE_CHAR_DOES_NOT_FIT` | a two-column character at `width: 1`, where no correct output exists |
| `WORD_TOO_WIDE` | a word wider than `width` under `longWords: 'error'` |
| `MULTILINE_MEASURE` | `visibleWidth` on multi-line text, which has no single width |
| `INVALID_ARGUMENT` | non-string text, non-positive-integer width |

Every message says what was found, why it cannot be handled correctly, and what to do instead.

## API

```ts
wrapAnsi(text: string, width: number, options?: { longWords?: 'break' | 'error' }): string
visibleWidth(text: string): number
```

`longWords: 'break'` (the default) splits a word wider than `width` at cluster boundaries, filling the remainder of the current line first. A two-column character that would straddle the boundary moves wholly to the next line, leaving the line one column short, because the alternative is a glyph cut in half.

Other behavior worth knowing: input newlines are preserved and get the same close/reopen protocol as introduced breaks; leading indentation is preserved (it is content, not separator); separator spaces at a wrap point are consumed; trailing spaces before an input newline are kept up to the width.

## Known limitations

- **Ambiguous-width characters are one column.** East Asian Ambiguous characters (box drawing, some Greek and Cyrillic) render two columns wide in some legacy CJK terminal configurations. This module always counts them as one, matching modern terminal defaults. There is no option for the legacy behavior.
- **Emoji width follows the standard, not every terminal.** Terminals disagree about ZWJ sequences and VS16; this module implements the Unicode-recommended widths (one glyph, two columns), which matches modern iTerm2, kitty, and WezTerm, but old terminals may render differently than measured.
- **Only SGR is supported.** Hyperlink escapes (OSC 8) are refused rather than carried. Wrapping hyperlinked text would require reopening the link on every continuation line; it is not implemented.
- **No hyphenation and no locale-aware line breaking.** Breaks happen at ASCII spaces and, for long words, between grapheme clusters. CJK text with no spaces is treated as one long word (it wraps at the column limit, which is normal for CJK, but no kinsoku shori rules are applied).
- **A style open across a trailing newline with nothing after it stays closed.** The break protocol closes it and there is no following visible character to trigger the reopen, so the reopen sequence lands at the very end of the output instead (see invariant 3).

## Tests

```
npx vitest run
```

107 tests. `test/naive.test.ts` contains the adversarial suite: it implements the naive wrapper and demonstrates each corruption on real input, including the strip-and-compare snapshot trap. `test/invariants.test.ts` sweeps a corpus of pathological inputs across widths 2 through 80 and checks the three invariants plus idempotency (re-wrapping wrapped output is a fixed point).

## License

MIT
