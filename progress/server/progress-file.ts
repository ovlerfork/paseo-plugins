// Everything that reads or writes a worktree's progress files: the event log
// the command appends to and the panel-opened marker. Each function takes the
// folder that holds them, which `findStore` in store.ts picks. The command and
// the panel's RPC handlers go through here, so they agree on how they're read.
import { readdirSync, readFileSync } from "node:fs";
import { access, readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import {
  EMPTY_DASHBOARD,
  latestRun,
  parseProgress,
  reduceProgress,
  shortTitle,
  type Cleared,
  type Dashboard,
  type NextIds,
  type ParsedLine,
  type Ticket,
} from "../shared/dashboard.ts";
import { EVENT_VERSION, eventSchema, PANEL_OPENED_NAME, PROGRESS_FILE_NAME, type ProgressEvent } from "../shared/events.ts";
import { isQuestionEvent, reduceQuestions, unsent, type Question } from "../shared/questions.ts";
import { recordedIn, type Recorded } from "./agents.ts";
import { CLEARED_NAME, clearedEvents, clearedFileName, clearedTicketLines, clearText, heldIdLines, type PartOfOpenTask, withLinesBack } from "./cleared.ts";
import { EARLIER_NAME, withoutEarlierRuns } from "./earlier.ts";
import { withLock } from "./lock.ts";
import { appendFileIn, makeFolder, writeFileIn } from "./system.ts";

const LOCK_NAME = `${PROGRESS_FILE_NAME}.lock`;

// An event as a command builds it; `append` stamps the version and time.
export type EventDraft = { [K in ProgressEvent["type"]]: Omit<Extract<ProgressEvent, { type: K }>, "v" | "ts"> }[ProgressEvent["type"]];

// A draft the event schema rejects. The message names each bad field.
export class InvalidEvent extends Error {}

export interface ProgressRead {
  // Whether the worktree has a progress file at all.
  configured: boolean;
  dashboard: Dashboard;
  panelOpened: boolean;
}

// Finished tickets that were cleared from the run, which a command can still name.
export interface ClearedTickets {
  ids(): string[];
  // Returns the ticket to the dashboard, with everything recorded about it.
  bringBack(id: string): Ticket | undefined;
}

// Each parsed file, kept until its size or change time moves. The
// panel and pills read it every few seconds.
const parsedFiles = new Map<string, { size: number; mtimeMs: number; ctimeMs: number; parsed: ReturnType<typeof parseProgress> }>();
// Replaced file snapshots and their derived data can be collected together.
const dashboards = new WeakMap<ReturnType<typeof parseProgress>, { dashboard: Dashboard; from: number; until: number }>();

const recordedAgents = new WeakMap<ReturnType<typeof parseProgress>, Recorded>();

// The dashboard at `now`, for the panel, the pills and `show`. Repeated reads
// reuse the last one until the file changes or a stale or overdue time passes.
// Stale and overdue checks use the daemon host's clock, the same clock the
// command stamps events with.
export async function readProgress(directory: string, now = new Date()): Promise<ProgressRead> {
  const parsed = await readParsed(directory);
  const panelOpened = await exists(join(directory, PANEL_OPENED_NAME));
  if (parsed === null) return { configured: false, dashboard: EMPTY_DASHBOARD, panelOpened };
  let cached = dashboards.get(parsed);
  // A backwards clock jump must also re-evaluate stale/overdue state.
  if (!cached || now.getTime() < cached.from || now.getTime() >= cached.until) {
    const { dashboard, validUntil } = reduceProgress(parsed, now);
    await nameClearedTickets(directory, parsed, dashboard);
    cached = { dashboard, from: now.getTime(), until: validUntil };
    dashboards.set(parsed, cached);
  }
  return { configured: true, dashboard: cached.dashboard, panelOpened };
}

// A deliverable stays when its ticket is cleared, and still goes by its name.
async function nameClearedTickets(directory: string, parsed: ReturnType<typeof parseProgress>, { deliverables }: Dashboard): Promise<void> {
  const unnamed = deliverables.filter((deliverable) => deliverable.ticketId && !deliverable.ticketLabel);
  if (!unnamed.length) return;
  const run = latestRun(parsed.events);
  const saved = await readParsed(directory, clearedFileName(run.map(({ event }) => event)));
  const titles = new Map<string, string>();
  for (const { event } of [...(saved?.events ?? []), ...run])
    if ((event.type === "ticket.add" || event.type === "ticket.update") && event.title) titles.set(event.id, event.title);
  for (const deliverable of unnamed) {
    const title = titles.get(deliverable.ticketId!);
    if (title) deliverable.ticketLabel = shortTitle(title);
  }
}

const clearedDashboards = new WeakMap<ReturnType<typeof parseProgress>, { beside: ReturnType<typeof parseProgress>; dashboard: Dashboard }>();

// The finished tickets that were cleared from the run, with what is recorded on them.
export async function readCleared(directory: string): Promise<Dashboard> {
  const parsed = await readParsed(directory);
  const run = latestRun(parsed?.events ?? []);
  const saved = await readParsed(directory, clearedFileName(run.map(({ event }) => event)));
  if (!parsed || !saved) return EMPTY_DASHBOARD;
  const cached = clearedDashboards.get(saved);
  if (cached?.beside === parsed) return cached.dashboard;
  const now = new Date();
  const here = new Set(reduceProgress({ events: run, issues: [] }, now).dashboard.tickets.map(({ id }) => id));
  const { dashboard } = reduceProgress({ events: clearedEvents(saved.events, run), issues: [] }, now);
  const tickets = dashboard.tickets.filter(({ id }) => !here.has(id));
  const ids = new Set(tickets.map(({ id }) => id));
  const onThem = ({ ticketId }: { ticketId?: string }) => ticketId !== undefined && ids.has(ticketId);
  const cut: Dashboard = {
    ...EMPTY_DASHBOARD,
    tickets,
    questions: { open: [], answered: dashboard.questions.answered.filter(onThem) },
    deliverables: dashboard.deliverables.filter(onThem),
    activity: dashboard.activity.filter(onThem),
  };
  clearedDashboards.set(saved, { beside: parsed, dashboard: cut });
  return cut;
}

export async function countCleared(directory: string): Promise<Cleared> {
  const { tickets } = await readCleared(directory);
  const done = tickets.filter(({ status }) => status === "done").length;
  return { done, skipped: tickets.length - done };
}

// The events of the run the dashboard shows, which say who wrote what.
export async function readRun(directory: string): Promise<ProgressEvent[]> {
  const parsed = await readParsed(directory);
  return latestRun(parsed?.events ?? []).map(({ event }) => event);
}

// The same with the lines of the tickets that were cleared from it.
export async function readRunWithCleared(directory: string): Promise<ProgressEvent[]> {
  const run = latestRun((await readParsed(directory))?.events ?? []);
  const saved = await readParsed(directory, clearedFileName(run.map(({ event }) => event)));
  return clearedEvents(saved?.events ?? [], run).map(({ event }) => event);
}

// Every line in the file, of earlier runs too.
export async function readEvents(directory: string): Promise<ProgressEvent[]> {
  return ((await readParsed(directory))?.events ?? []).map(({ event }) => event);
}

// What the file says of agents.
export async function readRecorded(directory: string): Promise<Recorded> {
  const parsed = await readParsed(directory);
  if (!parsed) return new Map();
  let recorded = recordedAgents.get(parsed);
  if (!recorded) recordedAgents.set(parsed, (recorded = recordedIn(parsed.events.map(({ event }) => event))));
  return recorded;
}

// The questions in the file: those of the latest run, and earlier ones whose
// answer has not reached its agent.
export async function readQuestions(directory: string): Promise<Question[]> {
  const parsed = await readParsed(directory);
  return [...reduceQuestions((parsed?.events ?? []).map(({ event }) => event)).values()];
}

// Those of every run, and those cleared along with a finished ticket.
export async function readAllQuestions(directory: string): Promise<Question[]> {
  // Read before the files beside it: a line that is moved meanwhile is then seen twice, not missed.
  const events = (await readParsed(directory))?.events ?? [];
  const held = heldIdLines(events);
  const own = events.flatMap(({ line, event }) => (held.has(line) ? [] : [event]));
  return [...reduceQuestions([...readAsideSync(directory, "question."), ...own]).values()];
}

// Whether the user or an agent still waits for something on a board nobody works on any more.
export async function hasQuestionsLeft(directory: string): Promise<boolean> {
  const { dashboard } = await readProgress(directory);
  return dashboard.questions.open.length > 0 || (await readQuestions(directory)).some((question) => unsent(question).length > 0);
}

// Appends what `write` builds from the file as it is now. Commands
// that run at once take turns, so each sees the others' events and no two hand
// out the same id. `write` may throw to append nothing.
export async function appendProgress<T>(
  directory: string,
  now: () => Date,
  // `events` is the latest run as it is now, oldest first. `recorded` reads what any run says of agents.
  write: (state: { dashboard: Dashboard; nextIds: NextIds; events: ProgressEvent[]; recorded(): Recorded; cleared: ClearedTickets }) => {
    event: EventDraft | EventDraft[];
    result: T;
  },
  // Runs before the lock is released, with the whole file as it now is.
  after?: (text: string) => Promise<void>,
): Promise<T> {
  await makeFolder(directory);
  return withLock(directory, LOCK_NAME, async () => {
    const text = (await readText(directory)) ?? "";
    const parsed = parseProgress(text);
    const { dashboard, nextIds } = reduceProgress(parsed, now());
    const run = latestRun(parsed.events);
    const events = run.map(({ event }) => event);
    const back: ProgressEvent[] = [];
    let ofCleared: ParsedLine[] | undefined;
    const readOfCleared = () => (ofCleared ??= clearedEvents(parseProgress(readBesideSync(directory, clearedFileName(events))).events, run));
    const cleared: ClearedTickets = {
      ids() {
        const { tickets } = reduceProgress({ events: readOfCleared(), issues: [] }, now()).dashboard;
        return tickets.map(({ id }) => id).filter((id) => !dashboard.tickets.some((ticket) => ticket.id === id));
      },
      bringBack(id) {
        const lines = clearedTicketLines(readOfCleared(), id);
        const [ticket] = reduceProgress({ events: lines, issues: [] }, now()).dashboard.tickets;
        if (!ticket) return undefined;
        // A deliverable stayed when its ticket was cleared; only a file written before 1.24.0 lacks one.
        const held = heldIdLines(run);
        const here = new Set(run.flatMap(({ line, event }) => (event.type === "deliverable.add" && !held.has(line) ? [event.id] : [])));
        back.push(...lines.flatMap(({ event }) => (event.type === "deliverable.add" && here.has(event.id) ? [] : [event])));
        dashboard.tickets.push(ticket);
        return ticket;
      },
    };
    const recorded = () => recordedIn([...readAsideSync(directory, "agent.record"), ...parsed.events.map(({ event }) => event)]);
    const { event, result } = write({ dashboard, nextIds, events, recorded, cleared });
    const lines = [event].flat().map((draft) => {
      const checked = eventSchema.safeParse({ v: EVENT_VERSION, ts: now().toISOString(), ...withoutUndefined(draft) });
      if (!checked.success) {
        throw new InvalidEvent(checked.error.issues.map((issue) => `${issue.path.join(".") || "value"}: ${issue.message}`).join("; "));
      }
      return `${JSON.stringify(checked.data)}\n`;
    });
    // A line cut short (a killed command, a hand edit) would swallow this event, so start a new line.
    const lead = text && !text.endsWith("\n") ? "\n" : "";
    const added = `${lead}${lines.join("")}`;
    if (back.length) {
      const whole = withLinesBack(text, run, back) + added;
      await replaceText(directory, text, whole);
      await after?.(whole);
    } else {
      await appendFileIn(directory, PROGRESS_FILE_NAME, added);
      await after?.(text + added);
    }
    return result;
  });
}

// Clears finished tickets from a run several agents share. Their lines move to a
// file beside the progress file, so an agent that still holds a cleared
// ticket's id can update it.
export async function clearFinished(directory: string, now: Date, partOfOpenTask: PartOfOpenTask): Promise<void> {
  await moveAside(directory, async (text) => {
    const files = (await readdir(directory)).filter((name) => CLEARED_NAME.test(name));
    return clearText(text, parseProgress(text).events, files, now, partOfOpenTask);
  });
}

// Moves the runs before the latest one to a file beside the progress file.
export async function moveEarlierRuns(directory: string): Promise<void> {
  const events = (await readParsed(directory))?.events ?? [];
  // Most often the latest run is all there is, and nobody has to wait for a lock.
  if ((events.findLast(({ event }) => event.type === "run.start")?.line ?? 1) === 1) return;
  await moveAside(directory, async (text) => withoutEarlierRuns(text, parseProgress(text).events));
}

// Version 1.19.0 moved the open questions of earlier runs away with them.
export async function bringOpenQuestionsBack(directory: string): Promise<void> {
  const here = new Set((await readQuestions(directory)).map(({ id }) => id));
  const lost = (await readAllQuestions(directory)).filter(({ id, answer }) => !answer && !here.has(id));
  if (!lost.length) return;
  await withLock(directory, LOCK_NAME, async () => {
    const before = (await readText(directory)) ?? "";
    const ids = new Set(lost.map(({ id }) => id));
    const held = heldIdLines(parseProgress(before).events);
    const isOfThem = (event: ProgressEvent) => isQuestionEvent(event) && ids.has(event.id);
    const events = parseProgress(before).events.filter(({ line, event }) => held.has(line) && isOfThem(event));
    const gone = new Set(events.map(({ line }) => line));
    const lines = readAsideSync(directory, "question.")
      .filter(isOfThem)
      .map((event) => JSON.stringify(event));
    // First in the file, where the runs before the latest one were.
    await replaceText(directory, before, [...lines, ...before.split("\n").filter((_, index) => !gone.has(index + 1))].join("\n"));
  });
}

async function moveAside(directory: string, split: (text: string) => Promise<{ text: string; lines: string; name: string } | null>): Promise<void> {
  await withLock(directory, LOCK_NAME, async () => {
    const before = (await readText(directory)) ?? "";
    const moving = await split(before);
    if (!moving) return;
    const saved = readBesideSync(directory, moving.name);
    // Saved first: a crash in between leaves a line in both files, never in
    // neither. Then the next command finds the lines saved.
    if (!saved.endsWith(moving.lines)) await writeFileIn(directory, moving.name, saved + moving.lines, { atomic: true });
    await replaceText(directory, before, moving.text);
  });
}

// Rewrites the progress file under the lock. A command stopped for longer than
// a lock lasts may have lost it, and must not write over what others added.
async function replaceText(directory: string, before: string, text: string): Promise<void> {
  if ((await readText(directory)) !== before) throw new Error("The progress file changed while it was being rewritten. Run the command again.");
  await writeFileIn(directory, PROGRESS_FILE_NAME, text, { atomic: true });
}

export async function markPanelOpened(directory: string): Promise<void> {
  await writeFileIn(directory, PANEL_OPENED_NAME, "");
}

async function readText(directory: string, name = PROGRESS_FILE_NAME): Promise<string | null> {
  try {
    return await readFile(join(directory, name), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

// Not async: a command looks up a cleared ticket in the middle of building its event.
function readBesideSync(directory: string, name: string): string {
  try {
    return readFileSync(join(directory, name), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
    throw error;
  }
}

// The events of one kind that left the progress file, in the order of the runs.
// These files grow with all that was ever recorded, so only its lines are parsed.
function readAsideSync(directory: string, kind: "question." | "agent.record"): ProgressEvent[] {
  const names = readdirSync(directory).filter((name) => CLEARED_NAME.test(name) || EARLIER_NAME.test(name));
  return names.toSorted().flatMap((name) => {
    const lines = readBesideSync(directory, name)
      .split("\n")
      .filter((line) => line.includes(`"${kind}`));
    return parseProgress(`${lines.join("\n")}\n`).events.map(({ event }) => event);
  });
}

async function readParsed(directory: string, name = PROGRESS_FILE_NAME): Promise<ReturnType<typeof parseProgress> | null> {
  const file = join(directory, name);
  const info = await stat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (!info) {
    parsedFiles.delete(file);
    return null;
  }
  const cached = parsedFiles.get(file);
  if (cached && cached.size === info.size && cached.mtimeMs === info.mtimeMs && cached.ctimeMs === info.ctimeMs) return cached.parsed;
  // Stat before reading: if the file grows in between, the next stat won't match and it's read again.
  const text = await readText(directory, name);
  if (text === null) {
    parsedFiles.delete(file);
    return null;
  }
  const parsed = parseProgress(text);
  parsedFiles.set(file, { size: info.size, mtimeMs: info.mtimeMs, ctimeMs: info.ctimeMs, parsed });
  return parsed;
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

function withoutUndefined<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined)) as T;
}
