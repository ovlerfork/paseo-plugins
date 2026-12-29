// Questions beyond one worktree's board: what the user was asked before in the
// same project, and which agents wait for an answer.
import { basename } from "node:path";
import type { Dashboard } from "../shared/dashboard.ts";
import { answerInWords, chosenOption, recipientsOf, unsent, type Question } from "../shared/questions.ts";
import { readAllQuestions, readProgress, readQuestions } from "./progress-file.ts";
import { matching } from "./question-search.ts";
import { listBoards, projectFolders } from "./store.ts";

// The board of a reference like "shop-1a2b3c4d/Q3". One on this worktree's own board is just "Q3".
export async function boardOf(ref: string): Promise<{ root: string; directory: string } | undefined> {
  return (await listBoards()).find((board) => basename(board.directory) === ref.split("/")[0]);
}

interface Asked {
  ref: string;
  question: Question;
}

// Every question ever asked in the project of `root`. `open` are those the user
// can still answer: only the latest run's, whoever asked in an earlier one is past it.
async function projectQuestions(root: string, directory: string): Promise<{ answered: Asked[]; open: Asked[] }> {
  const answered: Asked[] = [];
  const open: Asked[] = [];
  const answerable = new Set((await listBoards()).map((board) => board.directory));
  for (const folder of await projectFolders(root)) {
    const current = new Set(answerable.has(folder) ? (await readProgress(folder)).dashboard.questions.open.map(({ id }) => id) : []);
    for (const question of await readAllQuestions(folder)) {
      const ref = folder === directory ? question.id : `${basename(folder)}/${question.id}`;
      if (question.answer) answered.push({ ref, question });
      else if (current.has(question.id)) open.push({ ref, question });
    }
  }
  return { answered, open };
}

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();
const openLine = ({ ref, question }: Asked) => `  ${ref} ${question.title}: ${oneLine(question.question)}`;
const answeredLines = ({ ref, question }: Asked) =>
  `  ${ref} ${question.title} (${question.answer!.at.slice(0, 10)})\n    Asked: ${oneLine(question.question)}\n    Answer: ${settledAnswer(question)}`;

const SEARCH =
  'Search them with question find "<words>": the names and terms the question could have used, in other words than yours and in each language used in this project.';

// What `question ask` prints before it asks, so that a settled question never
// reaches the user: the answers closest to `text`, how to find the others, and
// what is open in the project. Empty when there is nothing.
export async function askedBefore(root: string, directory: string, agentId: string | undefined, text: string): Promise<string> {
  const { answered, open } = await projectQuestions(root, directory);
  // Asked in an earlier turn, or before its context was compacted.
  const isOwn = ({ question }: Asked) => question.askerId === agentId || (agentId !== undefined && question.followers.includes(agentId));
  const own = open.filter(isOwn);
  const others = open.filter((asked) => !isOwn(asked));
  const close = matching(answered, text);
  const left = answered.length - close.length;
  return [
    ...(own.length ? ["You have asked or follow these, and they wait for the user's answer. Don't ask them again.", ...own.map(openLine)] : []),
    ...(close.length ? ["The user has answered these in this project. If one settles your question, go by that answer.", ...close.map(answeredLines)] : []),
    ...(left
      ? [
          `The user has answered ${left} ${close.length ? "other " : ""}${left === 1 ? "question" : "questions"} in this project that ${left === 1 ? "shares" : "share"} few words with yours. One can still settle it. ${SEARCH}`,
        ]
      : []),
    ...(others.length
      ? [
          'These are open in this project. If one is the same question, run "question follow <reference>", and its answer comes to you too.',
          ...others.map(openLine),
        ]
      : []),
  ].join("\n");
}

// What `question find` prints.
export async function findAnswered(root: string, directory: string, text: string): Promise<string> {
  const { answered } = await projectQuestions(root, directory);
  const found = matching(answered, text);
  const left = answered.length - found.length;
  if (!answered.length) return "The user has answered no question in this project yet.";
  if (!found.length) return `None of the ${answered.length} questions the user has answered in this project has these words. Try others.`;
  return [...found.map(answeredLines), ...(left ? [`${left} more answered in this project. If none of these settles it, search with other words.`] : [])].join(
    "\n",
  );
}

function settledAnswer(question: Question): string {
  const { choice, words, edited } = question.answer!;
  const label = chosenOption(question)?.label;
  return oneLine(`${choice}${label ? `, ${label}` : ""}${words ? `${edited ? " Changed by the user to:" : ""} "${words}"` : ""}`);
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
