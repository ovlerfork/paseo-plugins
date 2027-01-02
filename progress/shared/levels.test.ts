// Which tickets a board's panel shows, what each is a part of, and what the panel makes of them.
import assert from "node:assert/strict";
import { test } from "node:test";
import { reduceProgress } from "./dashboard.ts";
import { deliverableSections, type DeliverableNode } from "./deliverables.ts";
import { eventSchema, type ProgressEvent } from "./events.ts";
import { type AgentLink, type Board, headingOf, placeTickets, ticketHoldings } from "./levels.ts";
import { buildTree, toFold, type Unit } from "./units.ts";

const link = (parentId: string | null, role: string | null, workspaceId: string, more: Partial<AgentLink> = {}): AgentLink => ({
  parentId,
  role,
  workspaceId,
  archived: false,
  running: false,
  ...more,
});
// The user's session starts a coordinator, whose workers each have a worktree.
const AGENTS = new Map([
  ["user", link(null, null, "main")],
  ["coord", link("user", "coordinator", "task")],
  ["one", link("coord", "worker", "one", { running: true })],
  ["helper", link("one", "worker", "deep")],
  ["two", link("coord", "worker", "two")],
  ["two-reviewer", link("two", "reviewer", "two")],
  ["solo", link("user", "worker", "main")],
  ["stranger", link(null, null, "elsewhere")],
]);

let clock = Date.parse("2026-12-29T08:00:00Z");
type Draft = { [K in ProgressEvent["type"]]: Omit<Extract<ProgressEvent, { type: K }>, "v" | "ts"> }[ProgressEvent["type"]];
// Each event is a minute after the one before it, whichever board it is on.
function on(root: string, ...drafts: Draft[]): { root: string; events: ProgressEvent[] } {
  return { root, events: drafts.map((draft) => eventSchema.parse({ v: 1, ts: new Date((clock += 60_000)).toISOString(), ...draft })) };
}
function boards(...parts: Array<ReturnType<typeof on>>): Board[] {
  const events = new Map<string, ProgressEvent[]>();
  for (const part of parts) events.set(part.root, [...(events.get(part.root) ?? []), ...part.events]);
  return [...events].map(([root, list]) => ({
    root,
    events: list,
    dashboard: reduceProgress({ events: list.map((event, index) => ({ line: index + 1, event })), issues: [] }, new Date(clock)).dashboard,
  }));
}
const start = (by: string, title: string): Draft => ({ type: "run.start", by, title });
const add = (by: string, id: string, title: string, estimateMin: number, more: Partial<Extract<Draft, { type: "ticket.add" }>> = {}): Draft => ({
  type: "ticket.add",
  by,
  id,
  title,
  estimateMin,
  status: "working",
  ...more,
});
const update = (by: string, id: string, more: Partial<Extract<Draft, { type: "ticket.update" }>> = {}): Draft => ({ type: "ticket.update", by, id, ...more });

// As `dispatch` leaves it: each task opened by the parent and taken by the child.
function task() {
  return [
    on("/task", start("user", "Checkout"), add("user", "T01", "Checkout in one page", 240), update("coord", "T01", { owner: "coord" })),
    on("/one", start("coord", "Address form"), add("coord", "T01", "Address form", 90), update("one", "T01", { owner: "one", stage: "Build" })),
    on("/two", start("coord", "Pay button"), add("coord", "T01", "Pay button", 90), update("two", "T01", { owner: "two" })),
    on("/two", update("two-reviewer", "T01", { owner: "two-reviewer", stage: "Review" })),
    on("/deep", start("one", "Data"), add("one", "T01", "Compare sources", 60), update("helper", "T01")),
    on("/far", start("stranger", "Other"), add("stranger", "T01", "Somebody else's", 30)),
  ];
}
function outline(units: Unit[]): unknown[] {
  return units.map((unit) => (unit.parts.length ? [unit.ticket.title, outline(unit.parts)] : unit.ticket.title));
}
function treeOf(root: string, workspaceId: string, list: Board[]) {
  const levels = placeTickets(root, workspaceId, list, AGENTS);
  const own = list.find((board) => board.root === root)?.dashboard ?? boards(on(root, { type: "ticker.clear" }))[0].dashboard;
  return { levels, tree: buildTree(root, own, levels) };
}

test("a ticket belongs to its recorded owner, else to the first agent below its adder, and never to a reviewer", () => {
  const { events } = on(
    "/",
    start("user", "Run"),
    add("coord", "T01", "Recorded", 10),
    update("two", "T01", { owner: "two" }),
    update("two-reviewer", "T01", { owner: "two-reviewer" }),
    add("coord", "T02", "Before owners were recorded", 10),
    update("two-reviewer", "T02"),
    update("one", "T02"),
    update("two", "T02"),
    add("coord", "T03", "Its own step", 10),
    update("user", "T03"),
  );
  const owners = [...ticketHoldings(events, AGENTS)].map(([id, { owner, given }]) => [id, owner, given]);
  assert.deepEqual(owners, [
    ["T01", "two", true],
    ["T02", "one", true],
    ["T03", "coord", false],
  ]);
});

