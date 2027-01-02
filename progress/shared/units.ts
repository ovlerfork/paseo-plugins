// What the panel draws: each ticket with the tickets that are a part of it, and
// everything that happened on them.
import { isSettled, type Dashboard, type ProgressSegment, type StuckItem, type Ticket, type TicketChange } from "./dashboard.ts";
import { onBoard, type Levels, type PlacedTicket } from "./levels.ts";
import type { Question } from "./questions.ts";

export interface Unit {
  key: string;
  // The worktree root of its board, and that board.
  board: string;
  dashboard: Dashboard;
  ticket: Ticket;
  owner?: PlacedTicket["owner"];
  // An agent on it or below it is in a turn now.
  running: boolean;
  abandoned: boolean;
  parts: Unit[];
  // What happened on the ticket itself, newest first.
  log: LogLine[];
  // The last thing that happened on it or below it.
  latest: { line: LogLine; on: Unit };
  // Open questions and stuck items on the ticket itself.
  questions: Question[];
  stuck: StuckItem[];
  // About the tickets below it, not itself. `done` and `total` count the pieces
  // of work, which are the tickets without parts of their own.
  below: { done: number; total: number; working: Ticket[]; questions: number; stuck: number };
}

// `id` is that of what the line is about: a ticket, question, activity and so
// on, on the board of `board`, which is `dashboard`.
export type LogLine = { key: string; at: string; id: string; board: string; dashboard: Dashboard } & (
  | { kind: "opened" | "change"; change: TicketChange }
  | { kind: "asked" | "answered"; question: Question }
  | { kind: "deliverable" | "activity" | "stuck" | "finished"; text: string }
);

export interface Tree {
  // In the order the panel lists them.
  units: Unit[];
  // What was recorded on no ticket, newest first.
  log: LogLine[];
  done: number;
  total: number;
  questions: number;
  stuck: ForUser["stuck"];
  // When any board shown last changed.
  updatedAt: string | null;
  progress: Dashboard["progress"];
}

// What waits for the user on a board and on those shown with it. The panel, the
// pill and its popover all count this, so they agree.
export interface ForUser {
  // Each with the worktree root and the board it was asked on.
  questions: Array<{ board: string; dashboard: Dashboard; question: Question }>;
  // What closed agents left behind stands apart: nobody will clear it.
  stuck: { live: StuckItem[]; abandoned: StuckItem[] };
}

export function forUser(root: string, dashboard: Dashboard, levels: Levels): ForUser {
  const boards = [{ root, dashboard }, ...levels.boards];
  const left = new Set(levels.tickets.flatMap((ticket) => (ticket.abandoned ? [onBoard(ticket.board, ticket.id)] : [])));
  const stuck: ForUser["stuck"] = { live: [], abandoned: [] };
  for (const board of boards) {
    for (const item of board.dashboard.stuck) {
      const abandoned = item.ticketId !== undefined && left.has(onBoard(board.root, item.ticketId));
      (abandoned ? stuck.abandoned : stuck.live).push({ ...item, key: onBoard(board.root, item.key) });
    }
  }
  return {
    questions: boards.flatMap((board) => board.dashboard.questions.open.map((question) => ({ board: board.root, dashboard: board.dashboard, question }))),
    stuck,
  };
}

const openedAt = (unit: Unit) => unit.ticket.history[0].at;

function newestFirst(lines: LogLine[]): LogLine[] {
  return lines.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}

function total<T>(items: T[], count: (item: T) => number): number {
  return items.reduce((sum, item) => sum + count(item), 0);
}

