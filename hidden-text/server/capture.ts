// The requests the recorder kept, and which of them the session file does not have.
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { textsOf, type Obj, type Records } from "./records.ts";

const BILLING = "x-anthropic-billing-header";

/** The words a session file holds: its system prompt blocks and its messages. */
export type Words = { system: Set<string>; texts: Set<string> };

export function wordsOf(records: Records): Words {
  const system = new Set<string>();
  for (const shape of records.shapes.values()) for (const block of shape.system) system.add(String(block?.text ?? block).trim());
  const texts = new Set<string>();
  for (const { message } of records.messages.values()) for (const text of textsOf(message.content)) texts.add(text.trim());
  return { system, texts };
}

export type CapturedRequest = {
  at: number;
  kind: string;
  model: string;
  params: Obj;
  system: string[];
  tools: string | null;
  messages: { role: string; text: string }[];
};

export type Captures = { total: number; matched: number; billing: string | null; unrecorded: CapturedRequest[] };

// A request is named by how its system prompt or its last message opens.
const KINDS: [RegExp, string][] = [
  [/You are naming a coding session/, "起会话标题"],
  [/security monitor for autonomous AI coding agents/, "自动模式的安全检查"],
  [/You run a web search/, "网页搜索"],
  [/evaluating a stop-condition hook/, "prompt 类 hook 或 /goal 的检查"],
  [/verifying a stop condition/, "agent 类 hook"],
  [/Write a short summary label/, "工具调用的短标签"],
  [/Generate a short kebab-case name/, "自动起会话名"],
  [/CRITICAL: Respond with TEXT ONLY/, "压缩对话"],
  [/The user stepped away/, "离开后的回顾"],
  [/Analyze this Claude Code usage data|At a Glance/, "/insights 分析"],
];

/** Reads one session's captures and keeps those whose words are in none of `recorded`. */
export async function readCaptures(folder: string, recorded: Words[]): Promise<Captures> {
  const names = await readdir(folder).catch(() => [] as string[]);
  const blobs = new Map<string, Promise<string>>();
  const blob = (hash: string) => {
    let text = blobs.get(hash);
    if (!text) {
      text = /^[0-9a-f]+$/.test(hash)
        ? readFile(join(folder, `blob-${hash}.txt`), "utf8").catch(() => `（这一段的内容文件缺失: ${hash}）`)
        : Promise.resolve("");
      blobs.set(hash, text);
    }
    return text;
  };
  const out: Captures = { total: 0, matched: 0, billing: null, unrecorded: [] };
  for (const name of names.filter((entry) => /^\d+-[a-z0-9]+\.json$/.test(entry)).toSorted()) {
    let row: Obj;
    try {
      row = JSON.parse(await readFile(join(folder, name), "utf8"));
    } catch {
      continue;
    }
    if (!Array.isArray(row.tail) || !Array.isArray(row.system)) continue;
    out.total++;
    const system: string[] = [];
    for (const hash of row.system) {
      const text = await blob(hash);
      if (text.startsWith(BILLING)) out.billing = text;
      else system.push(text);
    }
    const messages = row.tail.flatMap((message: Obj) => textsOf(message.content).map((text) => ({ role: String(message.role), text })));
    const known =
      system.every((text) => recorded.some((words) => words.system.has(text.trim()))) &&
      messages.every((message: { text: string }) => recorded.some((words) => words.texts.has(message.text.trim())));
    if (known) {
      out.matched++;
      continue;
    }
    const opening = [...system, messages.at(-1)?.text ?? ""];
    const kind = KINDS.find(([pattern]) => opening.some((text) => pattern.test(text.slice(0, 2000))))?.[1] ?? "没认出种类的请求";
    out.unrecorded.push({
      at: row.at,
      kind,
      model: String(row.params?.model ?? ""),
      params: row.params ?? {},
      system,
      tools: row.tools ? await blob(row.tools) : null,
      messages,
    });
  }
  return out;
}
