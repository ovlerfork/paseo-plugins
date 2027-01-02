// The requests the recorder kept, and which of them the session file does not have.
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { sha256, stable, textsOf, type Obj, type Records } from "./records.ts";

const BILLING = "x-anthropic-billing-header";

/** One request of a session file, by what it carried. */
export type Recorded = {
  /** Its system prompt and every message. */
  key: string;
  /** Its system prompt and the words after the last reply: all that the first capture format kept. */
  tailKey: string;
  time: string;
};

export type CapturedMessage = { role: string; text: string; /** A reply, a tool call or its result rather than words put to the model. */ tool: boolean };

export type CapturedRequest = {
  at: number;
  kind: string;
  model: string;
  params: Obj;
  system: string[];
  tools: string | null;
  messages: CapturedMessage[];
  /** What of it was not kept, in Chinese. */
  omitted: string | null;
};

export type Captures = {
  total: number;
  matched: number;
  billing: string | null;
  unrecorded: CapturedRequest[];
  /** Request files that cannot be read. */
  unreadable: number;
  /** Texts that are missing or were only partly written. */
  damaged: number;
  /** Requests the recorder says it failed to write. */
  lost: number;
  /** Requests in the session file, made since the recorder was attached, that it does not have. */
  missed: number;
};

/** A message block as the recorder keeps it. */
function slim(block: Obj): Obj {
  const { cache_control: _, ...rest } = block;
  if (rest.type === "image" || rest.type === "document") return { type: rest.type, length: JSON.stringify(rest).length };
  if (Array.isArray(rest.content)) rest.content = rest.content.map(slim);
  return rest;
}

const blocksOf = (content: unknown): Obj[] => (typeof content === "string" ? [{ type: "text", text: content }] : Array.isArray(content) ? content : []);
const messageKey = (role: string, blocks: Obj[]) => sha256(stable({ role, blocks })).slice(0, 16);
const requestKey = (system: string[], messages: string[]) => sha256(`${system.map((text) => sha256(text)).join()}|${messages.join()}`);

/** The messages after the last reply. */
function afterReply<M extends { role: string }>(messages: M[]) {
  let from = messages.length;
  while (from > 0 && messages[from - 1]!.role !== "assistant") from--;
  return messages.slice(from);
}

/** Their words only, which is what the first capture format kept of them. */
const tailKeys = (messages: { role: string; content: unknown }[]) =>
  afterReply(messages).map(({ role, content }) =>
    messageKey(
      role,
      blocksOf(content).flatMap((block) => (block.type === "text" ? [{ text: block.text }] : [])),
    ),
  );

/** The reply a request continues from, when the server keeps the conversation and gets only what is new. */
const continued = (thread: Obj | null | undefined) => (thread?.type === "continue" ? [`thread:${thread.previous_message_id}`] : null);

export function recordedRequests(records: Records): Recorded[] {
  const keys = new Map<string, string>();
  return records.requests.flatMap((request) => {
    if (request.digest !== "ok") return [];
    const system = (records.shapes.get(request.shapeHash)?.system ?? [])
      .map((block) => String(block?.text ?? JSON.stringify(block)))
      .filter((text) => !text.startsWith(BILLING));
    const messages = request.messages.map((hash) => records.messages.get(hash)!.message);
    const each = request.messages.map((hash, index) => {
      let key = keys.get(hash);
      if (!key) keys.set(hash, (key = messageKey(messages[index]!.role, blocksOf(messages[index]!.content).map(slim))));
      return key;
    });
    // On the wire a continued request has neither the system prompt nor the history.
    const previous = continued(request.thread);
    const sent = previous ? each.slice(messages.length - afterReply(messages).length) : each;
    return [{ key: requestKey(previous ?? system, sent), tailKey: requestKey(previous ?? system, tailKeys(messages)), time: request.time }];
  });
}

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

const pretty = (value: unknown) => (typeof value === "string" ? value : JSON.stringify(value, null, 2));

/** A message block in words. */
function words(block: Obj): string {
  if (block.type === "text") return String(block.text);
  if (block.type === "tool_use") return `[调用工具 ${block.name}]\n${pretty(block.input)}`;
  if (block.type === "thinking") return `[思考]\n${block.thinking}`;
  if (block.type === "image" || block.type === "document") return `[${block.type}，${block.length} 字符，不保存内容]`;
  if (block.type !== "tool_result") return pretty(block);
  const inner = typeof block.content === "string" ? block.content : blocksOf(block.content).map(words).join("\n");
  return `[工具结果${block.is_error ? "（出错）" : ""}]\n${inner}`;
}

/** The hash the recorder names a text's file by; its last part is the text's length. */
function checksum(text: string) {
  let a = 0x811c9dc5;
  let b = 0x01000193;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    a = Math.imul(a ^ code, 0x01000193);
    b = Math.imul(b ^ code, 0x85ebca6b);
  }
  return [a, b, text.length].map((n) => (n >>> 0).toString(16).padStart(8, "0")).join("");
}

