import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { readdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Report } from "../shared/rpc.ts";
import { readCaptures, recordedRequests, type Recorded } from "./capture.ts";
import { findSession, findSubagents, readNew, type Open } from "./files.ts";
import { armedFile, capturesFolder } from "./recorder.ts";
import { buildReport, type Built } from "./report.ts";

type ProviderEntry = { extends?: string; env?: Record<string, string> };
type Loaded = { built: Built & { bytes: number; modifiedAt: string }; captured: number };

// A large session takes seconds to read. Its reader holds several times what its report
// does, so the reports of the last few are kept and the reader of the last one only.
const KEPT = 3;
const loaded = new Map<string, Loaded>();
let last: { path: string; open: Open } | null = null;
// One read at a time: two must not feed one reader the same lines.
let running: Promise<unknown> = Promise.resolve();

async function locate(agentId: string, { paseo }: PluginHandlerContext) {
  const handle = paseo.agents.ref(agentId);
  await handle.refresh();
  const agent = handle.current();
  if (!agent) throw new Error("这个对话已经不存在。");
  const { config } = await paseo.config.get();
  // A custom provider (`extends`) runs a built-in harness with its own env.
  const entry = config.providers[agent.provider] as ProviderEntry | undefined;
  const provider = entry?.extends ?? agent.provider;
  if (provider !== "claude") throw new Error(`只支持 Claude Code 的会话，这个对话用的是 ${agent.provider}。`);
  const sessionId = agent.persistence?.nativeHandle ?? agent.persistence?.sessionId ?? agent.runtimeInfo?.sessionId;
  if (!sessionId) throw new Error("这个对话还没有保存会话记录。发一条消息后再刷新。");
  const env = { ...process.env, ...entry?.env };
  const claude = env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude");
  const appended = [(config as { appendSystemPrompt?: string }).appendSystemPrompt, (agent as { config?: { systemPrompt?: string } }).config?.systemPrompt];
  return {
    sessionId,
    path: await findSession(join(claude, "projects"), sessionId),
    claude,
    // Claude Code keeps its flags beside its config folder when that folder is the default one.
    settings: join(env.CLAUDE_CONFIG_DIR ?? homedir(), ".claude.json"),
    cwd: agent.cwd as string,
    appended: appended.filter((text): text is string => Boolean(text?.trim())),
  };
}

/** Names of the skills and agents that are files of yours rather than built into Claude Code. */
async function ownNames(folders: string[]) {
  const names = new Set<string>();
  for (const folder of folders) {
    for (const kind of ["skills", "agents"]) {
      const entries = await readdir(join(folder, kind), { withFileTypes: true }).catch(() => []);
      for (const entry of entries) names.add(entry.name.replace(/\.md$/, ""));
    }
  }
  return names;
}

/** Whether the flags Claude Code has cached switch off the recorder's kind of plugin. */
async function recorderOff(settings: string) {
  const text = await readFile(settings, "utf8").catch(() => "");
  try {
    return JSON.parse(text).cachedGrowthBookFeatures?.tengu_plugin_hooks_modules === false;
  } catch {
    return false;
  }
}

async function agentPrompt(folders: string[], type: string) {
  if (!/^[a-zA-Z0-9_-]+$/.test(type)) return [];
  for (const folder of folders) {
    const path = join(folder, "agents", `${type}.md`);
    // A repository's file can link to a device or a pipe, which never finishes reading.
    if (!(await stat(path).catch(() => null))?.isFile()) continue;
    const text = await readFile(path, "utf8").catch(() => null);
    if (text) return [text.replace(/^---\n[\s\S]*?\n---\n/, "").trim()];
  }
  return [];
}

// What the requests of each sub-agent file carried, kept while the file does not grow.
const recordedBy = new Map<string, { bytes: number; requests: Recorded[] }>();

