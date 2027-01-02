// A made-up session file, written the way Claude Code 2.1.358 records one.
import { sha256, stable, type Message, type Obj } from "./records.ts";

export function session() {
  const rows: Obj[] = [];
  const history: string[] = [];
  let previous: { id: string; length: number } | null = null;
  let replies = 0;
  const stamp = () => `2027-01-01T00:00:${String(rows.length % 60).padStart(2, "0")}.000Z`;

  const push = (row: Obj) => {
    rows.push({ timestamp: stamp(), version: "2.1.358", ...row });
    return row;
  };
  const blob = (message: Message) => {
    const hash = sha256(stable(message));
    push({ type: "api-request-blob", hash, message });
    history.push(hash);
    return message;
  };
  /** A message the file only holds as conversation rows. */
  const known = (message: Message) => history.push(sha256(stable(message)));

  const request = (shape: Obj, options: { params?: Obj; querySource?: string; sent?: Message[]; forget?: number; whole?: boolean } = {}) => {
    const shapeHash = sha256(stable(shape));
    if (!rows.some((row) => row.type === "api-request-shape" && row.shapeHash === shapeHash)) push({ type: "api-request-shape", shapeHash, shape });
    const id = `request-${rows.length}`;
    const params = options.params ?? { model: "claude-test", max_tokens: 10 };
    const last = history.length - 1;
    const byHash = new Map<string, Message>(rows.flatMap((row) => (row.type === "api-request-blob" ? [[row.hash, row.message]] : [])));
    for (const row of rows) if (row.type === "user") byHash.set(sha256(stable(row.message)), row.message);
    for (const replyId of new Set(rows.filter((row: Obj) => row.type === "assistant").map((row: Obj) => row.message.id))) {
      const parts: Obj[] = rows.filter((row: Obj) => row.type === "assistant" && row.message.id === replyId).flatMap((row: Obj) => row.message.content);
      const blocks = new Map(parts.map((block: Obj) => [stable(block), block]));
      const message = { role: "assistant", content: [...blocks.values()] };
      byHash.set(sha256(stable(message)), message);
    }
    const messages = options.sent ?? history.map((hash) => byHash.get(hash)!);
    const marked = structuredClone(messages);
    const system = structuredClone(shape.system);
    const cacheControl = [{ path: ["system", 0], value: { type: "ephemeral" } }];
    system[0].cache_control = { type: "ephemeral" };
    const content = marked[last]?.content;
    if (Array.isArray(content)) {
      cacheControl.push({ path: ["messages", last, "content", 0] as any, value: { type: "ephemeral" } });
      content[0].cache_control = { type: "ephemeral" };
    }
    const keep = previous ? previous.length : 0;
    push({
      type: "api-request",
      id,
      querySource: options.querySource ?? "sdk",
      shapeHash,
      params,
      thread: previous && !options.whole ? { type: "continue", previous_message_id: `msg_${replies}` } : { type: "create" },
      ...(previous ? { base: previous.id } : {}),
      keep,
      tail: history.slice(keep),
      cacheControl,
      requestDigest: sha256(stable({ ...params, system, tools: shape.tools, messages: marked })),
    });
    previous = { id, length: history.length };
    return id;
  };

  const user = (text: string, extra: Obj = { promptSource: "sdk" }) => {
    const message = { role: "user", content: [{ type: "text", text }] };
    push({ type: "user", message, ...extra });
    return message;
  };
  const reply = (requestRef: string, content: any[]) => {
    const message = { id: `msg_${++replies}`, role: "assistant", model: "claude-test", content };
    for (const block of content) push({ type: "assistant", requestRef, message: { ...message, content: [block] } });
    return { role: "assistant", content };
  };
  const attachment = (type: string, text: string, role = "user", data: Obj = {}) =>
    push({ type: "attachment", uuid: `att-${rows.length}`, renderedRole: role, rendered: text ? [{ content: text }] : [], attachment: { type, ...data } });

  return { rows, push, blob, known, request, user, reply, attachment, text: () => rows.map((row) => JSON.stringify(row)).join("\n") };
}
