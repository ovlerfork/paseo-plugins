import type { PluginServerContext } from "@getpaseo/plugin/server";
import { handlers, locate } from "./server/handlers";
import { watchLoaded } from "./server/loaded";
import { armedAt, attachRecorder, capturesFolder } from "./server/recorder";
import { readReport, readText, watchNotLoaded } from "./shared/rpc";

export default async function contribute(server: PluginServerContext) {
  const handle = handlers(server.dataDir);
  server.handle(readReport, handle.report);
  server.handle(readText, handle.text);
  // Without the recorder the panel still shows what the session file holds.
  const stop = await attachRecorder(server).catch((error) => {
    console.error("The recorder could not be set up", error);
    return () => {};
  });
  const loaded = watchLoaded(server, {
    locate: (agentId) => locate(agentId, server),
    armed: (agentId) => armedAt(server.dataDir, agentId),
    captures: capturesFolder(server.dataDir),
    marking: "/etc/paseo-mods/claude-code/plugin",
  });
  server.handle(watchNotLoaded, loaded.handle);
  return () => {
    loaded.stop();
    stop();
  };
}
