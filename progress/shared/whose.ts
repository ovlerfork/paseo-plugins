// Whose a ticket is. Every board counts its tickets from T01, so an agent that
// runs a command in the wrong folder writes on a ticket of someone else's.
import type { ProgressEvent } from "./events.ts";
import { type AgentLink, upFrom } from "./levels.ts";

type Agents = ReadonlyMap<string, AgentLink>;

export interface Claim {
  title: string;
  openedBy?: string;
  // Whose it was before an owner was recorded, see ticketHoldings.
  first?: string;
  // The recorded owners, the present one last.
  owners: string[];
}

// The tickets of a run, by id.
export function claimsIn(events: ProgressEvent[], agents: Agents): Map<string, Claim> {
  const claims = new Map<string, Claim>();
  for (const event of events) {
    if (event.type === "ticket.add") claims.set(event.id, { title: event.title, openedBy: event.by, owners: event.owner ? [event.owner] : [] });
    else if (event.type === "ticket.remove") claims.delete(event.id);
    else if (event.type === "ticket.update") {
      const claim = claims.get(event.id);
      if (!claim) continue;
      if (event.title) claim.title = event.title;
      if (event.owner && event.owner !== claim.owners.at(-1)) claim.owners.push(event.owner);
      if (!claim.first && !claim.owners.length && event.by && event.by !== claim.openedBy) {
        const isReviewer = agents.get(event.by)?.role === "reviewer";
        if (!isReviewer && claim.openedBy && [...upFrom(event.by, agents)].includes(claim.openedBy)) claim.first = event.by;
      }
    }
  }
  return claims;
}

// A reviewer works on the ticket of the agent that asked for the review.
export function actingFor(id: string, agents: Agents): string {
  for (const next of upFrom(id, agents)) if (agents.get(next)?.role !== "reviewer") return next;
  return id;
}

// "mine": the agent has or had it, opened it, or it is of an agent below it. One
// that took a ticket over from another stands in for that agent on its other
// tickets too. "above": an agent above it has or had it, or opened it and no
// owner is recorded.
export function relationTo(id: string, claim: Claim, agents: Agents, all: Iterable<Claim>): "mine" | "above" | "other" {
  const self = actingFor(id, agents);
  const { openedBy, first, owners } = claim;
  const owner = owners.at(-1);
  const standsFor = new Set([id, self]);
  for (const { owners: had } of all) had.slice(0, Math.max(0, had.lastIndexOf(self))).forEach((before) => standsFor.add(before));
  const isOf = (agent: string | undefined) => [...upFrom(agent, agents)].some((above) => standsFor.has(above));
  if (owners.some((agent) => standsFor.has(agent)) || isOf(owner) || isOf(first) || isOf(openedBy)) return "mine";
  const above = new Set(upFrom(self, agents));
  return [...owners, first, owner ? undefined : openedBy].some((agent) => agent !== undefined && above.has(agent)) ? "above" : "other";
}
