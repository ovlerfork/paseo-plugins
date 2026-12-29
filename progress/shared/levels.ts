// Which ticket is a part of which, over the boards of all worktrees. It follows
// from the agents behind the tickets, so nobody records it.
import { isSettled, type Dashboard, type Ticket } from "./dashboard.ts";
import type { ProgressEvent } from "./events.ts";

// What Paseo says of an agent.
export interface AgentLink {
  role: string | null;
  // The agent that started it. None for the user's own sessions.
  parentId: string | null;
  workspaceId: string | null;
  archived: boolean;
  running: boolean;
}
type Agents = ReadonlyMap<string, AgentLink>;

// One worktree's board with the events of its current run.
export interface Board {
  root: string;
  dashboard: Dashboard;
  events: ProgressEvent[];
  // Its worktree is removed: it only adds to a task on another board.
  removed?: boolean;
}

// Every board counts its tickets from T01, so an id says nothing without its board.
export function onBoard(root: string, id: string): string {
  return `${id}@${root}`;
}

export interface PlacedTicket {
  board: string;
  id: string;
  // The key (see onBoard) of the ticket this one is a part of.
  parent?: string;
  owner?: { id: string; workspaceId: string | null; archived: boolean };
  // One of its agents is in a turn now.
  running: boolean;
  // Its owner is closed and so is every agent above, so nobody will take it up again.
  abandoned: boolean;
}

// What the panel gets beside its own board.
export interface Levels {
  // Other boards with tickets that belong here, cut down to those tickets.
  boards: Array<{ root: string; dashboard: Dashboard }>;
  // Every ticket shown, this board's own included.
  tickets: PlacedTicket[];
  // Questions, deliverables and activity recorded without a ticket: the ticket
  // their agent was on, by "question Q7@<board>".
  untagged: Record<string, string>;
}

export const NO_LEVELS: Levels = { boards: [], tickets: [], untagged: {} };

interface Holding {
  owner?: string;
  // Another agent opened it for the owner. What an agent opens for itself is a step of its own task.
  given: boolean;
  writers: Set<string>;
}

// An agent and those above it, nearest first.
function* upFrom(id: string | null | undefined, agents: Agents): Generator<string> {
  const passed = new Set<string>();
  for (let next = id; next && !passed.has(next); next = agents.get(next)?.parentId) {
    passed.add(next);
    yield next;
  }
}

function isBelow(id: string, top: string, agents: Agents): boolean {
  return id !== top && [...upFrom(id, agents)].includes(top);
}

// Who each ticket of a run belongs to: the owner recorded on it, else the first
// agent to write on it that is below the one that added it, else the one that
// added it. A reviewer writes on the ticket of the work it reviews, which stays
// the worker's.
export function ticketHoldings(events: ProgressEvent[], agents: Agents): Map<string, Holding> {
  const tickets = new Map<string, { by?: string; recorded?: string; first?: string; writers: Set<string> }>();
  const reviewer = (id: string) => agents.get(id)?.role === "reviewer";
  for (const event of events) {
    if (event.type === "ticket.add") tickets.set(event.id, { by: event.by, writers: new Set() });
    else if (event.type !== "ticket.update") continue;
    const ticket = tickets.get(event.id);
    if (!ticket) continue;
    if (event.by) ticket.writers.add(event.by);
    if (event.owner && !reviewer(event.owner)) ticket.recorded = event.owner;
    if (!ticket.first && event.by && ticket.by && !reviewer(event.by) && isBelow(event.by, ticket.by, agents)) ticket.first = event.by;
  }
  return new Map(
    [...tickets].map(([id, { by, recorded, first, writers }]) => {
      const owner = recorded ?? first ?? by;
      return [id, { owner, given: owner !== undefined && owner !== by, writers }];
    }),
  );
}

interface Candidate extends Holding {
  key: string;
  root: string;
  ticket: Ticket;
}

const addedAt = (ticket: Ticket) => ticket.history[0].at;

