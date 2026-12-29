// Boards for Progress's server tests, and the agents on them.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { runCli } from "../progress/server/cli.ts";

// Not in the Node types here.
const { DatabaseSync } = (await import("node:sqlite" as string)) as any;

export type Agents = Record<string, { title?: string; parent?: string; role?: string; archived?: boolean; cwd?: string; workspace?: string }>;

// A home of its own, with a repository, a Paseo database and the agents in it.
export function setup(t: TestContext, agents: Agents, worktrees: string[] = []) {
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
    for (const [id, { title = id, parent, role, archived, cwd = shop, workspace = null }] of Object.entries(agents)) {
      const labels = { ...(parent ? { "paseo.parent-agent-id": parent } : {}), ...(role ? { role } : {}) };
      database
        .prepare("INSERT OR REPLACE INTO agents (id, title, workspace_id, cwd, archived_at, updated_at, record_json) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .run(id, title, workspace, cwd, archived ? "2026-12-29T00:00:00Z" : null, new Date().toISOString(), JSON.stringify({ labels }));
    }
    database.close();
  };
  save();
  return { home, shop, trees, save };
}

export async function run(cwd: string, agentId: string | undefined, ...argv: string[]) {
  const lines: string[] = [];
  const code = await runCli(argv, { cwd, agentId, out: (line) => lines.push(line) });
  return { code, text: lines.join("\n") };
}

export const ASK = ["question", "ask", "Colour", "Which colour?", "--option", "A=Blue", "--option", "B=Green | Calmer", "--recommend", "A", "--new"];

export async function until(done: () => boolean | Promise<boolean>) {
  for (let i = 0; i < 200; i++) {
    if (await done()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail("it never happened");
}
