import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { handleGetAttention, handleGetDashboard } from "./dashboard.ts";
import { readInbox, startNotifying } from "./inbox.ts";
import { appendProgress } from "./progress-file.ts";
import { findStore } from "./store.ts";
import { ASK, run, setup, until } from "../../test-support/progress-boards.ts";
import { buildTree } from "../shared/units.ts";

const context = {} as Parameters<typeof handleGetAttention>[1];

test("the pill counts what the panel shows: the tasks in other worktrees, without what closed agents left", async (t) => {
  const { shop, trees } = setup(t, { user: { workspace: "main" }, worker: { parent: "user" }, gone: { archived: true } }, ["task"]);
  const [task] = trees;
  await run(shop, "user", "start", "Shop");
  await run(shop, "gone", "ticket", "add", "Old", "--estimate", "5");
  await run(shop, "gone", "ticket", "update", "T01", "--status", "blocked", "--note", "no key");
  await run(task, "worker", "start", "Task");
  await run(task, "worker", "ticket", "add", "Paint", "--estimate", "5");
  await run(task, "worker", "ticket", "update", "T01", "--status", "blocked", "--note", "no paint");
  await run(task, "worker", ...ASK, "--ticket", "T01");
  const input = { workspaceId: "main", workspaceDirectory: shop };
  const [report, shown] = await Promise.all([handleGetAttention(input, context), handleGetDashboard(input, context)]);
  assert.ok("dashboard" in shown);
  const tree = buildTree(shown.root, shown.dashboard, shown.levels);
  assert.deepEqual([report.questions, report.stuck], [1, 1]);
  assert.deepEqual([tree.questions, tree.stuck.live.length, tree.stuck.abandoned.length], [1, 1, 1]);
});

const list = async (named?: { board: string; id: string }) =>
  (await readInbox(named)).map(({ board, question, task: about, asker }) => [board, question.id, about, asker?.title]);

test("the inbox lists the open questions of every worktree with task and asker, and a named one whatever became of it", async (t) => {
  const { shop, trees } = setup(t, { one: { title: "Painter" }, two: {} }, ["task"]);
  const [task] = trees;
  await run(shop, "one", "start", "Shop");
  await run(shop, "one", "ticket", "add", "Paint the door", "--estimate", "5");
  await run(shop, "one", ...ASK);
  await run(task, "two", "start", "Task");
  await run(task, "two", ...ASK);
  assert.deepEqual(await list(), [
    [shop, "Q1", "Paint the door", "Painter"],
    [task, "Q1", "Task", "two"],
  ]);
  await run(shop, "one", "question", "answer", "Q1", "A");
  assert.deepEqual(await list(), [[task, "Q1", "Task", "two"]]);
  assert.deepEqual((await list({ board: shop, id: "Q1" }))[0], [shop, "Q1", "Paint the door", "Painter"]);
  await run(task, "two", "question", "remove", "Q1");
  assert.deepEqual(await list({ board: task, id: "Q1" }), [], "withdrawn");

  // Recorded, and on its way to its agent.
  await appendProgress(
    findStore(shop).directory,
    () => new Date(),
    ({ nextIds }) => ({
      event: [
        { type: "question.ask", id: nextIds.question, by: "one", title: "Brush", question: "Which?" },
        { type: "question.answer", id: nextIds.question, choice: "wide", recipients: ["one"] },
      ],
      result: undefined,
    }),
  );
  assert.deepEqual(
    (await list()).map(([, id]) => id),
    ["Q2"],
    "stays until its agent has it",
  );
});

test("each new question sends one notification, also when it was asked while the plugin was stopped", async (t) => {
  const { shop } = setup(t, { one: {} });
  const folder = mkdtempSync(join(tmpdir(), "progress-told-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  type Sent = Parameters<Parameters<typeof startNotifying>[0]["send"]>[0];
  const sent: Sent[] = [];
  let limited = false;
  const notifications = {
    async send(input: Sent) {
      if (limited) return { status: "rate_limited" as const };
      sent.push(input);
      return { status: "sent" as const, notificationId: String(sent.length) };
    },
  };
  await run(shop, "one", "start", "Shop");
  await run(shop, "one", ...ASK);
  let stop = await startNotifying(notifications, folder);
  await run(shop, "one", ...ASK.with(2, "Brush"));
  await until(() => sent.length === 1);
  assert.equal(sent[0].title, "Brush", "not the one from before the plugin did this");
  assert.deepEqual(sent[0].open, { type: "agent", agentId: "one" });
  assert.deepEqual(sent[0].data, { board: shop, id: "Q2" });
  await run(shop, "one", "ticker", "set", "Painting");
  limited = true;
  await run(shop, "one", ...ASK.with(2, "Lamp"));
  await new Promise((resolve) => setTimeout(resolve, 200));
  limited = false;
  await run(shop, "one", "ticker", "set", "Drying");
  await until(() => sent.length === 2);
  stop();

  await run(shop, undefined, ...ASK.with(2, "Rug"));
  stop = await startNotifying(notifications, folder);
  t.after(stop);
  await until(() => sent.length === 3);
  assert.deepEqual(
    sent.map(({ title }) => title),
    ["Brush", "Lamp", "Rug"],
  );
  assert.deepEqual(sent[2].open, { type: "screen", screenId: "questions", params: { board: shop, id: "Q4" } }, "asked outside Paseo");
});