test("the user's workspace shows the whole task, though its session has no ticket and no board", () => {
  const { levels, tree } = treeOf("/main", "main", boards(...task()));
  assert.deepEqual(outline(tree.units), [["Checkout in one page", [["Address form", ["Compare sources"]], "Pay button"]]]);
  // Every one of them is T01 on its own board.
  assert.equal(new Set([tree.units[0], ...tree.units[0].parts].map(({ key }) => key)).size, 3);
  assert.deepEqual(levels.boards.map(({ root }) => root).sort(), ["/deep", "/one", "/task", "/two"]);
});

test("a worker's worktree shows its own part, not the ones beside it", () => {
  const { tree } = treeOf("/one", "one", boards(...task()));
  assert.deepEqual(outline(tree.units), [["Address form", ["Compare sources"]]]);
});

test("what an agent opens for itself is a step of the task it was given, and a session's own ticket is no task of others", () => {
  const list = boards(
    on("/main", start("user", "Mine"), add("user", "T01", "The session's own work", 30)),
    ...task(),
    on("/task", add("coord", "T02", "Compare the numbers", 30, { status: "not_started" })),
  );
  assert.deepEqual(outline(treeOf("/main", "main", list).tree.units), [
    "The session's own work",
    ["Checkout in one page", [["Address form", ["Compare sources"]], "Pay button", "Compare the numbers"]],
  ]);
});

test("a task's estimate holds its parts, so nothing is counted twice", () => {
  const { tree } = treeOf("/main", "main", boards(...task(), on("/two", update("two", "T01", { status: "done" }))));
  assert.equal(tree.progress.totalMin, 240);
  assert.equal(tree.progress.doneMin, 90);
  assert.deepEqual([tree.done, tree.total], [1, 2], "the tickets without parts of their own");
  const done = treeOf("/main", "main", boards(...task(), on("/task", update("coord", "T01", { status: "done" })))).tree;
  assert.equal(done.progress.percent, 100, "a finished task is finished with its parts");
});

test("questions and stuck items count on every ticket above them and bring it to the front", () => {
  const ask: Draft = { type: "question.ask", by: "helper", id: "Q1", title: "Source", question: "Which one?", recommend: "A" };
  const list = boards(
    on("/main", start("user", "Mine"), add("solo", "T01", "Working on it", 30), add("user", "T02", "Next", 30, { status: "not_started" })),
    ...task(),
    on("/two", update("two", "T01", { status: "blocked", note: "No access" })),
    on("/deep", ask),
  );
  const { tree } = treeOf("/main", "main", list);
  assert.deepEqual(
    tree.units.map(({ ticket }) => ticket.title),
    ["Checkout in one page", "Working on it", "Next"],
  );
  const [checkout] = tree.units;
  assert.deepEqual([checkout.below.questions, checkout.below.stuck], [1, 1]);
  assert.deepEqual(outline(checkout.parts), [["Address form", ["Compare sources"]], "Pay button"], "the question comes before the blocker");
  assert.equal(checkout.parts[0].parts[0].questions[0].id, "Q1", "asked without a ticket, so it is on the one its agent works on");
  assert.deepEqual([tree.questions, tree.stuck.live.length], [1, 1]);
});

test("the activity of a task comes from every event on it and below it", () => {
  const { tree } = treeOf("/main", "main", boards(...task(), on("/deep", { type: "activity.add", by: "helper", id: "A1", text: "Read all three" })));
  const [checkout] = tree.units;
  assert.deepEqual(
    checkout.parts.find(({ board }) => board === "/two")!.log.map((line) => (line.kind === "change" ? line.change.stage : line.kind)),
    ["Review", "opened"],
  );
  const { line, on: unit } = checkout.latest;
  assert.deepEqual([line.kind === "activity" && line.text, unit.ticket.title], ["Read all three", "Compare sources"]);
  assert.deepEqual(tree.log, []);
});

test("work elsewhere that ended before this board's run began is left out, and shows while there is no run here", () => {
  const before = task();
  const ended = on("/task", update("coord", "T01", { status: "done" }));
  const others = ["/one", "/two", "/deep"].map((root) => on(root, update("coord", "T01", { status: "done" })));
  const list = boards(...before, ended, ...others, on("/main", start("user", "Next"), add("user", "T01", "New work", 30)));
  assert.deepEqual(outline(treeOf("/main", "main", list).tree.units), ["New work"]);
  assert.equal(
    treeOf(
      "/main",
      "main",
      list.filter(({ root }) => root !== "/main"),
    ).tree.units.length,
    1,
  );
});

