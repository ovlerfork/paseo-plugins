import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import test from "node:test";
import { handleGetAttention, handleGetDashboard } from "./dashboard.ts";
import { readInbox } from "./inbox.ts";
import { appendProgress, bringOpenQuestionsBack, moveEarlierRuns, readAllQuestions, readProgress, readQuestions, readRun } from "./progress-file.ts";
import { handleAnswerQuestion, handleGetAddressees, handleSendAnswerAgain, sendWhatFailedTo, startSendingAnswers } from "./questions.ts";
import { type Agents, ASK, run, setup, until } from "../../test-support/progress-boards.ts";
import { clearRemovedWorktrees, findStore } from "./store.ts";

type Paseo = Parameters<typeof startSendingAnswers>[0];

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
          // What arrived is on the page before the last one.
          refetch: async ({ cursor }: { cursor?: string }) => ({
            entries: cursor
              ? state.arrived.map((clientMessageId) => ({ timestamp: new Date().toISOString(), item: { type: "user_message", text: "", clientMessageId } }))
              : [{ timestamp: new Date(0).toISOString(), item: { type: "assistant_message", text: "Working" } }],
            hasOlder: !cursor,
            startCursor: cursor ? null : "older",
          }),
        },
      }),
    },
  } as unknown as Paseo;
  return { paseo, sent, state };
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

test("what Paseo takes off a child when it archives the parent comes from the record", async (t) => {
  const agents: Agents = { user: {}, lead: { parent: "user" }, coord: { parent: "lead", role: "coordinator" }, worker: { parent: "coord" } };
  const {
    shop,
    trees: [unit],
    save,
  } = setup(t, agents, ["unit"]);
  await run(shop, "user", "start", "Task");
  await run(shop, "user", "ticket", "add", "The task", "--estimate", "60", "--owner", "coord");
  await run(unit, "coord", "start", "Unit");
  await run(unit, "coord", "ticket", "add", "A part", "--estimate", "30", "--owner", "worker");
  await run(unit, "user", "ticket", "add", "Not theirs", "--estimate", "30");
  await run(unit, "worker", ...ASK);
  const records = async () => (await readRun(findStore(unit).directory)).filter((event) => event.type === "agent.record");
  assert.deepEqual(
    (await records()).map(({ id, parent, role, title }) => [id, parent, role, title]),
    [
      ["coord", "lead", "coordinator", "coord"],
      ["lead", "user", undefined, "lead"],
      ["user", undefined, undefined, "user"],
      ["worker", "coord", undefined, "worker"],
    ],
    "each once, with all above",
  );

  // The coordinator is archived: Paseo takes the label off its child in another workspace.
  agents.coord.archived = true;
  delete agents.worker.parent;
  save();
  await run(unit, "worker", "ticket", "update", "T01", "--stage", "Build");
  assert.equal((await records()).length, 4, "a later write adds no second record");

  const poll = await handleGetDashboard({ workspaceId: "ws", workspaceDirectory: shop }, {} as Parameters<typeof handleGetDashboard>[1]);
  assert.ok("levels" in poll);
  assert.equal(poll.levels.tickets.find((ticket) => ticket.board === unit && ticket.id === "T01")?.parent, `T01@${shop}`);
  const shown = await run(unit, "worker", "show");
  assert.match(shown.text, /^1 other ticket is left out/m);
  assert.doesNotMatch(shown.text, /Not theirs/);

  agents.worker.archived = true;
  save();
  const [{ receiver }] = await handleAnswerQuestion({ directory: unit, id: "Q1", text: "Blue" }, { paseo: fakePaseo().paseo });
  assert.equal(receiver?.id, "lead", "the open agent above on the task, past the archived coordinator");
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
  const { code, text } = await run(shop, "two", ...ASK.slice(0, -1));
  assert.equal(code, 1);
  assert.deepEqual(await readQuestions(findStore(shop).directory), [], "a question that may be settled is not asked");
  const busyBoard = basename(findStore(busy).directory);
  const lines = text.split("\n");
  for (const [board, answer] of [
    [doneBoard, 'A, Blue "blue it is"'],
    [busyBoard, "B, Green"],
  ]) {
    const at = lines.findIndex((line) => line.startsWith(`  ${board}`) && line.includes("/Q1 Colour ("));
    assert.deepEqual(lines.slice(at + 1, at + 3), ["    Asked: Which colour?", `    Answer: ${answer}`], text);
  }
  assert.ok(lines.includes(`  ${busyBoard}/Q2 Brush: Which colour?`), text);
  assert.equal((await run(shop, "two", ...ASK)).code, 0, "--new asks it");

  assert.match((await run(shop, "two", "question", "follow", `${busyBoard}/Q2`)).text, /Progress sends you the answer/);
  assert.deepEqual((await readQuestions(findStore(busy).directory)).at(-1)!.followers, ["two"]);
  assert.equal((await run(shop, "two", "question", "follow", "nowhere-00000000/Q2")).code, 1);
  assert.equal((await run(shop, "one", "question", "follow", `${busyBoard}/Q2`)).code, 1, "its asker gets the answer anyway");
  assert.deepEqual((await run(shop, undefined, "question", "waiting")).text.split("\n").toSorted(), ["one", "two"]);
});

