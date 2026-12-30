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
const shellWord = (word: string) => (/^[\w.,:/=@+-]+$/.test(word) ? word : quoted(word));
// Whose the ticket is now: its last owner, or the agent that worked or opened it when none is recorded.
const holderOf = ({ owners, first, openedBy }: Claim) => owners.at(-1) ?? first ?? openedBy;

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
  // Where else there are tickets with this id of the agent or of those below it, for a command that finds none here.
  hint?: string;
  reviewer: boolean;
}

// Where `agentId`, running in the worktree at `root`, changes the ticket with
// this id. Agents run commands from scratch folders and other checkouts, so when
// this board has no such ticket, or one that isn't theirs, the only open one they
// hold elsewhere is meant. No one else's ticket is moved to, not even one of an
// agent below: the answer gives the command (`argv`) with the folder to run it
// in. `asked`: the command says to change the one here. `moves`: it may go to the
// other board; a removal stays. A ticket of an agent above is given down on
// purpose, unless the agent has one with the same id on another board.
export async function ticketBoard(root: string, id: string, agentId: string, argv: string[], asked: boolean, moves: boolean): Promise<TicketBoard> {
  const { tickets, agents, free } = await ticketsNamed(id, agentId);
  const reviewer = agents.get(agentId)?.role === "reviewer";
  const here = tickets.find((ticket) => ticket.root === root && !ticket.removed);
  if (here && (asked || here.relation === "mine" || free)) return { root, reviewer };
  const mine = tickets.filter((ticket) => ticket !== here && ticket.relation === "mine");
  const open = mine.filter((ticket) => !ticket.removed && !ticket.finished);
  const self = actingFor(agentId, agents);
  const held = open.filter((ticket) => holderOf(ticket.claim) === self);
  if (moves && held.length === 1) return { root: held[0].root, reviewer };
  const holder = (claim: Claim) => {
    const agent = holderOf(claim);
    const name = agents.get(agent ?? "")?.title;
    return name ? `"${oneLine(name)}" (${agent})` : (agent ?? "another agent");
  };
  const again = ["paseo-progress", ...argv].map(shellWord).join(" ");
  const elsewhere = (named: Named[]) =>
    named.map(({ root: board, claim, removed, finished }) => {
      const title = `${id} "${oneLine(claim.title)}"`;
      const which = holderOf(claim) === self ? `Your ${title}` : `${title}, a ticket of ${holder(claim)},`;
      return `Nothing was changed. ${which} is on another board${removed || finished ? `, whose run is over: ${board}` : `: cd ${quoted(board)} && ${again}`}`;
    });
  if (!here) return { root, reviewer, hint: elsewhere(open).join("\n") || undefined };
  // A finished run takes no changes and says so itself.
  if (here.finished || (here.relation === "above" && !mine.length)) return { root, reviewer };
  // The command to go on with comes last: agents often read only the last line.
  const refusal = [
    `Not changed: ${id} on the board of ${root} is "${oneLine(here.claim.title)}", a ticket of ${holder(here.claim)}, not yours.`,
    `Nothing was changed. If you take this ticket over, add --owner ${agentId}. To change it all the same, add --anyway.`,
    ...elsewhere(mine),
  ].join("\n");
  return { root, reviewer, refusal };
}
