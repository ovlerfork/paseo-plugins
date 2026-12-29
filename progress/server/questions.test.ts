import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import test, { type TestContext } from "node:test";
import { runCli } from "./cli.ts";
import { appendProgress, readProgress, readQuestions } from "./progress-file.ts";
import { handleAnswerQuestion, handleGetAddressees, handleSendAnswerAgain, sendWhatFailedTo, startSendingAnswers } from "./questions.ts";
import { clearRemovedWorktrees, findStore } from "./store.ts";

// Not in the Node types here.
const { DatabaseSync } = (await import("node:sqlite" as string)) as any;

type Agents = Record<string, { title?: string; parent?: string; archived?: boolean; cwd?: string }>;
type Paseo = Parameters<typeof startSendingAnswers>[0];

// A home of its own, with a repository, a Paseo database and the agents in it.
function setup(t: TestContext, agents: Agents, worktrees: string[] = []) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "progress-questions-")));
  const { HOME, PASEO_HOME } = process.env;
  Object.assign(process.env, { HOME: home, PASEO_HOME: home });
  t.after(() => {
    Object.assign(process.env, { HOME });
    if (PASEO_HOME === undefined) delete process.env.PASEO_HOME;
    else process.env.PASEO_HOME = PASEO_HOME;
    rmSync(home, { recursive: true, force: true });
  });
  const shop = join(home, "shop");
  mkdirSync(shop);
  const git = (...args: string[]) => execFileSync("git", ["-C", shop, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { stdio: "ignore" });
  git("init", "-q");
  git("commit", "-q", "--allow-empty", "-m", "first");
  const trees = worktrees.map((name) => {
    const tree = join(home, ".paseo", "worktrees", "p1", name);
    git("worktree", "add", "-q", "-b", name, tree);
    return tree;
  });
  const save = () => {
    const database = new DatabaseSync(join(home, "paseo.db"));
    database.exec(
      "CREATE TABLE IF NOT EXISTS agents (id TEXT PRIMARY KEY, title TEXT, workspace_id TEXT, cwd TEXT, archived_at TEXT, last_status TEXT, updated_at TEXT, record_json TEXT)",
    );
    for (const [id, { title = id, parent, archived, cwd = shop }] of Object.entries(agents)) {
      const labels = parent ? { "paseo.parent-agent-id": parent } : {};
      database
        .prepare("INSERT OR REPLACE INTO agents (id, title, cwd, archived_at, updated_at, record_json) VALUES (?, ?, ?, ?, ?, ?)")
        .run(id, title, cwd, archived ? "2026-12-29T00:00:00Z" : null, "2026-12-29T00:00:00Z", JSON.stringify({ labels }));
    }
    database.close();
  };
  save();
  return { home, shop, trees, save };
}

async function run(cwd: string, agentId: string | undefined, ...argv: string[]) {
  const lines: string[] = [];
  const code = await runCli(argv, { cwd, agentId, out: (line) => lines.push(line) });
  return { code, text: lines.join("\n") };
}

const ASK = ["question", "ask", "Colour", "Which colour?", "--option", "A=Blue", "--option", "B=Green | Calmer", "--recommend", "A"];

// Paseo as the outbox sees it. `refuse` makes a send fail.
function fakePaseo() {
  const sent: Array<{ to: string; text: string; messageId: string; activeTurnBehavior: string }> = [];
  const state = { refuse: undefined as ((to: string, messageId: string) => string | undefined) | undefined, arrived: [] as string[] };
  const paseo = {
    agents: {
      ref: (to: string) => ({
        async send(text: string, options: { messageId: string; activeTurnBehavior: string }) {
          const reason = state.refuse?.(to, options.messageId);
          if (reason) throw new Error(reason);
          sent.push({ to, text, ...options });
        },
        timeline: {
          refetch: async () => ({ entries: state.arrived.map((clientMessageId) => ({ item: { type: "user_message", text: "", clientMessageId } })) }),
        },
      }),
    },
  } as unknown as Paseo;
  return { paseo, sent, state };
}

