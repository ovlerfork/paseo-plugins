// Which lines leave the progress file when finished and removed tickets are
// cleared from a run several agents share, and how a cleared ticket's lines go
// back in. progress-file.ts does the reading and writing.
import { isSettled, latestRun, reduceProgress, type ParsedLine } from "../shared/dashboard.ts";
import { EVENT_VERSION, type ProgressEvent } from "../shared/events.ts";
import { unsent } from "../shared/questions.ts";

export const CLEARED_NAME = /^cleared-.+\.jsonl$/;

// The file a run's cleared lines go to. Ticket ids restart with each run, so each has its own.
export function clearedFileName(run: ProgressEvent[]): string {
  const [start] = run;
  return `cleared-${start?.type === "run.start" ? start.ts.replace(/[:.]/g, "-") : "before-first-run"}.jsonl`;
}

// Every line about each ticket: its own, and those of the activity,
// deliverables, questions and blockers tagged to it.
function linesByTicket(run: ParsedLine[]): Map<string, ParsedLine[]> {
  const lines = new Map<string, ParsedLine[]>();
  const ticketOf = new Map<string, string>();
  for (const entry of run) {
    const { event } = entry;
    if (!("id" in event)) continue;
    const kind = event.type.split(".")[0];
    const item = `${kind} ${event.id}`;
    if ("ticket" in event && event.ticket) ticketOf.set(item, event.ticket);
    const ticket = kind === "ticket" ? event.id : ticketOf.get(item);
    if (!ticket) continue;
    if (!lines.has(ticket)) lines.set(ticket, []);
    lines.get(ticket)!.push(entry);
  }
  return lines;
}

const REMOVAL = {
  "ticket.add": "ticket.remove",
  "question.ask": "question.remove",
  "deliverable.add": "deliverable.remove",
  "activity.add": "activity.remove",
  "stuck.set": "stuck.clear",
} as const;

const numberOf = (id: string) => Number(id.slice(1));

export function removalOf(event: ProgressEvent) {
  return { v: EVENT_VERSION, ts: event.ts, type: REMOVAL[event.type as keyof typeof REMOVAL], id: (event as { id: string }).id };
}

// The line that handed out the id before `next`.
function lineBefore(next: string, type: keyof typeof REMOVAL, events: ParsedLine[]): ParsedLine | undefined {
  return events.findLast(({ event }) => event.type === type && numberOf(event.id) === numberOf(next) - 1);
}

export function newestQuestionLine(events: ParsedLine[]) {
  let newest: { line: number; event: Extract<ProgressEvent, { type: "question.ask" }> } | undefined;
  for (const { line, event } of events)
    if (event.type === "question.ask" && !(newest && numberOf(event.id) < numberOf(newest.event.id))) newest = { line, event };
  return newest;
}

// The line that handed out the newest id of each kind. New ids count up from
// these, so a cleared one stays in the file, followed by its removal.
function newestIdLines(events: ParsedLine[], currentRun: ParsedLine[], now: Date): ParsedLine[] {
  const { nextIds } = reduceProgress({ events, issues: [] }, now);
  return [
    lineBefore(nextIds.ticket, "ticket.add", currentRun),
    lineBefore(nextIds.question, "question.ask", events),
    lineBefore(nextIds.deliverable, "deliverable.add", currentRun),
    lineBefore(nextIds.activity, "activity.add", currentRun),
    lineBefore(nextIds.stuck, "stuck.set", currentRun),
  ].filter((entry) => entry !== undefined);
}

// The pairs an earlier clearing left to hold a newest id: the line and a removal
// with the same time. The line itself was saved then.
export function heldIdLines(run: ParsedLine[]): Set<number> {
  return new Set(
    run.flatMap(({ line, event }, index) => {
      const last = run[index - 1];
      const pair =
        last &&
        last.event.type in REMOVAL &&
        REMOVAL[last.event.type as keyof typeof REMOVAL] === event.type &&
        (last.event as { id: string }).id === (event as { id: string }).id &&
        last.event.ts === event.ts;
      return pair ? [last.line, line] : [];
    }),
  );
}

// The lines of items no longer in the run, except those that hold a newest id.
function removedLines(run: ParsedLine[], newest: Map<number, ProgressEvent>): ParsedLine[][] {
  const items = new Map<string, ParsedLine[]>();
  for (const entry of run) {
    if (!("id" in entry.event)) continue;
    const item = `${entry.event.type.split(".")[0]} ${entry.event.id}`;
    if (!items.has(item)) items.set(item, []);
    items.get(item)!.push(entry);
  }
  const removals: string[] = Object.values(REMOVAL);
  // Withdrawing a question of an earlier run is alone here, and has to stay with the question.
  const isOfRun = (own: ParsedLine[]) => own.some(({ event }) => event.type in REMOVAL);
  return [...items.values()].filter((own) => removals.includes(own.at(-1)!.event.type) && isOfRun(own) && !own.some(({ line }) => newest.has(line)));
}

// Whether the ticket was brought back with "ticket restore" and not updated
// since. Only a restore writes an update that changes nothing.
function isRestored(own: ParsedLine[]): boolean {
  const last = own.findLast(({ event }) => event.type.startsWith("ticket."));
  return last?.event.type === "ticket.update" && Object.keys(last.event).every((key) => ["v", "ts", "by", "type", "id"].includes(key));
}

