import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Report } from "../shared/rpc.ts";
import { findSession, findSubagents, readNew, type Open } from "./files.ts";
import { buildReport, type Built } from "./report.ts";

type ProviderEntry = { extends?: string; env?: Record<string, string> };
type Loaded = { open: Open | null; built: (Built & { bytes: number; modifiedAt: string }) | null; running: Promise<unknown> };

// A large session takes seconds to read and about five times its size in memory,
// so only the few last looked at are kept.
const KEPT = 3;
const loaded = new Map<string, Loaded>();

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
    path: await findSession(join(claude, "projects"), sessionId),
    claude,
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

async function agentPrompt(folders: string[], type: string) {
  if (!/^[a-zA-Z0-9_-]+$/.test(type)) return [];
  for (const folder of folders) {
    const text = await readFile(join(folder, "agents", `${type}.md`), "utf8").catch(() => null);
    if (text) return [text.replace(/^---\n[\s\S]*?\n---\n/, "").trim()];
  }
  return [];
}

async function load(input: { agentId: string; subagent?: string }, context: PluginHandlerContext) {
  const session = await locate(input.agentId, context);
  const { subagents, modelCalls } = await findSubagents(session.path);
  const chosen = input.subagent ? subagents.find((subagent) => subagent.id === input.subagent) : undefined;
  if (input.subagent && !chosen) throw new Error("没有找到这个子代理的记录。");
  const path = chosen?.path ?? session.path;

  const entry = loaded.get(path) ?? { open: null, built: null, running: Promise.resolve() };
  loaded.delete(path);
  loaded.set(path, entry);
  for (const key of [...loaded.keys()].slice(0, -KEPT)) loaded.delete(key);

  // One reader per file: a second call waits rather than feeding it the same lines.
  const run = entry.running.then(async () => {
    const next = await readNew(path, entry.open);
    entry.open = next.open;
    const calls = chosen ? null : await readNew(modelCalls, null).catch(() => null);
    if (next.grew || !entry.built) {
      const records = next.open.reader.finish();
      const folders = [session.claude, join(session.cwd, ".claude")];
      const built = buildReport(calls ? { ...records, sideCalls: [...records.sideCalls, ...calls.open.reader.finish().sideCalls] } : records, {
        appended: [...session.appended, ...(chosen ? await agentPrompt(folders, chosen.type) : [])],
        own: await ownNames(folders),
      });
      entry.built = { ...built, bytes: next.bytes, modifiedAt: next.modifiedAt };
    }
    return entry.built;
  });
  entry.running = run.catch(() => {});
  return { built: await run, path, subagents };
}

export async function handleReadReport(input: { agentId: string; subagent?: string }, context: PluginHandlerContext): Promise<Report> {
  const { built, path, subagents } = await load(input, context);
  const { full: _, ...report } = built;
  return { ...report, path, subagents: subagents.map(({ id, label }) => ({ id, label })) };
}

const PIECE = 100_000;

export async function handleReadText(input: { agentId: string; subagent?: string; id: string; offset: number }, context: PluginHandlerContext) {
  const { built } = await load(input, context);
  const text = built.full.get(input.id);
  if (text === undefined) throw new Error("这段文字已经不在记录里，请刷新。");
  const end = input.offset + PIECE;
  return { text: text.slice(input.offset, end), length: text.length, nextOffset: end < text.length ? end : null };
}
