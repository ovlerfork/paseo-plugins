// Picks out the sentences that forbid or limit something, by their words. This only
// chooses what the panel lists first: every text is shown whole whatever it says.
export const RESTRICTION_WORDS = [
  "don't",
  "do not",
  "never",
  "must not",
  "mustn't",
  "may not",
  "cannot",
  "can't",
  "refuse",
  "not allowed",
  "forbidden",
  "prohibit",
  "avoid",
  "instead of",
  "only when",
  "only if",
  "unless",
  "不要",
  "不得",
  "禁止",
  "不能",
  "拒绝",
];

const pattern = new RegExp(
  RESTRICTION_WORDS.map((word) => {
    const escaped = word.replace(/'/g, "['’]").replace(/ /g, "\\s+");
    return /^[a-z]/.test(word) ? `\\b${escaped}\\b` : escaped;
  }).join("|"),
  "i",
);

export function restrictions(text: string): string[] {
  if (!pattern.test(text)) return [];
  return text
    .split(/(?<=[.!?。！？])\s+|\n+/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => pattern.test(sentence));
}
