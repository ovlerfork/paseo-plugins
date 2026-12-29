// `show` for agents: each reads its coordinator's part of a board that many share.
import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { partOf } from "./agents.ts";
import { runCli } from "./cli.ts";

// Working files live under the home folder, so each test run gets its own.
const HOME = await realpath(await mkdtemp(join(tmpdir(), "progress-home-")));
process.env.HOME = HOME;
test.after(() => rm(HOME, { recursive: true, force: true }));

// Paseo's record of its agents, as far as Progress reads it.
const { DatabaseSync } = process.getBuiltinModule("node:sqlite") as {
  DatabaseSync: new (path: string) => { exec(sql: string): void; prepare(sql: string): { run(...values: string[]): void }; close(): void };
};
process.env.PASEO_HOME = HOME;
const agent = (id: string, parent?: string, role?: string) => ({
  id,
  labels: { ...(parent ? { "paseo.parent-agent-id": parent } : {}), ...(role ? { role } : {}) },
});
function record(...agents: ReturnType<typeof agent>[]) {
  const database = new DatabaseSync(join(HOME, "paseo.db"));
  database.exec("CREATE TABLE IF NOT EXISTS agents (id TEXT PRIMARY KEY, record_json TEXT NOT NULL)");
  const insert = database.prepare("INSERT OR REPLACE INTO agents (id, record_json) VALUES (?, ?)");
  for (const { id, labels } of agents) insert.run(id, JSON.stringify({ id, labels }));
  database.close();
}

// The user's session starts two coordinators and a lone worker.
const AGENTS = [
  agent("user"),
  agent("coord", "user", "coordinator"),
  agent("one", "coord", "worker"),
  agent("one-reviewer", "one", "reviewer"),
  agent("two", "coord", "worker"),
  agent("other-coord", "user", "coordinator"),
  agent("other", "other-coord", "worker"),
  agent("solo", "user", "worker"),
  agent("solo-reviewer", "solo", "reviewer"),
  agent("orphan", "gone", "worker"),
  agent("orphan-child", "orphan", "reviewer"),
];
record(...AGENTS);

async function board(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), "progress-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const run = async (agentId: string | undefined, argv: string[]) => {
    const output: string[] = [];
    assert.equal(await runCli(argv, { cwd: directory, agentId, out: (line) => output.push(line) }), 0, output.join("\n"));
    return output.join("\n");
  };
  const add = (by: string, title: string, ...more: string[]) => run(by, ["ticket", "add", title, "--estimate", "30", ...more]);
  await run("user", ["start", "Shared run"]);
  // As `dispatch` does it: the parent adds the ticket, the child is its next writer.
  await add("user", "Coordinate");
  await run("coord", ["ticket", "update", "T01", "--status", "working"]);
  await add("coord", "First unit");
  await run("one", ["ticket", "update", "T02", "--status", "working"]);
  await add("coord", "Second unit");
  await add("other-coord", "Elsewhere");
  await add("user", "Lone job", "--waits-for", "T04");
  await run("solo", ["ticket", "update", "T05", "--status", "working"]);
  const tickets = async (agentId: string | undefined, ...argv: string[]) =>
    [...(await run(agentId, ["show", ...argv])).matchAll(/^ {2}(T\d+) /gm)].map((match) => match[1]);
  return { directory, run, tickets };
}

const ALL = ["T01", "T02", "T03", "T04", "T05"];

test("a coordinator and everyone below it read the coordinator's tickets, and how many are left out", async (t) => {
  const b = await board(t);
  for (const id of ["coord", "one", "one-reviewer", "two"]) {
    assert.deepEqual(await b.tickets(id), ["T01", "T02", "T03"], id);
    assert.match(await b.run(id, ["show"]), /^2 other tickets are left out; "show --all" prints them\.$/m, id);
  }
  assert.deepEqual(await b.tickets("other"), ["T04"]);
  assert.deepEqual(await b.tickets("one", "--all"), ALL);
  assert.doesNotMatch(await b.run("one", ["show", "--all"]), /left out/);
});

test("an agent the user's session started, with no coordinator, reads its own ticket", async (t) => {
  const b = await board(t);
  for (const id of ["solo", "solo-reviewer"]) assert.deepEqual(await b.tickets(id), ["T05"], id);
  const text = await b.run("solo", ["show"]);
  assert.match(text, /^4 other tickets are left out/m);
  assert.match(text, /T05 {2}Waiting for T04 \(Elsewhere\) /, "names the ticket it waits for, which isn't listed");
  assert.match(await b.run("solo", ["show", "--all"]), /T05 {2}Waiting for T04 {2}/);
});

test("the user's session, a shell, and an agent whose parent is unknown read the whole board", async (t) => {
  const b = await board(t);
  for (const id of ["user", undefined, "orphan", "orphan-child", "not-listed"]) {
    assert.deepEqual(await b.tickets(id), ALL, String(id));
    assert.doesNotMatch(await b.run(id, ["show"]), /left out/);
  }
  // A loop of parents has no top to stop at.
  record(agent("a", "b"), agent("b", "a"));
  assert.equal(partOf("a", []), null);
  t.after(() => {
    process.env.PASEO_HOME = HOME;
  });
  process.env.PASEO_HOME = join(HOME, "no-paseo-here");
  assert.deepEqual(await b.tickets("one"), ALL, "Paseo's record can't be read");
});

test("the rest of the board stays out of a part, and what the part wrote stays in", async (t) => {
  const b = await board(t);
  await b.run("other", ["activity", "add", "Their note", "--ticket", "T04"]);
  await b.run("other", ["stuck", "set", "Their server is down"]);
  await b.run("other", ["deliverable", "add", "Their report", "their.md"]);
  await b.run("other", ["question", "ask", "Theirs", "Their question?", "--recommend", "yes", "--ticket", "T04"]);
  await b.run("other", ["ticker", "set", "Their ticker"]);
  await b.run("one", ["activity", "add", "Our note"]);
  await b.run("coord", ["question", "ask", "Ours", "Our question?", "--recommend", "yes"]);

  const text = await b.run("two", ["show"]);
  assert.doesNotMatch(text, /Their|Elsewhere/);
  assert.match(text, /Our note/);
  assert.match(text, /Our question\?/);
  assert.match(text, /^0 of 3 tickets done, 1 question waiting for you$/m);
  // The run's title stays first: `dispatch` reads it there.
  assert.equal(text.split("\n\n")[1].split("\n")[0], "Shared run");

  record(agent("fresh", "user"));
  const nobody = await b.run("fresh", ["show"]);
  assert.match(nobody, /Shared run/);
  assert.match(nobody, /^5 other tickets are left out/m);
});
