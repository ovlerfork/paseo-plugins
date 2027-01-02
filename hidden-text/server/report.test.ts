import assert from "node:assert/strict";
import { test } from "node:test";
import { createRecordReader, textsOf } from "./records.ts";
import { buildReport, type Built } from "./report.ts";
import { session } from "./session.fixture.ts";

const build = (text: string) => {
  const reader = createRecordReader();
  for (const line of text.split("\n")) reader.line(line);
  const records = reader.finish();
  return { records, report: buildReport(records, { appended: [], own: new Set(["my-skill"]) }) };
};
const titles = (report: Built, ids: { textId: string }[]) => ids.map(({ textId }) => report.texts.find((entry) => entry.id === textId)!.title);

const shape = {
  system: [{ type: "text", text: "You are a Claude agent.\n\n# Harness\n - Do not do that.\n\n# Environment\n - here" }],
  tools: [{ name: "Read", description: "Reads a file. Never guess a path.", input_schema: { type: "object" } }],
};

/** Two turns with a tool call, reminders in both, and a reminder appended to the tool result. */
function conversation() {
  const file = session();
  file.attachment("critical_system_reminder", "<system-reminder>\nRemember the rule.\n</system-reminder>", "system");
  file.user("list the files");
  file.blob({ role: "user", content: [{ type: "text", text: "list the files" }] });
  file.blob({ role: "system", content: [{ type: "text", text: "Remember the rule." }] });
  const first = file.request(shape);
  file.reply(first, [
    { type: "thinking", thinking: "A reminder says not to reproduce copyrighted lyrics.", signature: "s" },
    { type: "tool_use", id: "tool-1", name: "Read", input: {} },
  ]);
  file.known({ role: "assistant", content: file.rows.filter((row) => row.type === "assistant").map((row) => row.message.content[0]) });
  const result = {
    role: "user",
    content: [{ type: "tool_result", tool_use_id: "tool-1", content: "a.txt\n<system-reminder>\nBe careful with that file.\n</system-reminder>" }],
  };
  file.push({ type: "user", message: result, toolUseResult: {} });
  file.known(result);
  file.attachment("hook_additional_context", "<system-reminder>\nFrom a hook.\n</system-reminder>", "user", { hookName: "PostToolUse" });
  file.blob({
    role: "user",
    content: [
      { type: "text", text: "<system-reminder>\nFrom a hook.\n</system-reminder>" },
      { type: "text", text: "Tool loaded." },
    ],
  });
  return file;
}

test("every request is rebuilt and agrees with its digest", () => {
  const file = conversation();
  file.request(shape);
  const { report } = build(file.text());
  assert.deepEqual([report.requestCount, report.verified, report.mismatched, report.unchecked], [2, 2, 0, 0]);
  assert.deepEqual(report.problems, []);
});

test("every sent text block is conversation or listed", () => {
  const file = conversation();
  file.request(shape);
  const { records, report } = build(file.text());
  const listed = [...report.full.values()].join("\n");
  for (const request of records.requests) {
    for (const hash of request.messages) {
      const { message } = records.messages.get(hash)!;
      for (const block of message.content) {
        for (const text of textsOf(block.type === "tool_result" ? block.content : [block])) {
          const reply = message.role === "assistant" || text === "list the files" || block.type === "tool_result";
          const bare = text.replace(/<\/?system-reminder>/g, "").trim();
          assert.ok(reply || listed.includes(bare), `not listed: ${text}`);
        }
      }
    }
  }
  for (const block of shape.system) for (const line of block.text.split("\n").filter(Boolean)) assert.ok(listed.includes(line), line);
  assert.ok(listed.includes("Be careful with that file."));
});

test("the inserted texts are in order, named, and placed after what came before them", () => {
  const file = conversation();
  file.request(shape);
  const { report } = build(file.text());
  assert.deepEqual(titles(report, report.injected), ["重要系统提醒", "工具结果里附带的提示（Read）", "hook 添加的内容（PostToolUse）", "工具加载回执"]);
  assert.deepEqual(
    report.injected.map((item) => item.request),
    [1, 2, 2, 2],
  );
  assert.match(report.injected[0]!.where, /list the files/);
  assert.match(report.injected[2]!.where, /Read/);
});

test("restrictions are picked out of system sections and tool descriptions", () => {
  const file = conversation();
  const { report } = build(file.text());
  const found = report.texts.flatMap((entry) => entry.restrictions);
  assert.ok(found.includes("- Do not do that."));
  assert.ok(found.includes("Never guess a path."));
});

