// =============================================================================
// Terminal column width — used by the startup/error guidance copy (and its
// tests) to prove every line fits an 80-column console.
//
// Terminal cells, not UTF-16 code units: a CJK character occupies two columns,
// so "40 Chinese characters" is already at the limit. Dependency-free on
// purpose (no string-width package) — the only characters our copy uses are
// ASCII, CJK, CJK punctuation and a handful of narrow symbols (✕ · → ⚠).
// =============================================================================

/** East-Asian Wide / Fullwidth blocks we actually emit. */
function isWideCodePoint(cp: number): boolean {
  return (
    (cp >= 0x1100 && cp <= 0x115f) || // Hangul Jamo
    (cp >= 0x2e80 && cp <= 0xa4cf) || // CJK radicals … Yi (incl. 。、「」)
    (cp >= 0xac00 && cp <= 0xd7a3) || // Hangul syllables
    (cp >= 0xf900 && cp <= 0xfaff) || // CJK compatibility ideographs
    (cp >= 0xfe10 && cp <= 0xfe19) || // vertical forms
    (cp >= 0xfe30 && cp <= 0xfe6f) || // CJK compatibility forms
    (cp >= 0xff00 && cp <= 0xff60) || // fullwidth forms （），：！
    (cp >= 0xffe0 && cp <= 0xffe6)
  );
}

/** Columns `text` occupies in a terminal (CJK = 2, everything else = 1). */
export function displayWidth(text: string): number {
  let width = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0;
    width += isWideCodePoint(cp) ? 2 : 1;
  }
  return width;
}
