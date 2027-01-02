// Reads what Claude Code records about the requests it sends, and rebuilds each one.
//
// A request is recorded as: `api-request-shape` (system blocks and tools, by hash),
// `api-request-blob` (one message, by hash) and `api-request` (parameters, shape hash,
// the message hashes it keeps from an earlier request plus the new ones, and a digest of
// the whole body). Messages with no blob are the conversation's own rows: the assistant
// rows of one reply, or a user row. Every hash is the sha256 of the value's JSON with
// object keys sorted, so a rebuilt request can be checked against the digest.
import { createHash, type Hash } from "node:crypto";

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type Obj = { [key: string]: any };

export type Message = { role: string; content: any; [key: string]: unknown };
export type Source = "blob" | "assistant" | "user";

export type Request = {
  id: string;
  time: string;
  version: string;
  querySource: string;
  params: Obj;
  thread: Obj | null;
  shapeHash: string;
  messages: string[];
  cacheControl: { path: (string | number)[]; value: unknown }[];
  /** Parameters a plugin changed: what was sent is not in the file, only that it was changed. */
  withheld: string[];
  /** Recorded from the body that went out, as a plugin had changed it. The reply then does not name its request. */
  asSent: boolean;
  missing: string[];
  missingShape: boolean;
  missingBase: boolean;
  digest: "ok" | "mismatch" | "unchecked";
};

export type Attachment = {
  uuid: string;
  row: number;
  time: string;
  type: string;
  role: string | null;
  texts: string[];
  data: Obj;
  rewrittenBy: string | null;
  /** How many requests had been recorded before it: it goes out with the next one. */
  beforeRequest: number;
};

/** Who wrote the text of a user row. Only "typed" is something the conversation shows as sent by you. */
export type Writer = "typed" | "meta" | "compact" | "system" | "program";

export type SideCall = { source: string; model: string; time: string };
export type Reply = { messageId: string; requestRef: string | null; model: string; time: string };

export type Records = {
  rows: number;
  badLines: number[];
  versions: string[];
  requests: Request[];
  shapes: Map<string, { system: any[]; tools: any[]; noTools?: boolean }>;
  messages: Map<string, { message: Message; source: Source; time: string }>;
  attachments: Attachment[];
  snapshots: { time: string; sections: string[]; beforeRequest: number }[];
  sideCalls: SideCall[];
  replies: Reply[];
  /** The text blocks of user rows, by their words with the outer whitespace removed. */
  userTexts: Map<string, Writer>;
  /** What the replies said. */
  replyTexts: Set<string>;
  thinking: { time: string; text: string }[];
  toolNames: Map<string, string>;
  /** `api-request…` row types this reader does not know. */
  unknownRows: Record<string, number>;
};

export function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((item) => stable(item === undefined ? null : item)).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.keys(value)
      .toSorted()
      .filter((key) => (value as Obj)[key] !== undefined)
      .map((key) => `${JSON.stringify(key)}:${stable((value as Obj)[key])}`);
    return `{${entries.join(",")}}`;
  }
  return JSON.stringify(value);
}

export const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

function setMark(holder: any, path: (string | number)[], value: unknown) {
  for (const step of path) holder = holder?.[step];
  if (holder && typeof holder === "object") holder.cache_control = value;
}

const KNOWN_REQUEST_ROWS = new Set(["api-request", "api-request-shape", "api-request-blob", "api-request-route"]);

