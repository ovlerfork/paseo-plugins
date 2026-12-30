// Ids start at T01 on every board: an agent in the wrong folder doesn't write on someone else's ticket.
import assert from "node:assert/strict";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { runCli } from "./cli.ts";

const HOME = await realpath(await mkdtemp(join(tmpdir(), "progress-home-")));
process.env.HOME = HOME;
process.env.PASEO_HOME = HOME;
test.after(() => rm(HOME, { recursive: true, force: true }));

const { DatabaseSync } = (await import("node:sqlite" as string)) as {
  DatabaseSync: new (path: string) => { exec(sql: string): void; prepare(sql: string): { run(...values: string[]): void }; close(): void };
};
const database = new DatabaseSync(join(HOME, "paseo.db"));
database.exec(
  "CREATE TABLE agents (id TEXT PRIMARY KEY, title TEXT, workspace_id TEXT, cwd TEXT, archived_at TEXT, last_status TEXT, updated_at TEXT, record_json TEXT NOT NULL)",
);
const insert = database.prepare("INSERT INTO agents (id, updated_at, record_json) VALUES (?, ?, ?)");
for (const [id, parent, role] of [
  ["user"],
  ["batch", "user", "coordinator"],
  ["fix", "batch", "coordinator"],
  ["fix-worker", "fix", "worker"],
  ["fix-reviewer", "fix", "reviewer"],
  ["helper", "batch", "worker"],
  ["batch-reviewer", "batch", "reviewer"],
  ["stranger", "user", "worker"],
  ["successor", "user", "coordinator"],
]) {
  const labels = { ...(parent ? { "paseo.parent-agent-id": parent } : {}), ...(role ? { role } : {}) };
  insert.run(id, new Date().toISOString(), JSON.stringify({ id, labels }));
}
database.close();

async function call(cwd: string, agentId: string | undefined, ...argv: string[]) {
  const output: string[] = [];
  const code = await runCli(argv, { cwd, agentId, out: (line) => output.push(line) });
  return { code, text: output.join("\n") };
}

const ok = async (...args: Parameters<typeof call>) => assert.equal((await call(...args)).code, 0, args.join(" "));

// The shared board, where T01 is the coordinator's and T02 its part "fix", and the board of the worktree fix's worker is in.
async function boards(t: TestContext) {
  const [shared, worktree] = await Promise.all(
    ["shared", "worktree"].map(async (name) => {
      const directory = await realpath(await mkdtemp(join(tmpdir(), `progress-${name}-`)));
      t.after(() => rm(directory, { recursive: true, force: true }));
      return directory;
    }),
  );
  await ok(shared, "user", "start", "Shared run");
  await ok(shared, "user", "ticket", "add", "First batch", "--estimate", "60", "--owner", "batch");
  await ok(shared, "batch", "ticket", "add", "Fix", "--estimate", "60", "--owner", "fix");
  t.after(() => rm(join(HOME, ".local"), { recursive: true, force: true }));
  // A git worktree's .git is a file.
  await writeFile(join(worktree, ".git"), "gitdir: elsewhere");
  const openWorktree = async () => {
    await ok(worktree, "fix", "start", "Candidate lookup");
    await ok(worktree, "fix", "ticket", "add", "Lookup", "--estimate", "60", "--owner", "fix-worker");
  };
  return { shared, worktree, openWorktree };
}

const board = (text: string) => text.replace(/^Last updated .*$/m, "");

test("an update from the wrong folder reaches the agent's own ticket, and no one else's", async (t) => {
  const { shared, worktree, openWorktree } = await boards(t);
  await openWorktree();
  const scratch = await realpath(await mkdtemp(join(tmpdir(), "progress-scratch-")));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  const before = board((await call(shared, "user", "show")).text);
  // The shared board's T01 is of an agent above, and the scratch folder's board has none.
  for (const folder of [shared, scratch]) {
    const { code, text } = await call(folder, "fix-worker", "ticket", "update", "t01", "--stage", `in ${folder === shared ? "shared" : "scratch"}`);
    assert.equal(code, 0, text);
    assert.ok(text.endsWith(`(on the board of ${worktree})`), text);
  }
  assert.equal(board((await call(shared, "user", "show")).text), before);
  // "fix" holds T02, on the shared board.
  const own = await call(scratch, "fix", "ticket", "update", "T02", "--stage", "Review");
  assert.equal(own.code, 0, own.text);
  assert.ok(own.text.endsWith(`(on the board of ${shared})`), own.text);
  // A removal does not move there.
  const removal = await call(shared, "fix", "ticket", "remove", "T01");
  assert.equal(removal.code, 1);
  assert.match(removal.text, /^Not changed: T01 on the board of .* is "First batch", a ticket of batch, not yours\.$/m);
  assert.ok(removal.text.endsWith(`cd '${worktree}' && paseo-progress ticket remove T01`), removal.text);
});

