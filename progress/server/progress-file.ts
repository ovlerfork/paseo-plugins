// Everything that reads or writes a worktree's progress files: the event log
// the command appends to and the panel-opened marker. Each function takes the
// folder that holds them, which `findStore` in store.ts picks. The command and
// the panel's RPC handlers go through here, so they agree on how they're read.
import { readFileSync } from "node:fs";
import { access, readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { EMPTY_DASHBOARD, latestRun, parseProgress, reduceProgress, type Dashboard, type NextIds, type ParsedLine, type Ticket } from "../shared/dashboard.ts";
import { EVENT_VERSION, eventSchema, PANEL_OPENED_NAME, PROGRESS_FILE_NAME, type ProgressEvent } from "../shared/events.ts";
import { reduceQuestions, type Question } from "../shared/questions.ts";
import { recordedIn, type Recorded } from "./agents.ts";
import { CLEARED_NAME, clearedFileName, clearedTicketLines, clearText, heldIdLines, withLinesBack } from "./cleared.ts";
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

// The parsed file per folder, kept until its size or change time moves. The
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
    cached = { dashboard, from: now.getTime(), until: validUntil };
    dashboards.set(parsed, cached);
  }
  return { configured: true, dashboard: cached.dashboard, panelOpened };
}

// The events of the run the dashboard shows, which say who wrote what.
export async function readRun(directory: string): Promise<ProgressEvent[]> {
  const parsed = await readParsed(directory);
  return latestRun(parsed?.events ?? []).map(({ event }) => event);
}

// What the file says of agents, in any run.
export async function readRecorded(directory: string): Promise<Recorded> {
  const parsed = await readParsed(directory);
  if (!parsed) return new Map();
  let recorded = recordedAgents.get(parsed);
  if (!recorded) recordedAgents.set(parsed, (recorded = recordedIn(parsed.events.map(({ event }) => event))));
  return recorded;
}

// The questions of every run in the file.
export async function readQuestions(directory: string): Promise<Question[]> {
  const parsed = await readParsed(directory);
  return [...reduceQuestions((parsed?.events ?? []).map(({ event }) => event)).values()];
}

// The same, with those cleared along with a finished ticket.
export async function readAllQuestions(directory: string): Promise<Question[]> {
  const files = (await readdir(directory)).filter((name) => CLEARED_NAME.test(name));
  const cleared = files.flatMap((name) => parseProgress(readClearedSync(directory, name)).events.map(({ event }) => event));
  const questions = reduceQuestions(cleared);
  for (const question of await readQuestions(directory)) questions.set(question.id, question);
  return [...questions.values()];
}

// Appends what `write` builds from the file as it is now. Commands
// that run at once take turns, so each sees the others' events and no two hand
// out the same id. `write` may throw to append nothing.
export async function appendProgress<T>(
  directory: string,
  now: () => Date,
  // `events` is the latest run as it is now, oldest first. `recorded` is what any run says of agents.
  write: (state: { dashboard: Dashboard; nextIds: NextIds; events: ProgressEvent[]; recorded: Recorded; cleared: ClearedTickets }) => {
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
    let clearedEvents: ParsedLine[] | undefined;
    // The cleared lines, then what the run says about the same tickets now: one
    // brought back and removed is gone, though its cleared lines are still there.
    const readCleared = () => {
      if (clearedEvents) return clearedEvents;
      const held = heldIdLines(run);
      const saved = parseProgress(readClearedSync(directory, clearedFileName(events))).events;
      return (clearedEvents = [...saved, ...run.filter(({ line, event }) => event.type !== "run.start" && !held.has(line))]);
    };
    const cleared: ClearedTickets = {
      ids() {
        const { tickets } = reduceProgress({ events: readCleared(), issues: [] }, now()).dashboard;
        return tickets.map(({ id }) => id).filter((id) => !dashboard.tickets.some((ticket) => ticket.id === id));
      },
      bringBack(id) {
        const lines = clearedTicketLines(readCleared(), id);
        const [ticket] = reduceProgress({ events: lines, issues: [] }, now()).dashboard.tickets;
        if (!ticket) return undefined;
        back.push(...lines.map(({ event }) => event));
        dashboard.tickets.push(ticket);
        return ticket;
      },
    };
    const recorded = recordedIn(parsed.events.map(({ event }) => event));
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

// Clears finished tickets from runs several agents share. Their lines move to a
// file per run beside the progress file, so an agent that still holds a cleared
// ticket's id can update it.
export async function clearFinished(directory: string, now: Date): Promise<void> {
  await withLock(directory, LOCK_NAME, async () => {
    const text = (await readText(directory)) ?? "";
    const { events } = parseProgress(text);
    const files = (await readdir(directory)).filter((name) => CLEARED_NAME.test(name));
    const clearing = clearText(text, events, files, now);
    if (!clearing) return;
    // Saved first: a crash in between leaves a line in both files, never in neither.
    for (const [name, lines] of clearing.cleared) await writeFileIn(directory, name, readClearedSync(directory, name) + lines, { atomic: true });
    await replaceText(directory, text, clearing.text);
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

async function readText(directory: string): Promise<string | null> {
  try {
    return await readFile(join(directory, PROGRESS_FILE_NAME), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

// Not async: a command looks up a cleared ticket in the middle of building its event.
function readClearedSync(directory: string, name: string): string {
  try {
    return readFileSync(join(directory, name), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
    throw error;
  }
}

async function readParsed(directory: string): Promise<ReturnType<typeof parseProgress> | null> {
  const info = await stat(join(directory, PROGRESS_FILE_NAME)).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (!info) {
    parsedFiles.delete(directory);
    return null;
  }
  const cached = parsedFiles.get(directory);
  if (cached && cached.size === info.size && cached.mtimeMs === info.mtimeMs && cached.ctimeMs === info.ctimeMs) return cached.parsed;
  // Stat before reading: if the file grows in between, the next stat won't match and it's read again.
  const text = await readText(directory);
  if (text === null) {
    parsedFiles.delete(directory);
    return null;
  }
  const parsed = parseProgress(text);
  parsedFiles.set(directory, { size: info.size, mtimeMs: info.mtimeMs, ctimeMs: info.ctimeMs, parsed });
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
