// Which ticket is a part of which, over the boards of all worktrees. It follows
// from the agents behind the tickets, so nobody records it.
import { isSettled, type Dashboard, type Ticket } from "./dashboard.ts";
import type { ProgressEvent } from "./events.ts";

// What Paseo says of an agent.
export interface AgentLink {
  title?: string | null;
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
  // It is for a git worktree, which is made for one task. The board of a
  // repository's main checkout stays while tasks come and go.
  ofOneTask?: boolean;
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

// Where a deliverable is folded away: under another one, by its key (see onBoard),
// or, while there is none to put it under, in one row for the task it came out of.
export type Fold = { under: string } | { task: string; title: string; unit?: string };

// What the panel gets beside its own board.
export interface Levels {
  // What this board's panel has at the top now. Null when nothing is known of the agents.
  heading: Heading | null;
  // Other boards with tickets that belong here, cut down to those tickets.
  boards: Array<{ root: string; dashboard: Dashboard }>;
  // Every ticket shown, this board's own included.
  tickets: PlacedTicket[];
  // Questions, deliverables and activity recorded without a ticket: the ticket
  // their agent was on, by "question Q7@<board>".
  untagged: Record<string, string>;
  // The deliverables that aren't listed at the top, by their key (see onBoard).
  folded: Record<string, Fold>;
}

export const NO_LEVELS: Levels = { heading: null, boards: [], tickets: [], untagged: {}, folded: {} };

interface Holding {
  owner?: string;
  // Another agent opened it for the owner. What an agent opens for itself is a step of its own task.
  given: boolean;
  writers: Set<string>;
}

// An agent and those above it, nearest first.
export function* upFrom(id: string | null | undefined, agents: Agents): Generator<string> {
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

// The agent a ticket is a task of: one it was given. The user's own sessions,
// which no agent started, are given none: what they start are tasks of their own,
// whoever named them on a ticket.
function taskHolder({ owner, given }: Holding, agents: Agents): string | undefined {
  return given && owner !== undefined && agents.get(owner)?.parentId ? owner : undefined;
}

// Whether an agent, or one above it, has a task that is not finished on any board.
// What it opened is then a part of that task.
export function onOpenTask(boards: Board[], agents: Agents): (agent: string | undefined) => boolean {
  const working = new Set(
    boards.flatMap(({ events, dashboard }) => {
      const holdings = ticketHoldings(events, agents);
      return dashboard.tickets.flatMap((ticket) => (isSettled(ticket) ? [] : [taskHolder(holdings.get(ticket.id)!, agents)]));
    }),
  );
  working.delete(undefined);
  return (agent) => [...upFrom(agent, agents)].some((id) => working.has(id));
}

type Heading = Pick<Dashboard, "run" | "ticker">;

// A board's run and ticker as they still hold. The title names the work of the
// agent that started the run. On a board that stays, others go on with tasks of
// their own: once nothing listed is from that agent or one below it, the
// folder's name stands there instead, and the run's word for a ticket goes too.
// The ticker is what its agent does right now, so it goes when that agent is
// closed, or has no unfinished ticket and is not in a turn.
export function headingOf({ root, dashboard: { run, ticker, tickets }, events, ofOneTask }: Board, agents: Agents): Heading {
  const open = tickets.filter((ticket) => !isSettled(ticket));
  const starter = events.find((event) => event.type === "run.start")?.by;
  const openers = new Map(events.flatMap((event) => (event.type === "ticket.add" ? [[event.id, event.by] as const] : [])));
  const listed = open.length ? open : tickets;
  const named =
    ofOneTask ||
    run?.finished ||
    !starter ||
    !agents.has(starter) ||
    !listed.length ||
    listed.some(({ id }) => !openers.get(id) || [...upFrom(openers.get(id), agents)].includes(starter));
  const teller = agents.get(ticker?.by ?? "");
  const holdings = ticketHoldings(events, agents);
  const isOn = (id: string) => holdings.get(id)?.owner === ticker?.by || holdings.get(id)?.writers.has(ticker!.by!);
  const tells = !teller || (!teller.archived && (teller.running || open.some(({ id }) => isOn(id))));
  return {
    run: run && !named ? { ...run, title: root.split(/[\\/]/).at(-1)!, subtitle: undefined, itemLabel: "Ticket" } : run,
    ticker: tells ? ticker : null,
  };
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

  let { taskOf, parents } = arrange(near, agents);
  // A removed worktree's ticket only adds to a task that a board still there has.
  // Without one above it, it is left out altogether, so that nothing hangs under it.
  const gone = new Set(boards.flatMap((board) => (board.removed ? [board.root] : [])));
  const removed = new Set(near.flatMap(({ key, root: board }) => (gone.has(board) ? [key] : [])));
  const underOne = (key: string): boolean => parents.has(key) && (!removed.has(parents.get(key)!) || underOne(parents.get(key)!));
  const alone = new Set([...removed].filter((key) => !underOne(key)));
  if (alone.size)
    ({ taskOf, parents } = arrange(
      near.filter(({ key }) => !alone.has(key)),
      agents,
    ));

  const own = boards.find((board) => board.root === root);
  const start = own?.dashboard.run?.startedAt;
  const topOf = (key: string): string => (parents.has(key) ? topOf(parents.get(key)!) : key);
  const current = new Set(
    near.flatMap(({ key, root: board, ticket }) => (board === root || !start || !isSettled(ticket) || ticket.statusSince >= start ? [topOf(key)] : [])),
  );
  const shown = near.filter(({ key }) => !alone.has(key) && current.has(topOf(key)));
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
  const cuts = boards.flatMap((entry) => {
    const { root: board, dashboard } = entry;
    if (board === root) return [];
    const cut = cutTo({ ...dashboard, ...headingOf(entry, agents) }, (kind, id, ticketId) =>
      ticketId ? keys.has(onBoard(board, ticketId)) : `${kind} ${onBoard(board, id)}` in untagged,
    );
    return cut ? [{ root: board, dashboard: cut }] : [];
  });
  return {
    heading: own ? headingOf(own, agents) : null,
    boards: cuts,
    folded: foldDeliverables(own ? [own, ...cuts] : cuts, candidates, agents),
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

// What the user would open is what one of their sessions added, or an agent that
// such a session started. The rest passes between agents: what those further down
// hand to the agent above them, and what a reviewer found. A review goes under the
// work on its ticket, anything else under what the nearest agent above handed in.
function foldDeliverables(shown: Array<{ root: string; dashboard: Dashboard }>, tickets: Candidate[], agents: Agents): Levels["folded"] {
  const isReviewer = (id: string) => agents.get(id)?.role === "reviewer";
  const items = shown.flatMap(({ root, dashboard }) =>
    dashboard.deliverables.map(({ id, title, ticketId, addedAt, by = [] }) => {
      // Each agent that added it and those above it, the one nearest to the user first.
      const chains = by.map((agent) => [...upFrom(agent, agents)]).sort((a, b) => a.length - b.length);
      const chain = chains[0] ?? [];
      return {
        key: onBoard(root, id),
        title,
        ticket: ticketId ? onBoard(root, ticketId) : undefined,
        at: Date.parse(addedAt),
        chain,
        review: chain.length > 0 && isReviewer(chain[0]),
        forUser: !chain.length || chains.some((each) => each.length <= 2 && !isReviewer(each[0])),
      };
    }),
  );
  type Item = (typeof items)[number];
  const newest = (list: Item[]) => list.toSorted((a, b) => b.at - a.at)[0] as Item | undefined;
  const holdings = new Map(tickets.map((ticket) => [ticket.key, ticket]));
  const folded: Levels["folded"] = {};
  // Agents recorded above each other, or a reviewer with agents below it, would make a loop.
  const loops = (from: string, to: string): boolean => {
    for (let next: string | undefined = to, above: Fold | undefined; next; above = folded[next], next = above && "under" in above ? above.under : undefined)
      if (next === from) return true;
    return false;
  };
  for (const item of items) {
    if (item.forUser) continue;
    // The last of the chain is the user's session, which hands out many tasks.
    const above = () => {
      for (const id of item.chain.slice(1, -1)) {
        const theirs = items.filter((other) => other.chain[0] === id);
        if (theirs.length) return newest(theirs.filter((other) => item.ticket && other.ticket === item.ticket)) ?? newest(theirs);
      }
      return undefined;
    };
    // The one furthest from the user did the work itself, which is what a review looks at.
    const onItsTicket = () => {
      const beside = items.filter((other) => item.ticket && other.ticket === item.ticket && !other.review && (item.review || other.forUser));
      const deepest = Math.max(...beside.map((other) => other.chain.length));
      return newest(beside.filter((other) => other.chain.length === deepest));
    };
    const parent = item.review ? (onItsTicket() ?? above()) : (above() ?? onItsTicket());
    if (parent && !loops(item.key, parent.key)) {
      folded[item.key] = { under: parent.key };
      continue;
    }
    // The task the user's session handed out, which all of it came out of.
    const holder = item.ticket ? holdings.get(item.ticket)?.owner : undefined;
    const held = holder ? [...upFrom(holder, agents)] : [];
    const chain = held.length > 1 ? held : item.chain;
    const task = chain.at(-2) ?? chain[0];
    const ticket = tickets
      .filter(({ owner }) => owner === task)
      .toSorted((a, b) => Date.parse(addedAt(b.ticket)) - Date.parse(addedAt(a.ticket)))[0];
    folded[item.key] = { task, title: ticket?.ticket.title ?? agents.get(task)?.title ?? item.title, unit: ticket?.key };
  }
  return folded;
}

// Which of these tickets is a part of which, and what finds an agent's ticket.
function arrange(tickets: Candidate[], agents: Agents) {
  const given = new Map<string, Candidate[]>();
  for (const entry of tickets) {
    const holder = taskHolder(entry, agents);
    if (holder) given.set(holder, [...(given.get(holder) ?? []), entry]);
  }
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
  const parents = new Map<string, string>();
  for (const entry of tickets) {
    const from = entry.given ? agents.get(entry.owner!)?.parentId : entry.owner;
    const parent = taskOf(from, addedAt(entry.ticket), entry.key);
    // Agents recorded above each other would make a loop of tickets.
    let above = parent;
    while (above && above !== entry.key) above = parents.get(above);
    if (parent && !above) parents.set(entry.key, parent);
  }
  return { taskOf, parents };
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
