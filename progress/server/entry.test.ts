import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { run, setup } from "../../test-support/progress-boards.ts";
import { entryFacts } from "../shared/entry.ts";
import type { ProgressEvent } from "../shared/events.ts";
import { NO_LEVELS } from "../shared/levels.ts";
import { buildTree } from "../shared/units.ts";
import { handleGetEntry } from "./entry.ts";
import { readProgress } from "./progress-file.ts";
import { lastSaid } from "./said.ts";
import { findStore } from "./store.ts";

const { DatabaseSync } = (await import("node:sqlite" as string)) as {
  DatabaseSync: new (path: string) => { exec(sql: string): void; prepare(sql: string): { run(...values: unknown[]): void }; close(): void };
};

const at = (minute: number) => `2026-01-01T10:${String(minute).padStart(2, "0")}:00.000Z`;

test("a change says what it changed from, and who wrote it", () => {
  const events: ProgressEvent[] = [
    { v: 1, ts: at(0), type: "ticket.add", id: "T01", title: "Export", estimateMin: 30, by: "one" },
    { v: 1, ts: at(1), type: "ticket.update", id: "T01", status: "working", stage: "Waiting", by: "one" },
    // A status without a stage ends the waiting.
    { v: 1, ts: at(2), type: "ticket.update", id: "T01", status: "done", estimateMin: 45, by: "two" },
  ];
  assert.deepEqual(entryFacts(events, { kind: "change", id: "T01", at: at(2) }), {
    by: "two",
    changes: [
      { field: "status", from: "working", to: "done" },
      { field: "stage", from: "Waiting", to: undefined },
      { field: "estimate", from: 30, to: 45 },
    ],
    earlier: [],
  });
  assert.deepEqual(entryFacts(events, { kind: "opened", id: "T01", at: at(0) })?.changes, [
    { field: "title", from: undefined, to: "Export" },
    { field: "estimate", from: undefined, to: 30 },
  ]);
  assert.equal(entryFacts(events, { kind: "change", id: "T02", at: at(2) }), null);
});

test("a reworded note keeps what it said before", () => {
  const events: ProgressEvent[] = [
    { v: 1, ts: at(0), type: "activity.add", id: "A1", text: "First" },
    { v: 1, ts: at(1), type: "activity.update", id: "A1", text: "Second" },
  ];
  assert.deepEqual(entryFacts(events, { kind: "activity", id: "A1", at: at(0) })?.earlier, [{ at: at(0), text: "First" }]);
});

const home = mkdtempSync(join(tmpdir(), "progress-said-"));
const paseoHome = process.env.PASEO_HOME;
after(() => {
  if (paseoHome === undefined) delete process.env.PASEO_HOME;
  else process.env.PASEO_HOME = paseoHome;
  rmSync(home, { recursive: true, force: true });
});

test("the agent's last message before the line, its streamed pieces joined", () => {
  process.env.PASEO_HOME = home;
  assert.equal(lastSaid("one", at(5)), null);
  const database = new DatabaseSync(join(home, "paseo.db"));
  database.exec(`
    CREATE TABLE timeline_scopes (id INTEGER PRIMARY KEY, agent_id TEXT, subagent_id TEXT);
    CREATE TABLE timeline_rows (scope_id INTEGER, seq_start INTEGER, retired_by INTEGER, item_type TEXT, row TEXT);
    CREATE TABLE timeline_text (scope_id INTEGER, seq_start INTEGER, seq INTEGER, text_json TEXT);
    INSERT INTO timeline_scopes VALUES (1, 'one', NULL), (2, 'one', 'sub');
  `);
  const row = database.prepare("INSERT INTO timeline_rows VALUES (?, ?, ?, 'assistant_message', ?)");
  const message = (scope: number, seq: number, minute: number, text: string, retired: number | null = null) =>
    row.run(scope, seq, retired, JSON.stringify({ timestamp: at(minute), item: { text } }));
  message(1, 1, 1, "Older");
  message(1, 2, 2, "");
  message(1, 3, 3, "Rewound", 9);
  message(1, 4, 8, "Later");
  message(2, 5, 4, "A subagent's");
  const piece = database.prepare("INSERT INTO timeline_text VALUES (1, 2, ?, ?)");
  piece.run(2, JSON.stringify(" the test"));
  piece.run(1, JSON.stringify("Running"));
  database.close();
  assert.deepEqual(lastSaid("one", at(5)), { at: at(2), text: "Running the test" });
  assert.deepEqual(lastSaid("one", at(1)), { at: at(1), text: "Older" });
  assert.equal(lastSaid("two", at(5)), null);
});

test("every line the feed lists opens to what the command wrote", async (t) => {
  const { shop } = setup(t, { one: { title: "Export worker" } });
  await run(shop, "one", "start", "Export");
  await run(shop, "one", "ticket", "add", "Button", "--estimate", "30");
  await run(shop, "one", "ticket", "update", "T01", "--status", "working", "--note", "Wiring it");
  await run(shop, "one", "activity", "add", "Found the handler", "--ticket", "T01");
  await run(shop, "one", "activity", "add", "Read the docs");
  await run(shop, "one", "ticket", "update", "T01", "--status", "done");
  await run(shop, "one", "deliverable", "add", "Notes", "notes.md", "--ticket", "T01");
  await run(shop, "one", "finish", "Shipped");
  const { dashboard } = await readProgress(findStore(shop).directory);
  const tree = buildTree(shop, dashboard, NO_LEVELS);
  const lines = [...tree.log, ...tree.units.flatMap((unit) => unit.log)];
  assert.equal(lines.length, 7);
  for (const { board, kind, id, at: ts } of lines) {
    const detail = await handleGetEntry({ board, kind, id, at: ts }, undefined as never);
    assert.deepEqual(detail.agent, { id: "one", title: "Export worker" }, `${kind} ${id}`);
    if (kind === "change") assert.ok(detail.changes.length, `${kind} ${id}`);
  }
});

test("a question carried over from an earlier run opens to who asked it", async (t) => {
  const { shop } = setup(t, { one: { title: "Export worker" } });
  await run(shop, "one", "start", "Export");
  await run(shop, "one", "question", "ask", "Colour", "Which colour?", "--recommend", "Blue", "--new");
  await run(shop, "one", "start", "Import");
  const [question] = (await readProgress(findStore(shop).directory)).dashboard.questions.open;
  const detail = await handleGetEntry({ board: shop, kind: "asked", id: question.id, at: question.askedAt }, undefined as never);
  assert.deepEqual(detail.agent, { id: "one", title: "Export worker" });
});
