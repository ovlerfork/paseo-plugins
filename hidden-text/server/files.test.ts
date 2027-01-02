import assert from "node:assert/strict";
import { appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { findSession, findSubagents, readNew } from "./files.ts";

// Long enough for a line to span several chunks, with a character of two bytes on the seam.
const row = (type: string) => JSON.stringify({ type, note: "é".repeat(600_000) });

test("finds a session by its exact ID and reads only what was appended", async () => {
  const root = await mkdtemp(join(tmpdir(), "hidden-text-"));
  try {
    await mkdir(join(root, "project", "abc", "subagents", "workflows", "w"), { recursive: true });
    const path = join(root, "project", "abc.jsonl");
    await writeFile(path, `${row("one")}\n${row("two")}\n{"type":"thr`);
    await writeFile(join(root, "project", "abc", "subagents", "workflows", "w", "agent-1.jsonl"), "");
    await writeFile(
      join(root, "project", "abc", "subagents", "workflows", "w", "agent-1.meta.json"),
      JSON.stringify({ agentType: "web", description: "look" }),
    );
    assert.equal(await findSession(root, "abc"), path);
    await assert.rejects(findSession(root, "ab"), /没有找到/);
    await assert.rejects(findSession(root, "../abc"), /不合法/);
    assert.deepEqual(
      (await findSubagents(path)).subagents.map((agent) => agent.label),
      ["web：look"],
    );

    const first = await readNew(path, null);
    assert.equal(first.open.reader.finish().rows, 2);
    assert.deepEqual(first.open.reader.finish().badLines, []);
    await appendFile(path, 'ee"}\n');
    const second = await readNew(path, first.open);
    assert.equal(second.open, first.open);
    assert.equal(second.open.reader.finish().rows, 3);
    assert.deepEqual(second.open.reader.finish().badLines, []);
    assert.equal((await readNew(path, second.open)).grew, false);
    await writeFile(path, "{}\n");
    assert.equal((await readNew(path, second.open)).open.reader.finish().rows, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