/** Reads one session's captures and keeps those the session file does not have. */
export async function readCaptures(folder: string, recorded: Recorded[], armedAt?: string): Promise<Captures> {
  const names = await readdir(folder).catch(() => [] as string[]);
  const known = new Set(recorded.map((request) => request.key));
  const knownTails = new Set(recorded.map((request) => request.tailKey));
  const damaged = new Set<string>();
  const pieces = new Map<string, Promise<string>>();
  const piece = (hash: string) => {
    let text = pieces.get(hash);
    if (!text) {
      const read = /^[0-9a-f]{24}$/.test(hash) ? readFile(join(folder, `blob-${hash}.txt`), "utf8") : Promise.reject(new Error("bad name"));
      text = read.then(
        (found) => {
          if (checksum(found) === hash) return found;
          damaged.add(hash);
          return `${found}\n（这一段没有写完整：原文 ${parseInt(hash.slice(-8), 16)} 字符，这里只有上面 ${found.length} 字符）`;
        },
        () => {
          damaged.add(hash);
          return "（这一段的内容文件缺失）";
        },
      );
      pieces.set(hash, text);
    }
    return text;
  };
  const whole = async (ref: string) => (await Promise.all(String(ref).split("+").map(piece))).join("");
  const blockOf = async ([kind, ref]: [string, string]): Promise<Obj> => {
    const text = await whole(ref);
    if (kind === "t") return { type: "text", text };
    try {
      return JSON.parse(text);
    } catch {
      return { type: "text", text };
    }
  };

  const out: Captures = { total: 0, matched: 0, billing: null, unrecorded: [], unreadable: 0, damaged: 0, lost: 0, missed: 0 };
  const seen = new Set<string>();
  const seenTails = new Set<string>();
  const keys = new Map<string, string>();
  for (const name of names.filter((entry) => /^\d+-[a-z0-9]+\.json$/.test(entry)).toSorted()) {
    let row: Obj;
    const system: string[] = [];
    let messages: { role: string; blocks: Obj[] }[];
    try {
      row = JSON.parse(await readFile(join(folder, name), "utf8"));
      for (const ref of row.system) {
        const text = await whole(ref);
        if (text.startsWith(BILLING)) out.billing = text;
        else system.push(text);
      }
      messages =
        row.v === 2
          ? await Promise.all(
              row.messages.map(async (message: Obj) => ({ role: String(message.role), blocks: await Promise.all(message.content.map(blockOf)) })),
            )
          : row.tail.map((message: Obj) => ({ role: String(message.role), blocks: message.content }));
    } catch {
      out.unreadable++;
      continue;
    }
    out.total++;
    out.lost += Number(row.lost) || 0;

    const previous = continued(row.params?.thread);
    const identity = [...(previous ?? []), ...system];
    let found: boolean;
    if (row.v === 2) {
      const each = messages.map((message, index) => {
        const at = `${message.role}${JSON.stringify(row.messages[index].content)}`;
        let key = keys.get(at);
        if (!key) keys.set(at, (key = messageKey(message.role, message.blocks)));
        return key;
      });
      const key = requestKey(identity, each);
      seen.add(key);
      found = known.has(key);
    } else {
      const key = requestKey(identity, tailKeys(messages.map(({ role, blocks }) => ({ role, content: blocks }))));
      seenTails.add(key);
      found = knownTails.has(key);
    }
    if (found) {
      out.matched++;
      continue;
    }

    // The first capture format kept only what followed the last reply, and only the size of results and files.
    let omitted = previous ? "这个请求接着服务器上保存的对话发出，只带了新增的消息，系统提示和之前的对话没有重发。" : null;
    if (row.v !== 2) {
      const sizes = messages.flatMap((message) => message.blocks.filter((block) => block.type !== "text").map((block) => Number(block.length) || 0));
      const parts = [
        row.messageCount > messages.length ? `请求里共 ${row.messageCount} 条消息，旧格式只存了最后 ${messages.length} 条` : "",
        sizes.length ? `另有工具结果、图片或文档 ${sizes.reduce((sum, size) => sum + size, 0)} 字符没有保存` : "",
      ].filter(Boolean);
      if (parts.length) omitted = `${omitted ?? ""}${parts.join("；")}。`;
    }
    const said = messages.flatMap((message) =>
      message.blocks
        .filter((block) => row.v === 2 || block.type === "text")
        .map((block) => ({ role: message.role, text: words(block), tool: message.role === "assistant" || block.type !== "text" })),
    );
    const opening = [...system, textsOf(messages.at(-1)?.blocks).join("\n")];
    out.unrecorded.push({
      at: row.at,
      kind: KINDS.find(([pattern]) => opening.some((text) => pattern.test(text.slice(0, 2000))))?.[1] ?? "没认出种类的请求",
      model: String(row.params?.model ?? ""),
      params: row.params ?? {},
      system,
      tools: row.tools ? await whole(row.tools) : null,
      messages: said,
      omitted,
    });
  }
  out.damaged = damaged.size;
  if (armedAt) {
    out.missed = recorded.filter((request) => request.time > armedAt && !seen.has(request.key) && !seenTails.has(request.tailKey)).length;
  }
  return out;
}