test("an update never moves to the ticket of an agent below; the command that changes it is given", async (t) => {
  const { shared, worktree, openWorktree } = await boards(t);
  await openWorktree();
  const [scratch, old] = await Promise.all(
    ["scratch", "old"].map(async (name) => {
      const directory = await realpath(await mkdtemp(join(tmpdir(), `progress-${name}-`)));
      t.after(() => rm(directory, { recursive: true, force: true }));
      return directory;
    }),
  );
  const before = board((await call(worktree, "user", "show")).text);
  const command = `cd '${worktree}' && paseo-progress ticket update T01 --stage Done`;
  const refused = async (folder: string, id: string) => {
    const { code, text } = await call(folder, id, "ticket", "update", "T01", "--stage", "Done");
    assert.equal(code, 1, text);
    assert.ok(text.endsWith(`Nothing was changed. T01 "Lookup", a ticket of fix-worker, is on another board: ${command}`), text);
    assert.equal(board((await call(worktree, "user", "show")).text), before);
  };
  // Its own ticket is T02, and T01 a slip: from a folder with no T01, and from the one where T01 is of an agent above.
  for (const id of ["fix", "fix-reviewer"]) for (const folder of [scratch, shared]) await refused(folder, id);
  // Its own T01 is in a run that is over.
  await ok(old, "fix", "start", "Old run");
  await ok(old, "fix", "ticket", "add", "Old", "--estimate", "60", "--owner", "fix", "--status", "done");
  await ok(old, "fix", "finish", "Over");
  await refused(scratch, "fix");
  // The command it gives works.
  await ok(worktree, "fix", "ticket", "update", "T01", "--stage", "Done");
  assert.match((await call(worktree, "user", "show")).text, /T01  Done /);
});

test("a stage that says the work is over finishes the ticket, except from a reviewer", async (t) => {
  const { worktree, openWorktree } = await boards(t);
  await openWorktree();
  await ok(worktree, "fix-worker", "ticket", "update", "T01", "--status", "working");
  await ok(worktree, "fix-reviewer", "ticket", "update", "T01", "--stage", "Done");
  assert.match((await call(worktree, "user", "show")).text, /T01  Working, Done stage/);
  await ok(worktree, "fix-worker", "ticket", "update", "T01", "--stage", "完成");
  assert.match((await call(worktree, "user", "show")).text, /T01  Done /);
});

test("words agents try for the board and for a command's help are answered", async (t) => {
  const { shared } = await boards(t);
  for (const words of [["status"], ["list"], ["ticket", "list"], ["question", "list"]]) {
    assert.match((await call(shared, "user", ...words)).text, /First batch/, words.join(" "));
  }
  const help = await call(shared, "user", "ticket", "--help");
  assert.equal(help.code, 0);
  assert.match(help.text, /^Usage: paseo-progress ticket add /);
});

test("ticket find names the ticket of the worktree, or the agent's only one, finished or removed too, and else all it can be", async (t) => {
  const { shared, worktree, openWorktree } = await boards(t);
  const find = async (cwd: string, id: string | undefined) => (await call(cwd, id, "ticket", "find", "t01")).text.split("\n").filter(Boolean);
  const [first, lookup] = [`${shared}\tFirst batch`, `${worktree}\tLookup`];
  assert.deepEqual(await find(shared, "fix"), [], "the one here is of an agent above");
  assert.deepEqual(await find(worktree, "batch"), [first]);
  await openWorktree();
  const both = async (id: string | undefined) => assert.deepEqual((await find(shared, id)).toSorted(), [first, lookup].toSorted(), id);
  const check = async () => {
    for (const id of ["fix", "fix-reviewer"]) assert.deepEqual(await find(shared, id), [lookup], id);
    for (const id of ["batch", "user", undefined]) await both(id);
    assert.deepEqual(await find(shared, "stranger"), []);
  };
  await check();
  for (const id of ["fix", "batch", "user", undefined]) assert.deepEqual(await find(worktree, id), [lookup], id);
  for (const id of ["stranger", "helper"]) assert.deepEqual(await find(worktree, id), [], id);
  assert.equal((await call(worktree, "fix-worker", "ticket", "update", "T01", "--status", "done")).code, 0);
  assert.equal((await call(worktree, "fix-worker", "finish", "Found")).code, 0);
  await check();
  // Its own run is over, so there is nowhere else to write.
  const { code, text } = await call(shared, "fix", "ticket", "update", "T01", "--stage", "Review");
  assert.equal(code, 1, text);
  assert.deepEqual(await find(worktree, "batch"), [lookup]);
  await rm(worktree, { recursive: true });
  await check();
});

test("one's own ticket, one from above or below, and any for the user are changed as before", async (t) => {
  const { shared, openWorktree } = await boards(t);
  const update = async (id: string | undefined, ticket: string) =>
    assert.equal((await call(shared, id, "ticket", "update", ticket, "--status", "working")).code, 0, `${id} ${ticket}`);
  await update("helper", "T01");
  await update("fix", "T01");
  await openWorktree();
  for (const id of ["batch", "batch-reviewer", "helper", "user", undefined, "not-listed"]) await update(id, "T01");
  for (const id of ["fix", "fix-reviewer", "fix-worker", "batch", "user"]) await update(id, "T02");
});

test("a stranger's ticket is changed when it is taken over, or on purpose", async (t) => {
  const { shared } = await boards(t);
  const update = async (id: string, ticket: string, ...more: string[]) =>
    (await call(shared, id, "ticket", "update", ticket, "--status", "working", ...more)).code;
  assert.equal(await update("stranger", "T01"), 1);
  assert.equal(await update("stranger", "T01", "--anyway"), 0);
  assert.equal(await update("stranger", "T01"), 1);
  assert.equal(await update("successor", "T02"), 1);
  assert.equal(await update("successor", "T01", "--owner", "successor"), 0);
  assert.equal(await update("successor", "T01"), 0);
  assert.equal(await update("successor", "T02"), 0, "a ticket below the agent it took over from");
  assert.equal(await update("batch", "T01"), 0, "the one before may still finish up");

  // Its first agent, with no owner recorded, keeps it in the same way.
  assert.equal((await call(shared, "user", "ticket", "add", "Reading", "--estimate", "60")).code, 0);
  assert.equal(await update("batch", "T03"), 0);
  assert.equal(await update("successor", "T03", "--owner", "successor"), 0);
  assert.equal(await update("batch", "T03"), 0);
});
