// Which board an agent's ticket is on, and whether the one it names is its to change.
import type { AgentRecord } from "./agents.ts";
import { readBoards, withAgent } from "./levels.ts";
import { readRunWithCleared } from "./progress-file.ts";
import { actingFor, type Claim, claimsIn, relationTo } from "../shared/whose.ts";

interface Named {
  root: string;
  claim: Claim;
  relation: "mine" | "above" | "other" | "finished";
}

interface Found {
  tickets: Named[];
  agents: Map<string, AgentRecord>;
  // A session of the user's, or an agent Paseo doesn't know. It may change any ticket.
  free: boolean;
}

// The tickets with this id in the unfinished runs of all worktrees, as `agentId`
// stands to them, and the one on the board at `root` when its run is finished.
async function ticketsNamed(root: string, id: string, agentId: string | undefined): Promise<Found> {
  const boards = (await readBoards()).boards.filter((board) => !board.removed && (board.root === root || !board.dashboard.run?.finished));
  const agents = withAgent(boards, agentId);
  const claims = boards.map(({ events }) => claimsIn(events, agents));
  const all = claims.flatMap((own) => [...own.values()]);
  const tickets = await Promise.all(
    boards.map(async ({ root: on, directory, dashboard }, index): Promise<Named[]> => {
      const claim = claims[index].get(id) ?? claimsIn(await readRunWithCleared(directory), agents).get(id);
      if (!claim) return [];
      if (dashboard.run?.finished) return [{ root: on, claim, relation: "finished" }];
      return [{ root: on, claim, relation: agentId ? relationTo(agentId, claim, agents, all) : "other" }];
    }),
  );
  return { tickets: tickets.flat(), agents, free: !agentId || !agents.get(actingFor(agentId, agents))?.parentId };
}

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();
const quoted = (path: string) => `'${path.replaceAll("'", `'\\''`)}'`;

// For `ticket find`: the one on this board first, then the agent's own on others.
export async function findTickets(root: string, id: string, agentId: string | undefined): Promise<string[]> {
  const { tickets } = await ticketsNamed(root, id, agentId);
  return tickets
    .filter((ticket) => ticket.root === root || ticket.relation === "mine")
    .toSorted((a, b) => Number(b.root === root) - Number(a.root === root))
    .map(({ root: board, claim, relation }) => [relation, board, oneLine(claim.title)].join("\t"));
}

// Why `agentId` may not change this ticket, or nothing when it may. A ticket of
// an agent above is given down on purpose, unless the agent has one with the
// same id on another board: then it is in the wrong folder.
export async function notYours(root: string, id: string, agentId: string | undefined): Promise<string | undefined> {
  if (!agentId) return undefined;
  const { tickets, agents, free } = await ticketsNamed(root, id, agentId);
  const here = tickets.find((ticket) => ticket.root === root);
  const mine = tickets.filter((ticket) => ticket.root !== root && ticket.relation === "mine");
  // A finished run takes no changes and says so itself.
  if (free || !here || here.relation === "finished" || here.relation === "mine" || (here.relation === "above" && !mine.length)) return undefined;
  const holder = here.claim.owners.at(-1) ?? here.claim.first ?? here.claim.openedBy;
  const name = agents.get(holder ?? "")?.title;
  return [
    `Not changed: ${id} on the board of ${root} is "${oneLine(here.claim.title)}", a ticket of ${name ? `"${oneLine(name)}" (${holder})` : (holder ?? "another agent")}, not yours.`,
    ...mine.map((ticket) => `Your ${id}, "${oneLine(ticket.claim.title)}", is on another board. Run the command there: cd ${quoted(ticket.root)}`),
    `If you take this ticket over, add --owner ${agentId}. To change it all the same, add --anyway.`,
  ].join("\n");
}