/** Takes the session file one line at a time, so a large file is never held whole. */
export function createRecordReader() {
  const records: Records = {
    rows: 0,
    badLines: [],
    versions: [],
    requests: [],
    shapes: new Map(),
    messages: new Map(),
    attachments: [],
    snapshots: [],
    sideCalls: [],
    replies: [],
    userTexts: new Map(),
    replyTexts: new Set(),
    thinking: [],
    toolNames: new Map(),
    unknownRows: {},
  };
  // Stable JSON of each message, kept so a long history is serialised only once.
  const texts = new Map<string, string>();
  const byId = new Map<string, Request>();
  // The replies whose rows have not been hashed since they last grew.
  const groups = new Map<string, { blocks: any[]; wired: any[]; seen: Set<string>; time: string; dirty: boolean }>();
  const versions = new Set<string>();
  // Messages recorded with a string content that a digest showed were sent as one text block.
  const asBlocks = new Set<string>();
  // The user rows since the last reply. Claude Code sends neighbouring ones as one message.
  let userRun: Message[] = [];

  function readUser(row: Obj, time: string) {
    const message: Message = row.message;
    const writer: Writer = row.isCompactSummary
      ? "compact"
      : row.isMeta
        ? "meta"
        : row.promptSource === "system"
          ? "system"
          : // A sub-agent's first row is the task its parent wrote, shown with the parent's tool call.
            row.promptSource || (row.isSidechain && row.parentUuid === null)
            ? "typed"
            : "program";
    for (const text of textsOf(message.content)) {
      // Keep the first writer: a text you typed stays yours when a later row repeats it.
      if (!records.userTexts.has(text.trim())) records.userTexts.set(text.trim(), writer);
    }
    add(message, "user", time);
    if (typeof message.content === "string") add({ ...message, content: [{ type: "text", text: message.content }] }, "user", time);
    userRun.push(message);
    for (let from = userRun.length - 2; from >= 0; from--) {
      const content = userRun.slice(from).flatMap((m) => (typeof m.content === "string" ? [{ type: "text", text: m.content }] : asArray(m.content)));
      add({ role: "user", content }, "user", time);
    }
  }

  function add(message: Message, source: Source, time: string, hash?: string) {
    const text = stable(message);
    const own = hash ?? sha256(text);
    if (!records.messages.has(own)) {
      records.messages.set(own, { message, source, time });
      texts.set(own, text);
    }
  }

  function hashReplies() {
    for (const group of groups.values()) {
      if (!group.dirty) continue;
      group.dirty = false;
      add({ role: "assistant", content: group.blocks }, "assistant", group.time);
      // `wireToolInputs` holds a tool call as the model wrote it, which is what is sent back.
      add({ role: "assistant", content: group.wired }, "assistant", group.time);
    }
  }

  function unreadable(what: string) {
    records.unknownRows[what] = (records.unknownRows[what] ?? 0) + 1;
  }

  function readRequest(row: Obj) {
    if (typeof row.id !== "string" || typeof row.shapeHash !== "string" || !Array.isArray(row.tail) || !row.params)
      return unreadable("api-request（字段和认识的格式不同）");
    const base = row.base ? byId.get(row.base) : undefined;
    const messages = [...(base?.messages.slice(0, row.keep ?? 0) ?? []), ...(row.tail ?? [])];
    if (messages.some((hash) => !records.messages.has(hash))) hashReplies();
    const request: Request = {
      id: row.id,
      time: row.timestamp ?? "",
      version: row.version ?? "",
      querySource: row.querySource ?? "",
      params: row.params ?? {},
      thread: row.thread ?? null,
      shapeHash: row.shapeHash,
      messages,
      cacheControl: row.cacheControl ?? [],
      withheld: asArray(row.withheld).map(String),
      asSent: row.asSent === true,
      missing: messages.filter((hash) => !records.messages.has(hash)),
      missingShape: !records.shapes.has(row.shapeHash),
      missingBase: Boolean(row.base) && !base,
      digest: "unchecked",
    };
    if (row.requestDigest && !request.missing.length && !request.missingShape && !request.missingBase) {
      request.digest = verify(request, row.requestDigest) ? "ok" : "mismatch";
    }
    byId.set(request.id, request);
    records.requests.push(request);
  }

  function verify(request: Request, digest: string) {
    if (rebuiltDigest(request) === digest) return true;
    const strings = [...new Set(request.messages)].filter((hash) => !asBlocks.has(hash) && typeof records.messages.get(hash)!.message.content === "string");
    const tries = strings.length > 1 ? [strings, ...strings.map((hash) => [hash])] : [strings];
    for (const hashes of tries) {
      if (!hashes.length) continue;
      for (const hash of hashes) asBlocks.add(hash);
      checkpoint = null;
      if (rebuiltDigest(request) === digest) return true;
      for (const hash of hashes) asBlocks.delete(hash);
      checkpoint = null;
    }
    return false;
  }

  function sent(hash: string): Message {
    const message = records.messages.get(hash)!.message;
    return asBlocks.has(hash) ? { ...message, content: [{ type: "text", text: message.content }] } : message;
  }

  // Consecutive requests share most of their body, so the sha256 state reached in one is
  // carried over to the next: `states[i]` is the state just before message `i`.
  type Checkpoint = { head: string; messages: string[]; states: Map<number, Hash> };
  let checkpoint: Checkpoint | null = null;
  const serialised = new Map<string, string>();

  /** The stable JSON of a shape's system or tools with the cache marks put in. */
  function shapePart(request: Request, root: "system" | "tools") {
    const marks = request.cacheControl.filter((mark) => mark.path[0] === root);
    const key = `${request.shapeHash} ${root} ${stable(marks)}`;
    let text = serialised.get(key);
    if (text === undefined) {
      const items = [...records.shapes.get(request.shapeHash)![root]];
      for (const { path, value } of marks) setMark((items[path[1] as number] = structuredClone(items[path[1] as number])), path.slice(2), value);
      text = stable(items);
      serialised.set(key, text);
    }
    return text;
  }

  function rebuiltDigest(request: Request) {
    const marked = new Map<number, Message>();
    for (const { path, value } of request.cacheControl) {
      if (path[0] !== "messages") continue;
      const index = path[1] as number;
      const hash = request.messages[index];
      if (!hash) continue;
      const message = marked.get(index) ?? structuredClone(sent(hash));
      setMark(message, path.slice(2), value);
      marked.set(index, message);
    }
    const body: Record<string, string> = {};
    for (const [key, value] of Object.entries(request.params)) if (value !== undefined) body[key] = stable(value);
    body.system = shapePart(request, "system");
    // A continued request that is recorded as sent has none, not an empty list.
    if (!request.asSent || !records.shapes.get(request.shapeHash)!.noTools) body.tools = shapePart(request, "tools");
    const keys = [...Object.keys(body), "messages"].toSorted();
    const at = keys.indexOf("messages");
    const member = (key: string) => `${JSON.stringify(key)}:${body[key]}`;
    const head = `{${keys
      .slice(0, at)
      .map((key) => `${member(key)},`)
      .join("")}"messages":[`;

    const firstMark = marked.size ? Math.min(...marked.keys()) : request.messages.length;
    let start = 0;
    if (checkpoint?.head === head) {
      for (const index of checkpoint.states.keys()) {
        if (index > start && index <= firstMark && checkpoint.messages.slice(0, index).every((message, i) => request.messages[i] === message)) start = index;
      }
    }
    const states = new Map<number, Hash>();
    if (start) for (const [index, state] of checkpoint!.states) if (index <= start) states.set(index, state);
    const hash = start ? states.get(start)!.copy() : createHash("sha256").update(head);
    const count = request.messages.length;
    for (let index = start; index < count; index++) {
      // The next request usually keeps all but the last few messages.
      if (index && index <= firstMark && index >= count - 4 && !states.has(index)) states.set(index, hash.copy());
      if (index) hash.update(",");
      const message = request.messages[index]!;
      const changed = marked.get(index);
      hash.update(changed ? stable(changed) : asBlocks.has(message) ? stable(sent(message)) : texts.get(message)!);
    }
    checkpoint = { head, messages: request.messages, states };
    hash.update("]");
    for (const key of keys.slice(at + 1)) hash.update(`,${member(key)}`);
    return hash.update("}").digest("hex");
  }

  function readReply(row: Obj) {
    const message = row.message;
    if (!message?.id || !Array.isArray(message.content)) return;
    userRun = [];
    let group = groups.get(message.id);
    if (!group) {
      group = { blocks: [], wired: [], seen: new Set(), time: row.timestamp ?? "", dirty: true };
      groups.set(message.id, group);
      // `<synthetic>` marks a line Claude Code wrote itself, such as an API error: no request made it.
      if (message.model !== "<synthetic>") {
        records.replies.push({ messageId: message.id, requestRef: row.requestRef ?? null, model: message.model ?? "", time: row.timestamp ?? "" });
      }
    }
    for (const block of message.content) {
      // After a compaction the rows of a kept reply are written again.
      const text = stable(block);
      if (group.seen.has(text)) continue;
      group.seen.add(text);
      group.blocks.push(block);
      const written = message.model !== "<synthetic>";
      if (block?.type === "text" && written) records.replyTexts.add(block.text.trim());
      else if (block?.type === "thinking" && block.thinking) records.thinking.push({ time: row.timestamp ?? "", text: block.thinking });
      else if (block?.type === "tool_use") records.toolNames.set(block.id, block.name);
      const wire = block?.type === "tool_use" ? row.wireToolInputs?.[block.id] : undefined;
      group.wired.push(wire === undefined ? block : { ...block, input: wire });
    }
    group.dirty = true;
  }

  function line(text: string) {
    const number = ++records.rows;
    if (!text.trim()) return;
    let row: Obj;
    try {
      row = JSON.parse(text);
    } catch {
      records.badLines.push(number);
      return;
    }
    if (!row || typeof row !== "object") {
      records.badLines.push(number);
      return;
    }
    if (typeof row.version === "string") versions.add(row.version);
    const type = row.type;
    if (type === "api-request-shape") {
      if (typeof row.shapeHash !== "string" || !row.shape?.system) unreadable("api-request-shape（字段和认识的格式不同）");
      else records.shapes.set(row.shapeHash, { system: asArray(row.shape.system), tools: asArray(row.shape.tools), noTools: !row.shape.tools });
    } else if (type === "api-request-blob") {
      if (typeof row.hash !== "string" || !row.message?.role) unreadable("api-request-blob（字段和认识的格式不同）");
      else add(row.message, "blob", "", row.hash);
    } else if (type === "api-request") readRequest(row);
    else if (type === "assistant") readReply(row);
    else if (type === "user" && row.message) readUser(row, row.timestamp ?? "");
    else if (type === "attachment" && row.attachment) readAttachment(row, number);
    else if (typeof type === "string" && type.startsWith("api-") && !KNOWN_REQUEST_ROWS.has(type)) {
      unreadable(type);
    }
  }

  function readAttachment(row: Obj, number: number) {
    const data = row.attachment;
    const time = row.timestamp ?? "";
    if (data.type === "model_call") {
      if (data.sent) records.sideCalls.push({ source: data.source ?? "?", model: data.sent.model ?? "", time });
      return;
    }
    // the second is the name for one that a later render has replaced
    if (data.type === "prompt_snapshot" || data.type === "former_snapshot") {
      records.snapshots.push({ time, sections: asArray(data.systemPrompt).filter((s) => typeof s === "string"), beforeRequest: records.requests.length });
    }
    records.attachments.push({
      uuid: row.uuid ?? `row-${number}`,
      row: number,
      time,
      type: data.type ?? "?",
      role: row.renderedRole ?? null,
      texts: asArray(row.rendered).flatMap((piece) => textsOf(piece?.content)),
      data,
      rewrittenBy: row.textRewritten?.by ?? null,
      beforeRequest: records.requests.length,
    });
  }

  function finish(): Records {
    records.versions = [...versions].toSorted();
    return records;
  }

  return { line, finish };
}

const asArray = (value: unknown): any[] => (Array.isArray(value) ? value : value === undefined || value === null ? [] : [value]);

/** The text of a message content: a string, or blocks. */
export function textsOf(content: unknown): string[] {
  if (typeof content === "string") return [content];
  if (!Array.isArray(content)) return [];
  return content.flatMap((block) => (typeof block?.text === "string" ? [block.text] : []));
}
