// `show` for agents: each reads its coordinator's part of a board that many share.
import assert from "node:assert/strict";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { listAgents, partOf, type AgentRecord } from "./agents.ts";
import { runCli } from "./cli.ts";

// Working files live under the home folder, so each test run gets its own.
const HOME = await realpath(await mkdtemp(join(tmpdir(), "progress-home-")));
process.env.HOME = HOME;
test.after(() => rm(HOME, { recursive: true, force: true }));

const agent = (id: string, parent?: string, role?: string): AgentRecord => ({
  id,
  labels: { ...(parent ? { "paseo.parent-agent-id": parent } : {}), ...(role ? { role } : {}) },
});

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

async function board(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), "progress-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const run = async (agentId: string | undefined, argv: string[], list: () => Promise<AgentRecord[]> = async () => AGENTS) => {
    const output: string[] = [];
    assert.equal(await runCli(argv, { cwd: directory, agentId, listAgents: list, out: (line) => output.push(line) }), 0, output.join("\n"));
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
  const unreachable = async (): Promise<AgentRecord[]> => {
    throw new Error("Paseo is down");
  };
  assert.match(await b.run("one", ["show"], unreachable), /T04 /);
  // A loop of parents has no top to stop at.
  assert.equal(partOf("a", [agent("a", "b"), agent("b", "a")]), null);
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

  const nobody = await b.run("fresh", ["show"], async () => [...AGENTS, agent("fresh", "user")]);
  assert.match(nobody, /Shared run/);
  assert.match(nobody, /^5 other tickets are left out/m);
});

test("Paseo's list of agents is read whole, however long", { skip: process.platform === "win32" }, async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "progress-paseo-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const agents = Array.from({ length: 4000 }, (_, index) => agent(`agent-${index}`, "a-parent-with-a-long-enough-id".repeat(10)));
  await writeFile(join(directory, "agents.json"), JSON.stringify(agents));
  await writeFile(join(directory, "paseo"), `#!/bin/sh\nexec cat '${join(directory, "agents.json")}'\n`, { mode: 0o755 });
  const before = process.env.PASEO_BIN;
  process.env.PASEO_BIN = join(directory, "paseo");
  t.after(() => {
    if (before === undefined) delete process.env.PASEO_BIN;
    else process.env.PASEO_BIN = before;
  });
  assert.equal((await listAgents()).length, 4000);
});