export function buildTree(root: string, dashboard: Dashboard, levels: Levels): Tree {
  const units = new Map<string, Unit>();
  const boards = new Map([[root, dashboard], ...levels.boards.map((board) => [board.root, board.dashboard] as const)]);
  const placed = new Map(levels.tickets.map((ticket) => [onBoard(ticket.board, ticket.id), ticket]));
  const loose: LogLine[] = [];
  for (const [board, { tickets }] of boards) {
    for (const ticket of tickets) {
      const key = onBoard(board, ticket.id);
      const place = placed.get(key);
      units.set(key, {
        key,
        board,
        dashboard: boards.get(board)!,
        ticket,
        owner: place?.owner,
        running: place?.running ?? false,
        abandoned: place?.abandoned ?? false,
        parts: [],
        log: [],
        latest: undefined!,
        questions: [],
        stuck: [],
        below: { done: 0, total: 0, working: [], questions: 0, stuck: 0 },
      });
    }
  }
  for (const [board, shown] of boards) {
    const keyOf = (kind: string, { id, ticketId }: { id: string; ticketId?: string }) =>
      (ticketId ? onBoard(board, ticketId) : levels.untagged[`${kind} ${onBoard(board, id)}`]) ?? "";
    for (const { on, line } of linesOf(shown, keyOf)) (units.get(on)?.log ?? loose).push({ ...line, key: onBoard(board, line.key), board, dashboard: shown });
    for (const question of shown.questions.open) units.get(keyOf("question", question))?.questions.push(question);
    for (const item of shown.stuck) units.get(onBoard(board, item.ticketId ?? ""))?.stuck.push(item);
  }

  const top: Unit[] = [];
  for (const unit of units.values()) {
    newestFirst(unit.log);
    (units.get(placed.get(unit.key)?.parent ?? "")?.parts ?? top).push(unit);
  }
  const settle = (unit: Unit): void => {
    unit.parts.forEach(settle);
    const { below, parts } = unit;
    below.done = total(parts, (part) => piecesOf(part).done);
    below.total = total(parts, (part) => piecesOf(part).total);
    below.working = parts.flatMap((part) => (part.below.working.length ? part.below.working : part.ticket.status === "working" ? [part.ticket] : []));
    below.working.sort((a, b) => Date.parse(b.history.at(-1)!.at) - Date.parse(a.history.at(-1)!.at));
    below.questions = total(parts, (part) => part.below.questions + part.questions.length);
    below.stuck = total(parts, (part) => part.below.stuck + part.stuck.length);
    unit.running ||= parts.some((part) => part.running);
    unit.latest = parts.reduce((latest, part) => (part.latest.line.at > latest.line.at ? part.latest : latest), { line: unit.log[0], on: unit });
    unit.parts = inOrder(parts);
  };
  top.forEach(settle);
  const list = inOrder(top);
  const waiting = forUser(root, dashboard, levels);
  return {
    units: list,
    log: newestFirst(loose),
    done: total(list, (unit) => piecesOf(unit).done),
    total: total(list, (unit) => piecesOf(unit).total),
    questions: waiting.questions.length,
    stuck: waiting.stuck,
    updatedAt: [...boards.values()].reduce<string | null>((latest, { updatedAt }) => (updatedAt && (!latest || updatedAt > latest) ? updatedAt : latest), null),
    progress: progressOf(list, [...units.values()], dashboard.run?.startedAt),
  };
}

// A finished task's parts are finished with it. A skipped ticket is no work.
function piecesOf(unit: Unit): { done: number; total: number } {
  if (unit.parts.length && unit.below.total) return { done: unit.ticket.status === "done" ? unit.below.total : unit.below.done, total: unit.below.total };
  return { done: unit.ticket.status === "done" ? 1 : 0, total: unit.ticket.status === "skipped" ? 0 : 1 };
}

// Finished, with nothing left open below it that an agent may still work on.
export function isFinished(unit: Unit): boolean {
  return isSettled(unit.ticket) && unit.parts.every((part) => isFinished(part) || part.abandoned || part.owner?.archived);
}

export function lineCount(units: Unit[]): number {
  return total(units, ({ log, parts }) => log.length + lineCount(parts));
}

export function findUnit(units: Unit[], key: string): Unit | undefined {
  for (const unit of units) {
    const found = unit.key === key ? unit : findUnit(unit.parts, key);
    if (found) return found;
  }
  return undefined;
}

// The finished units that fold into one row. A single one is not worth a row,
// and once all are finished the whole list is the record of the run.
export function toFold(units: Unit[]): Unit[] {
  const finished = units.filter(isFinished);
  return finished.length >= 2 && finished.length < units.length ? finished : [];
}

