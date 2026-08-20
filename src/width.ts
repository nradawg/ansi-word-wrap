/**
 * Column width measurement for terminal cells.
 *
 * The reason this file exists at all: `s.length` counts UTF-16 code units,
 * and a terminal does not. "エラー" is 3 code units long and occupies 6
 * columns; "é" is 2 code units and occupies 1. Any wrapper that
 * measures with `.length` builds lines that are the wrong physical width,
 * and the failure is invisible in tests that never render to a terminal.
 *
 * The model here is the one terminals themselves use (wcwidth): every
 * grapheme cluster occupies 0, 1, or 2 columns. Two-column characters are
 * the East Asian Wide and Fullwidth categories from Unicode's
 * EastAsianWidth.txt, plus emoji with default emoji presentation.
 */

/**
 * Ranges of code points with East_Asian_Width of Wide (W) or Fullwidth (F),
 * merged where adjacent. Derived from Unicode 15 EastAsianWidth.txt.
 *
 * Emoji blocks are deliberately absent from this table even though many of
 * them are EAW=W: they are covered by the Emoji_Presentation regex below,
 * which is maintained by the JS engine's Unicode tables and stays correct
 * as emoji are added, where a hand-copied range table would silently rot.
 */
const WIDE_RANGES: ReadonlyArray<readonly [number, number]> = [
  [0x1100, 0x115f], // Hangul Jamo leading consonants
  [0x2329, 0x232a], // angle brackets treated as wide since DEC days
  [0x2e80, 0x2e99],
  [0x2e9b, 0x2ef3], // CJK Radicals Supplement
  [0x2f00, 0x2fd5], // Kangxi Radicals
  [0x2ff0, 0x2ffb], // Ideographic Description Characters
  [0x3000, 0x303e], // CJK punctuation, ideographic space
  [0x3041, 0x3096], // Hiragana
  [0x3099, 0x30ff], // combining kana marks, Katakana
  [0x3105, 0x312f], // Bopomofo
  [0x3131, 0x318e], // Hangul Compatibility Jamo
  [0x3190, 0x31e3],
  [0x31f0, 0x321e],
  [0x3220, 0x3247],
  [0x3250, 0x4dbf], // Enclosed CJK, CJK Extension A
  [0x4e00, 0xa48c], // CJK Unified Ideographs, Yi Syllables
  [0xa490, 0xa4c6], // Yi Radicals
  [0xa960, 0xa97c], // Hangul Jamo Extended-A
  [0xac00, 0xd7a3], // Hangul Syllables
  [0xf900, 0xfaff], // CJK Compatibility Ideographs
  [0xfe10, 0xfe19], // Vertical forms
  [0xfe30, 0xfe52],
  [0xfe54, 0xfe66],
  [0xfe68, 0xfe6b], // CJK Compatibility Forms, small forms
  [0xff01, 0xff60], // Fullwidth forms
  [0xffe0, 0xffe6], // Fullwidth signs
  [0x16fe0, 0x16fe4],
  [0x16ff0, 0x16ff1],
  [0x17000, 0x187f7], // Tangut
  [0x18800, 0x18cd5],
  [0x18d00, 0x18d08],
  [0x1aff0, 0x1aff3],
  [0x1aff5, 0x1affb],
  [0x1affd, 0x1affe],
  [0x1b000, 0x1b122], // Kana Supplement and Extended
  [0x1b132, 0x1b132],
  [0x1b150, 0x1b152],
  [0x1b155, 0x1b155],
  [0x1b164, 0x1b167],
  [0x1b170, 0x1b2fb], // Nushu
  [0x20000, 0x2fffd], // CJK Extensions B onward
  [0x30000, 0x3fffd],
];

/**
 * Emoji that render as color pictographs by default occupy two cells in
 * every terminal that renders them at all. Emoji_Presentation is a binary
 * Unicode property, so the engine's own tables answer this; no hand-rolled
 * range list to fall out of date.
 */
const EMOJI_PRESENTATION = /^\p{Emoji_Presentation}$/u;

