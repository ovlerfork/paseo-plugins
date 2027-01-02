// What the file holds about one line of the Activity feed, beyond what the line
// says: who wrote it, what else the command changed, and earlier wording.
import { reduceProgress, type Ticket } from "./dashboard.ts";
import type { ProgressEvent } from "./events.ts";

export const ENTRY_KINDS = ["opened", "change", "asked", "answered", "deliverable", "activity", "stuck", "finished"] as const;

// A feed line: its kind, the id of what it is about, and when it was written.
export interface EntryRef {
  kind: (typeof ENTRY_KINDS)[number];
  id: string;
  at: string;
}

// `status` values are statuses, `estimate` minutes, `owner` an agent id.
export interface EntryChange {
  field: "status" | "stage" | "title" | "estimate" | "waitsFor" | "source" | "owner";
  from?: string | number;
  to?: string | number;
}

export interface EntryFacts {
  // The Paseo agent that wrote the line. None for the user's own shell.
  by?: string;
  changes: EntryChange[];
  // What an activity note said before it was reworded, oldest first.
  earlier: Array<{ at: string; text: string }>;
}

function typesOf({ kind }: EntryRef): ProgressEvent["type"][] {
  switch (kind) {
    case "opened":
      return ["ticket.add"];
    case "change":
      return ["ticket.update"];
    case "asked":
      return ["question.ask"];
    case "answered":
      return ["question.answer"];
    case "deliverable":
      return ["deliverable.add"];
    case "activity":
      return ["activity.add"];
    case "stuck":
      return ["stuck.set"];
    case "finished":
      return ["run.finish"];
  }
}

function ticketAt(events: ProgressEvent[]): Ticket | undefined {
  return reduceProgress({ events: events.map((event, index) => ({ line: index + 1, event })), issues: [] }, new Date()).dashboard.tickets[0];
}

const FIELDS: Array<[EntryChange["field"], (ticket: Ticket) => string | number | undefined]> = [
  ["status", (ticket) => ticket.status],
  ["stage", (ticket) => ticket.stage],
  ["title", (ticket) => ticket.title],
  ["estimate", (ticket) => ticket.estimateMin],
  ["waitsFor", (ticket) => ticket.waitsFor],
  ["source", (ticket) => ticket.source?.path ?? ticket.source?.url],
  ["owner", (ticket) => ticket.ownerId],
];

// `events` are those of the run, its cleared tickets' included. Null when the
// line is not among them.
export function entryFacts(events: ProgressEvent[], ref: EntryRef): EntryFacts | null {
  const types = typesOf(ref);
  const isIt = (event: ProgressEvent) =>
    types.includes(event.type) && event.ts === ref.at && (ref.kind === "finished" || ("id" in event && event.id === ref.id));
  const found = events.findLast(isIt);
  if (!found) return null;
  const facts: EntryFacts = { by: found.by, changes: [], earlier: [] };
  if (ref.kind === "opened" || ref.kind === "change") {
    const own = events.filter((event) => (event.type === "ticket.add" || event.type === "ticket.update") && event.id === ref.id);
    const index = own.findLastIndex(isIt);
    const before = ref.kind === "opened" ? undefined : ticketAt(own.slice(0, index));
    const after = ticketAt(own.slice(0, index + 1));
    if (!after) return facts;
    for (const [field, read] of FIELDS) {
      const from = before && read(before);
      const to = read(after);
      // A ticket that starts as not started says nothing by it.
      if (from !== to && !(ref.kind === "opened" && to === "not_started")) facts.changes.push({ field, from, to });
    }
  }
  if (ref.kind === "activity") {
    // A restored ticket's lines can be there twice.
    const versions = new Map<string, string>();
    for (const event of events) {
      if ((event.type === "activity.add" || event.type === "activity.update") && event.id === ref.id) versions.set(event.ts, event.text);
    }
    facts.earlier = [...versions].map(([at, text]) => ({ at, text })).slice(0, -1);
  }
  return facts;
}
