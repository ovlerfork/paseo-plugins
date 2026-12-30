// Which board an agent's ticket is on, and whether the one it names is its to change.
import type { AgentRecord } from "./agents.ts";
import { withAgent, withAgents } from "./levels.ts";
import { readRunWithCleared } from "./progress-file.ts";
import { boardsRemovedSince, isLinkedWorktree, listBoards } from "./store.ts";
import { actingFor, type Claim, claimsIn, relationTo } from "../shared/whose.ts";

interface Named {
  root: string;
  claim: Claim;
  // Its worktree is. A later one can have the same path.
  removed: boolean;
  finished: boolean;
  relation: "mine" | "above" | "other";
}

interface Found {
  tickets: Named[];
  agents: Map<string, AgentRecord>;
  // A session of the user's, or an agent Paseo doesn't know. It may change any ticket.
  free: boolean;
}

// The tickets with this id in the last run of every worktree, finished ones and
// those of removed worktrees too, as `agentId` stands to them. A terminal is the
// user's, so there they are all its own.
async function ticketsNamed(id: string, agentId: string | undefined): Promise<Found> {
  const { boards } = await withAgents([...(await listBoards()), ...(await boardsRemovedSince(""))]);
  const agents = withAgent(boards, agentId);
  const claims = boards.map(({ events }) => claimsIn(events, agents));
  const all = claims.flatMap((own) => [...own.values()]);
  const tickets = await Promise.all(
    boards.map(async ({ root, directory, removed, dashboard }, index): Promise<Named[]> => {
      const claim = claims[index].get(id) ?? claimsIn(await readRunWithCleared(directory), agents).get(id);
      return claim ? [{ root, claim, removed, finished: !!dashboard.run?.finished, relation: agentId ? relationTo(agentId, claim, agents, all) : "mine" }] : [];
    }),
  );
  return { tickets: tickets.flat(), agents, free: !agentId || !agents.get(actingFor(agentId, agents))?.parentId };
}

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();
const quoted = (path: string) => `'${path.replaceAll("'", `'\\''`)}'`;

// For `ticket find`: the ticket that `agentId` means by this id, for work in the
// worktree at `root`. A git worktree is made for one task, so its ticket is
// meant. Otherwise it is the agent's only one: with several, all are returned
// and none is meant.
export async function findTickets(root: string, id: string, agentId: string | undefined): Promise<string[]> {
  const { tickets } = await ticketsNamed(id, agentId);
  const here = isLinkedWorktree(root) && tickets.filter((ticket) => ticket.root === root && !ticket.removed);
  return (here && here.length ? here : tickets)
    .filter(({ relation }) => relation === "mine")
    .map(({ root: board, claim }) => `${board}\t${oneLine(claim.title)}`);
}

export interface TicketBoard {
  // The worktree whose board the command changes.
  root: string;
  // Why it changes nothing.
  refusal?: string;
  // Where the agent's own tickets with this id are, for a command that finds none.
  hint?: string;
  reviewer: boolean;
}

// Where `agentId`, running in the worktree at `root`, changes the ticket with
// this id. Agents run commands from scratch folders and other checkouts, so when
// this board has no such ticket, or one that isn't theirs, the open one they own
// elsewhere is meant, or else their only other one. `asked`: the command says to
// change the one here. `moves`: it may go to that other board; a removal stays. A
// ticket of an agent above is given down on purpose, unless the agent has one with
// the same id on another board.
export async function ticketBoard(root: string, id: string, agentId: string, asked: boolean, moves: boolean): Promise<TicketBoard> {
  const { tickets, agents, free } = await ticketsNamed(id, agentId);
  const reviewer = agents.get(agentId)?.role === "reviewer";
  const here = tickets.find((ticket) => ticket.root === root && !ticket.removed);
  if (here && (asked || here.relation === "mine" || free)) return { root, reviewer };
  const mine = tickets.filter((ticket) => ticket !== here && ticket.relation === "mine");
  const open = mine.filter((ticket) => !ticket.removed && !ticket.finished);
  const self = actingFor(agentId, agents);
  const held = open.filter((ticket) => ticket.claim.owners.at(-1) === self);
  const meant = held.length ? held : open;
  if (moves && meant.length === 1) return { root: meant[0].root, reviewer };
  const elsewhere = (named: Named[]) =>
    named.map(
      (ticket) =>
        `Your ${id}, "${oneLine(ticket.claim.title)}", is on another board. ${ticket.removed || ticket.finished ? `Its run is over: ${ticket.root}` : `Run the command there: cd ${quoted(ticket.root)}`}`,
    );
  if (!here) return { root, reviewer, hint: elsewhere(open).join("\n") || undefined };
  // A finished run takes no changes and says so itself.
  if (here.finished || (here.relation === "above" && !mine.length)) return { root, reviewer };
  const holder = here.claim.owners.at(-1) ?? here.claim.first ?? here.claim.openedBy;
  const name = agents.get(holder ?? "")?.title;
  const refusal = [
    `Not changed: ${id} on the board of ${root} is "${oneLine(here.claim.title)}", a ticket of ${name ? `"${oneLine(name)}" (${holder})` : (holder ?? "another agent")}, not yours.`,
    ...elsewhere(mine),
    `Nothing was changed. If you take this ticket over, add --owner ${agentId}. To change it all the same, add --anyway.`,
  ].join("\n");
  return { root, reviewer, refusal };
}
