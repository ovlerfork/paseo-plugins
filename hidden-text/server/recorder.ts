// Puts the recorder plugin in this plugin's data folder and has the Claude Code agents
// Paseo starts load it.
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { readFile } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { HOOKS_JSON, PLUGIN_MANIFEST, hookSource } from "./capture-hook.ts";
import { writeOwnFile } from "./system.ts";

export const capturesFolder = (dataDir: string) => join(dataDir, "captures");
export const armedFile = (dataDir: string, agentId: string) => join(dataDir, "armed", `${agentId.replace(/[^\w-]/g, "")}.json`);

/** When the agent was last opened with the recorder. */
export const armedAt = (dataDir: string, agentId: string) =>
  readFile(armedFile(dataDir, agentId), "utf8").then(
    (text) => Date.parse(JSON.parse(text).at),
    () => undefined,
  );

export async function writeRecorder(dataDir: string) {
  const plugin = join(dataDir, "recorder");
  await writeOwnFile(dataDir, join(plugin, ".claude-plugin", "plugin.json"), PLUGIN_MANIFEST);
  await writeOwnFile(dataDir, join(plugin, "hooks", "hooks.json"), HOOKS_JSON);
  await writeOwnFile(dataDir, join(plugin, "hooks", "register.js"), hookSource(capturesFolder(dataDir)));
  return plugin;
}

type ProviderEntry = { extends?: string; env?: Record<string, string> };

export async function attachRecorder(server: PluginServerContext) {
  const plugin = await writeRecorder(server.dataDir);
  return server.addHook("agent.open.before", async ({ request }) => {
    const { config } = await server.paseo.config.get();
    const entry = config.providers[request.provider] as ProviderEntry | undefined;
    if ((entry?.extends ?? request.provider) !== "claude") return;
    const name = "CLAUDE_CODE_PLUGIN_DIRS";
    const before = request.env[name] ?? entry?.env?.[name] ?? process.env[name];
    const dirs = [...new Set([...(before?.split(delimiter) ?? []), plugin])].filter(Boolean).join(delimiter);
    // When the panel finds no capture for an agent opened after this time, it says so.
    await writeOwnFile(server.dataDir, armedFile(server.dataDir, request.agentId), JSON.stringify({ at: new Date().toISOString() })).catch(() => {});
    return { ...request, env: { ...request.env, [name]: dirs } };
  });
}