// What waits for the user first, then what is being worked on, then what comes
// next, then what nobody works on any more. Within each, the order of work.
function inOrder(units: Unit[]): Unit[] {
  const place = (unit: Unit) => {
    if (isFinished(unit)) return 0;
    if (unit.questions.length || unit.below.questions) return 1;
    if (unit.abandoned) return 5;
    if (unit.stuck.length || unit.below.stuck) return 2;
    return unit.ticket.status === "working" || unit.below.working.length ? 3 : 4;
  };
  return units
    .map((unit) => ({ unit, place: place(unit) }))
    .sort((a, b) => a.place - b.place || Date.parse(openedAt(a.unit)) - Date.parse(openedAt(b.unit)))
    .map(({ unit }) => unit);
}

// A task's estimate covers its parts, so only what they leave of it counts beside them.
function segmentsOf({ key, ticket, parts }: Unit): ProgressSegment[] {
  const own = ticket.status === "skipped" ? 0 : ticket.estimateMin;
  const below = parts.flatMap(segmentsOf);
  const left = own - total(below, ({ estimateMin }) => estimateMin);
  const segments = left > 0 ? [...below, { id: key, estimateMin: left, status: ticket.status, waiting: Boolean(ticket.waitingFor) }] : below;
  return ticket.status === "done" ? segments.map((segment) => ({ ...segment, status: "done", waiting: false })) : segments;
}

function progressOf(units: Unit[], all: Unit[], startedAt: string | undefined): Dashboard["progress"] {
  const segments = units.flatMap(segmentsOf);
  const totalMin = total(segments, ({ estimateMin }) => estimateMin);
  const doneMin = total(
    segments.filter(({ status }) => status === "done"),
    ({ estimateMin }) => estimateMin,
  );
  const times = all.map(({ ticket }) => Date.parse(ticket.statusSince));
  const from = Math.min(...all.map((unit) => Date.parse(openedAt(unit))), startedAt ? Date.parse(startedAt) : Infinity);
  return {
    percent: totalMin ? Math.round((doneMin / totalMin) * 100) : 0,
    doneMin,
    totalMin,
    tookMin: totalMin && units.every(isFinished) && doneMin === totalMin ? (Math.max(...times) - from) / 60_000 : undefined,
    segments,
  };
}

// A line before it says which board it is on.
type BoardLine = LogLine extends infer Line ? (Line extends LogLine ? Omit<Line, "board" | "dashboard"> : never) : never;

// Everything a board records, each with the key of the ticket it is about.
function linesOf(
  { tickets, questions, deliverables, activity, stuck, run }: Dashboard,
  keyOf: (kind: string, item: { id: string; ticketId?: string }) => string,
): Array<{ on: string; line: BoardLine }> {
  const lines: Array<{ on: string; line: BoardLine }> = [];
  for (const { id, history } of tickets) {
    history.forEach((change, index) => {
      // Only a stage that was cleared.
      if (index && !change.status && !change.stage && !change.note) return;
      lines.push({ on: keyOf("ticket", { id, ticketId: id }), line: { key: `${id}.${index}`, id, at: change.at, kind: index ? "change" : "opened", change } });
    });
  }
  for (const question of [...questions.open, ...questions.answered]) {
    const on = keyOf("question", question);
    lines.push({ on, line: { key: question.id, id: question.id, at: question.askedAt, kind: "asked", question } });
    if (question.answer) lines.push({ on, line: { key: `${question.id}.answer`, id: question.id, at: question.answer.at, kind: "answered", question } });
  }
  for (const item of deliverables)
    lines.push({ on: keyOf("deliverable", item), line: { key: item.id, id: item.id, at: item.addedAt, kind: "deliverable", text: item.title } });
  for (const item of activity) lines.push({ on: keyOf("activity", item), line: { key: item.id, id: item.id, at: item.at, kind: "activity", text: item.text } });
  for (const item of stuck)
    if (item.kind === "manual") lines.push({ on: keyOf("stuck", item), line: { key: item.id, id: item.id, at: item.since, kind: "stuck", text: item.reason } });
  if (run?.finished) lines.push({ on: "", line: { key: "finished", id: "finished", at: run.finished.at, kind: "finished", text: run.finished.outcome } });
  return lines;
}
