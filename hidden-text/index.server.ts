import type { PluginServerContext } from "@getpaseo/plugin/server";
import { handleReadReport, handleReadText } from "./server/handlers";
import { readReport, readText } from "./shared/rpc";

export default function contribute(server: PluginServerContext) {
  server.handle(readReport, handleReadReport);
  server.handle(readText, handleReadText);
  return () => {};
}