// The tickets that belong on the panel of the board at `root`: its own, and
// those on other boards whose owner is, or was started below, an agent of this
// workspace or the owner of a ticket here. Work that ended before this board's
// run began is left out.
export function placeTickets(root: string, workspaceId: string, boards: Board[], agents: Agents): Levels {
  const candidates: Candidate[] = boards.flatMap((board) => {
    const holdings = ticketHoldings(board.events, agents);
    return board.dashboard.tickets.map((ticket) => ({ ...holdings.get(ticket.id)!, key: onBoard(board.root, ticket.id), root: board.root, ticket }));
  });
  const owners = new Set(candidates.flatMap((entry) => (entry.root === root && entry.owner ? [entry.owner] : [])));
  const here = (id: string) => owners.has(id) || agents.get(id)?.workspaceId === workspaceId;
  const near = candidates.filter((entry) => entry.root === root || [...upFrom(entry.owner, agents)].some(here));

  const given = new Map<string, Candidate[]>();
  for (const entry of near) if (entry.given && entry.owner) given.set(entry.owner, [...(given.get(entry.owner) ?? []), entry]);
  // The ticket an agent was on at a time, or the nearest agent above it that had
  // one. Only a ticket it was given counts: the user's session keeps a ticket
  // for its own work beside the tasks it hands out, and those are no part of it.
  const taskOf = (agent: string | null | undefined, at: string, except?: string): string | undefined => {
    for (const id of upFrom(agent, agents)) {
      const tasks = given.get(id)?.filter(({ key }) => key !== except) ?? [];
      if (tasks.length) return workedOn(tasks, at).key;
    }
    return undefined;
  };
  const gone = new Set(boards.flatMap((board) => (board.removed ? [board.root] : [])));
  const byKey = new Map(near.map((entry) => [entry.key, entry]));
  const parents = new Map<string, string>();
  for (const entry of near) {
    const from = entry.given ? agents.get(entry.owner!)?.parentId : entry.owner;
    const parent = taskOf(from, addedAt(entry.ticket), entry.key);
    // Agents recorded above each other would make a loop of tickets.
    let above = parent;
    while (above && above !== entry.key) above = parents.get(above);
    // What was done in a removed worktree before a task was opened is no part of it.
    const older = parent !== undefined && gone.has(entry.root) && addedAt(byKey.get(parent)!.ticket) > addedAt(entry.ticket);
    if (parent && !above && !older) parents.set(entry.key, parent);
  }

  const start = boards.find((board) => board.root === root)?.dashboard.run?.startedAt;
  const topOf = (key: string): string => (parents.has(key) ? topOf(parents.get(key)!) : key);
  const current = new Set(
    near.flatMap(({ key, root: board, ticket }) => (board === root || !start || !isSettled(ticket) || ticket.statusSince >= start ? [topOf(key)] : [])),
  );
  const alone = new Set(near.flatMap(({ key, root: board }) => (gone.has(board) ? [key] : [])));
  const shown = near.filter(({ key }) => current.has(topOf(key)) && !alone.has(topOf(key)));
  const keys = new Set(shown.map(({ key }) => key));

  const untagged: Levels["untagged"] = {};
  for (const board of boards) {
    const { open, answered } = board.dashboard.questions;
    // Not from the events: one that is still open from an earlier run isn't in them.
    for (const { id, askerId, askedAt, ticketId } of [...open, ...answered]) {
      const task = ticketId ? undefined : taskOf(askerId, askedAt);
      if (task && keys.has(task)) untagged[`question ${onBoard(board.root, id)}`] = task;
    }
    for (const event of board.events) {
      if (event.type !== "deliverable.add" && event.type !== "activity.add") continue;
      const task = event.ticket ? undefined : taskOf(event.by, event.ts);
      if (task && keys.has(task)) untagged[`${event.type.split(".")[0]} ${onBoard(board.root, event.id)}`] = task;
    }
  }
  return {
    boards: boards.flatMap(({ root: board, dashboard }) => {
      if (board === root) return [];
      const cut = cutTo(dashboard, (kind, id, ticketId) => (ticketId ? keys.has(onBoard(board, ticketId)) : `${kind} ${onBoard(board, id)}` in untagged));
      return cut ? [{ root: board, dashboard: cut }] : [];
    }),
    tickets: shown.map(({ key, root: board, ticket, owner, writers }) => {
      const record = owner === undefined ? undefined : agents.get(owner);
      return {
        board,
        id: ticket.id,
        parent: parents.get(key),
        owner: owner && record ? { id: owner, workspaceId: record.workspaceId, archived: record.archived } : undefined,
        running: [owner, ...writers].some((id) => id !== undefined && agents.get(id)?.running === true),
        abandoned: owner !== undefined && [...upFrom(owner, agents)].every((id) => agents.get(id)?.archived !== false),
      };
    }),
    untagged,
  };
}

// Of an agent's tickets, the last one opened by then that wasn't finished yet.
function workedOn(tasks: Candidate[], at: string): Candidate {
  const byThen = tasks.filter(({ ticket }) => addedAt(ticket) <= at);
  const open = byThen.filter(({ ticket }) => !isSettled(ticket) || ticket.statusSince > at);
  const from = [open, byThen, tasks].find((list) => list.length)!;
  return from.reduce((last, next) => (addedAt(next.ticket) >= addedAt(last.ticket) ? next : last));
}

// A board with only what `keep` takes, or null when none of its tickets are left.
function cutTo(dashboard: Dashboard, keep: (kind: string, id: string, ticketId: string | undefined) => boolean): Dashboard | null {
  const tickets = dashboard.tickets.filter(({ id }) => keep("ticket", id, id));
  if (!tickets.length) return null;
  const question = ({ id, ticketId }: { id: string; ticketId?: string }) => keep("question", id, ticketId);
  return {
    ...dashboard,
    tickets,
    stuck: dashboard.stuck.filter(({ ticketId }) => ticketId !== undefined && keep("ticket", ticketId, ticketId)),
    questions: { open: dashboard.questions.open.filter(question), answered: dashboard.questions.answered.filter(question) },
    deliverables: dashboard.deliverables.filter(({ id, ticketId }) => keep("deliverable", id, ticketId)),
    activity: dashboard.activity.filter(({ id, ticketId }) => keep("activity", id, ticketId)),
    // About lines in that board's file, which its own panel lists.
    issues: [],
  };
}
