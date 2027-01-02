// Who an agent's `show` is about, read from Paseo's own record of each agent:
// its labels carry its role and the agent that started it. What a label no
// longer says comes from what the progress file recorded of the agent.
import { homedir } from "node:os";
import { join } from "node:path";
import type { ProgressEvent } from "../shared/events.ts";
import { openDatabaseToRead } from "./system.ts";

const PARENT_LABEL = "paseo.parent-agent-id";
type Labels = Record<string, string>;

export function openPaseoDatabase() {
  return openDatabaseToRead(join(process.env.PASEO_HOME || join(homedir(), ".paseo"), "paseo.db"));
}

export interface AgentRecord {
  id: string;
  title: string | null;
  role: string | null;
  // The agent that started it. None for the user's own sessions.
  parentId: string | null;
  workspaceId: string | null;
  cwd: string | null;
  archived: boolean;
  // In a turn now.
  running: boolean;
}

// What progress files recorded of agents, by id.
export type Recorded = ReadonlyMap<string, { parent?: string; role?: string; title?: string }>;
const NOTHING_RECORDED: Recorded = new Map();

// The later line wins, field by field.
export function recordedIn(events: ProgressEvent[]): Recorded {
  const recorded = new Map<string, { parent?: string; role?: string; title?: string }>();
  for (const event of events) {
    if (event.type !== "agent.record") continue;
    const { v: _v, ts: _ts, by: _by, type: _type, id, ...said } = event;
    recorded.set(id, { ...recorded.get(id), ...said });
  }
  return recorded;
}

// Labels as they were at an agent's last change, which writing one always moves
// on. They are inside a record of 10 kB, and the panel's poll asks for every
// agent on every board.
const labelsRead = new Map<string, { updatedAt: string; labels: Labels }>();

// Paseo's record of these agents and of every agent above them. An agent
// Paseo doesn't list is left out.
export function readAgents(ids: Iterable<string>, recorded = NOTHING_RECORDED): Map<string, AgentRecord> {
  const database = openPaseoDatabase();
  try {
    // Archiving an agent need not move updated_at, so only its labels go by that.
    const query = database.prepare(
      "SELECT title, workspace_id AS workspaceId, cwd, archived_at AS archivedAt, last_status AS status, updated_at AS updatedAt FROM agents WHERE id = ?",
    );
    const labelsQuery = database.prepare("SELECT json_extract(record_json, '$.labels') AS labels FROM agents WHERE id = ?");
    const found = new Map<string, AgentRecord>();
    const wanted = new Set(ids);
    // A set visits what is added to it on the way.
    for (const id of wanted) {
      const row = query.get(id);
      if (!row) continue;
      let labels = labelsRead.get(id);
      if (labels?.updatedAt !== row.updatedAt) {
        labels = { updatedAt: row.updatedAt!, labels: JSON.parse(labelsQuery.get(id)?.labels ?? "{}") as Labels };
        labelsRead.set(id, labels);
      }
      const before = recorded.get(id);
      const { role = before?.role ?? null, [PARENT_LABEL]: parentId = before?.parent ?? null } = labels!.labels as Partial<Labels>;
      const archived = row.archivedAt !== null;
      found.set(id, {
        id,
        title: row.title ?? before?.title ?? null,
        role,
        parentId,
        workspaceId: row.workspaceId,
        cwd: row.cwd,
        archived,
        running: !archived && row.status === "running",
      });
      if (parentId) wanted.add(parentId);
    }
    return found;
  } finally {
    database.close();
  }
}

// The lines to add for these agents and those above them, when a run doesn't
// have them yet. None when Paseo's record can't be read, which fails no command:
// the next one tries again.
export function agentRecords(ids: Iterable<string | undefined>, inRun: Recorded, recorded: () => Recorded) {
  const missing = [...new Set(ids)].filter((id): id is string => id !== undefined && !inRun.has(id));
  if (!missing.length) return [];
  try {
    return [...readAgents(missing, recorded()).values()].flatMap(({ id, parentId, role, title }) =>
      inRun.has(id)
        ? []
        : [{ type: "agent.record" as const, id, parent: parentId ?? undefined, role: role?.trim() || undefined, title: title?.trim() || undefined }],
    );
  } catch {
    return [];
  }
}

// The worktrees Paseo made, removed ones too, each with the checkout it came from.
export function paseoWorktrees(): Array<{ root: string; main: string }> {
  const database = openPaseoDatabase();
  try {
    const sql = `SELECT json_group_array(json_object('root', json_extract(record_json, '$.worktreeRoot'), 'main', json_extract(record_json, '$.mainRepoRoot'))) AS list
      FROM workspaces WHERE json_extract(record_json, '$.kind') = ?`;
    const list = JSON.parse(database.prepare(sql).get("worktree")?.list ?? "[]") as Array<{ root: string | null; main: string | null }>;
    return list.filter((entry): entry is { root: string; main: string } => Boolean(entry.root && entry.main));
  } finally {
    database.close();
  }
}

// The agents among `writers` whose tickets `self` reads, or null for the whole
// board. They are the nearest coordinator, `self` included, and everyone below
// it. With no coordinator, they are the agent the user's own session started,
// on the way up from `self`, and everyone below it. The user's own sessions,
// which no agent started, read everything, and so does an agent whose parent
// can't be found.
//
// Paseo keeps every agent it ever had in paseo.db (0.23.0 on), thousands of
// them, so only the agents on the way up are read, each by its id.
export function partOf(self: string, writers: Iterable<string>, recorded = NOTHING_RECORDED): Set<string> | null {
  const database = openPaseoDatabase();
  try {
    const query = database.prepare("SELECT json_extract(record_json, '$.labels') AS labels FROM agents WHERE id = ?");
    const read = new Map<string, Labels | null>();
    // Null for an agent Paseo doesn't list.
    const labelsOf = (id: string): Labels | null => {
      let labels = read.get(id);
      if (labels === undefined) {
        const row = query.get(id);
        const before = recorded.get(id);
        labels = row
          ? {
              ...(before?.parent ? { [PARENT_LABEL]: before.parent } : {}),
              ...(before?.role ? { role: before.role } : {}),
              ...(JSON.parse(row.labels ?? "{}") as Labels),
            }
          : null;
        read.set(id, labels);
      }
      return labels;
    };
    const top = topOf(self, labelsOf);
    return top === null ? null : new Set([...writers].filter((writer) => isBelow(writer, top, labelsOf)));
  } finally {
    database.close();
  }
}

// The agent whose part `self` reads, or null for the whole board.
function topOf(self: string, labelsOf: (id: string) => Labels | null): string | null {
  let top = self;
  let labels = labelsOf(self);
  const passed = new Set<string>();
  while (labels && labels.role !== "coordinator") {
    const parent = labels[PARENT_LABEL];
    // Only `self` can have no parent here: the walk stops below such an agent.
    if (!parent || passed.has(parent)) return null;
    const above = labelsOf(parent);
    if (above && !above[PARENT_LABEL] && above.role !== "coordinator") return top;
    passed.add(top);
    top = parent;
    labels = above;
  }
  return labels ? top : null;
}

// Whether `id` is `top` or an agent below it.
function isBelow(id: string, top: string, labelsOf: (id: string) => Labels | null): boolean {
  const passed = new Set<string>();
  for (let next: string | undefined = id; next && !passed.has(next); next = labelsOf(next)?.[PARENT_LABEL]) {
    if (next === top) return true;
    passed.add(next);
  }
  return false;
}
