import type { PluginServerContext } from "@getpaseo/plugin/server";
import { handlers } from "./server/handlers";
import { attachRecorder } from "./server/recorder";
import { readReport, readText } from "./shared/rpc";

export default async function contribute(server: PluginServerContext) {
  const handle = handlers(server.dataDir);
  server.handle(readReport, handle.report);
  server.handle(readText, handle.text);
  // Without the recorder the panel still shows what the session file holds.
  const stop = await attachRecorder(server).catch((error) => {
    console.error("The recorder could not be set up", error);
    return () => {};
  });
  return () => stop();
}
