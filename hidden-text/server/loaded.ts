// Notices when the Claude Code plugins this host relies on did not take effect: the recorder, and the one that marks
// automatic text and leaves prompt sections out. Claude Code stops loading such plugins when its server says so, and tells
// nobody in sessions that start after that. So this looks at what a turn left behind, never at the plugins or the flag.
import type { PluginServerContext, PluginSubscriptionContext } from "@getpaseo/plugin/server";
import { existsSync } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import type { NotLoaded } from "../shared/rpc.ts";
import { recorderOff } from "./handlers.ts";
import { openToRead } from "./system.ts";

const MARKED = "<claude-code-automatic-text";

export type Evidence = { requests: number; marked: number; unmarked: number };

/** What the rows written after `since` say. A row still being written is left out. */
export function evidence(rows: string, since = 0): Evidence {
  const found = { requests: 0, marked: 0, unmarked: 0 };
  for (const line of rows.slice(0, rows.lastIndexOf("\n") + 1).split("\n")) {
    if (!line.includes('"api-request"') && !line.includes('"attachment"')) continue;
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      continue;
    }
    if (Date.parse(row.timestamp) <= since) continue;
    if (row.type === "api-request") found.requests++;
    // A message typed while Claude works is sent as an attachment too, and stays unmarked on purpose.
    if (row.type !== "attachment" || row.attachment?.type === "queued_command" || !row.rendered?.length) continue;
    if (JSON.stringify(row.rendered).includes(MARKED)) found.marked++;
    else found.unmarked++;
  }
  return found;
}

/** Which plugins did not take effect; null while the turn has not shown it. */
export function verdict({ requests, marked, unmarked }: Evidence, captured: boolean, marksHere: boolean, switchedOff: boolean): NotLoaded | null {
  if (!requests) return null;
  return { recorder: !captured, marking: marksHere && unmarked > 0 && marked === 0, switchedOff };
}

export async function addedRows(path: string, from: number) {
  const file = await openToRead(path);
  try {
    const { size } = await file.stat();
    const buffer = Buffer.alloc(Math.max(0, size - from));
    const { bytesRead } = await file.read(buffer, 0, buffer.length, from);
    return buffer.toString("utf8", 0, bytesRead);
  } finally {
    await file.close();
  }
}

/** Whether the recorder wrote anything for the session after `since`; its files are named by time. */
export async function capturedSince(folder: string, since: number) {
  const names = await readdir(folder).catch(() => []);
  return names.some((name) => Number(name.split("-")[0]) > since);
}

const TEXT: Record<"recorder" | "marking", string> = { recorder: "请求抓取", marking: "自动文字的标记、提示词段落的移除" };

type Options = {
  /** Where the session of an agent is; rejects while it has none. */
  locate(agentId: string): Promise<{ sessionId: string; path: string; settings: string }>;
  /** When this agent was last opened with the recorder; undefined when it was not. */
  armed(agentId: string): Promise<number | undefined>;
  captures: string;
  /** The marking plugin of this host; without it nothing is expected to be marked. */
  marking: string;
};

