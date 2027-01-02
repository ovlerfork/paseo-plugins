import type { DiffLine } from "../shared/rpc.ts";

const LIMIT = 4_000_000;
const AROUND = 2;

/** A line diff with the unchanged stretches folded away. */
export function diffLines(before: string, after: string): DiffLine[] {
  const a = before.split("\n");
  const b = after.split("\n");
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  const x = a.slice(start, a.length - end);
  const y = b.slice(start, b.length - end);
  const lines: DiffLine[] = a.slice(0, start).map((text) => ({ kind: "same", text }));
  if (x.length * y.length > LIMIT) {
    lines.push(...x.map((text) => ({ kind: "del" as const, text })), ...y.map((text) => ({ kind: "add" as const, text })));
  } else {
    // Longest common subsequence over the part that differs.
    const table = Array.from({ length: x.length + 1 }, () => new Uint32Array(y.length + 1));
    for (let i = x.length - 1; i >= 0; i--) {
      for (let j = y.length - 1; j >= 0; j--) table[i]![j] = x[i] === y[j] ? table[i + 1]![j + 1]! + 1 : Math.max(table[i + 1]![j]!, table[i]![j + 1]!);
    }
    for (let i = 0, j = 0; i < x.length || j < y.length;) {
      if (i < x.length && j < y.length && x[i] === y[j]) {
        lines.push({ kind: "same", text: x[i]! });
        i++;
        j++;
      } else if (j >= y.length || (i < x.length && table[i + 1]![j]! >= table[i]![j + 1]!)) lines.push({ kind: "del", text: x[i++]! });
      else lines.push({ kind: "add", text: y[j++]! });
    }
  }
  lines.push(...a.slice(a.length - end).map((text) => ({ kind: "same" as const, text })));
  return fold(lines);
}

function fold(lines: DiffLine[]) {
  const keep = Array.from({ length: lines.length }, () => false);
  lines.forEach((line, index) => {
    if (line.kind === "same") return;
    for (let i = Math.max(0, index - AROUND); i <= Math.min(lines.length - 1, index + AROUND); i++) keep[i] = true;
  });
  const out: DiffLine[] = [];
  for (let i = 0; i < lines.length;) {
    if (keep[i]) {
      out.push(lines[i++]!);
      continue;
    }
    let j = i;
    while (j < lines.length && !keep[j]) j++;
    out.push({ kind: "skip", text: `… ${j - i} 行相同 …` });
    i = j;
  }
  return out;
}
