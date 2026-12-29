// Finds earlier questions by their words. A word counts for more the fewer
// questions have it, so names and terms decide and filler doesn't. Chinese has
// no spaces between words: every two neighbouring characters count as one.
import type { Question } from "../shared/questions.ts";

// A question is listed when it matches at least this well compared with the
// best one. Tried on 105 real questions of six boards, 50 of them asked again
// in other words: 0.3 listed the earlier one for 48, 0.5 for 45.
const SHARE_OF_BEST = 0.3;

function wordsOf(text: string): Set<string> {
  const words = new Set<string>();
  for (const [run] of text
    .normalize("NFKC")
    .toLowerCase()
    .matchAll(/\p{Script=Han}+|[^\P{L}\p{Script=Han}]+|\p{N}+/gu)) {
    if (/\p{Script=Han}/u.test(run) && run.length > 1) for (let i = 0; i < run.length - 1; i++) words.add(run.slice(i, i + 2));
    // "deploying", "deploys" and "deploy" are one word.
    else words.add(run.length > 4 ? run.replace(/^([a-z]+?)(?:ing|ed|es|s|e)$/, "$1") : run);
  }
  return words;
}

function textOf(question: Question): string {
  const { title, question: asked, options, background = "", answer } = question;
  return [title, asked, ...options.flatMap(({ label, consequence = "" }) => [label, consequence]), background, answer?.choice ?? "", answer?.words ?? ""].join(
    "\n",
  );
}

// Those of `past` that match `text`, the best first.
export function matching<T extends { question: Question }>(past: T[], text: string): T[] {
  const entries = past.map((entry) => ({ entry, words: wordsOf(textOf(entry.question)) }));
  const having = new Map<string, number>();
  for (const { words } of entries) for (const word of words) having.set(word, (having.get(word) ?? 0) + 1);
  const weight = (word: string) => Math.log(1 + (past.length - having.get(word)! + 0.5) / (having.get(word)! + 0.5)) ** 2;
  const sum = (words: Iterable<string>) => [...words].reduce((total, word) => total + weight(word), 0);
  const wanted = [...wordsOf(text)].filter((word) => having.has(word));
  const scored = entries
    // Divided by its own length, or long questions would match everything.
    .map(({ entry, words }) => ({ entry, score: sum(wanted.filter((word) => words.has(word))) / Math.sqrt(sum(words) || 1) }))
    .filter(({ score }) => score > 0)
    .toSorted((a, b) => b.score - a.score);
  return scored.filter(({ score }) => score >= SHARE_OF_BEST * scored[0].score).map(({ entry }) => entry);
}