async function until(done: () => boolean | Promise<boolean>) {
  for (let i = 0; i < 200; i++) {
    if (await done()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail("it never happened");
}

test("an answer goes to the agent that asked and to each follower, and joins a running turn", async (t) => {
  const { shop } = setup(t, { asker: {}, other: {}, third: {} });
  await run(shop, "asker", "start", "Shop");
  await run(shop, "asker", ...ASK);
  assert.equal((await run(shop, "other", "question", "follow", "Q1")).code, 0);
  assert.equal((await run(shop, "third", "question", "follow", "q1")).code, 0);
  const { paseo, sent } = fakePaseo();
  const result = await handleAnswerQuestion({ directory: join(shop), id: "Q1", choice: "B", text: "Green" }, { paseo });
  assert.deepEqual(
    result.map(({ agentId, state, receiver }) => [agentId, state, receiver?.id]),
    [
      ["asker", "sent", "asker"],
      ["other", "sent", "other"],
      ["third", "sent", "third"],
    ],
  );
  assert.deepEqual(
    sent.map(({ to, activeTurnBehavior }) => [to, activeTurnBehavior]),
    [
      ["asker", "steer"],
      ["other", "steer"],
      ["third", "steer"],
    ],
  );
  assert.match(sent[0].text, /^The user answered Q1 \(Colour\)\.\nB: Green\n\nProgress adds: Build it now\./);
  assert.match(sent[1].text, /You follow this question: Which colour\?/);
  await handleSendAnswerAgain({ directory: shop, id: "Q1" }, { paseo });
  assert.equal(sent.length, 3, "what arrived is not sent again");
  await assert.rejects(handleAnswerQuestion({ directory: shop, id: "Q1", text: "Red" }, { paseo }), /answered already/);
});

test("an agent that builds ahead is told to undo it, and that the user changed the option's text", async (t) => {
  const { home, shop } = setup(t, { asker: {} });
  mkdirSync(join(home, ".local/state/paseo-progress"), { recursive: true });
  writeFileSync(join(home, ".local/state/paseo-progress/settings.json"), JSON.stringify({ questionMode: "keep-building" }));
  await run(shop, "asker", "start", "Shop");
  const { paseo, sent } = fakePaseo();
  const answer = async (id: string, choice: string | undefined, text: string) => {
    await run(shop, "asker", ...ASK);
    await handleAnswerQuestion({ directory: shop, id, choice, text }, { paseo });
    return sent.at(-1)!.text;
  };
  assert.match(await answer("Q1", "A", "Blue"), /\nA: Blue\n\nProgress adds: Carry on with it\./);
  assert.match(await answer("Q2", "B", "Green"), /\nB: Green\n\nProgress adds: Undo the work built on your recommendation and build B before/);
  assert.match(
    await answer("Q3", "A", "Blue, but darker"),
    /\nA \(Blue\), but the user changed its text\. Go by the changed text: Blue, but darker\n\nProgress adds: Undo the work built on your recommendation and build this answer/,
  );
  assert.match(await answer("Q4", undefined, "No colour at all"), /\nThe user's own answer, none of the options: No colour at all\n\nProgress adds: Undo/);
  const answers = (await readProgress(findStore(shop).directory)).dashboard.questions.answered.map(({ id, answer: given }) => [
    id,
    given!.choice,
    given!.words,
    given!.edited,
    given!.changedCourse,
  ]);
  assert.deepEqual(answers.toSorted(), [
    ["Q1", "A", undefined, undefined, undefined],
    ["Q2", "B", undefined, undefined, true],
    ["Q3", "A", "Blue, but darker", true, true],
    ["Q4", "No colour at all", undefined, undefined, true],
  ]);
});

test("the answer to an archived agent goes to the open agent above it on the task, else opens it again", async (t) => {
  const agents: Agents = {
    session: {},
    coordinator: { parent: "session" },
    worker: { parent: "coordinator", archived: true },
    alone: { parent: "session", archived: true },
    gone: { parent: "session", archived: true, cwd: "/no/such/folder" },
  };
  const { shop } = setup(t, agents);
  await run(shop, "worker", "start", "Shop");
  for (const agent of ["worker", "alone", "gone"]) await run(shop, agent, ...ASK);
  const receivers = async (id: string) => (await handleGetAddressees({ directory: shop, id })).map(({ receiver, reopens }) => [receiver?.id, reopens]);
  assert.deepEqual(await receivers("Q1"), [["coordinator", false]]);
  assert.deepEqual(await receivers("Q2"), [["alone", true]], "not the user's own session, while the agent can be opened");
  assert.deepEqual(await receivers("Q3"), [["session", false]]);
  const { paseo, sent } = fakePaseo();
  await handleAnswerQuestion({ directory: shop, id: "Q1", choice: "A", text: "Blue" }, { paseo });
  assert.equal(sent[0].to, "coordinator");
  assert.match(sent[0].text, /worker, an agent below you, waited for this answer and is closed\. The question was: Which colour\?/);
});

test("an answer that did not arrive stays on record, is sent when the agent opens, and chooses its receiver again", async (t) => {
  const agents: Agents = { session: {}, coordinator: { parent: "session" }, worker: { parent: "coordinator" } };
  const { shop, save } = setup(t, agents);
  await run(shop, "worker", "start", "Shop");
  await run(shop, "worker", ...ASK);
  const { paseo, sent, state } = fakePaseo();
  state.refuse = () => "provider is down";
  const [first] = await handleAnswerQuestion({ directory: shop, id: "Q1", choice: "A", text: "Blue" }, { paseo });
  assert.deepEqual([first.state, first.error], ["failed", "provider is down"]);
  assert.equal((await run(shop, undefined, "question", "waiting")).text, "worker", "it still waits");
  state.refuse = undefined;
  agents.worker.archived = true;
  save();
  sendWhatFailedTo(paseo, "someone-else");
  sendWhatFailedTo(paseo, "worker");
  await until(async () => (await readQuestions(findStore(shop).directory))[0].deliveries[0].state === "sent");
  assert.deepEqual(
    sent.map(({ to }) => to),
    ["coordinator"],
  );
  assert.equal((await run(shop, undefined, "question", "waiting")).text, "");
});

test("a message Paseo is unsure about is looked up before it is sent under a new id", async (t) => {
  const { shop } = setup(t, { asker: {} });
  await run(shop, "asker", "start", "Shop");
  await run(shop, "asker", ...ASK);
  await run(shop, "asker", ...ASK);
  const { paseo, sent, state } = fakePaseo();
  const tried: string[] = [];
  state.refuse = (_to, messageId) => (tried.push(messageId) === 1 ? "Active turn changed before steering could be delivered" : undefined);
  await handleAnswerQuestion({ directory: shop, id: "Q1", choice: "A", text: "Blue" }, { paseo });
  assert.equal(sent.length, 1);
  assert.notEqual(sent[0].messageId, tried[0]);
  state.refuse = (_to, messageId) => (state.arrived.push(messageId), "agent_request_outcome_unknown");
  const [second] = await handleAnswerQuestion({ directory: shop, id: "Q2", choice: "A", text: "Blue" }, { paseo });
  assert.equal(second.state, "sent");
  assert.equal(sent.length, 1, "it had arrived");
});

test("an answer for an agent Paseo no longer has is only recorded", async (t) => {
  const { shop } = setup(t, { other: {} });
  await run(shop, "deleted", "start", "Shop");
  await run(shop, "deleted", ...ASK);
  const { paseo, sent } = fakePaseo();
  assert.deepEqual((await handleGetAddressees({ directory: shop, id: "Q1" }))[0].receiver, null, "the form says so");
  assert.deepEqual(await handleAnswerQuestion({ directory: shop, id: "Q1", choice: "A", text: "Blue" }, { paseo }), []);
  assert.equal(sent.length, 0);
});

test("the same reference on two boards never shares a message id", async (t) => {
  const { shop, trees } = setup(t, { asker: {} }, ["other"]);
  for (const tree of [shop, trees[0]]) {
    await run(tree, "asker", "start", "Shop");
    await run(tree, "asker", ...ASK);
    await appendProgress(
      findStore(tree).directory,
      () => new Date("2026-12-29T06:00:00Z"),
      () => ({ event: { type: "question.answer", id: "Q1", choice: "A", recipients: ["asker"] }, result: undefined }),
    );
  }
  const { paseo, sent } = fakePaseo();
  for (const tree of [shop, trees[0]]) await handleSendAnswerAgain({ directory: tree, id: "Q1" }, { paseo });
  assert.equal(new Set(sent.map(({ messageId }) => messageId)).size, 2);
});

test("at start the plugin sends what was recorded before a stop, an earlier run's too, and then each answer given in chat", async (t) => {
  const { shop } = setup(t, { asker: {}, other: {} });
  await run(shop, "asker", "start", "Shop");
  for (let i = 0; i < 2; i++) {
    await run(shop, "asker", ...ASK);
    await run(shop, "other", "question", "follow", `Q${i + 1}`);
  }
  const { directory } = findStore(shop);
  await appendProgress(
    directory,
    () => new Date(),
    () => ({ event: { type: "question.answer", id: "Q1", choice: "A", recipients: ["asker", "other"] }, result: undefined }),
  );
  const { paseo, sent } = fakePaseo();
  const stop = startSendingAnswers(paseo);
  t.after(stop);
  await until(() => sent.length === 2);
  const { text } = await run(shop, "asker", "question", "answer", "Q2", "b", "--words", "green please");
  assert.match(text, /Progress sends the answer to the other agent that waits for it\./);
  await until(() => sent.length === 3);
  assert.equal(sent[2].to, "other", "the agent that recorded it has it already");
  assert.match(sent[2].text, /\nB: Green\nThe user's words: green please/);
  await run(shop, "asker", "start", "Next");
  assert.deepEqual((await readProgress(directory)).dashboard.issues, []);
});

test("asking lists what the user answered in this project, removed worktrees and cleared tickets included, and what is open", async (t) => {
  const { home, shop, trees } = setup(t, { one: {}, two: {} }, ["done", "busy"]);
  const [done, busy] = trees;
  await run(done, "one", "start", "Done");
  await run(done, "one", ...ASK);
  await run(done, "one", "question", "answer", "Q1", "A", "--words", "blue it is");
  const doneBoard = basename(findStore(done).directory);
  rmSync(done, { recursive: true });
  await clearRemovedWorktrees(new Date("2026-12-29T00:00:00Z"), home);

  await run(busy, "one", "start", "Busy");
  await run(busy, "one", "ticket", "add", "Paint", "--estimate", "5", "--status", "working");
  await run(busy, "two", "ticket", "add", "Dry", "--estimate", "5", "--status", "working");
  await run(busy, "one", ...ASK, "--ticket", "T01");
  await run(busy, "one", "question", "answer", "Q1", "B");
  await run(busy, "one", ...ASK.with(2, "Brush"));
  await run(busy, "one", "ticket", "update", "T01", "--status", "done");
  assert.deepEqual((await readProgress(findStore(busy).directory)).dashboard.questions.answered, [], "cleared with its ticket");

  await run(shop, "two", "start", "Shop");
  const { text } = await run(shop, "two", ...ASK);
  const busyBoard = basename(findStore(busy).directory);
  const lines = text.split("\n");
  assert.ok(
    lines.some((line) => line.startsWith(`  ${doneBoard}`) && line.includes('/Q1 Colour: A, Blue "blue it is" (')),
    text,
  );
  assert.ok(
    lines.some((line) => line.startsWith(`  ${busyBoard}/Q1 Colour: B, Green (`)),
    text,
  );
  assert.ok(lines.includes(`  ${busyBoard}/Q2 Brush: Which colour?`), text);
  assert.ok(!lines.some((line) => line.startsWith("  Q1")), "not the one just asked");

  assert.match((await run(shop, "two", "question", "follow", `${busyBoard}/Q2`)).text, /Progress sends you the answer/);
  assert.deepEqual((await readQuestions(findStore(busy).directory)).at(-1)!.followers, ["two"]);
  assert.equal((await run(shop, "two", "question", "follow", "nowhere-00000000/Q2")).code, 1);
  assert.equal((await run(shop, "one", "question", "follow", `${busyBoard}/Q2`)).code, 1, "its asker gets the answer anyway");
  assert.deepEqual((await run(shop, undefined, "question", "waiting")).text.split("\n").toSorted(), ["one", "two"]);
});
