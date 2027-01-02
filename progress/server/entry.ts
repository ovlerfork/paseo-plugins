// The detail of one Activity feed line, read when the user opens it.
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { entryFacts, type EntryFacts, type EntryRef } from "../shared/entry.ts";
import type { EntryDetail } from "../shared/rpc.ts";
import { readAgents } from "./agents.ts";
import { readEvents, readRecorded, readRunWithCleared } from "./progress-file.ts";
import { boardRoot } from "./paths.ts";
import { lastSaid } from "./said.ts";
import { boardFolder, boardsRemovedSince } from "./store.ts";

// The folder that has the line: the worktree's board, or one moved aside since
// the line was written, as the board of a removed worktree is.
async function findLine(root: string, ref: EntryRef): Promise<{ facts: EntryFacts; directory: string } | null> {
  const folders = [await boardFolder(root), ...(await boardsRemovedSince(ref.at)).filter((board) => board.root === root).map((board) => board.directory)];
  for (const directory of folders) {
    const run = await readRunWithCleared(directory);
    // An open question carried over from an earlier run was asked there.
    const events = ref.kind === "asked" || ref.kind === "answered" ? [...(await readEvents(directory)), ...run] : run;
    const facts = entryFacts(events, ref);
    if (facts) return { facts, directory };
  }
  return null;
}

export async function handleGetEntry({ board, ...ref }: EntryRef & { board: string }, _context: PluginHandlerContext): Promise<EntryDetail> {
  // Two removed worktrees that had one path are told apart by a "#2" behind it.
  const found = await findLine(boardRoot(board.replace(/#\d+$/, "")), ref);
  if (!found) return { agent: null, changes: [], earlier: [], said: null };
  const { by, changes, earlier } = found.facts;
  const owners = changes.flatMap(({ field, from, to }) => (field === "owner" ? [from, to] : [])).filter((id) => typeof id === "string");
  let titles = new Map<string, string | null>();
  try {
    const agents = readAgents([...owners, ...(by ? [by] : [])], await readRecorded(found.directory));
    titles = new Map([...agents].map(([id, { title }]) => [id, title]));
  } catch {}
  const named = (value: string | number | undefined) => (typeof value === "string" ? (titles.get(value) ?? value) : value);
  return {
    agent: by ? { id: by, title: titles.get(by) ?? null } : null,
    changes: changes.map((change) => (change.field === "owner" ? { ...change, from: named(change.from), to: named(change.to) } : change)),
    earlier,
    said: by ? lastSaid(by, ref.at) : null,
  };
}
