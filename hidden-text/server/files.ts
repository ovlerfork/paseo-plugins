// Finds a session's files and reads them line by line. Reading is the only thing done to them.
import { readdir, readFile, stat } from "node:fs/promises";
import { join, relative } from "node:path";
import { createRecordReader } from "./records.ts";
import { openToRead } from "./system.ts";

const CHUNK = 1024 * 1024;

// Search only the session folders. Do not follow directory symlinks or fall back to the
// newest file: the session ID must match exactly.
export async function findSession(root: string, sessionId: string) {
  if (!/^[a-zA-Z0-9_-]+$/.test(sessionId)) throw new Error("会话 ID 不合法。");
  const name = `${sessionId}.jsonl`;
  const matches: string[] = [];
  for (const project of await list(root)) {
    if (!project.isDirectory()) continue;
    const path = join(root, project.name, name);
    if ((await stat(path).catch(() => null))?.isFile()) matches.push(path);
  }
  if (matches.length > 1) throw new Error("有多个同名的会话文件，无法确定用哪一个。");
  if (!matches[0]) throw new Error("没有找到这个会话的记录文件。可能还没写入，或已经移走、删掉。");
  return matches[0];
}

async function list(directory: string) {
  try {
    return await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

export type Subagent = { id: string; path: string; label: string; type: string };

/** The transcripts of the sub-agents a session started, and of the ones those started. */
export async function findSubagents(sessionPath: string) {
  const folder = join(sessionPath.slice(0, -".jsonl".length), "subagents");
  const found: Subagent[] = [];
  async function walk(directory: string, depth: number) {
    for (const entry of await list(directory)) {
      const path = join(directory, entry.name);
      if (entry.isDirectory() && depth < 4) await walk(path, depth + 1);
      else if (entry.isFile() && /^agent-.*\.jsonl$/.test(entry.name)) {
        const meta = await readFile(path.replace(/\.jsonl$/, ".meta.json"), "utf8")
          .then((text) => JSON.parse(text))
          .catch(() => ({}));
        const type = typeof meta.agentType === "string" ? meta.agentType : "子代理";
        const label = typeof meta.description === "string" ? `${type}：${meta.description}` : `${type}（${entry.name.slice(6, 14)}）`;
        found.push({ id: relative(folder, path), path, label, type });
      }
    }
  }
  await walk(folder, 0);
  return { subagents: found, modelCalls: join(folder, "model-calls", "calls.jsonl.record") };
}

export type Open = { reader: ReturnType<typeof createRecordReader>; offset: number; identity: string };

/** Feeds the reader everything written since `open.offset`, up to the last whole line. */
export async function readNew(path: string, previous: Open | null): Promise<{ open: Open; bytes: number; modifiedAt: string; grew: boolean }> {
  const file = await openToRead(path);
  try {
    const info = await file.stat();
    if (!info.isFile()) throw new Error("会话记录不是普通文件。");
    const identity = `${path}:${info.dev}:${info.ino}`;
    const state = previous && previous.identity === identity && previous.offset <= info.size ? previous : { reader: createRecordReader(), offset: 0, identity };
    const before = state.offset;
    const pieces: Buffer[] = [];
    let position = state.offset;
    while (position < info.size) {
      const chunk = Buffer.allocUnsafe(Math.min(CHUNK, info.size - position));
      const { bytesRead } = await file.read(chunk, 0, chunk.length, position);
      if (!bytesRead) break;
      position += bytesRead;
      let data = chunk.subarray(0, bytesRead);
      for (let end = data.indexOf(10); end >= 0; end = data.indexOf(10)) {
        pieces.push(data.subarray(0, end));
        const line = pieces.length === 1 ? pieces[0]! : Buffer.concat(pieces);
        state.reader.line(line.toString("utf8"));
        state.offset += line.length + 1;
        pieces.length = 0;
        data = data.subarray(end + 1);
      }
      if (data.length) pieces.push(data);
    }
    return { open: state, bytes: info.size, modifiedAt: info.mtime.toISOString(), grew: state !== previous || state.offset !== before };
  } finally {
    await file.close();
  }
}