test("an earlier run leaves the file, except the answer that has not arrived and what is recorded of its agent", async (t) => {
  const agents: Agents = { session: {}, coordinator: { parent: "session" }, worker: { parent: "coordinator" } };
  const { shop, save } = setup(t, agents);
  const { directory } = findStore(shop);
  await run(shop, "worker", "start", "First");
  await run(shop, "worker", ...ASK.with(2, "Lamp"));
  await run(shop, "worker", "question", "answer", "Q1", "A");
  await run(shop, "worker", ...ASK);
  const { paseo, sent, state } = fakePaseo();
  state.refuse = () => "provider is down";
  await handleAnswerQuestion({ directory: shop, id: "Q2", choice: "B", text: "Green" }, { paseo });

  await run(shop, "session", "start", "Second");
  assert.deepEqual(
    (await readQuestions(directory)).map(({ id }) => id),
    ["Q2"],
  );
  assert.equal((await run(shop, undefined, "question", "waiting")).text, "worker", "it still waits");
  // Paseo takes the label off the worker with its parent's archiving.
  agents.worker = { archived: true };
  save();
  state.refuse = undefined;
  await handleSendAnswerAgain({ directory: shop, id: "Q2" }, { paseo });
  assert.deepEqual(
    sent.map(({ to }) => to),
    ["coordinator"],
  );

  await run(shop, "session", "ticker", "set", "Painting");
  assert.deepEqual(await readQuestions(directory), [], "it has arrived");
  assert.match((await run(shop, "session", ...ASK)).text, /^Asked Q3 /, "the ids go on");
  const all = await readAllQuestions(directory);
  assert.deepEqual(
    all.map(({ id, answer, deliveries }) => [id, answer?.choice, deliveries[0]?.state]),
    [
      ["Q1", "A", undefined],
      ["Q2", "B", "sent"],
      ["Q3", undefined, undefined],
    ],
  );
  // The worker writes in a later run: its parent is only in the file beside this one now.
  await run(shop, "session", "start", "Third");
  await run(shop, "worker", "ticket", "add", "Paint", "--estimate", "5");
  const record = (await readRun(directory)).find((event) => event.type === "agent.record" && event.id === "worker");
  assert.equal(record?.type === "agent.record" && record.parent, "coordinator");
});

const inbox = async () => (await readInbox()).map(({ board, question }) => [board, question.id]);

