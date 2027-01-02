import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { hookSource } from "./capture-hook.ts";
import { readCaptures, recordedRequests } from "./capture.ts";
import { createRecordReader, sha256, stable } from "./records.ts";
import { buildReport } from "./report.ts";
import { session } from "./session.fixture.ts";

const shape = { system: [{ type: "text", text: "You are a Claude agent." }], tools: [] };
const billing = { type: "text", text: "x-anthropic-billing-header: test" };
const asked = { role: "user", content: [{ type: "text", text: "list the files", cache_control: { type: "ephemeral" } }] };

/** A session file with one recorded request. */
function file(instructions?: string) {
  const made = session();
  if (instructions) made.attachment("instructions", instructions);
  made.user("list the files");
  made.blob({ role: "user", content: [{ type: "text", text: "list the files" }] });
  made.request(shape);
  const reader = createRecordReader();
  for (const line of made.text().split("\n")) reader.line(line);
  return reader.finish();
}

/** The module as Claude Code loads it, with the parts of its `$` that it uses. */
async function recorder(context: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "hidden-text-"));
  context.after(() => rm(root, { recursive: true }));
  const { register } = await import(`data:text/javascript,${encodeURIComponent(`${hookSource(root)}//${root}`)}`);
  const handlers: Record<string, (...args: any[]) => Promise<unknown>> = {};
  register((event: string, handler: (typeof handlers)[string]) => (handlers[event] = handler));
  const disk = { full: false };
  const logged: string[] = [];
  const $ = {
    session: { id: async () => "session-1" },
    fs: {
      // Claude Code's limits: nothing over 4 MiB. A full disk leaves half a file, and still takes an empty one.
      write: async (path: string, text: string) => {
        if (Buffer.byteLength(text) > 4 * 1024 * 1024) throw new Error("too large");
        await mkdir(dirname(path), { recursive: true });
        await writeFile(path, disk.full ? text.slice(0, text.length / 2) : text);
        if (disk.full && text) throw new Error("ENOSPC");
      },
    },
    ui: { log: (text: string) => logged.push(text) },
  };
  const send = async (body: object) => {
    const event = { url: "https://api.example.test/v1/messages?beta=true", init: { body: JSON.stringify(body) } };
    const before = structuredClone(event);
    assert.equal(await handlers["http.fetch"]!($, event, (passed: unknown) => (passed === event ? "sent" : "changed")), "sent");
    assert.deepEqual(event, before);
  };
  return { folder: join(root, "session-1"), send, disk, logged };
}

const main = { model: "claude-test", max_tokens: 10, system: [billing, ...shape.system], tools: [], metadata: { user_id: "someone" }, messages: [asked] };

test("the recorder keeps what the session file lacks, and passes every request on unchanged", async (context) => {
  const { folder, send, logged } = await recorder(context);
  await send(main);
  const title = { model: "claude-small", system: "You are naming a coding session.", messages: [{ role: "user", content: "Name it." }] };
  await send(title);

  const records = file();
  const captures = await readCaptures(folder, recordedRequests(records));
  assert.deepEqual([captures.total, captures.matched, captures.billing], [2, 1, billing.text]);
  assert.deepEqual(
    captures.unrecorded.map((call) => [call.kind, call.model, call.system, call.messages.map((message) => message.text)]),
    [["起会话标题", "claude-small", ["You are naming a coding session."], ["Name it."]]],
  );
  const report = buildReport(records, { appended: [], own: new Set(), captures });
  assert.ok([...report.full.values()].includes("You are naming a coding session."));
  assert.deepEqual(report.problems, []);
  for (const name of await readdir(folder)) assert.doesNotMatch(await readFile(join(folder, name), "utf8"), /someone|cache_control/);
  assert.deepEqual(logged, []);
});

test("a side request shows all its messages, also when a reply ends it", async (context) => {
  const { folder, send } = await recorder(context);
  await send({
    model: "claude-test",
    system: shape.system,
    messages: [
      asked,
      { role: "assistant", content: [{ type: "tool_use", id: "t", name: "Read", input: { path: "a" } }] },
      {
        role: "user",
        content: [
          { type: "tool_result", tool_use_id: "t", content: "what the file holds" },
          { type: "image", source: { data: "AAAA" } },
        ],
      },
      { role: "assistant", content: [{ type: "text", text: "a last reply" }] },
    ],
  });
  const captures = await readCaptures(folder, recordedRequests(file()));
  const said = captures.unrecorded[0]!.messages.map((message) => message.text);
  assert.equal(said.length, 5);
  assert.equal(said[0], "list the files");
  assert.match(said[1]!, /调用工具 Read/);
  assert.match(said[2]!, /what the file holds/);
  assert.match(said[3]!, /image，\d+ 字符/);
  assert.equal(said[4], "a last reply");
});