/** Watches every turn of the agents the recorder was added to, until the turn has shown whether the plugins work. */
export function watchLoaded(server: PluginServerContext, options: Options) {
  const off = new Map<string, NotLoaded>();
  const listeners = new Set<() => void>();
  // The latest turn of each agent. `path` and `size` are its session file and how long that was when the turn began.
  type Turn = { path?: string; size: number; endedAt?: number; end(): Promise<void>; stop(): void };
  const turns = new Map<string, Turn>();

  // What was told, per settings file, since each config folder keeps its own copy of the flag. One notification when an
  // outage starts, not one for each of the sessions open at the time: each has its own pill.
  const told = new Map<string, { brokenAt?: number; switchedOff: boolean }>();
  const notify = (agentId: string, title: string, body: string) =>
    void server.notifications.send({ title, body, open: { type: "agent", agentId } }).catch((error) => console.error("The notification was not sent", error));

  function tell(agentId: string, found: NotLoaded, opened: number, settings: string) {
    const before = off.get(agentId);
    const failedBefore = before?.marking || before?.recorder;
    const names = (["marking", "recorder"] as const).filter((name) => found[name]).map((name) => TEXT[name]);
    let { brokenAt, switchedOff } = told.get(settings) ?? { switchedOff: false };
    // The outage is over when the flag is on again; with the flag on all along, when a session that failed works, or one
    // opened since. While the flag is off, sessions that work say nothing about the next older one.
    if (!found.switchedOff && (switchedOff || (!names.length && (failedBefore || opened > (brokenAt ?? Infinity))))) brokenAt = undefined;
    if (names.length && brokenAt === undefined && !failedBefore) {
      brokenAt = Date.now();
      const why = found.switchedOff ? "Claude Code 的服务器把插件关了。" : "";
      notify(agentId, "Claude Code 的插件没有生效", `${names.join("、")}在这个对话里没有起作用。${why}`);
    } else if (!names.length && found.switchedOff && !switchedOff) {
      notify(agentId, "Claude Code 的服务器关掉了插件", "插件在这个对话里还有效，以后新开的对话里可能没有。");
    }
    told.set(settings, { brokenAt, switchedOff: found.switchedOff });
  }

  function settle(agentId: string, found: NotLoaded | null) {
    const before = off.get(agentId);
    if (found && (found.recorder || found.marking || found.switchedOff)) {
      if (JSON.stringify(before) === JSON.stringify(found)) return;
      off.set(agentId, found);
    } else if (!off.delete(agentId)) return;
    for (const send of listeners) send();
  }

  const stopBefore = server.addHook("agent.turn.before", async ({ agent }) => {
    const last = turns.get(agent.id);
    last?.stop();
    const armed = await options.armed(agent.id);
    if (armed === undefined) return;
    // This hook can run after the turn's first request went out, so the turn is taken to start where the last one ended.
    const since = Math.max(armed, last?.endedAt ?? 0);
    let session = await options.locate(agent.id).catch(() => null); // a new session has no file yet
    const size = session ? (await stat(session.path)).size : 0;
    // Read from where the last turn began: what is older than `since` does not count. A rewind goes on in a new file,
    // which starts with a copy of the old rows, their times unchanged.
    let from = !last ? size : session?.path === last.path ? last.size : 0;
    let seen = -1;
    let done = false;
    let running: Promise<void> | null = null;
    const look = async (again: boolean) => {
      if (done) return;
      const found = again || !session ? await options.locate(agent.id).catch(() => null) : session;
      if (!found) return;
      if (found.path !== turn.path) {
        if (turn.path) from = turn.size = 0;
        turn.path = found.path;
        seen = -1;
      }
      session = found;
      const { size: now } = await stat(found.path);
      if (now === seen) return;
      seen = now;
      const result = verdict(
        evidence(await addedRows(found.path, from), since),
        await capturedSince(join(options.captures, found.sessionId), since),
        existsSync(options.marking),
        await recorderOff(found.settings),
      );
      if (!result || done) return;
      turn.stop();
      tell(agent.id, result, armed, found.settings);
      settle(agent.id, result);
    };
    const check = (again = false) =>
      (running ??= look(again)
        .catch((error) => console.error("Could not check the plugins", error))
        .finally(() => (running = null)));
    const turn: Turn = {
      path: session?.path,
      size,
      async end() {
        await running;
        await check(true); // the session can have gone on in another file
        turn.stop();
      },
      stop() {
        done = true;
        unsubscribe();
      },
    };
    turns.set(agent.id, turn);
    // Anything new in the conversation means a request may have been answered.
    const unsubscribe = server.paseo.agents.ref(agent.id).timeline.subscribe(() => void check());
    unsubscribe.ready.catch((error) => console.error("Could not follow the conversation; the plugins are checked when the turn ends", error));
  });
  const stopAfter = server.addHook("agent.turn.after", async ({ agent }) => {
    const turn = turns.get(agent.id);
    if (!turn) return;
    turn.endedAt = Date.now(); // before the last check, which can outlast the start of the next turn
    await turn.end();
  });
  const forget = async ({ agent }: { agent: { id: string } }) => {
    turns.get(agent.id)?.stop();
    turns.delete(agent.id);
    settle(agent.id, null);
  };
  const stopArchive = server.addHook("agent.archive.after", forget);

  return {
    handle(_input: object, { push, signal }: PluginSubscriptionContext<Record<string, NotLoaded>>) {
      const send = () => void push(Object.fromEntries(off)).catch(() => {});
      listeners.add(send);
      signal.addEventListener("abort", () => listeners.delete(send));
      send();
    },
    stop() {
      for (const turn of turns.values()) turn.stop();
      stopBefore();
      stopAfter();
      stopArchive();
    },
  };
}