/**
 * Zero-column code points: nonspacing and enclosing combining marks render
 * inside the cell of their base character, and format controls (zero width
 * joiner, zero width space, directional marks) render as nothing.
 *
 * Spacing combining marks (category Mc) are intentionally NOT here: a
 * Devanagari matra takes its own column.
 */
const ZERO_WIDTH = /^[\p{Mn}\p{Me}\p{Cf}]$/u;

/**
 * Hangul Jamo medial vowels and final consonants compose into the cell of
 * the preceding leading consonant, so they contribute no width of their
 * own. They are not combining marks by general category, which is why the
 * ZERO_WIDTH regex cannot catch them.
 */
const HANGUL_JAMO_TRAILING: ReadonlyArray<readonly [number, number]> = [
  [0x1160, 0x11ff],
  [0xd7b0, 0xd7ff],
];

function inRanges(cp: number, ranges: ReadonlyArray<readonly [number, number]>): boolean {
  let lo = 0;
  let hi = ranges.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const range = ranges[mid];
    if (range === undefined) break; // unreachable, but noUncheckedIndexedAccess cannot know that
    if (cp < range[0]) hi = mid - 1;
    else if (cp > range[1]) lo = mid + 1;
    else return true;
  }
  return false;
}

/**
 * Width in terminal columns of a single code point.
 *
 * Callers must have rejected control characters already; this function
 * assumes it is looking at something a terminal would actually print.
 */
export function codePointWidth(cp: number): 0 | 1 | 2 {
  const char = String.fromCodePoint(cp);
  if (ZERO_WIDTH.test(char)) return 0;
  if (inRanges(cp, HANGUL_JAMO_TRAILING)) return 0;
  if (inRanges(cp, WIDE_RANGES)) return 2;
  if (EMOJI_PRESENTATION.test(char)) return 2;
  return 1;
}

const VARIATION_SELECTOR_16 = 0xfe0f;
const ZERO_WIDTH_JOINER = 0x200d;
const EMOJI_MODIFIER_FIRST = 0x1f3fb; // skin tone modifiers
const EMOJI_MODIFIER_LAST = 0x1f3ff;

/**
 * Width in terminal columns of one grapheme cluster, as produced by
 * Intl.Segmenter.
 *
 * A cluster is the unit a terminal treats as one glyph, so it is also the
 * unit this module refuses to break. Three cluster shapes need rules
 * beyond "sum the code point widths":
 *
 *   ZWJ sequences (family emoji, professions): the joined pieces render as
 *   ONE glyph, so the cluster is as wide as its first piece, not the sum.
 *   Summing would report a family of four as 8 columns wide.
 *
 *   VS16 (U+FE0F): forces emoji presentation on a character that defaults
 *   to a one-column text glyph, which makes it two columns wide.
 *
 *   Skin tone modifiers: they are EAW=Wide on their own, but inside a
 *   cluster they recolor the base glyph instead of adding one, so they
 *   contribute nothing after the first code point.
 */
export function clusterWidth(cluster: string): 0 | 1 | 2 {
  let first = -1;
  let firstWidth: 0 | 1 | 2 = 0;
  let total = 0;
  let sawVs16 = false;

  for (const char of cluster) {
    const cp = char.codePointAt(0);
    if (cp === undefined) continue;
    if (first === -1) {
      first = cp;
      firstWidth = codePointWidth(cp);
      total = firstWidth;
      continue;
    }
    if (cp === ZERO_WIDTH_JOINER) {
      // Everything joined after this renders into the same glyph.
      return firstWidth === 0 ? (sawVs16 ? 2 : 0) : firstWidth;
    }
    if (cp === VARIATION_SELECTOR_16) {
      sawVs16 = true;
      continue;
    }
    if (cp >= EMOJI_MODIFIER_FIRST && cp <= EMOJI_MODIFIER_LAST) continue;
    total += codePointWidth(cp);
  }

  if (sawVs16 && total < 2) return 2;
  // One glyph never spans more than two cells, so a cluster that sums past
  // 2 (a flag is two regional indicators at 2 apiece) still renders as 2.
  if (total >= 2) return 2;
  return total as 0 | 1;
}