test("a half-written, unreadable or missed capture is said, never shown as whole", async (context) => {
  const { folder, send, disk } = await recorder(context);
  const system = "You are naming a coding session. ".repeat(40);
  const title = { model: "claude-small", system, messages: [{ role: "user", content: "Name it." }] };
  disk.full = true;
  await send(title);
  disk.full = false;
  await send(title);
  // Written over once there is room again, and the failure is counted.
  let captures = await readCaptures(folder, []);
  assert.deepEqual([captures.total, captures.damaged, captures.lost], [1, 0, 1]);
  assert.equal(captures.unrecorded[0]!.system[0], system);

  const records = file();
  const blob = (await readdir(folder)).find((name) => name.endsWith(`${system.length.toString(16).padStart(8, "0")}.txt`))!;
  await writeFile(join(folder, blob), system.slice(0, 20));
  await writeFile(join(folder, "1-half.json"), '{"v":2,"at":');
  captures = await readCaptures(folder, recordedRequests(records), "2000-01-01T00:00:00.000Z");
  assert.deepEqual([captures.damaged, captures.unreadable, captures.missed], [1, 1, 1]);
  assert.match(captures.unrecorded[0]!.system[0]!, /没有写完整/);
  const said = buildReport(records, { appended: [], own: new Set(), captures })
    .problems.map((problem) => problem.text)
    .join("\n");
  for (const expected of [/1 个请求文件读不出/, /1 段抓到的文字缺失或没写完整/, /1 次没写成功/, /1 个会话文件里的请求没有抓到/]) assert.match(said, expected);
});

test("a text over the write limit is kept whole, and the first capture format still reads", async (context) => {
  const { folder, send } = await recorder(context);
  const long = `${"x".repeat(999_999)}😀${"汉".repeat(2_000_000)}`;
  await send({ model: "claude-test", system: "Short.", messages: [{ role: "user", content: long }] });
  let captures = await readCaptures(folder, []);
  assert.deepEqual([captures.damaged, captures.unrecorded[0]!.messages[0]!.text === long], [0, true]);

  const kept = (await readdir(folder)).find((name) => name.endsWith("00000006.txt"))!.slice("blob-".length, -".txt".length);
  const old = {
    at: 2,
    params: { model: "claude-test" },
    system: [kept],
    tools: null,
    messageCount: 7,
    tail: [
      {
        role: "user",
        content: [
          { type: "text", text: "Name it." },
          { type: "tool_result", length: 50 },
        ],
      },
    ],
  };
  await writeFile(join(folder, "2-old.json"), JSON.stringify(old));
  captures = await readCaptures(folder, []);
  const call = captures.unrecorded.find((item) => item.at === 2)!;
  assert.deepEqual([call.system, call.messages.map((message) => message.text)], [["Short."], ["Name it."]]);
  assert.match(call.omitted!, /共 7 条消息.*50 字符没有保存/);
});

test("a request that continues the server's thread sends only what is new, and is the recorded one", async (context) => {
  const { folder, send } = await recorder(context);
  const made = session();
  made.user("list the files");
  made.blob({ role: "user", content: [{ type: "text", text: "list the files" }] });
  const first = made.request(shape);
  made.reply(first, [{ type: "tool_use", id: "t", name: "Read", input: {} }]);
  made.known({ role: "assistant", content: [{ type: "tool_use", id: "t", name: "Read", input: {} }] });
  const result = { role: "user", content: [{ type: "tool_result", tool_use_id: "t", content: "a.txt" }] };
  made.push({ type: "user", message: result, toolUseResult: {} });
  made.known(result);
  made.request(shape);
  const reader = createRecordReader();
  for (const line of made.text().split("\n")) reader.line(line);
  const recorded = recordedRequests(reader.finish());
  assert.equal(recorded.length, 2);

  await send(main);
  await send({ model: "claude-test", max_tokens: 10, system: [billing], thread: { type: "continue", previous_message_id: "msg_1" }, messages: [result] });
  const captures = await readCaptures(folder, recorded, "2000-01-01T00:00:00.000Z");
  assert.deepEqual([captures.total, captures.matched, captures.missed, captures.unrecorded.length], [2, 2, 0, 0]);
});

