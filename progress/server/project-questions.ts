// Questions beyond one worktree's board: what the user was asked before in the
// same project, and which agents wait for an answer.
import { basename } from "node:path";
import type { Dashboard } from "../shared/dashboard.ts";
import { answerInWords, chosenOption, recipientsOf, unsent, type Question } from "../shared/questions.ts";
import { readAllQuestions, readProgress, readQuestions } from "./progress-file.ts";
import { listBoards, projectFolders } from "./store.ts";

// The board of a reference like "shop-1a2b3c4d/Q3". One on this worktree's own board is just "Q3".
export async function boardOf(ref: string): Promise<{ root: string; directory: string } | undefined> {
  return (await listBoards()).find((board) => basename(board.directory) === ref.split("/")[0]);
}

// What `question ask` prints below a new question: what the user has answered
// in this project, and what other agents have open there.
export async function askedBefore(root: string, directory: string, id: string, agentId: string | undefined): Promise<string> {
  const settled: string[] = [];
  const open: string[] = [];
  for (const folder of await projectFolders(root)) {
    const ref = (question: Question) => (folder === directory ? question.id : `${basename(folder)}/${question.id}`);
    // Only the latest run's: whoever asked in an earlier one is past it.
    const current = new Set((await readProgress(folder)).dashboard.questions.open.map((question) => question.id));
    for (const question of await readAllQuestions(folder)) {
      if (question.answer) settled.push(`  ${ref(question)} ${question.title}: ${settledAnswer(question)} (${question.answer.at.slice(0, 10)})`);
      else if (current.has(question.id) && question.askerId !== agentId)
        open.push(`  ${ref(question)} ${question.title}: ${question.question.replace(/\s+/g, " ")}`);
    }
  }
  return [
    ...(settled.length
      ? [`The user has answered these in this project. If one settles ${id}, withdraw it with "question remove ${id}" and go by that answer.`, ...settled]
      : []),
    ...(open.length
      ? [
          `These are open in this project. If one is the same question, withdraw ${id} and run "question follow <reference>", and its answer comes to you too.`,
          ...open,
        ]
      : []),
  ].join("\n");
}

function settledAnswer(question: Question): string {
  const { choice, words, edited } = question.answer!;
  const label = chosenOption(question)?.label;
  return `${choice}${label ? `, ${label}` : ""}${words ? `${edited ? " Changed by the user to:" : ""} "${words.replace(/\s+/g, " ")}"` : ""}`;
}

export function alreadyAnswered(question: Question): string {
  return `${question.id} is answered already. ${answerInWords(question)}`;
}

// The agents that asked or follow a question the user has not answered, and
// those the answer has not reached.
export async function waitingAgents(): Promise<string[]> {
  const waiting = new Set<string>();
  for (const { directory } of await listBoards()) {
    const { questions }: Dashboard = (await readProgress(directory)).dashboard;
    for (const question of questions.open) for (const agent of recipientsOf(question)) waiting.add(agent);
    for (const question of await readQuestions(directory)) for (const agent of unsent(question)) waiting.add(agent);
  }
  return [...waiting];
}
