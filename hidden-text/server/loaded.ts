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

/** What the rows a turn added to the session file say. A row still being written is left out. */
export function evidence(rows: string): Evidence {
  const found = { requests: 0, marked: 0, unmarked: 0 };
  for (const line of rows.slice(0, rows.lastIndexOf("\n") + 1).split("\n")) {
    if (!line.includes('"api-request"') && !line.includes('"attachment"')) continue;
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      continue;
    }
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
  const turns = new Map<string, { end(): Promise<void>; stop(): void }>();

  function settle(agentId: string, found: NotLoaded | null) {
    const before = off.get(agentId);
    if (found && (found.recorder || found.marking || found.switchedOff)) {
      const first = off.size === 0;
      if (JSON.stringify(before) === JSON.stringify(found)) return;
      off.set(agentId, found);
      // One notification when it starts, not one for each of the sessions open at the time: each has its own pill.
      if (first) {
        const names = (["marking", "recorder"] as const).filter((name) => found[name]).map((name) => TEXT[name]);
        void server.notifications
          .send({
            title: names.length ? "Claude Code 的插件没有生效" : "Claude Code 的服务器关掉了插件",
            body:
              (names.length ? `${names.join("、")}在这个对话里没有起作用。` : "这个对话没有取服务器的开关，所以插件还在用。") +
              (names.length && found.switchedOff ? "Claude Code 的服务器把插件关了。" : ""),
            open: { type: "agent", agentId },
          })
          .catch((error) => console.error("The notification was not sent", error));
      }
    } else if (!off.delete(agentId)) return;
    for (const tell of listeners) tell();
  }

  // Where the last turn of an agent ended, in time and in its session file. The hook for the next turn can run
  // after that turn's first request went out, so the turn is taken to start here.
  const ends = new Map<string, { at: number; size: number }>();

  const stopBefore = server.addHook("agent.turn.before", async ({ agent }) => {
    turns.get(agent.id)?.stop();
    const armed = await options.armed(agent.id);
    if (armed === undefined) return;
    const last = ends.get(agent.id);
    const since = Math.max(armed, last?.at ?? 0);
    let session = await options.locate(agent.id).catch(() => null); // a new session has no file yet
    const from = last?.size ?? (session ? (await stat(session.path)).size : 0);
    let seen = from;
    let done = false;
    let running: Promise<void> | null = null;
    const look = async () => {
      session ??= await options.locate(agent.id).catch(() => null);
      if (!session || done) return;
      const { size } = await stat(session.path);
      if (size === seen) return;
      seen = size;
      const found = verdict(
        evidence(await addedRows(session.path, from)),
        await capturedSince(join(options.captures, session.sessionId), since),
        existsSync(options.marking),
        await recorderOff(session.settings),
      );
      if (!found || done) return;
      turn.stop();
      settle(agent.id, found);
    };
    const check = () =>
      (running ??= look()
        .catch((error) => console.error("Could not check the plugins", error))
        .finally(() => (running = null)));
    const turn = {
      async end() {
        await running;
        await check();
        turn.stop();
      },
      stop() {
        done = true;
        unsubscribe();
        if (turns.get(agent.id) === turn) turns.delete(agent.id);
      },
    };
    turns.set(agent.id, turn);
    // Anything new in the conversation means a request may have been answered.
    const unsubscribe = server.paseo.agents.ref(agent.id).timeline.subscribe(() => void check());
    unsubscribe.ready.catch((error) => console.error("Could not follow the conversation; the plugins are checked when the turn ends", error));
  });
  const stopAfter = server.addHook("agent.turn.after", async ({ agent }) => {
    await turns.get(agent.id)?.end();
    const session = await options.locate(agent.id).catch(() => null);
    if (session) ends.set(agent.id, { at: Date.now(), size: (await stat(session.path)).size });
  });
  const forget = async ({ agent }: { agent: { id: string } }) => {
    turns.get(agent.id)?.stop();
    ends.delete(agent.id);
    settle(agent.id, null);
  };
  const stopArchive = server.addHook("agent.archive.after", forget);

  return {
    handle(_input: object, { push, signal }: PluginSubscriptionContext<Record<string, NotLoaded>>) {
      const tell = () => void push(Object.fromEntries(off)).catch(() => {});
      listeners.add(tell);
      signal.addEventListener("abort", () => listeners.delete(tell));
      tell();
    },
    stop() {
      for (const turn of turns.values()) turn.stop();
      stopBefore();
      stopAfter();
      stopArchive();
    },
  };
}
