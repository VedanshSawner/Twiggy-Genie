const SPELLING_VARIANTS: Record<string, string> = {
  // Negation
  nhi: "nahi",
  nahe: "nahi",
  nahii: "nahi",
  nai: "nahi",
  nako: "nahi",

  // Affirmation
  hn: "haan",
  han: "haan",
  ha: "haan",
  haa: "haan",
  hanji: "haan",
  haanji: "haan",

  // Allergen spelling variants
  mungfali: "moongfali",
  moongphali: "moongfali",
  mungphali: "moongfali",
  shengdana: "singdana",
  dudh: "doodh",
  gehun: "gehu",
  jheenga: "jhinga",
  badaam: "badam",
  kaaju: "kaju",
  akhrott: "akhrot",
  treenut: "tree_nut",
  treenuts: "tree_nut",
};

/**
 * Strips combining diacritics from Latin characters while preserving Devanagari
 * vowel signs and nukta/anusvara marks.
 */
function stripLatinAccents(text: string): string {
  return text.replace(/[\u00C0-\u024F]/g, (ch) =>
    ch.normalize("NFD").replace(/[\u0300-\u036f]/g, "")
  );
}

/**
 * Normalizes mixed English/Hinglish/Devanagari text:
 * - NFC normalize + lowercase
 * - strip Latin accents
 * - strip punctuation noise (keeping ASCII alphanumerics, Devanagari \u0900-\u097F, underscore, whitespace)
 * - collapse 3+ consecutive identical characters ("nahiii" -> "nahi")
 * - map common Roman Hindi spelling variants
 */
export function normalizeHinglishText(raw: string): string {
  if (!raw || typeof raw !== "string") return "";

  let text = stripLatinAccents(raw.normalize("NFC")).toLowerCase();
  // Replace punctuation noise with spaces while preserving Devanagari (\u0900-\u097F), ASCII alnum, underscore
  text = text.replace(/[^\p{L}\p{N}_\s\u0900-\u097F]/gu, " ");
  // Collapse 3+ repeated characters (e.g. "nahiii" -> "nahi", "haaaan" -> "haan")
  text = text.replace(/([\p{L}])\1{2,}/gu, "$1");
  text = text.replace(/\s+/g, " ").trim();
  if (!text) return "";

  const tokens = text.split(" ").map((tok) => SPELLING_VARIANTS[tok] ?? tok);
  return tokens.join(" ");
}

/**
 * Computes Levenshtein edit distance between two strings.
 */
export function editDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;

  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0]!;
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const temp = prev[j]!;
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      prev[j] = Math.min(prev[j]! + 1, prev[j - 1]! + 1, diag + cost);
      diag = temp;
    }
  }
  return prev[b.length]!;
}
