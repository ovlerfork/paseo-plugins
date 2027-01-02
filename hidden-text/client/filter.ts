// Whose texts a list shows, and what it says about the ones it leaves out.
import type { Origin } from "../shared/rpc";

export type Whose = "all" | "claude" | "yours";

const mine = (origin: Origin) => origin === "yours" || origin === "hook" || origin === "extension";
export const kept = (origin: Origin, whose: Whose) => whose === "all" || (whose === "yours") === mine(origin);

/** What to say above a list of `total` texts of which the filter shows `shown`; null when it says nothing. */
export function filterNote(total: number, shown: number, whose: Whose) {
  if (shown === total) return null;
  const other = whose === "claude" ? "你的和你装的" : "Claude Code 的";
  return `共 ${total} 段，这里显示 ${shown} 段。另外 ${total - shown} 段属于“${other}”，切过去或选“全部”可见。`;
}
