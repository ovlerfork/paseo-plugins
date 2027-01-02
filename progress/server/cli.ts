// The command agents run to record progress. Each command appends one event
// to the worktree's progress file and prints what it recorded.
import { existsSync, realpathSync, statSync } from "node:fs";
import { relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { isSettled, type Dashboard, type NextIds } from "../shared/dashboard.ts";
import { DELIVERABLE_KINDS, TICKET_STATUSES, type FileLink, type ProgressEvent } from "../shared/events.ts";
import { QUESTION_MODE_RULES, type QuestionMode } from "../shared/question-modes.ts";
import {
  appendProgress,
  clearFinished,
  countCleared,
  InvalidEvent,
  moveEarlierRuns,
  readProgress,
  readRecorded,
  readRun,
  type ClearedTickets,
  type EventDraft,
} from "./progress-file.ts";
import { outside, progressRoot } from "./paths.ts";
import { installLauncher } from "./launcher.ts";
import { clearRemovedWorktrees, findStore, historyFolder, saveRunCopy, rememberRoot } from "./store.ts";
import { readQuestionMode } from "./question-mode.ts";
import { openTasks } from "./levels.ts";
import { dashboardText } from "../shared/show.ts";
import { dashboardPart } from "../shared/part.ts";
import { agentRecords, partOf, recordedIn, type Recorded } from "./agents.ts";
import { alreadyAnswered, askedBefore, boardOf, findAnswered, waitingAgents } from "./project-questions.ts";
import { findTickets, ticketBoard } from "./whose.ts";
import { afterAnswer, choiceOf, isAsRecommended, recipientsOf } from "../shared/questions.ts";
import { formatMinutes } from "../shared/format.ts";
import { imageMimeType } from "../shared/attachments.ts";
import { homedir } from "node:os";

export interface CliOptions {
  cwd: string;
  now?: () => Date;
  out?: (line: string) => void;
  // The Paseo agent running the command, recorded on each event it writes.
  agentId?: string;
  agentCwd?: string;
}

class UsageError extends Error {}

interface State {
  dashboard: Dashboard;
  nextIds: NextIds;
  events: ProgressEvent[];
  recorded(): Recorded;
  cleared: ClearedTickets;
}

interface Command {
  usage: string;
  summary: string;
  options?: Record<string, { type: "string" | "boolean"; multiple?: boolean }>;
  run(args: {
    positionals: string[];
    values: Record<string, string | boolean | Array<string | boolean> | undefined>;
    state: State;
    cwd: string;
    root: string;
    mode: QuestionMode;
    agentId?: string;
    reviewer?: boolean;
  }): { event: EventDraft | EventDraft[]; message: string };
}

const USAGE_NAME = "paseo-progress";

const ANSWER_COMES =
  "The user sees the question on Progress, and the answer comes to you as a message. Don't put the question in a reply or hand it to another agent.";

function modeLine(mode: QuestionMode): string {
  return `Question mode: ${QUESTION_MODE_RULES[mode].label}, set by the user in Paseo's Settings. For each question, do what "question ask" prints.`;
}

function required(value: string | undefined, name: string): string {
  if (!value?.trim()) throw new UsageError(`Missing ${name}.`);
  return value.trim();
}

function minutesOption(value: unknown, name: string): number | undefined {
  if (value === undefined) return undefined;
  const number = Number(value);
  if (!Number.isInteger(number) || number <= 0) throw new UsageError(`--${name} must be a whole number of minutes, like 90.`);
  return number;
}

// Words agents write for a status.
const STATUS_WORDS: Record<string, string> = { in_progress: "working" };
const FINISHED_STAGE = /^\s*(done|finished|completed?|完成|已完成)\s*$/i;

function statusOption(value: unknown) {
  if (value === undefined) return undefined;
  const word = String(value).toLowerCase().replace(/-/g, "_");
  const status = STATUS_WORDS[word] ?? word;
  if (!(TICKET_STATUSES as readonly string[]).includes(status)) {
    throw new UsageError(`--status must be one of: ${TICKET_STATUSES.join(", ")}.`);
  }
  return status as (typeof TICKET_STATUSES)[number];
}

function stringOption(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function listOption(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
}

// "A=Even out the spacing | Cards look balanced" → letter, label, consequence.
function parseOption(raw: string) {
  const match = /^\s*([A-Za-z])\s*=\s*(.+)$/.exec(raw);
  if (!match) throw new UsageError(`--option must look like "A=<label> | <consequence>", got "${raw}".`);
  const [label, ...rest] = match[2].split("|").map((part) => part.trim());
  if (!label) throw new UsageError(`--option ${match[1].toUpperCase()} needs a label.`);
  return { letter: match[1].toUpperCase(), label, consequence: rest.join(" | ") || undefined };
}

const URL_PATTERN = /^[a-z][a-z\d+.-]*:\/\//i;

// "path/to/file.png=Before and after" → root-relative path and optional label.
// "https://example.com/?q=1=Preview" → URL and label: an "=" right after a
// query key belongs to the URL.
function parseFile(raw: string, cwd: string, root: string) {
  const isUrl = URL_PATTERN.test(raw);
  let index = isUrl ? raw.lastIndexOf("=") : raw.indexOf("=");
  if (isUrl) while (index !== -1 && /[?&][^=&#]*$/.test(raw.slice(0, index))) index = raw.lastIndexOf("=", index - 1);
  const target = (index === -1 ? raw : raw.slice(0, index)).trim();
  const label = index === -1 ? undefined : raw.slice(index + 1).trim() || undefined;
  if (!target) throw new UsageError(`--file needs a path or URL, got "${raw}".`);
  if (!isUrl) return { path: rootRelative(target, cwd, root), label };
  if (!/^https?:\/\//i.test(target)) throw new UsageError("Only http(s) URLs are supported; give local files as a path.");
  return { url: target, label };
}

function existingActivity(state: State, id: string | undefined) {
  const wanted = required(id, "activity id").toUpperCase();
  const entry = state.dashboard.activity.find((candidate) => candidate.id === wanted);
  if (!entry) {
    const known = state.dashboard.activity.map((candidate) => candidate.id).join(", ") || "none";
    throw new UsageError(`No activity ${wanted} in this run. Activity: ${known}.`);
  }
  return entry;
}

function existingQuestion(state: State, id: string | undefined) {
  // Another board's reference has the board in front; the command has gone there by now.
  const wanted = required(id, "question id").split("/").at(-1)!.toUpperCase();
  const { open, answered } = state.dashboard.questions;
  const question = [...open, ...answered].find((candidate) => candidate.id === wanted);
  if (!question) {
    const known = [...open, ...answered].map((candidate) => candidate.id).join(", ") || "none";
    throw new UsageError(`No question ${wanted} in this run. Questions: ${known}.`);
  }
  return question;
}

function recommendOption(recommend: string, letters: string[]): string {
  if (!letters.length) return recommend;
  if (!/^[A-Za-z]$/.test(recommend) || !letters.includes(recommend.toUpperCase())) {
    throw new UsageError(`--recommend must be one of the option letters: ${letters.join(", ")}.`);
  }
  return recommend.toUpperCase();
}

function existingTicket(state: State, id: string | undefined) {
  const wanted = required(id, "ticket id").toUpperCase();
  const ticket = state.dashboard.tickets.find((candidate) => candidate.id.toUpperCase() === wanted) ?? state.cleared.bringBack(wanted);
  if (!ticket) {
    const known = state.dashboard.tickets.map((candidate) => candidate.id).join(", ") || "none";
    throw new UsageError(`No ticket ${wanted} in this run. Tickets: ${known}.`);
  }
  return ticket;
}

// What still has to be settled before a run can finish.
function unfinishedWork(dashboard: Dashboard): string[] {
  const label = (dashboard.run?.itemLabel ?? "Ticket").toLowerCase();
  const tickets = dashboard.tickets.filter((ticket) => !isSettled(ticket));
  const flagged = dashboard.stuck.filter((item) => item.kind === "manual");
  // One from an earlier run is no work of this run. It stays open when this one ends.
  const questions = dashboard.questions.open.filter((question) => !question.fromEarlierRun);
  return [
    questions.length
      ? `open questions ${questions.map((question) => question.id).join(", ")} (record the answer with "question answer", or withdraw with "question remove")`
      : "",
    tickets.length ? `${label}s not done or skipped: ${tickets.map((ticket) => ticket.id).join(", ")}` : "",
    flagged.length ? `flagged blockers ${flagged.map((item) => item.id).join(", ")} (clear with "stuck clear")` : "",
  ].filter(Boolean);
}

function shown(value: unknown) {
  return typeof value === "object" ? ((value as FileLink).path ?? (value as FileLink).url) : value;
}

function clearTicker() {
  return { event: { type: "ticker.clear" as const }, message: "Ticker cleared" };
}

const ANYWAY =
  "A ticket of an agent you have nothing to do with is not changed: ids start at T01 on every board, so you may be in the wrong folder. The answer says where yours is. --anyway changes it all the same.";

const commands: Record<string, Command> = {
  start: {
    usage: `start "<title>" [--subtitle <text>] [--item-label <word>]`,
    summary:
      "Start a new run. Earlier runs leave the dashboard and stay in a file beside it. Questions the user has not answered yet stay open, and it prints them.",
    options: { subtitle: { type: "string" }, "item-label": { type: "string" } },
    run({ positionals, values, state, mode, agentId }) {
      const title = required(positionals[0], "run title");
      const open = state.dashboard.questions.open.map(
        ({ id, title: about, question, askerId }) =>
          `\n  ${id} ${about} (asked by ${askerId === agentId ? "you" : "another agent"}): ${question.replace(/\s+/g, " ")}`,
      );
      return {
        event: { type: "run.start", title, subtitle: stringOption(values.subtitle), itemLabel: stringOption(values["item-label"]) },
        message: `Started run: ${title}\n${modeLine(mode)}${open.length ? `\nStill open from before, and the user can still answer them. Withdraw one that no longer matters with "question remove <id>":${open.join("")}` : ""}`,
      };
    },
  },
  finish: {
    usage: `finish "<outcome>"`,
    summary:
      "Close the run with a one-line outcome. Every ticket must be done or skipped, no question open, nothing flagged stuck. New work after this needs start.",
    run({ positionals, state }) {
      const outcome = required(positionals[0], "outcome");
      if (!state.dashboard.run) throw new UsageError("No run to finish.");
      const left = unfinishedWork(state.dashboard);
      if (left.length) throw new UsageError(`Can't finish yet. Still open: ${left.join("; ")}.`);
      return { event: { type: "run.finish", outcome }, message: `Finished run: ${state.dashboard.run.title}` };
    },
  },
  "ticket add": {
    usage: `ticket add "<title>" --estimate <minutes> [--owner <agent id>] [--status <status>] [--stage <name>] [--waits-for <id>] [--source <path or http(s) URL>[=<label>]]`,
    summary:
      "Add a ticket. Prints its id (T01, T02, ...). --stage names the step in progress when it starts as working, like Build. --waits-for names a ticket it can't start before; that is the order of work, not a blocker. --source is where the ticket is written up, like its spec file or issue link.",
    options: {
      estimate: { type: "string" },
      status: { type: "string" },
      stage: { type: "string" },
      owner: { type: "string" },
      "waits-for": { type: "string" },
      source: { type: "string" },
    },
    run({ positionals, values, state, cwd, root }) {
      const waitsFor = values["waits-for"] === undefined ? undefined : existingTicket(state, stringOption(values["waits-for"])).id;
      const title = required(positionals[0], "ticket title");
      const estimateMin = minutesOption(values.estimate, "estimate");
      if (estimateMin === undefined) throw new UsageError("Missing --estimate <minutes>.");
      const source = values.source === undefined ? undefined : parseFile(String(values.source), cwd, root);
      const stage = stringOption(values.stage)?.trim() || undefined;
      const id = state.nextIds.ticket;
      return {
        event: { type: "ticket.add", id, title, estimateMin, owner: stringOption(values.owner), status: statusOption(values.status), stage, waitsFor, source },
        message: `Added ${id}: ${title} (${formatMinutes(estimateMin)})${stage ? `, stage ${stage}` : ""}${waitsFor ? `, waits for ${waitsFor}` : ""}${source ? `, source ${source.path ?? source.url}` : ""}`,
      };
    },
  },
  "ticket update": {
    usage: `ticket update <id> [--owner <agent id>] [--status <status>] [--stage <name>] [--title <text>] [--estimate <minutes>] [--note <text>] [--waits-for <id>] [--source <path or http(s) URL>[=<label>]] [--anyway]`,
    summary: `Change a ticket. Statuses: ${TICKET_STATUSES.join(", ")}. --stage names the step in progress, like Build or Fixes ("" clears it). --waits-for names a ticket it can't start before ("" clears it); waiting is not stuck, so don't mark it blocked for that. --source is where the ticket is written up ("" clears it). --stage Done finishes the ticket. It works from any folder: when the board there has no ticket of yours with this id, your own on another board is changed, never one of an agent below you; the answer gives the command for that. ${ANYWAY}`,
    options: {
      anyway: { type: "boolean" },
      status: { type: "string" },
      stage: { type: "string" },
      title: { type: "string" },
      estimate: { type: "string" },
      note: { type: "string" },
      owner: { type: "string" },
      "waits-for": { type: "string" },
      source: { type: "string" },
    },
    run({ positionals, values, state, cwd, root, reviewer }) {
      const ticket = existingTicket(state, positionals[0]);
      let status = statusOption(values.status);
      let stage = stringOption(values.stage);
      // Said as a stage, the ticket would stay in work. A reviewer is done with its review, not with the ticket.
      if (!status && !reviewer && stage && FINISHED_STAGE.test(stage)) [status, stage] = ["done", undefined];
      const rawWaitsFor = values["waits-for"] === undefined ? undefined : String(values["waits-for"]).trim();
      const waitsFor = rawWaitsFor === undefined || rawWaitsFor === "" ? rawWaitsFor : existingTicket(state, rawWaitsFor).id;
      if (waitsFor && waitsFor === ticket.id) throw new UsageError(`${ticket.id} can't wait for itself.`);
      // Refuse a loop (T01 waits for T02 waits for T01): neither could ever start.
      for (let next = waitsFor ? state.dashboard.tickets.find((entry) => entry.id === waitsFor) : undefined, seen = 0; next?.waitsFor && seen < 1000; seen++) {
        if (next.waitsFor === ticket.id)
          throw new UsageError(`${ticket.id} can't wait for ${waitsFor}: ${next.id} already waits for ${ticket.id}, so neither could start.`);
        next = state.dashboard.tickets.find((entry) => entry.id === next!.waitsFor);
      }
      const event = {
        type: "ticket.update" as const,
        id: ticket.id,
        title: stringOption(values.title),
        owner: stringOption(values.owner),
        estimateMin: minutesOption(values.estimate, "estimate"),
        status,
        stage,
        note: stringOption(values.note),
        waitsFor,
        source: values.source === undefined ? undefined : String(values.source).trim() === "" ? ("" as const) : parseFile(String(values.source), cwd, root),
      };
      const changes = Object.entries(event).filter(([key, value]) => key !== "type" && key !== "id" && value !== undefined);
      if (!changes.length) throw new UsageError("Nothing to change. Pass --owner, --status, --stage, --title, --estimate, --note, --waits-for, or --source.");
      return { event, message: `Updated ${ticket.id}: ${changes.map(([key, value]) => `${key} ${shown(value)}`).join(", ")}` };
    },
  },
  "ticket remove": {
    usage: `ticket remove <id> [--anyway]`,
    summary: `Remove a ticket from the dashboard. ${ANYWAY}`,
    options: { anyway: { type: "boolean" } },
    run({ positionals, state }) {
      const ticket = existingTicket(state, positionals[0]);
      return { event: { type: "ticket.remove", id: ticket.id }, message: `Removed ${ticket.id}: ${ticket.title}` };
    },
  },
  "ticket restore": {
    usage: `ticket restore <id> ... | --all`,
    summary:
      "Bring back finished tickets that were cleared from a run several agents share, with their notes, activity and deliverables. They stay until they are updated again. Moving a cleared ticket back to an unfinished status brings it back too.",
    options: { all: { type: "boolean" } },
    run({ positionals, values, state }) {
      const ids = values.all ? state.cleared.ids() : positionals;
      if (!ids.length) throw new UsageError(values.all ? "No cleared tickets in this run." : "Missing ticket id.");
      const tickets = ids.map((id) => existingTicket(state, id));
      // An update that changes nothing keeps a finished ticket from being cleared again.
      return { event: tickets.map(({ id }) => ({ type: "ticket.update", id })), message: `Restored ${tickets.map(({ id }) => id).join(", ")}` };
    },
  },
  "question ask": {
    usage: `question ask "<short title>" "<question>" [--option "A=<label> | <consequence>" ...] --recommend <letter or word> [--big "<why, in a few plain words>"] [--background <text>] [--file <path or http(s) URL>[=<label>] ...] [--raised-by <text>] [--ticket <id>] [--new]`,
    summary:
      "Ask the user a question. When the project has answered or open questions, it asks nothing at first and prints the answers closest to yours and what is open; if none of them settles yours, search the other answers with question find, then run it again with --new. Prints its reference (Q1, Q2, ...) and what to do until the answer, which depends on the question mode the user picks in Paseo's Settings: Stop (stop all work until an answer), Work around (build nothing the question affects, work on the rest), or Keep building (build your recommendation now, change course if the user picks another). --recommend is the option you would pick. Add --big with the reason when the question is big; it only changes what you do in Keep building, where a big question holds like Work around. A question is big when one of these holds, and only then: (1) building your recommendation before the answer would mean something leaves this computer: pushing, publishing, deploying, changing live data, sending messages, spending money; (2) the answer sets something people or programs outside this repo will rely on: a saved data format, a database schema, a public API, command or setting name, or removing or renaming something people already use; (3) most of the tickets or steps still ahead would be built on the answer. Every other question is small, large code changes included. When you can't name the test it meets, it's small. Name the test in the --big reason.",
    options: {
      option: { type: "string", multiple: true },
      recommend: { type: "string" },
      big: { type: "string" },
      background: { type: "string" },
      file: { type: "string", multiple: true },
      "raised-by": { type: "string" },
      new: { type: "boolean" },
      ticket: { type: "string" },
    },
    run({ positionals, values, state, cwd, root, mode, agentId }) {
      const title = required(positionals[0], "short title");
      const ticket = values.ticket === undefined ? undefined : existingTicket(state, stringOption(values.ticket));
      const question = required(positionals[1], "question");
      const options = listOption(values.option).map(parseOption);
      const letters = options.map((option) => option.letter);
      const duplicate = letters.find((letter, index) => letters.indexOf(letter) !== index);
      if (duplicate) throw new UsageError(`Option ${duplicate} is given twice.`);
      const recommend = recommendOption(required(stringOption(values.recommend), "--recommend (the option you would pick)"), letters);
      const id = state.nextIds.question;
      const big = values.big === undefined ? undefined : required(stringOption(values.big), "--big reason (why the question is big)");
      const rules = QUESTION_MODE_RULES[mode];
      const rule = `Mode: ${rules.label}. ${rules.askRule({ recommend, big: Boolean(big) })}`;
      return {
        event: {
          type: "question.ask",
          id,
          title,
          question,
          options: options.length ? options : undefined,
          recommend,
          mode,
          big,
          background: stringOption(values.background),
          files: listOption(values.file).length ? listOption(values.file).map((raw) => parseFile(raw, cwd, root)) : undefined,
          raisedBy: stringOption(values["raised-by"]),
          ticket: ticket?.id,
        },
        message: `Asked ${id} (${title}). You recommend ${recommend}. ${rule}${agentId ? `\n${ANSWER_COMES}` : ""}`,
      };
    },
  },
  "question answer": {
    usage: `question answer <id> <choice> [--words "<what the user said>"]`,
    summary:
      "Record an answer the user gave in chat. Choice is an option letter or the user's own short answer. Progress sends it to the other agents that wait for it. An answer the user gives on Progress is on record already.",
    options: { words: { type: "string" } },
    run({ positionals, values, state, agentId }) {
      const question = existingQuestion(state, positionals[0]);
      const choice = choiceOf(question, required(positionals[1], "choice"));
      const letters = question.options.map((option) => option.letter);
      if (/^[A-Za-z]$/.test(choice) && letters.length && !letters.includes(choice)) {
        throw new UsageError(`${question.id} has options ${letters.join(", ")}, not ${choice.toUpperCase()}.`);
      }
      const asRecommended = isAsRecommended(question, { choice });
      const recipients = recipientsOf(question, agentId);
      return {
        event: {
          type: "question.answer",
          id: question.id,
          choice,
          words: stringOption(values.words),
          changedCourse: question.state === "building" && !asRecommended ? true : undefined,
          recipients: recipients.length ? recipients : undefined,
        },
        message: `Answered ${question.id}: ${choice}${asRecommended ? " (as you recommended)" : ` (not your recommendation, ${question.recommended})`}. ${afterAnswer(question, { choice })}${recipients.length ? ` Progress sends the answer to the other ${recipients.length === 1 ? "agent that waits" : `${recipients.length} agents that wait`} for it.` : ""}`,
      };
    },
  },
  "question follow": {
    usage: `question follow <reference>`,
    summary:
      'Get the answer to a question another agent has asked. The reference is the one "question ask" printed, like Q3, or shop-1a2b3c4d/Q3 for another worktree of the project.',
    run({ positionals, state, agentId }) {
      const question = existingQuestion(state, positionals[0]);
      if (!agentId) throw new UsageError("Only an agent that Paseo runs can follow a question.");
      if (question.answer) throw new UsageError(alreadyAnswered(question));
      if (recipientsOf(question).includes(agentId)) throw new UsageError(`You get the answer to ${question.id} already.`);
      return {
        event: { type: "question.follow", id: question.id },
        message: `You follow ${positionals[0]} (${question.title}). Progress sends you the answer.`,
      };
    },
  },
  "question update": {
    usage: `question update <id> [--recommend <letter or word>] [--background <text>] [--question <text>] [--file <path or http(s) URL>[=<label>] ...]`,
    summary: "Add detail to a question: change your recommendation while it's open, replace its background or wording, or add files. Its reference stays.",
    options: { recommend: { type: "string" }, background: { type: "string" }, question: { type: "string" }, file: { type: "string", multiple: true } },
    run({ positionals, values, state, cwd, root, mode }) {
      const question = existingQuestion(state, positionals[0]);
      const files = listOption(values.file).map((raw) => parseFile(raw, cwd, root));
      let recommend: string | undefined;
      if (values.recommend !== undefined) {
        if (question.answer) throw new UsageError(`${question.id} was already answered, so its recommendation can't change.`);
        const letters = question.options.map((option) => option.letter);
        recommend = recommendOption(required(stringOption(values.recommend), "--recommend (the option you would pick)"), letters);
        if (recommend === question.recommended) throw new UsageError(`${question.id} already recommends ${recommend}.`);
      }
      const event = {
        type: "question.update" as const,
        id: question.id,
        question: stringOption(values.question),
        background: stringOption(values.background),
        files: files.length ? files : undefined,
        recommend,
      };
      if (!event.question && !event.background && !event.files && !recommend)
        throw new UsageError("Nothing to change. Pass --recommend, --background, --question, or --file.");
      if (!recommend) return { event, message: `Updated ${question.id} (${question.title})` };
      const rules = QUESTION_MODE_RULES[mode];
      const next =
        question.state === "building"
          ? `Undo the work built on ${question.recommended} and build ${recommend} instead.`
          : `Mode: ${rules.label}. ${rules.askRule({ recommend, big: Boolean(question.big) })}`;
      return { event, message: `${question.id} now recommends ${recommend} (was ${question.recommended}). ${next}` };
    },
  },
  "question remove": {
    usage: `question remove <id>`,
    summary: "Withdraw a question. Its reference is not reused.",
    run({ positionals, state }) {
      const question = existingQuestion(state, positionals[0]);
      return { event: { type: "question.remove", id: question.id }, message: `Removed ${question.id} (${question.title})` };
    },
  },
  "deliverable add": {
    usage: `deliverable add "<title>" <path or http(s) URL> [--ticket <id>] [--kind ${DELIVERABLE_KINDS.join("|")}]`,
    summary: `Add something the user can review. Paths are relative to where you run the command. Prints its id (D1, D2, ...); the same path or URL again updates that entry. An HTML deliverable opens in Paseo's sandboxed preview, which blocks everything from the web, so put its CSS in the page and embed images as data URIs. In the preview, storage APIs and navigator.clipboard throw an error. The alert, confirm, prompt and window.open calls and form submits do nothing. One syntax error stops a whole script.`,
    options: { ticket: { type: "string" }, kind: { type: "string" } },
    run({ positionals, values, state, cwd, root }) {
      const title = required(positionals[0], "deliverable title");
      const target = required(positionals[1], "path or URL");
      const ticket = values.ticket === undefined ? undefined : existingTicket(state, stringOption(values.ticket));
      const kind = stringOption(values.kind);
      if (kind !== undefined && !(DELIVERABLE_KINDS as readonly string[]).includes(kind)) {
        throw new UsageError(`--kind must be one of: ${DELIVERABLE_KINDS.join(", ")}.`);
      }
      const isUrl = URL_PATTERN.test(target);
      if (isUrl && !/^https?:\/\//i.test(target)) throw new UsageError("Only http(s) URLs are supported; give local files as a path.");
      const path = isUrl ? undefined : rootRelative(target, cwd, root);
      // The same file or link again renames its entry; the list holds each once.
      const listed = state.dashboard.deliverables.find((candidate) => (isUrl ? candidate.url === target : candidate.path === path));
      const id = listed?.id ?? state.nextIds.deliverable;
      return {
        event: {
          type: "deliverable.add",
          id,
          title,
          ...(isUrl ? { url: target } : { path }),
          ticket: ticket?.id ?? listed?.ticketId,
          kind: (kind as (typeof DELIVERABLE_KINDS)[number] | undefined) ?? guessKind(target, isUrl, cwd),
        },
        message: `${listed ? "Updated" : "Added"} ${id}: ${title}`,
      };
    },
  },
  "deliverable remove": {
    usage: `deliverable remove <id>`,
    summary: "Remove a deliverable from the dashboard.",
    run({ positionals, state }) {
      const wanted = required(positionals[0], "deliverable id").toUpperCase();
      const deliverable = state.dashboard.deliverables.find((candidate) => candidate.id === wanted);
      if (!deliverable) {
        const known = state.dashboard.deliverables.map((candidate) => candidate.id).join(", ") || "none";
        throw new UsageError(`No deliverable ${wanted} in this run. Deliverables: ${known}.`);
      }
      return { event: { type: "deliverable.remove", id: deliverable.id }, message: `Removed ${deliverable.id}: ${deliverable.title}` };
    },
  },
  "activity add": {
    usage: `activity add "<text>" [--ticket <id>]`,
    summary: "Log a short note in the Activity feed, on the ticket it is about. Prints its id (A1, A2, ...).",
    options: { ticket: { type: "string" } },
    run({ positionals, values, state }) {
      const text = required(positionals[0], "activity text");
      const ticket = values.ticket === undefined ? undefined : existingTicket(state, stringOption(values.ticket));
      const id = state.nextIds.activity;
      return { event: { type: "activity.add", id, text, ticket: ticket?.id }, message: `Logged ${id}${ticket ? ` on ${ticket.id}` : ""}: ${text}` };
    },
  },
  "activity update": {
    usage: `activity update <id> "<text>"`,
    summary: "Reword an activity note.",
    run({ positionals, state }) {
      const entry = existingActivity(state, positionals[0]);
      const text = required(positionals[1], "activity text");
      return { event: { type: "activity.update", id: entry.id, text }, message: `Updated ${entry.id}: ${text}` };
    },
  },
  "activity remove": {
    usage: `activity remove <id>`,
    summary: "Remove an activity note.",
    run({ positionals, state }) {
      const entry = existingActivity(state, positionals[0]);
      return { event: { type: "activity.remove", id: entry.id }, message: `Removed ${entry.id}: ${entry.text}` };
    },
  },
  "ticker set": {
    usage: `ticker set "<text>"`,
    summary: 'Show one line at the top saying what you are doing right now. Pass "" to hide it.',
    run({ positionals }) {
      if (positionals[0]?.trim() === "") return clearTicker();
      const text = required(positionals[0], "ticker text");
      return { event: { type: "ticker.set", text }, message: `Ticker: ${text}` };
    },
  },
  "ticker clear": {
    usage: `ticker clear`,
    summary: "Hide the ticker line.",
    run: clearTicker,
  },
  "stuck set": {
    usage: `stuck set "<reason>" [--ticket <id>]`,
    summary: "Flag a blocker that is not a ticket status. Prints its id (S1, S2, ...).",
    options: { ticket: { type: "string" } },
    run({ positionals, values, state }) {
      const reason = required(positionals[0], "reason");
      const ticket = values.ticket === undefined ? undefined : existingTicket(state, stringOption(values.ticket));
      const id = state.nextIds.stuck;
      return { event: { type: "stuck.set", id, reason, ticket: ticket?.id }, message: `Flagged ${id}: ${reason}` };
    },
  },
  "stuck clear": {
    usage: `stuck clear <id>`,
    summary: "Clear a flagged blocker.",
    run({ positionals, state }) {
      const wanted = required(positionals[0], "stuck id").toUpperCase();
      const item = state.dashboard.stuck.find((candidate) => candidate.kind === "manual" && candidate.id === wanted);
      if (!item || item.kind !== "manual") {
        const known = state.dashboard.stuck.flatMap((candidate) => (candidate.kind === "manual" ? [candidate.id] : [])).join(", ") || "none";
        throw new UsageError(`No flagged blocker ${wanted}. Flagged: ${known}.`);
      }
      return { event: { type: "stuck.clear", id: item.id }, message: `Cleared ${item.id}: ${item.reason}` };
    },
  },
};

// Stored relative to the worktree root so the panel can resolve it against
// the workspace directory; paths outside the worktree stay absolute.
function rootRelative(target: string, cwd: string, root: string): string {
  const absolute = resolve(cwd, target);
  const inside = relative(root, absolute);
  const suffix = target.endsWith("/") || statSync(absolute, { throwIfNoEntry: false })?.isDirectory() ? "/" : "";
  if (!inside) return "./";
  return outside(inside) ? absolute + suffix : inside + suffix;
}

function guessKind(target: string, isUrl: boolean, cwd: string): (typeof DELIVERABLE_KINDS)[number] {
  if (isUrl) return "link";
  if (target.endsWith("/") || statSync(resolve(cwd, target), { throwIfNoEntry: false })?.isDirectory()) return "folder";
  if (imageMimeType(target)) return "screenshot";
  return "file";
}

const SHOW_SUMMARY =
  "Print the dashboard as text: what the user sees in the Progress panel. An agent that another agent started gets only its part: the tickets of its coordinator and the agents below that, or its own when it has no coordinator. --all prints everyone's.";
const FIND_USAGE = `question find "<words>"`;
const FIND_SUMMARY =
  "Print the questions with these words that the user has answered in this project, in any worktree and run, with the user's words. The closest come first.";
const TICKET_FIND_USAGE = "ticket find <id>";
const TICKET_FIND_SUMMARY =
  "Print the worktree and the title of the ticket you mean by this id, with a tab between: the one of the git worktree you run it in, or else the only one that is yours or of an agent below you, on any board, finished or not. With several, it prints them all and you mean none for sure. For scripts.";
const WAITING_SUMMARY = "Print the ids of the agents that wait for an answer from the user, one per line, across every worktree on this computer. For scripts.";
const INSTALL_SUMMARY =
  "Write the paseo-progress launcher (default ~/.local/bin/paseo-progress). It runs this command from whichever copy of the plugin Paseo is running.";
const DEFAULT_LAUNCHER = "~/.local/bin/paseo-progress";

// `dashboard` cut to the part `agentId` reads. All of it when Paseo's record of
// the agents can't be read.
async function cutToPart(dashboard: Dashboard, directory: string, agentId: string): Promise<{ dashboard: Dashboard; leftOut: number }> {
  const events = await readRun(directory);
  let part: Set<string> | null = null;
  try {
    part = partOf(
      agentId,
      [...events.map((event) => event.by), ...dashboard.questions.open.map((question) => question.askerId)].filter((id) => id !== undefined),
      await readRecorded(directory),
    );
  } catch {}
  return part ? dashboardPart(dashboard, events, part) : { dashboard, leftOut: 0 };
}

async function show(options: CliOptions, all: boolean, now: Date): Promise<string> {
  const root = progressRoot(options.cwd, options.agentCwd);
  const store = await findStore(root);
  const { dashboard: whole } = await readProgress(store.directory, now);
  const { dashboard, leftOut } = options.agentId && !all ? await cutToPart(whole, store.directory, options.agentId) : { dashboard: whole, leftOut: 0 };
  // Titles repeat and ticket ids start over with each run, so scripts tell runs apart by this.
  const started = whole.run ? `Run started: ${whole.run.startedAt}\n` : "";
  return `Worktree: ${root}\n${started}${modeLine(await readQuestionMode())}\n\n${dashboardText(dashboard, now.getTime(), leftOut, dashboard === whole ? await countCleared(store.directory) : undefined)}`;
}

// The agent tools describe themselves with the summaries agents see in --help.
export function commandSummary(name: string): string {
  if (name === "show") return SHOW_SUMMARY;
  const command = commands[name];
  if (!command) throw new Error(`No command named ${name}.`);
  return command.summary;
}

// Other names agents try for what `show` prints.
const SHOW_ALIASES = ["status", "list", "ticket list", "ticket show", "question list"];

// The commands that start with this word, like every "ticket ..." one.
function helpFor(word: string): string {
  return Object.entries(commands)
    .filter(([name]) => name.startsWith(`${word} `))
    .map(([, command]) => `Usage: ${USAGE_NAME} ${command.usage}\n${command.summary}`)
    .join("\n\n");
}

function help(): string {
  return [
    `Usage: ${USAGE_NAME} <command>`,
    "",
    `Records progress for this worktree, shown by the Progress panel in Paseo. The file lives outside the repo, so git never sees it.`,
    `Add --help after any command for its options.`,
    "",
    ...Object.values(commands).flatMap((command) => [`  ${command.usage}`, `      ${command.summary}`]),
    `  show [--all]`,
    `      ${SHOW_SUMMARY}`,
    `  ${FIND_USAGE}`,
    `      ${FIND_SUMMARY}`,
    `  ${TICKET_FIND_USAGE}`,
    `      ${TICKET_FIND_SUMMARY}`,
    `  question waiting`,
    `      ${WAITING_SUMMARY}`,
    `  install-launcher [path]`,
    `      ${INSTALL_SUMMARY}`,
  ].join("\n");
}

export async function runCli(argv: string[], options: CliOptions): Promise<number> {
  const out = options.out ?? ((line: string) => console.log(line));
  const now = options.now ?? (() => new Date());
  const alias = SHOW_ALIASES.find((name) => argv.slice(0, name.split(" ").length).join(" ") === name);
  if (alias) argv = ["show", ...argv.slice(alias.split(" ").length)];
  const [first, second] = argv;
  if (!first || first === "--help" || first === "-h" || first === "help") {
    out(help());
    return first ? 0 : 1;
  }
  if (first === "show" || first === "install-launcher") {
    if (argv.slice(1).includes("--help") || argv.slice(1).includes("-h")) {
      out(first === "show" ? `Usage: ${USAGE_NAME} show [--all]\n\n${SHOW_SUMMARY}` : `Usage: ${USAGE_NAME} install-launcher [path]\n\n${INSTALL_SUMMARY}`);
      return 0;
    }
    if (first === "show") {
      out(await show(options, argv.includes("--all"), now()));
      return 0;
    }
    const target = resolve(options.cwd, (argv[1] ?? DEFAULT_LAUNCHER).replace(/^~(?=$|\/)/, homedir()));
    out((await installLauncher(target)) ? `Installed the launcher at ${target}` : `The launcher at ${target} is already current`);
    return 0;
  }
  if (first === "question" && second === "waiting") {
    out(argv.length > 2 ? `Usage: ${USAGE_NAME} question waiting\n\n${WAITING_SUMMARY}` : (await waitingAgents()).join("\n"));
    return 0;
  }
  if (first === "question" && second === "find") {
    const words = argv.slice(2).filter((word) => word !== "--");
    const asksHow = !words.join("").trim() || words.includes("--help") || words.includes("-h");
    const root = progressRoot(options.cwd, options.agentCwd);
    out(asksHow ? `Usage: ${USAGE_NAME} ${FIND_USAGE}\n\n${FIND_SUMMARY}` : await findAnswered(root, findStore(root).directory, words.join(" ")));
    return 0;
  }
  if (first === "ticket" && second === "find") {
    const id = argv[2];
    const asksHow = !id || id.startsWith("-");
    const root = progressRoot(options.cwd, options.agentCwd);
    out(
      asksHow ? `Usage: ${USAGE_NAME} ${TICKET_FIND_USAGE}\n\n${TICKET_FIND_SUMMARY}` : (await findTickets(root, id.toUpperCase(), options.agentId)).join("\n"),
    );
    return 0;
  }
  const twoWord = commands[`${first} ${second}`];
  const command = twoWord ?? commands[first];
  if (!command) {
    const group = helpFor(first);
    if (group) {
      const asksHow = second === "--help" || second === "-h";
      out(asksHow ? group : `Unknown command: ${[first, second].filter(Boolean).join(" ")}\n\n${group}`);
      return asksHow ? 0 : 1;
    }
    out(`Unknown command: ${[first, second].filter(Boolean).join(" ")}\n\n${help()}`);
    return 1;
  }
  const rest = argv.slice(twoWord ? 2 : 1);
  if (rest.includes("--help") || rest.includes("-h")) {
    out(`Usage: ${USAGE_NAME} ${command.usage}\n\n${command.summary}`);
    return 0;
  }
  let hint: string | undefined;
  try {
    let parsed;
    try {
      parsed = parseArgs({ args: rest, options: command.options ?? {}, allowPositionals: true, strict: true });
    } catch (error) {
      throw new UsageError((error as Error).message);
    }
    const here = progressRoot(options.cwd, options.agentCwd);
    const reference = command === commands["question follow"] ? (parsed.positionals[0] ?? "") : "";
    const elsewhere = reference.includes("/") ? await boardOf(reference) : undefined;
    if (reference.includes("/") && !elsewhere) throw new UsageError(`No worktree here has the reference ${reference}.`);
    let root = elsewhere?.root ?? here;
    const changesTicket = command === commands["ticket update"] || command === commands["ticket remove"];
    const named = parsed.positionals[0]?.trim().toUpperCase();
    let reviewer = false;
    if (changesTicket && named && options.agentId) {
      const asked = !!parsed.values.anyway || parsed.values.owner === options.agentId;
      const board = await ticketBoard(root, named, options.agentId, argv, asked, command === commands["ticket update"]);
      if (board.refusal) {
        out(board.refusal);
        return 1;
      }
      ({ root, hint, reviewer } = board);
    }
    const store = elsewhere ?? findStore(root);
    const mode = await readQuestionMode();
    if (command === commands["question ask"] && !parsed.values.new) {
      const asking = [...parsed.positionals, ...listOption(parsed.values.option), stringOption(parsed.values.background) ?? ""].join("\n");
      const before = await askedBefore(root, store.directory, options.agentId, asking);
      if (before) {
        out(`Not asked yet.\n${before}\nIf none of them settles it, run the same ask again with --new (progress_question_ask: new true).`);
        return 1;
      }
    }
    const message = await appendProgress(
      store.directory,
      now,
      (state) => {
        const finished = state.dashboard.run?.finished;
        // A question still open from an earlier run can be settled after this one, too.
        const settles = first === "question" && second !== "ask" && state.dashboard.questions.open.length > 0;
        if (finished && command !== commands.start && !settles) {
          throw new UsageError(`The run "${state.dashboard.run!.title}" is finished. Start new work with: ${USAGE_NAME} start "<title>"`);
        }
        const { positionals, values } = parsed;
        const { event, message: summary } = command.run({ positionals, values, state, cwd: options.cwd, root, mode, agentId: options.agentId, reviewer });
        const drafts: EventDraft[] = [event].flat();
        // After a `run.start`, which the lines before it don't count for.
        const agents = agentRecords(
          [options.agentId, ...drafts.map((draft) => ("owner" in draft ? draft.owner : undefined))],
          recordedIn(command === commands.start ? [] : state.events),
          state.recorded,
        );
        return { event: [...drafts, ...agents].map((draft) => ({ ...draft, by: options.agentId })), result: summary };
      },
      (text) => saveRunCopy(root, text),
    );
    // A saved run keeps every ticket. The event is recorded by now, so a failed
    // clearing doesn't fail the command; the next one tries again.
    let notCleared = "";
    try {
      if (existsSync(root)) await rememberRoot(store.directory, root);
      await moveEarlierRuns(store.directory);
      if ((await historyFolder(root)) === null) await clearFinished(store.directory, now(), await openTasks());
      await clearRemovedWorktrees(now());
    } catch (error) {
      notCleared = `\nCould not clear finished work: ${(error as Error).message}`;
    }
    out(message + (root === here || elsewhere ? "" : ` (on the board of ${root})`) + notCleared);
    return 0;
  } catch (error) {
    if (error instanceof UsageError || error instanceof InvalidEvent) {
      // Agents often read only the last line, so no usage follows where the words were right and the board says no.
      if (/^(No ticket |Can't finish |The run )/.test(error.message))
        out(hint && error.message.startsWith("No ticket ") ? `${error.message}\n${hint}` : error.message);
      else out(`${error.message}\nUsage: ${USAGE_NAME} ${command.usage}`);
      return 1;
    }
    throw error;
  }
}

function isMain(): boolean {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMain()) {
  runCli(process.argv.slice(2), {
    cwd: process.cwd(),
    agentId: process.env.PASEO_AGENT_ID || undefined,
    agentCwd: process.env.PASEO_AGENT_CWD || undefined,
  }).then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      console.error(error instanceof Error ? error.message : error);
      process.exitCode = 1;
    },
  );
}
