import type { Cleared, Dashboard } from "./dashboard.ts";
import { headlineText, NOTHING_CLEARED, shortTitle, standing } from "./dashboard.ts";
import { formatAgo, formatClock, formatMinutes, formatWorkDone, minutesSince } from "./format.ts";
import type { QuestionState } from "./question-modes.ts";

const STATUS: Record<string, string> = { not_started: "Not started", working: "Working", blocked: "Blocked", done: "Done", skipped: "Skipped" };
const QUESTION_STATE: Record<QuestionState, string> = {
  stopped: "agent stopped until the answer",
  waiting: "waiting for the answer",
  building: "building with it",
};

// The dashboard as plain text, so an agent can check what the user sees.
// `leftOut` counts the tickets of others that `dashboard` was cut down by.
export function dashboardText(dashboard: Dashboard, nowMs: number, leftOut = 0, cleared: Cleared = NOTHING_CLEARED): string {
  if (!dashboard.run && !dashboard.tickets.length && !leftOut) return 'No run yet. Start one with: paseo-progress start "<title>"';
  const lines: string[] = [];
  const when = (iso: string) => `${formatClock(iso)} (${formatAgo(iso, nowMs)})`;
  lines.push(dashboard.run?.title ?? "Progress");
  if (dashboard.run?.subtitle) lines.push(dashboard.run.subtitle);
  const counts = standing(dashboard.tickets, cleared);
  if (counts) {
    const { working, notStarted, done } = counts;
    const parts = [working && `${working} in progress`, notStarted && `${notStarted} not started`, done && `${done} done`];
    lines.push([...parts.filter(Boolean), ...dashboard.headline.slice(1).map(({ text }) => text)].join(", "));
  } else lines.push(headlineText(dashboard));
  if (dashboard.run?.finished) {
    lines.push(`Finished ${when(dashboard.run.finished.at)}: ${dashboard.run.finished.outcome}`);
    lines.push(`This run is closed. Start new work with: paseo-progress start "<title>"`);
  }
  if (dashboard.ticker) lines.push(`Now: ${dashboard.ticker.text}`);
  if (dashboard.updatedAt) lines.push(`Last updated ${when(dashboard.updatedAt)}`);
  if (dashboard.stale && dashboard.updatedAt) lines.push(`POSSIBLY STALE: no update for ${formatMinutes(minutesSince(dashboard.updatedAt, nowMs))}.`);
  if (dashboard.progress.totalMin && !counts) {
    lines.push(
      `${dashboard.progress.percent}% of estimated work done, ${dashboard.progress.tookMin !== undefined ? "took " : ""}${formatWorkDone(dashboard.progress.doneMin, dashboard.progress.totalMin, dashboard.progress.tookMin)}`,
    );
  }
  if (dashboard.issues.length) {
    lines.push("", `Skipped lines: ${dashboard.issues.map((issue) => `line ${issue.line} (${issue.reason})`).join(", ")}`);
  }
  if (dashboard.stuck.length) {
    lines.push("", "Stuck");
    for (const item of dashboard.stuck) {
      const detail =
        item.kind === "overdue"
          ? `no update for longer than its ${formatMinutes(item.estimateMin)} estimate`
          : item.kind === "blocked"
            ? `blocked${item.note ? `: ${item.note}` : ""}`
            : `${item.id}: ${item.reason}`;
      lines.push(`  ${item.title} (${detail}), since ${when(item.since)}`);
    }
  }
  lines.push("", `${dashboard.run?.itemLabel ?? "Ticket"}s`);
  for (const ticket of dashboard.tickets) {
    const stage = ticket.status === "working" && ticket.stage ? `, ${ticket.stage} stage` : "";
    const other = ticket.waitingFor;
    // A ticket waited for that isn't listed here is named, or its id says nothing.
    const named = other && !dashboard.tickets.some((entry) => entry.id === other.id) ? ` (${other.title})` : "";
    const status = other ? `Waiting for ${other.id}${named}` : STATUS[ticket.status];
    lines.push(`  ${ticket.id}  ${status}${stage}  ${formatMinutes(ticket.estimateMin)}  ${ticket.title}`);
    if (ticket.source) lines.push(`      Source: ${ticket.source.path ?? ticket.source.url}${ticket.source.label ? ` (${ticket.source.label})` : ""}`);
  }
  if (leftOut) {
    const label = (dashboard.run?.itemLabel ?? "Ticket").toLowerCase();
    lines.push(`${leftOut} other ${leftOut === 1 ? `${label} is` : `${label}s are`} left out; "show --all" prints ${leftOut === 1 ? "it" : "them"}.`);
  }
  if (dashboard.questions.open.length) {
    lines.push("", "Questions waiting");
    for (const question of dashboard.questions.open) {
      lines.push(
        `  ${question.id} ${question.ticketId ? `[${question.ticketId}] ` : ""}(${question.title}): ${question.question} You recommended ${question.recommended}, ${QUESTION_STATE[question.state]}${question.big ? `. Big: ${question.big}` : ""}`,
      );
      for (const option of question.options) lines.push(`      ${option.letter}) ${option.label}${option.consequence ? `: ${option.consequence}` : ""}`);
    }
  }
  if (dashboard.questions.answered.length) {
    lines.push("", "Answered");
    for (const question of dashboard.questions.answered) {
      lines.push(
        `  ${question.id} (${question.title}): ${question.answer!.choice}${question.answer!.edited ? `, changed by the user to "${question.answer!.words}"` : ""}${question.answer!.changedCourse ? " (changed course)" : ""}`,
      );
    }
  }
  if (dashboard.deliverables.length) {
    lines.push("", "Latest deliverables");
    for (const deliverable of dashboard.deliverables.slice(0, 5)) {
      const ticket = deliverable.ticketId ? `, ${deliverable.ticketLabel ?? shortTitle(deliverable.ticketId)}` : "";
      lines.push(`  ${deliverable.id}  ${deliverable.title}: ${deliverable.url ?? deliverable.path}${ticket}`);
    }
  }
  if (dashboard.activity.length) {
    lines.push("", "Activity");
    for (const entry of dashboard.activity.slice(0, 5))
      lines.push(`  ${entry.id}  ${entry.ticketId ? `[${entry.ticketId}] ` : ""}${entry.text} (${formatAgo(entry.at, nowMs)})`);
  }
  return lines.join("\n");
}