test("a change of system prompt, tools and parameters is shown as a change", () => {
  const file = conversation();
  const changed = {
    system: [{ type: "text", text: "You are a Claude agent.\n\n# Harness\n - Do not do that.\n - Nor this.\n\n# Environment\n - here" }],
    tools: [{ name: "Write", description: "Writes.", input_schema: {} }],
  };
  file.request(changed, { params: { model: "claude-test", max_tokens: 20 } });
  const { report } = build(file.text());
  assert.equal(report.verified, 2);
  const [change] = report.changes;
  const labels = change!.items.map((item) => item.label).join("\n");
  assert.match(labels, /请求参数 max_tokens/);
  assert.match(labels, /系统提示改了: 运行环境规则/);
  assert.match(labels, /新增工具: Write/);
  assert.match(labels, /撤掉工具: Read/);
  assert.ok(change!.items.some((item) => item.diff.some((line) => line.kind === "add" && line.text === " - Nor this.")));
});

test("thinking that speaks of a reminder no recorded text explains is pointed at", () => {
  const { report } = build(conversation().text());
  assert.equal(report.signs.length, 1);
  assert.ok(report.signs[0]!.unexplained);
});

test("a file without request records says so", () => {
  const file = session();
  file.user("hello");
  file.attachment("date", "<system-reminder>\nToday.\n</system-reminder>", "system");
  const { report } = build(file.text());
  assert.match(report.problems[0]!.text, /没有请求记录/);
  assert.deepEqual(titles(report, report.injected), ["日期"]);
  assert.equal(report.injected[0]!.request, 0);
});

test("a broken file says what is wrong", () => {
  const file = conversation();
  file.request(shape);
  const rows = file.text().split("\n");
  // Lose one message, cut a line in half and add a record of a kind this reader does not know.
  const broken = rows.filter((line) => !line.includes('"type":"api-request-blob"') || !line.includes("Tool loaded."));
  broken.splice(1, 0, '{"type":"user","mess', JSON.stringify({ type: "api-request-v2" }), JSON.stringify({ type: "api-request", id: 3 }));
  broken.push(JSON.stringify({ type: "assistant", message: { id: "msg_lost", role: "assistant", content: [{ type: "text", text: "x" }] } }));
  const { report } = build(broken.join("\n"));
  const text = report.problems.map((problem) => problem.text).join("\n");
  assert.match(text, /读不出/);
  assert.match(text, /api-request-v2/);
  assert.match(text, /api-request（字段和认识的格式不同）/);
  assert.match(text, /找不到原文/);
  assert.match(text, /回复找不到对应的请求记录/);
  assert.equal(report.unchecked, 1);
});

test("a record that was altered does not pass its digest", () => {
  const file = conversation();
  file.request(shape);
  const { report } = build(file.text().replace("Tool loaded.", "Tool lost."));
  assert.equal(report.unchecked + report.mismatched, 1);
  assert.ok(report.problems.length > 0);
  const altered = build(file.text().replace("Reads a file.", "Reads some file."));
  assert.equal(altered.report.mismatched, 2);
  assert.match(altered.report.problems[0]!.text, /对不上/);
});

test("reply rows written again after a compaction are not counted twice", () => {
  const file = session();
  file.user("go");
  file.blob({ role: "user", content: [{ type: "text", text: "go" }] });
  const first = file.request(shape);
  const answer = file.reply(first, [{ type: "text", text: "done" }]);
  for (const copy of file.rows.filter((entry) => entry.type === "assistant")) file.push({ ...copy });
  file.known(answer);
  file.blob({ role: "user", content: [{ type: "text", text: "next" }] });
  file.request(shape);
  const { report } = build(file.text());
  assert.equal(report.verified, 2);
});

test("a message recorded as a string and sent as a block still verifies", () => {
  const file = session();
  file.blob({ role: "system", content: "As a string." });
  file.request(shape, { sent: [{ role: "system", content: [{ type: "text", text: "As a string." }] }] });
  file.blob({ role: "user", content: [{ type: "text", text: "more" }] });
  file.request(shape, {
    sent: [
      { role: "system", content: [{ type: "text", text: "As a string." }] },
      { role: "user", content: [{ type: "text", text: "more" }] },
    ],
  });
  const { report } = build(file.text());
  assert.equal(report.verified, 2);
});
