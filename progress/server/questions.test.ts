import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import test from "node:test";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { handleAnswerQuestion } from "./questions.ts";
import { appendProgress, readProgress } from "./progress-file.ts";
import { outsideDirectory } from "./store.ts";

async function setup() {
  const root = await realpath(await mkdtemp(join(tmpdir(), "progress-question-")));
  process.env.HOME = root;
  await promisify(execFile)("git", ["init", "-q"], { cwd: root });
  const directory = outsideDirectory(root, root);
  await appendProgress(
    directory,
    () => new Date("2026-12-29T06:00:00.000Z"),
    () => ({
      event: [
        { type: "run.start" as const, title: "Answer test" },
        {
          type: "question.ask" as const,
          id: "Q1",
          title: "Colour",
          question: "Which?",
          options: [{ letter: "A", label: "Blue" }],
          recommend: "A",
          mode: "work-around",
          by: "asker-1",
        },
      ],
      result: undefined,
    }),
  );
  return { root, directory };
}

function context(sent: Array<{ text: string; options?: Record<string, unknown> }>, status = "running", fail = false) {
  const agent = {
    archivedAt: null,
    status,
    current: () => ({ archivedAt: null, status }),
    refresh: async () => ({ agent: { archivedAt: null, status } }),
    send: async (text: string, options?: Record<string, unknown>) => {
      if (fail) throw new Error("agent unavailable");
      sent.push({ text, options });
    },
  };
  return { paseo: { agents: { ref: () => agent } } } as unknown as PluginHandlerContext;
}

test("answer records before sending and repeats do not send the same message twice", async (t) => {
  const { root, directory } = await setup();
  t.after(() => rm(root, { recursive: true, force: true }));
  const sent: Array<{ text: string; options?: Record<string, unknown> }> = [];
  const input = { workspaceId: "w", workspaceDirectory: root, id: "Q1", choice: "A", words: "Blue please" };
  const first = await handleAnswerQuestion(input, context(sent));
  assert.equal(first.state, "sent");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].options?.activeTurnBehavior, "steer");
  assert.equal(typeof sent[0].options?.messageId, "string");
  const second = await handleAnswerQuestion(input, context(sent));
  assert.equal(second.state, "sent");
  assert.equal(sent.length, 1);
  const dashboard = (await readProgress(directory)).dashboard;
  assert.equal(dashboard.questions.answered[0].answer?.words, "Blue please");
  assert.equal(dashboard.questions.answered[0].deliveries[0].state, "sent");
});

test("a failed delivery leaves the recorded answer and a visible failed delivery", async (t) => {
  const { root, directory } = await setup();
  t.after(() => rm(root, { recursive: true, force: true }));
  const result = await handleAnswerQuestion({ workspaceId: "w", workspaceDirectory: root, id: "Q1", choice: "A" }, context([], "idle", true));
  assert.equal(result.state, "failed");
  const question = (await readProgress(directory)).dashboard.questions.answered[0];
  assert.equal(question.answer?.choice, "A");
  assert.equal(question.deliveries[0].state, "failed");
});
