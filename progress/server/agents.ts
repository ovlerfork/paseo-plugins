// Who an agent's `show` is about, read from Paseo's own record of each agent:
// its labels carry its role and the agent that started it.
import { homedir } from "node:os";
import { join } from "node:path";

const PARENT_LABEL = "paseo.parent-agent-id";
type Labels = Record<string, string>;

// What Progress uses of node:sqlite, which the Node types here don't include.
interface Sqlite {
  DatabaseSync: new (
    path: string,
    options: { readOnly: boolean },
  ) => {
    prepare(sql: string): { get(id: string): { labels?: string | null; record?: string | null } | undefined };
    close(): void;
  };
}

function openDatabase() {
  // Loaded here: a shell never needs it, and Node 22 warns when it loads.
  const { DatabaseSync } = process.getBuiltinModule("node:sqlite") as Sqlite;
  return new DatabaseSync(join(process.env.PASEO_HOME || join(homedir(), ".paseo"), "paseo.db"), { readOnly: true });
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
}

// Paseo's record of these agents and of every agent above them. An agent
// Paseo doesn't list is left out.
export function readAgents(ids: Iterable<string>): Map<string, AgentRecord> {
  const database = openDatabase();
  try {
    const query = database.prepare("SELECT record_json AS record FROM agents WHERE id = ?");
    const found = new Map<string, AgentRecord>();
    const wanted = new Set(ids);
    // A set visits what is added to it on the way.
    for (const id of wanted) {
      const row = query.get(id);
      if (!row?.record) continue;
      const { title, labels, workspaceId, cwd, archivedAt } = JSON.parse(row.record) as {
        title?: string | null;
        labels?: Labels | null;
        workspaceId?: string | null;
        cwd?: string | null;
        archivedAt?: string | null;
      };
      const parentId = labels?.[PARENT_LABEL] || null;
      found.set(id, {
        id,
        title: title ?? null,
        role: labels?.role ?? null,
        parentId,
        workspaceId: workspaceId ?? null,
        cwd: cwd ?? null,
        archived: Boolean(archivedAt),
      });
      if (parentId) wanted.add(parentId);
    }
    return found;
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
export function partOf(self: string, writers: Iterable<string>): Set<string> | null {
  const database = openDatabase();
  try {
    const query = database.prepare("SELECT json_extract(record_json, '$.labels') AS labels FROM agents WHERE id = ?");
    const read = new Map<string, Labels | null>();
    // Null for an agent Paseo doesn't list.
    const labelsOf = (id: string): Labels | null => {
      let labels = read.get(id);
      if (labels === undefined) {
        const row = query.get(id);
        labels = row ? (JSON.parse(row.labels ?? "{}") as Labels) : null;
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