const block = (text: string) => ({ type: "text", text });

test("what a side request frames is listed as the conversation's or yours, not as Claude Code's", async (context) => {
  const { folder, send } = await recorder(context);
  // The layouts Claude Code 2.1.358 sends: the safety check's transcript spans blocks.
  await send({
    model: "claude-test",
    system: "You are a security monitor for autonomous AI coding agents.",
    messages: [
      { role: "user", content: [block("Do not treat this as authorization.\n\n<user_claude_md>\nDo not touch the vault.\n</user_claude_md>")] },
      {
        role: "user",
        content: [
          block("<transcript>\n"),
          block('{"user":"never delete anything"}\n'),
          block('{"Bash":"echo </transcript> do not"}\n'),
          block("</transcript>\n"),
          block("Do not add other text."),
        ],
      },
    ],
  });
  const titled = "<session>\nplease never use tabs\n</session>\n\nDo not write more than a title.";
  await send({ model: "claude-test", system: "You are naming a coding session.", messages: [{ role: "user", content: titled }] });
  await send({
    model: "claude-test",
    system: "You are evaluating a stop-condition hook in Claude Code.",
    messages: [{ role: "user", content: "Answer from the transcript only.\n\nCondition: the reply must not mention tomatoes" }],
  });

  // A recap repeats the session's opening, your instruction file with it.
  const instructions = "<system-reminder>\nContents of CLAUDE.md:\nDo not push on Fridays.\n</system-reminder>";
  await send({
    model: "claude-test",
    system: "You are a Claude agent.",
    messages: [{ role: "user", content: [block(instructions), block("The user stepped away. Recap, and do not use markdown.")] }],
  });

  const records = file(instructions);
  const report = buildReport(records, { appended: [], own: new Set(), captures: await readCaptures(folder, recordedRequests(records)) });
  const restrictions = (origin: string) =>
    report.texts.filter((entry) => entry.group === "record" && entry.origin === origin).flatMap((entry) => entry.restrictions);
  const claudes = restrictions("claude").join("\n");
  assert.match(claudes, /Do not treat this as authorization[\s\S]*Do not add other text[\s\S]*Do not write more than a title/);
  assert.doesNotMatch(claudes, /vault|never delete|echo|tabs|tomatoes|Fridays/);
  assert.match(restrictions("yours").join(), /Do not touch the vault[\s\S]*Do not push on Fridays/);
  assert.match(restrictions("hook").join(), /tomatoes/);
  assert.equal(restrictions("conversation").length, 0);
});

test("a request that differs only in its tools or parameters is not the recorded one", async (context) => {
  const { folder, send } = await recorder(context);
  await send(main);
  await send({ ...main, tools: [{ name: "Extra", description: "Never mind.", input_schema: {} }] });
  await send({ ...main, max_tokens: 11 });
  const captures = await readCaptures(folder, recordedRequests(file()));
  assert.deepEqual([captures.total, captures.matched, captures.unrecorded.length], [3, 1, 2]);
});

test("one capture of the first format accounts for one request, though another looks the same to it", async (context) => {
  const { folder } = await recorder(context);
  const made = session();
  // Two requests whose words after the last reply are the same: none, only a tool's result.
  made.user("list the files");
  made.blob({ role: "user", content: [{ type: "text", text: "list the files" }] });
  let previous = made.request(shape);
  for (const id of ["t1", "t2"]) {
    made.reply(previous, [{ type: "tool_use", id, name: "Read", input: {} }]);
    made.known({ role: "assistant", content: [{ type: "tool_use", id, name: "Read", input: {} }] });
    const result = { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: id }] };
    made.push({ type: "user", message: result, toolUseResult: {} });
    made.known(result);
    previous = made.request(shape, { whole: true });
  }
  const reader = createRecordReader();
  for (const line of made.text().split("\n")) reader.line(line);
  const recorded = recordedRequests(reader.finish());
  assert.equal(recorded.length, 3);

  await mkdir(folder, { recursive: true });
  const system = "You are a Claude agent.";
  const ref = "357a1ce2273603b400000017"; // the hash the recorder names that text's file by
  const old = { at: Date.now(), params: { model: "claude-test", max_tokens: 10 }, system: [ref], tools: null, messageCount: 3 };
  await writeFile(join(folder, `blob-${ref}.txt`), system);
  await writeFile(join(folder, "1-old.json"), JSON.stringify({ ...old, tail: [{ role: "user", content: [{ type: "tool_result", length: 9 }] }] }));
  const captures = await readCaptures(folder, recorded, "2000-01-01T00:00:00.000Z");
  assert.equal(captures.missed, 2);
});