async function requestsIn(path: string) {
  const known = recordedBy.get(path);
  if (known && known.bytes === (await stat(path)).size) return known.requests;
  const read = await readNew(path, null);
  const entry = { bytes: read.bytes, requests: recordedRequests(read.open.reader.finish()) };
  recordedBy.set(path, entry);
  return entry.requests;
}

const PIECE = 100_000;

/** The handlers of the two calls. `dataDir` is where the recorder writes. */
export function handlers(dataDir: string) {
  async function load(input: { agentId: string; subagent?: string }, context: PluginHandlerContext) {
    const session = await locate(input.agentId, context);
    const { subagents, modelCalls } = await findSubagents(session.path);
    const chosen = input.subagent ? subagents.find((subagent) => subagent.id === input.subagent) : undefined;
    if (input.subagent && !chosen) throw new Error("没有找到这个子代理的记录。");
    const path = chosen?.path ?? session.path;

    // The recorder's requests belong to the session as a whole, so they show with the main transcript.
    const folder = join(capturesFolder(dataDir), session.sessionId);
    const captured = chosen ? 0 : (await readdir(folder).catch(() => [])).length;
    const bytes = (await stat(path)).size;
    let entry = loaded.get(path);
    if (!entry || entry.captured !== captured || entry.built.bytes !== bytes) {
      const next = await readNew(path, last?.path === path ? last.open : null);
      last = { path, open: next.open };
      const records = next.open.reader.finish();
      const folders = [session.claude, join(session.cwd, ".claude")];
      const calls = chosen ? null : await readNew(modelCalls, null).catch(() => null);
      const armed = chosen
        ? undefined
        : await readFile(armedFile(dataDir, input.agentId), "utf8")
            .then((text) => String(JSON.parse(text).at))
            .catch(() => undefined);
      let captures;
      if (!chosen && (captured || armed)) {
        const recorded = recordedRequests(records);
        // One after the other: a session can have hundreds of sub-agents.
        for (const subagent of subagents) recorded.push(...(await requestsIn(subagent.path)));
        captures = await readCaptures(folder, recorded, armed);
      }
      const built = buildReport(calls ? { ...records, sideCalls: [...records.sideCalls, ...calls.open.reader.finish().sideCalls] } : records, {
        appended: [...session.appended, ...(chosen ? await agentPrompt(folders, chosen.type) : [])],
        own: await ownNames(folders),
        captures,
        recorderOff: !chosen && (await recorderOff(session.settings)),
      });
      entry = { built: { ...built, bytes: next.bytes, modifiedAt: next.modifiedAt }, captured };
    }
    loaded.delete(path);
    loaded.set(path, entry);
    for (const key of [...loaded.keys()].slice(0, -KEPT)) loaded.delete(key);
    return { entry, path, subagents };
  }

  function queued(input: { agentId: string; subagent?: string }, context: PluginHandlerContext) {
    const run = running.then(() => load(input, context));
    running = run.catch(() => {});
    return run;
  }

  return {
    async report(input: { agentId: string; subagent?: string }, context: PluginHandlerContext): Promise<Report> {
      const { entry, path, subagents } = await queued(input, context);
      const { full: _, ...report } = entry.built;
      return { ...report, path, subagents: subagents.map(({ id, label }) => ({ id, label })) };
    },
    async text(input: { agentId: string; subagent?: string; id: string; offset: number }, context: PluginHandlerContext) {
      // From the report on screen if it is still kept, without reading anything again.
      const session = await locate(input.agentId, context);
      const path = input.subagent ? (await findSubagents(session.path)).subagents.find((item) => item.id === input.subagent)?.path : session.path;
      const entry = (path && loaded.get(path)) || (await queued(input, context)).entry;
      const text = entry.built.full.get(input.id);
      if (text === undefined) throw new Error("这段文字已经不在记录里，请刷新。");
      const end = input.offset + PIECE;
      return { text: text.slice(input.offset, end), length: text.length, nextOffset: end < text.length ? end : null };
    },
  };
}