// Whether a deliverable still on the dashboard was recorded after the ticket's
// last update. Agents often finish a ticket first and add its report next.
function hasNewDeliverable(own: ParsedLine[], deliverables: Set<string>): boolean {
  const updated = own.findLastIndex(({ event }) => event.type.startsWith("ticket."));
  return own.slice(updated + 1).some(({ event }) => event.type === "deliverable.add" && deliverables.has(event.id));
}

// The lines of the run's finished tickets and of its removed items. None when
// one agent added every ticket: that list is the record of its own work. An
// unfinished task keeps the finished parts of it, which `partOfOpenTask` tells
// by the agent that opened a ticket. An open question, an answer still to be
// sent or a flagged blocker keeps its ticket, and a restore or a new
// deliverable keeps it until it is updated again. Deliverables stay when their
// ticket goes: the user opens them long after the work is finished.
function linesToClear(
  run: ParsedLine[],
  { clearedBefore, newest, now, partOfOpenTask }: { clearedBefore: boolean; newest: Map<number, ProgressEvent>; now: Date; partOfOpenTask: PartOfOpenTask },
): ParsedLine[] {
  const agents = new Set(run.flatMap(({ event }) => (event.type === "ticket.add" ? [event.by] : [])));
  if (agents.size < 2 && !clearedBefore) return [];
  const { dashboard } = reduceProgress({ events: run, issues: [] }, now);
  // With nothing left to do, the list on the panel is the record of the run.
  if (dashboard.run?.finished || dashboard.tickets.every(isSettled)) return [];
  const held = new Set([
    ...run.flatMap(({ event }) => (event.type === "ticket.add" && partOfOpenTask(event.by) ? [event.id] : [])),
    ...dashboard.questions.open.map((question) => question.ticketId),
    ...dashboard.questions.answered.flatMap((question) => (unsent(question).length ? [question.ticketId] : [])),
    ...dashboard.stuck.flatMap((item) => (item.kind === "manual" ? [item.ticketId] : [])),
  ]);
  const lines = linesByTicket(run);
  const finished = dashboard.tickets.filter((ticket) => isSettled(ticket) && !held.has(ticket.id)).map((ticket) => lines.get(ticket.id)!);
  const deliverables = new Set(dashboard.deliverables.map(({ id }) => id));
  const gone = finished.filter((own) => !isRestored(own) && !hasNewDeliverable(own, deliverables)).flat();
  return [...gone.filter(({ event }) => !event.type.startsWith("deliverable.")), ...removedLines(run, newest).flat()];
}

export interface Clearing {
  // The progress file without the cleared lines.
  text: string;
  // The cleared lines, and the file they go to.
  lines: string;
  name: string;
}

export type PartOfOpenTask = (openedBy: string | undefined) => boolean;

// Null when nothing in the latest run is ready to clear. `clearedFiles` are the names already there.
export function clearText(text: string, events: ParsedLine[], clearedFiles: string[], now: Date, partOfOpenTask: PartOfOpenTask): Clearing | null {
  const lines = text.split("\n");
  const run = latestRun(events);
  const name = clearedFileName(run.map(({ event }) => event));
  const newest = new Map(newestIdLines(events, run, now).map((entry) => [entry.line, entry.event]));
  const gone = new Set(linesToClear(run, { clearedBefore: clearedFiles.includes(name), newest, now, partOfOpenTask }).map(({ line }) => line));
  if (!gone.size) return null;
  const held = heldIdLines(run);
  const saved = run.filter(({ line }) => gone.has(line) && !held.has(line));
  const kept = lines.flatMap((raw, index) => {
    const line = index + 1;
    if (!gone.has(line)) return [raw];
    const event = newest.get(line);
    return event ? [raw, JSON.stringify(removalOf(event))] : [];
  });
  return { text: kept.join("\n"), lines: saved.map(({ line }) => `${lines[line - 1]}\n`).join(""), name };
}

// What is recorded of the run's cleared tickets: the cleared lines, then what
// the run says about the same tickets now. One brought back and removed is
// gone, though its cleared lines are still there.
export function clearedEvents(saved: ParsedLine[], run: ParsedLine[]): ParsedLine[] {
  const held = heldIdLines(run);
  return [...saved, ...run.filter(({ line, event }) => event.type !== "run.start" && !held.has(line))];
}

// A cleared ticket's lines, as they were when it was last cleared.
export function clearedTicketLines(events: ParsedLine[], id: string): ParsedLine[] {
  const own = linesByTicket(events).get(id) ?? [];
  const added = own.findLastIndex(({ event }) => event.type === "ticket.add");
  return added === -1 ? [] : own.slice(added);
}

// Puts cleared lines back where their times belong in the run, so the ticket
// returns to its place in the list.
export function withLinesBack(text: string, run: ParsedLine[], back: ProgressEvent[]): string {
  const lines = text.split("\n");
  // Last first: an insert moves only the lines after it.
  for (const event of back.toSorted((a, b) => Date.parse(a.ts) - Date.parse(b.ts)).toReversed()) {
    const before = run.findLast((entry) => entry.event.ts <= event.ts) ?? run[0];
    lines.splice(before.line, 0, JSON.stringify(event));
  }
  return lines.join("\n");
}