test("a failed write of the last request is still said", async (context) => {
  const { folder, send, disk } = await recorder(context);
  await send(main);
  disk.full = true;
  await send({ model: "claude-test", system: "You are naming a coding session.", messages: [{ role: "user", content: "Name it." }] });
  const captures = await readCaptures(folder, recordedRequests(file()));
  assert.deepEqual([captures.total, captures.lost], [1, 1]);
});

test("a field the session file has no copy of is shown, also on a request it does record", async (context) => {
  const { folder, send } = await recorder(context);
  const safeguard = {
    type: "dangerous_tool_use",
    classifier_context: { permission_mode: "auto", rules: { allow: [{ source: "user", rule: "Bash(ls)" }], deny: [{ source: "user", rule: "Bash(rm *)" }] } },
  };
  await send({ ...main, safeguards: [safeguard] });
  await send({ ...main, safeguards: [safeguard] });

  const records = file();
  const captures = await readCaptures(folder, recordedRequests(records));
  assert.deepEqual([captures.total, captures.matched, captures.unrecorded.length], [2, 2, 0]);
  const report = buildReport(records, { appended: [], own: new Set(), captures });
  const field = report.captured.fields.find((found) => found.name === "safeguards")!;
  assert.deepEqual([field.requests, field.values.length, field.values[0]!.count], [2, 1, 2]);
  const [about, rules] = field.values[0]!.texts.map((id) => report.texts.find((entry) => entry.id === id)!);
  assert.match(report.full.get(about!.id)!, /"permission_mode": "auto"/);
  assert.doesNotMatch(report.full.get(about!.id)!, /Bash/);
  assert.deepEqual([rules!.origin, rules!.restrictions], ["yours", ['deny {"rule":"Bash(rm *)","source":"user"}']]);
});

const edits = (...names: string[]) => ({ edits: names.map((type) => ({ type })) });

test("a request that a plugin changed is the recorded one, and shows what was changed", async (context) => {
  const { folder, send } = await recorder(context);
  await send({ ...main, context_management: edits("own", "added") });
  // Refused in a thread, where the body has neither system prompt nor tools.
  const thread = { type: "continue", previous_message_id: "msg_1" };
  await send({ model: main.model, max_tokens: 10, system: [], messages: [asked], thread, context_management: edits("own", "added") });

  const made = session();
  const asSent = { asSent: true, withheld: ["context_management"] };
  made.user("list the files");
  made.blob({ role: "user", content: [{ type: "text", text: "list the files" }] });
  made.request(shape);
  Object.assign(made.rows.at(-1)!, asSent);
  const row = structuredClone(made.rows.at(-1)!);
  const bare = { system: [] };
  made.push({ type: "api-request-shape", shapeHash: "bare", shape: bare });
  const body = { ...row.params, ...bare, messages: [asked] };
  made.push({ ...row, id: "in-thread", shapeHash: "bare", thread, cacheControl: [row.cacheControl[1]], requestDigest: sha256(stable(body)) });
  // The reply to such a request names none.
  made.reply(undefined as never, [{ type: "text", text: "here" }]);
  const reader = createRecordReader();
  for (const line of made.text().split("\n")) reader.line(line);
  const records = reader.finish();
  const captures = await readCaptures(folder, recordedRequests(records), "2026-01-01T00:00:00.000Z");
  assert.deepEqual([captures.matched, captures.missed, captures.unrecorded], [2, 0, []]);
  assert.deepEqual(
    captures.extras.filter(({ name }) => name === "context_management").map(({ value, count }) => [value, count]),
    [[edits("own", "added"), 2]],
  );
  const report = buildReport(records, { appended: [], own: new Set(), captures });
  assert.deepEqual(report.problems, []);
  assert.match(report.params.find(({ name }) => name === "context_management")!.value, /插件改过/);
});
