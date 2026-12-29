import { headline, progress, type Dashboard, type Question } from "./dashboard.ts";
import type { ProgressEvent } from "./events.ts";

// The dashboard cut down to some agents' tickets, and how many tickets that
// leaves out. A ticket belongs to them when any of them added or updated it.
// Anything else belongs to them when it is on such a ticket, or they wrote it.
// `events` is the run the dashboard was built from.
export function dashboardPart(dashboard: Dashboard, events: ProgressEvent[], agents: ReadonlySet<string>): { dashboard: Dashboard; leftOut: number } {
  const theirs = (event: ProgressEvent) => event.by !== undefined && agents.has(event.by);
  const written = new Set<string>();
  const tickets = new Set<string>();
  for (const event of events) {
    if (!theirs(event)) continue;
    if (event.type === "ticket.add" || event.type === "ticket.update") tickets.add(event.id);
    else if (event.type === "deliverable.add" || event.type === "activity.add" || event.type === "stuck.set") written.add(`${event.type} ${event.id}`);
  }
  const keep = (type: ProgressEvent["type"], id: string, ticketId: string | undefined) =>
    written.has(`${type} ${id}`) || (ticketId !== undefined && tickets.has(ticketId));

  const kept = dashboard.tickets.filter((ticket) => tickets.has(ticket.id));
  const stuck = dashboard.stuck.filter((item) => (item.kind === "manual" ? keep("stuck.set", item.id, item.ticketId) : tickets.has(item.ticketId)));
  const keepQuestion = ({ askerId, ticketId }: Question) => (askerId !== undefined && agents.has(askerId)) || (ticketId !== undefined && tickets.has(ticketId));
  const open = dashboard.questions.open.filter(keepQuestion);
  const itemLabel = dashboard.run?.itemLabel ?? "Ticket";
  return {
    leftOut: dashboard.tickets.length - kept.length,
    dashboard: {
      ...dashboard,
      // Waiting for a ticket outside the part still shows, as worked out from the whole run.
      tickets: kept,
      stuck,
      questions: { open, answered: dashboard.questions.answered.filter(keepQuestion) },
      deliverables: dashboard.deliverables.filter((deliverable) => keep("deliverable.add", deliverable.id, deliverable.ticketId)),
      activity: dashboard.activity.filter((entry) => keep("activity.add", entry.id, entry.ticketId)),
      ticker: dashboard.ticker?.by && agents.has(dashboard.ticker.by) ? dashboard.ticker : null,
      headline: headline(kept, itemLabel, open.length, stuck.length),
      progress: progress(kept, dashboard.run?.startedAt),
    },
  };
}