test("a question on a removed worktree stays in the inbox, is answered from there, and only then its board moves aside", async (t) => {
  const { home, shop, trees } = setup(t, { asker: {}, other: {} }, ["task"]);
  const [task] = trees;
  await run(task, "asker", "start", "Task");
  await run(task, "asker", ...ASK);
  rmSync(task, { recursive: true });
  // The worktree's way up leads into another repository now.
  mkdirSync(join(home, ".git"));
  await run(shop, "other", "start", "Shop");
  const { directory } = findStore(task);
  assert.deepEqual(await inbox(), [[task, "Q1"]]);
  const reference = `${basename(directory)}/Q1`;
  assert.match((await run(shop, "other", ...ASK.slice(0, -1))).text, new RegExp(`run "question follow <reference>"[^]*${reference}`));
  assert.equal((await run(shop, "other", "question", "follow", reference)).text, `You follow ${reference} (Colour). Progress sends you the answer.`);
  const { paseo, sent, state } = fakePaseo();
  state.refuse = (to) => (to === "other" ? "provider is down" : undefined);
  await handleAnswerQuestion({ directory: task, id: "Q1", choice: "A", text: "Blue" }, { paseo });
  await run(shop, "other", "ticker", "set", "Waiting");
  assert.deepEqual(await inbox(), [[task, "Q1"]], "one of its agents has no answer yet");
  state.refuse = undefined;
  const stop = startSendingAnswers(paseo);
  t.after(stop);
  await until(() => sent.length === 2);
  await until(async () => (await inbox()).length === 0);
  await run(shop, "other", "ticker", "set", "Painting");
  assert.equal(existsSync(directory), false);
  const [first] = await handleGetAddressees({ directory: task, id: "Q1" });
  assert.deepEqual([first.agentId, first.state], ["asker", "sent"], "a screen still open can ask about it");
  assert.equal((await handleSendAnswerAgain({ directory: task, id: "Q1" }, { paseo })).length, 2);
  assert.equal(sent.length, 2);
  const [named] = await readInbox({ board: task, id: "Q1" });
  assert.deepEqual([named.board, named.question.answer?.choice], [task, "A"], "a notification still opens it");
  assert.match((await run(shop, "other", "question", "find", "colour")).text, /task-[^ ]*\/Q1 Colour \([^]*Answer: A, Blue/);
});

test("an open question goes on in the next run until it is answered or withdrawn", async (t) => {
  const { shop } = setup(t, { user: { workspace: "main" }, asker: { title: "Painter" }, next: { parent: "user" } });
  const { directory } = findStore(shop);
  await run(shop, "asker", "start", "First");
  await run(shop, "asker", "ticket", "add", "Paint", "--estimate", "5");
  await run(shop, "asker", ...ASK, "--ticket", "T01");
  await run(shop, "asker", ...ASK.with(2, "Brush"));
  await run(shop, "asker", ...ASK.with(2, "Lamp"));
  const { text } = await run(shop, "next", "start", "Second");
  assert.match(text, /"question remove <id>":\n {2}Q1 Colour \(asked by another agent\): Which colour\?\n {2}Q2 Brush/);
  await run(shop, "next", "ticket", "add", "Another first ticket", "--estimate", "5");
  await run(shop, "user", "ticket", "add", "By a second agent", "--estimate", "5");

  const context = {} as Parameters<typeof handleGetDashboard>[1];
  const input = { workspaceId: "main", workspaceDirectory: shop };
  const shown = await handleGetDashboard(input, context);
  assert.ok("dashboard" in shown);
  assert.deepEqual(
    shown.dashboard.questions.open.map(({ id, ticketId }) => [id, ticketId]),
    [
      ["Q1", undefined],
      ["Q2", undefined],
      ["Q3", undefined],
    ],
    "T01 is another ticket now",
  );
  assert.equal((await handleGetAttention(input, context)).questions, 3, "the pill counts them");
  assert.deepEqual(
    (await readInbox()).map(({ question, task, asker }) => [question.id, task, asker?.title]),
    ["Q1", "Q2", "Q3"].map((id) => [id, null, "Painter"]),
  );
  assert.match((await run(shop, "asker", "show")).text, /Q1/, "its asker sees it");
  assert.match((await run(shop, undefined, "question", "waiting")).text, /asker/);

  // Withdrawn and answered in this run, which is cleared and closed around them.
  await run(shop, "asker", "question", "remove", "Q2");
  const { paseo, sent } = fakePaseo();
  await handleAnswerQuestion({ directory: shop, id: "Q1", choice: "A", text: "Blue" }, { paseo });
  assert.equal(sent[0].to, "asker");
  await run(shop, "next", "ticket", "update", "T01", "--status", "done");
  await run(shop, "user", "ticket", "update", "T02", "--status", "done");
  const { dashboard } = await readProgress(directory);
  assert.deepEqual([dashboard.questions.open.map(({ id }) => id), dashboard.questions.answered.map(({ id }) => id), dashboard.issues], [["Q3"], ["Q1"], []]);
  assert.equal((await run(shop, "next", "finish", "Done")).code, 0, "it is no work of this run");
  assert.equal((await run(shop, "asker", "question", "answer", "Q3", "B")).code, 0, "an answer given in chat after the run ended");
  await run(shop, "next", "start", "Third");
  assert.deepEqual((await readProgress(directory)).dashboard.questions, { open: [], answered: [] });
  assert.deepEqual(
    (await readAllQuestions(directory)).map(({ id, answer }) => [id, answer?.choice]),
    [
      ["Q1", "A"],
      ["Q3", "B"],
    ],
    "the withdrawn one stays withdrawn",
  );
});

test("an open question that 1.19.0 moved away with its run comes back, once", async (t) => {
  const { shop } = setup(t, { asker: {} });
  const { directory } = findStore(shop);
  await run(shop, "asker", "start", "First");
  await run(shop, "asker", ...ASK);
  await run(shop, "asker", "question", "answer", "Q1", "A");
  await run(shop, "asker", ...ASK);
  await run(shop, "asker", "start", "Second");
  // As 1.19.0 left it: the question in the file beside, a pair that holds its id here.
  const file = join(directory, "progress.jsonl");
  const lines = readFileSync(file, "utf8").split("\n");
  const ask = lines.find((line) => line.includes('"question.ask"'))!;
  const rest = lines.filter((line) => line !== ask);
  const { ts, id } = JSON.parse(ask);
  assert.equal(id, "Q2");
  const [beside] = readdirSync(directory).filter((name) => name.startsWith("earlier-"));
  writeFileSync(join(directory, beside), `${readFileSync(join(directory, beside), "utf8")}${ask}\n`);
  writeFileSync(file, [ask, JSON.stringify({ v: 1, ts, type: "question.remove", id }), ...rest].join("\n"));
  const open = async () => (await readProgress(directory)).dashboard.questions.open.map((question) => question.id);
  assert.deepEqual(await open(), []);
  for (let i = 0; i < 2; i++) {
    await moveEarlierRuns(directory);
    await bringOpenQuestionsBack(directory);
    assert.deepEqual(await open(), ["Q2"]);
  }
  assert.equal(readFileSync(file, "utf8").split('"question.ask"').length, 2);
  assert.match((await run(shop, "asker", ...ASK)).text, /^Asked Q3 /);
});
