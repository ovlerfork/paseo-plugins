// What leaves the progress file once a later run has started. The panel, the
// pills and the command read the whole file at every change and show only the
// latest run, so the runs before it go to a file beside it. progress-file.ts
// does the reading and writing.
import type { ParsedLine } from "../shared/dashboard.ts";
import { isQuestionEvent, recipientsOf, reduceQuestions, unsent } from "../shared/questions.ts";
import { recordedIn } from "./agents.ts";
import { heldIdLines, newestQuestionLine, removalOf } from "./cleared.ts";

export const EARLIER_NAME = /^earlier-.+\.jsonl$/;

export interface Leaving {
  // The progress file without the lines that leave.
  text: string;
  // The lines that leave, and the file they go to. The names sort in the order of the runs.
  lines: string;
  name: string;
}

// Null when all that is left of earlier runs is still needed: the questions
// that are open, that the latest run answered or withdrew, or whose answer has
// not reached its agent, what is recorded of those agents, and the line with the
// newest question id, because these ids go on from run to run.
export function withoutEarlierRuns(text: string, events: ParsedLine[]): Leaving | null {
  const start = events.findLast(({ event }) => event.type === "run.start");
  if (!start) return null;
  const all = events.map(({ event }) => event);
  const waiting = [...reduceQuestions(all).values()].filter((question) => !question.answer || unsent(question).length);
  const settledNow = events.flatMap(({ line, event }) => (line > start.line && isQuestionEvent(event) && event.type !== "question.delivery" ? [event.id] : []));
  const questions = new Set([...waiting.map(({ id }) => id), ...settledNow]);
  const agents = new Set(waiting.flatMap((question) => (question.answer ? unsent(question) : recipientsOf(question))));
  const recorded = recordedIn(all);
  // A set visits what is added to it on the way.
  for (const id of agents) {
    const parent = recorded.get(id)?.parent;
    if (parent) agents.add(parent);
  }
  const newest = newestQuestionLine(events);
  // The pairs that hold an id. The line itself was saved when the pair was made.
  const held = heldIdLines(events);

  const eventOn = new Map(events.map(({ line, event }) => [line, event]));
  const lines = text.split("\n");
  const stays: string[] = [];
  const leaves: string[] = [];
  let changed = false;
  for (const [index, raw] of lines.slice(0, start.line - 1).entries()) {
    const line = index + 1;
    const event = eventOn.get(line);
    const needed =
      event &&
      ((isQuestionEvent(event) && (questions.has(event.id) || (held.has(line) && event.id === newest?.event.id))) ||
        (event.type === "agent.record" && agents.has(event.id)));
    if (needed) {
      stays.push(raw);
      continue;
    }
    changed = true;
    if (!held.has(line) && raw.trim()) leaves.push(raw);
    if (newest?.line === line) stays.push(raw, JSON.stringify(removalOf(newest.event)));
  }
  if (!changed) return null;
  return {
    text: [...stays, ...lines.slice(start.line - 1)].join("\n"),
    lines: leaves.map((raw) => `${raw}\n`).join(""),
    name: `earlier-than-${start.event.ts.replace(/[:.]/g, "-")}.jsonl`,
  };
}
