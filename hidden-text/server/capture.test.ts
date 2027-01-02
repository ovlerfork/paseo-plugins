import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { hookSource } from "./capture-hook.ts";
import { readCaptures, wordsOf } from "./capture.ts";
import { createRecordReader } from "./records.ts";
import { buildReport } from "./report.ts";
import { session } from "./session.fixture.ts";

const shape = { system: [{ type: "text", text: "You are a Claude agent." }], tools: [] };

test("the recorder keeps what the session file lacks, and passes every request on unchanged", async () => {
  const folder = await mkdtemp(join(tmpdir(), "hidden-text-"));
  try {
    // The module as Claude Code loads it, with the parts of its `$` that it uses.
    const { register } = await import(`data:text/javascript,${encodeURIComponent(hookSource(folder))}`);
    const handlers: Record<string, (...args: any[]) => Promise<unknown>> = {};
    register((event: string, handler: (typeof handlers)[string]) => (handlers[event] = handler));
    const logged: string[] = [];
    const $ = {
      session: { id: async () => "session-1" },
      fs: {
        exists: async (path: string) => Boolean(await stat(path).catch(() => null)),
        write: async (path: string, text: string) => {
          await mkdir(dirname(path), { recursive: true });
          await writeFile(path, text);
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

    const system = [{ type: "text", text: "x-anthropic-billing-header: test" }, ...shape.system];
    await send({ model: "claude-test", system, tools: [], metadata: { user_id: "someone" }, messages: [{ role: "user", content: "list the files" }] });
    await send({
      model: "claude-small",
      system: "You are naming a coding session.",
      messages: [
        { role: "assistant", content: [{ type: "text", text: "earlier" }] },
        {
          role: "user",
          content: [
            { type: "text", text: "Name it." },
            { type: "tool_result", tool_use_id: "t", content: "file contents" },
          ],
        },
      ],
    });

    const file = session();
    file.user("list the files");
    file.blob({ role: "user", content: [{ type: "text", text: "list the files" }] });
    file.request(shape);
    const reader = createRecordReader();
    for (const line of file.text().split("\n")) reader.line(line);
    const records = reader.finish();

    const captures = await readCaptures(join(folder, "session-1"), [wordsOf(records)]);
    assert.deepEqual([captures.total, captures.matched, captures.billing], [2, 1, "x-anthropic-billing-header: test"]);
    assert.deepEqual(
      captures.unrecorded.map((call) => [call.kind, call.model, call.system, call.messages.map((message) => message.text)]),
      [["起会话标题", "claude-small", ["You are naming a coding session."], ["Name it."]]],
    );
    const report = buildReport(records, { appended: [], own: new Set(), captures });
    assert.ok([...report.full.values()].includes("You are naming a coding session."));

    for (const name of await readdir(join(folder, "session-1"))) {
      assert.doesNotMatch(await readFile(join(folder, "session-1", name), "utf8"), /someone|file contents/);
    }
    assert.deepEqual(logged, []);
  } finally {
    await rm(folder, { recursive: true });
  }
});
