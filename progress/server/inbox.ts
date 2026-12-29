// The questions of every worktree in one list, and the notification for each new one.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { PluginNotifications } from "@getpaseo/plugin/server";
import { onBoard, ticketHoldings, type Board } from "../shared/levels.ts";
import { unsent, type Question } from "../shared/questions.ts";
import type { InboxQuestion } from "../shared/rpc.ts";
import type { AgentRecord } from "./agents.ts";
import { followBoards } from "./board-changes.ts";
import { readBoards } from "./levels.ts";
import { readAllQuestions } from "./progress-file.ts";
import { receiverOf } from "./questions.ts";
import { findStore } from "./store.ts";
import { writeFileIn } from "./system.ts";

const place = ({ question }: InboxQuestion) => (question.state === "building" ? 1 : 0);

// Those an agent waits for come first, then those it builds its own pick for.
// Within each, the one asked first. `named` is there whatever became of it.
export async function readInbox(named: { board?: string; id?: string } = {}): Promise<InboxQuestion[]> {
  const { boards, agents } = await readBoards();
  const list = boards.flatMap((board) => {
    const { open, answered } = board.dashboard.questions;
    const undelivered = answered.filter((question) => unsent(question).some((recipient) => receiverOf(recipient, board.recorded)));
    return [...open, ...undelivered].map((question) => entryOf(board, question, agents));
  });
  if (named.id && !list.some(({ board, question }) => board === named.board && question.id === named.id)) {
    const board = boards.find(({ root }) => root === named.board);
    const question = board && (await readAllQuestions(findStore(board.root).directory)).find(({ id }) => id === named.id);
    if (question) list.push(entryOf(board, question, agents));
  }
  return list.toSorted((a, b) => place(a) - place(b) || Date.parse(a.question.askedAt) - Date.parse(b.question.askedAt));
}

function entryOf(board: Board, question: Question, agents: Map<string, AgentRecord>): InboxQuestion {
  const { tickets, run } = board.dashboard;
  const holdings = ticketHoldings(board.events, agents);
  const ticket =
    tickets.find(({ id }) => id === question.ticketId) ??
    tickets.findLast(({ id }) => question.askerId !== undefined && holdings.get(id)?.owner === question.askerId);
  const asker = agents.get(question.askerId ?? "");
  return {
    board: board.root,
    question,
    task: ticket?.title ?? run?.title ?? null,
    asker: asker ? { id: asker.id, title: asker.title, workspaceId: asker.workspaceId } : null,
  };
}

export function handleWatchInbox(named: { board?: string; id?: string }, { push }: { push(list: InboxQuestion[]): Promise<void> }): () => void {
  let last: string | undefined;
  return followBoards(async () => {
    const list = await readInbox(named);
    const next = JSON.stringify(list);
    if (next === last) return;
    await push(list);
    last = next;
  }, "send the open questions");
}

// When the last question the user was told of was asked. Those asked while the
// plugin was stopped are told when it starts.
const TOLD_NAME = "questions-told-until";

// Sends a notification for each question asked from now on. It opens that
// question; the client does that (see index.client.tsx). Paseo sends none while the user
// looks at the agent that asked, whose pill shows the question.
export async function startNotifying(notifications: PluginNotifications, folder: string): Promise<() => void> {
  let until = await readFile(join(folder, TOLD_NAME), "utf8").catch(() => "");
  if (!until) await writeFileIn(folder, TOLD_NAME, (until = new Date().toISOString()));
  const since = until;
  const told = new Set<string>();
  return followBoards(async () => {
    for (const { board, question, task, asker } of await readInbox()) {
      const key = onBoard(board, question.id);
      if (question.answer || question.askedAt <= since || told.has(key)) continue;
      const data = { board, id: question.id };
      const { status } = await notifications.send({
        title: question.title,
        body: [question.question, asker?.title ?? question.raisedBy ?? task].filter(Boolean).join("\n"),
        open: asker ? { type: "agent", agentId: asker.id } : { type: "screen", screenId: "questions", params: data },
        data,
      });
      // Too many at once. It goes out with the next change.
      if (status === "rate_limited") continue;
      told.add(key);
      if (question.askedAt > until) await writeFileIn(folder, TOLD_NAME, (until = question.askedAt));
    }
  }, "notify of new questions");
}
