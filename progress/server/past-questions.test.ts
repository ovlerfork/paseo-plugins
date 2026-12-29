import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readdirSync, readFileSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { ASK, run, setup } from "../../test-support/progress-boards.ts";
import { parseProgress } from "../shared/dashboard.ts";
import type { Question } from "../shared/questions.ts";
import { moveEarlierRuns, readAllQuestions, readProgress } from "./progress-file.ts";
import { matching } from "./question-search.ts";
import { findStore, rememberWorktrees } from "./store.ts";

const question = (id: string, title: string, text: string, ...options: string[]): { question: Question } => ({
  question: {
    id,
    title,
    question: text,
    options: options.map((label, index) => ({ letter: String.fromCharCode(65 + index), label })),
    recommended: "A",
    state: "waiting",
    files: [],
    followers: [],
    askedAt: "2026-12-29T00:00:00Z",
    answer: { choice: "A", recipients: [], at: "2026-12-29T00:00:00Z" },
    deliveries: [],
  },
});

test("an earlier question is found when it is asked in other words, in Chinese too, and the rest is left out", () => {
  const past = [
    question("Q1", "切换完成后，要不要删掉那份 12 GB 的旧快照？", "切换完成、比对通过之后，那份 12 GB 快照要不要删？", "删", "留着"),
    question("Q2", "补差时“编辑窗口”取多长：7 天还是 24 小时？", "补差只比较最近一段时间内的旧行。这段窗口取多长？", "7 天", "24 小时"),
    question("Q3", "Colour of the export button", "Should the export button be blue or green?", "Blue", "Green"),
    question("Q4", "Deploying on Fridays", "Do we deploy the site on Fridays?", "Yes", "No"),
    question("Q5", "新规则换上吗", "按你 12 月 26 日的答复改好的规则，现在换上吗？", "换上", "先不换"),
  ];
  const found = (text: string) => matching(past, text).map((entry) => entry.question.id);
  assert.equal(found("旧的数据库快照能清理掉吗")[0], "Q1");
  assert.deepEqual(found("export buttons: which colours?"), ["Q3"]);
  assert.deepEqual(found("Friday deploys"), ["Q4"]);
  assert.deepEqual(found("nothing like that"), []);
  assert.deepEqual(matching([], "colour"), []);
});

test("an agent that asks again is shown its own open question, and asks nothing", async (t) => {
  const { shop } = setup(t, { asker: {}, other: {} });
  await run(shop, "asker", "start", "Shop");
  const again = ASK.slice(0, -1);
  assert.match((await run(shop, "asker", ...again)).text, /^Asked Q1 /, "nothing to read first");
  const { code, text } = await run(shop, "asker", ...again);
  assert.deepEqual(
    [code, text.split("\n").slice(1, 3)],
    [1, ["You have asked or follow these, and they wait for the user's answer. Don't ask them again.", "  Q1 Colour: Which colour?"]],
  );
  assert.doesNotMatch(text, /question follow/);
  assert.match((await run(shop, "other", ...again)).text, /question follow/);
  assert.equal((await readAllQuestions(findStore(shop).directory)).length, 1);
});

test("a board from before the folder named its worktree is found again in the project", async (t) => {
  const { home, shop, trees } = setup(t, { asker: {} }, ["old"]);
  await run(trees[0], "asker", "start", "Old");
  await run(trees[0], "asker", ...ASK);
  await run(trees[0], "asker", "question", "answer", "Q1", "A");
  const { directory } = findStore(trees[0]);
  for (const name of ["root", "repository"]) rmSync(join(directory, name));
  rmSync(trees[0], { recursive: true });
  await run(shop, "asker", "start", "Shop");
  assert.match((await run(shop, "asker", "question", "find", "colour")).text, /^The user has answered no question/);
  await rememberWorktrees(() => [
    { root: join(home, "elsewhere"), main: home },
    { root: trees[0], main: shop },
  ]);
  assert.match((await run(shop, "asker", "question", "find", "colour")).text, new RegExp(`^  ${basename(directory)}[^ ]*/Q1 Colour`));
});

test("commands and polls while runs leave the file lose nothing, and no id is used twice", async (t) => {
  const { shop } = setup(t, { a: {}, b: {}, c: {} });
  const { directory } = findStore(shop);
  await run(shop, "a", "start", "Run");
  const cli = fileURLToPath(new URL("cli.ts", import.meta.url));
  const call = async (agent: string, ...args: string[]) =>
    (await promisify(execFile)(process.execPath, [cli, ...args], { cwd: shop, env: { ...process.env, PASEO_AGENT_ID: agent } })).stdout;
  const asked = new Set<string>();
  const state = { writing: true };
  const writers = Promise.all(
    ["a", "b", "c"].map(async (agent) => {
      for (const round of [1, 2, 3]) {
        const id = /^Asked (Q\d+)/.exec(await call(agent, ...ASK.with(2, `${agent} ${round}`)))![1];
        assert.ok(!asked.has(id), `${id} is new`);
        asked.add(id);
        await call(agent, "start", `Run of ${agent} ${round}`);
      }
    }),
  ).finally(() => (state.writing = false));
  while (state.writing) {
    const known = [...asked];
    const seen = new Set((await readAllQuestions(directory)).map(({ id }) => id));
    assert.deepEqual(
      known.filter((id) => !seen.has(id)),
      [],
    );
    assert.ok((await readProgress(directory)).dashboard.run, "a poll always sees a run");
    await moveEarlierRuns(directory);
  }
  await writers;
  const lines = readdirSync(directory)
    .filter((name) => name.endsWith(".jsonl"))
    .flatMap((name) => parseProgress(readFileSync(join(directory, name), "utf8")).events.map(({ event }) => event));
  assert.equal(lines.filter((event) => event.type === "run.start").length, 10, "each once");
  assert.equal(asked.size, 9);
  assert.ok(readFileSync(join(directory, "progress.jsonl"), "utf8").split('"run.start"').length === 2, "the file has one run");
});