test("a task still counts what was finished in worktrees that are removed since", () => {
  const list = boards(
    ...task(),
    on("/one", update("one", "T01", { status: "done" })),
    // A task of nobody else's, done in a removed worktree: not listed again.
    on("/gone", start("user", "Alone"), add("user", "T01", "A task of its own", 30), update("coord", "T01", { owner: "coord", status: "done" })),
  ).map((board) => ({ ...board, removed: board.root === "/one" || board.root === "/gone" }));
  const { tree } = treeOf("/task", "task", list);
  assert.deepEqual(outline(tree.units), [["Checkout in one page", [["Address form", ["Compare sources"]], "Pay button"]]]);
  assert.deepEqual([tree.units[0].below.done, tree.units[0].below.total], [1, 2]);
});

test("what the user's own session starts is no part of a ticket that names the session", () => {
  const list = boards(
    // An agent the session started opened T01 and named the session on it.
    on("/main", start("user", "Run"), add("solo", "T01", "Follow-up", 30, { owner: "user" })),
    on("/main", add("user", "T02", "Another task", 30), update("coord", "T02", { owner: "coord" })),
  );
  assert.deepEqual(outline(treeOf("/main", "main", list).tree.units), ["Follow-up", "Another task"]);
});

test("an unfinished task stays when the one it came from was finished in a removed worktree", () => {
  // The coordinator reported and its worktree is gone. What it started is still there, blocked.
  const list = boards(
    on("/task", start("user", "Checkout"), add("user", "T01", "Checkout in one page", 240), update("coord", "T01", { owner: "coord", status: "done" })),
    on("/main", start("coord", "Run"), add("coord", "T01", "Address form", 90), update("one", "T01", { owner: "one", status: "blocked" })),
    on("/two", start("coord", "Pay button"), add("coord", "T01", "Pay button", 90), update("two", "T01", { owner: "two" })),
  ).map((board) => ({ ...board, removed: board.root === "/task" }));
  const { levels, tree } = treeOf("/main", "main", list);
  assert.deepEqual(
    levels.tickets.map(({ board, owner, parent }) => [board, owner?.id, parent]),
    [
      ["/main", "one", undefined],
      ["/two", "two", undefined],
    ],
  );
  assert.deepEqual(outline(tree.units), ["Address form", "Pay button"]);
});

test("a ticket is abandoned once its owner and every agent above are closed, and comes last", () => {
  const agents = new Map(AGENTS);
  agents.set("stranger", link(null, null, "main", { archived: true }));
  agents.set("solo", link("user", "worker", "main", { archived: true }));
  const list = boards(
    on("/main", start("stranger", "Run"), add("stranger", "T01", "Left behind", 1)),
    on("/main", add("user", "T02", "Closed worker, open session", 30), update("solo", "T02"), add("user", "T03", "Next", 30, { status: "not_started" })),
  );
  const tree = buildTree("/main", list[0].dashboard, placeTickets("/main", "main", list, agents));
  assert.deepEqual(
    tree.units.map(({ ticket, abandoned }) => [ticket.id, abandoned]),
    [
      ["T02", false],
      ["T03", false],
      ["T01", true],
    ],
  );
  assert.deepEqual([tree.stuck.live.length, tree.stuck.abandoned.length], [0, 1]);
});

function folded(...statuses: Array<"done" | "skipped" | "working" | "not_started">) {
  const list = boards(on("/main", start("user", "Run"), ...statuses.map((status, index) => add("user", `T0${index + 1}`, "Step", 10, { status }))));
  return toFold(treeOf("/main", "main", list).tree.units).map(({ ticket }) => ticket.id);
}

test("the panel folds every finished ticket, and only two or more", () => {
  assert.deepEqual(folded("done", "skipped", "done", "working", "done", "not_started"), ["T01", "T02", "T03", "T05"], "one after the working one folds too");
  assert.deepEqual(folded("done", "working", "not_started"), [], "one finished ticket isn't worth a fold row");
  assert.deepEqual(folded("done", "skipped", "done"), [], "once everything is finished, the whole list shows");
});

test("agents recorded above each other make no loop of tickets", () => {
  const agents = new Map([
    ["a", link("b", null, "main")],
    ["b", link("a", null, "main")],
  ]);
  const list = boards(on("/loop", start("x", "Loop"), add("x", "T01", "One", 30, { owner: "a" }), add("x", "T02", "Two", 30, { owner: "b" })));
  const { tickets } = placeTickets("/loop", "main", list, agents);
  assert.equal(tickets.filter((ticket) => ticket.parent).length, 1);
});

test("a board that stays drops the title of a run once only others' tasks are left on it", () => {
  const first = on("/repos/main", start("coord", "Checkout"), add("one", "T01", "Address form", 90));
  const other = on("/repos/main", add("user", "T02", "Certificates", 30), update("solo", "T02", { owner: "solo" }));
  const over = on("/repos/main", update("one", "T01", { status: "done" }));
  const titleOf = (more: Partial<Board>, ...parts: Array<ReturnType<typeof on>>) => headingOf({ ...boards(...parts)[0], ...more }, AGENTS).run?.title;
  assert.equal(titleOf({}, first, other), "Checkout", "work of an agent below the one that started the run is left");
  assert.equal(titleOf({}, first, other, over), "main");
  assert.equal(titleOf({}, first, over), "Checkout", "all is done, and it was all this run's");
  assert.equal(titleOf({ ofOneTask: true }, first, other, over), "Checkout");
});

const says = (by: string): Draft => ({ type: "ticker.set", by, text: "Now" });
function tickerOf(agents: typeof AGENTS, ...more: Draft[]) {
  const [board] = boards(on("/main", start("user", "Run"), add("user", "T01", "Pay button", 90, { owner: "two" }), ...more));
  return headingOf(board, agents).ticker?.text;
}

test("the ticker goes once its agent is closed or has nothing left to do", () => {
  assert.equal(tickerOf(AGENTS, says("two")), "Now", "it waits between turns with its ticket open");
  assert.equal(tickerOf(AGENTS, says("two"), update("two", "T01", { status: "done" })), undefined);
  assert.equal(tickerOf(AGENTS, says("one")), "Now", "in a turn, without a ticket here");
  assert.equal(tickerOf(new Map([...AGENTS, ["two", link("coord", "worker", "two", { archived: true })]]), says("two")), undefined);
});

const report = (by: string, id: string, title: string, ticket?: string): Draft => ({
  type: "deliverable.add",
  by,
  id,
  title,
  path: `/reports/${title}.md`,
  ...(ticket ? { ticket } : {}),
});
type Rows = Array<string | [string, Rows]>;
const rows = (nodes: DeliverableNode[]): Rows =>
  nodes.map((node) => {
    const name = node.kind === "file" ? node.deliverable.title : `task ${node.title}`;
    return node.parts.length ? [name, rows(node.parts)] : name;
  });
function listed(list: Board[], agents = AGENTS) {
  const levels = placeTickets("/main", "main", list, agents);
  const own = list.find((board) => board.root === "/main")!.dashboard;
  return deliverableSections([{ root: "/main", dashboard: own }, ...levels.boards], levels.folded).flatMap(({ nodes }) => rows(nodes));
}

test("the top holds what the user's sessions and their own agents added; the rest folds under the agent above or the work reviewed", () => {
  const agents = new Map([...AGENTS, ["sibling-reviewer", link("coord", "reviewer", "two")], ["solo-reviewer", link("user", "reviewer", "main")]]);
  const main = on(
    "/main",
    start("user", "Run"),
    add("user", "T01", "Checkout", 60),
    update("coord", "T01", { owner: "coord" }),
    add("user", "T02", "Solo", 60),
    update("solo", "T02", { owner: "solo" }),
    report("user", "D1", "notes"),
    report("one", "D2", "address"),
    report("helper", "D3", "compared"),
    report("two", "D4", "button", "T01"),
    report("sibling-reviewer", "D5", "button-review", "T01"),
    report("coord", "D6", "checkout", "T01"),
    report("solo", "D7", "solo-result", "T02"),
    report("solo-reviewer", "D8", "solo-review", "T02"),
  );
  assert.deepEqual(listed(boards(main), agents), [
    ["solo-result", ["solo-review"]],
    // A review goes under the work on its ticket, which is a result of a worker, not its coordinator's.
    ["checkout", [["button", ["button-review"]], ["address", ["compared"]]]],
    "notes",
  ]);
});

test("reports that are in before their task is reported stand in one row for it", () => {
  const main = on("/main", start("user", "Run"), add("user", "T01", "Checkout", 60), update("coord", "T01", { owner: "coord" }), report("one", "D1", "address"), report("two", "D2", "button"));
  assert.deepEqual(listed(boards(main)), [["task Checkout", ["button", "address"]]]);
});

test("one the user's session adds again moves to the top, and one of an unknown or no agent is there", () => {
  const main = on("/main", start("user", "Run"), report("coord", "D1", "checkout"), report("one", "D2", "address"), report("user", "D2", "address"), report("gone", "D3", "elsewhere"), {
    type: "deliverable.add",
    id: "D4",
    title: "by hand",
    path: "/by-hand.md",
  });
  assert.deepEqual(listed(boards(main)), ["by hand", "elsewhere", "address", "checkout"]);
});
