// Who an agent's `show` is about, read from Paseo's list of agents: each
// carries its role and the agent that started it in its labels.
import { paseoCommands } from "./launcher.ts";
import { runCommandLine, runProgram } from "./system.ts";

export interface AgentRecord {
  id: string;
  labels?: Record<string, string>;
}

const PARENT_LABEL = "paseo.parent-agent-id";
// Archived agents stay listed, so the list is long: about 700 bytes each.
const LIST = ["ls", "--all", "--global", "--json"];

export async function listAgents(): Promise<AgentRecord[]> {
  let failure: unknown = new Error("No Paseo command.");
  for (const cli of paseoCommands()) {
    try {
      const options = { maxBuffer: Infinity };
      const { stdout } =
        process.platform === "win32" ? await runCommandLine(`"${cli}" ${LIST.join(" ")}`, options) : await runProgram(cli, LIST, options);
      return JSON.parse(stdout) as AgentRecord[];
    } catch (error) {
      failure = error;
    }
  }
  throw failure;
}

// The agents whose tickets `self` reads, or null for the whole board. That is
// the nearest coordinator, `self` included, and everyone below it. With no
// coordinator, it is the agent the user's own session started, on the way up
// from `self`, and everyone below it. The user's own sessions, which no agent
// started, read everything, and so does an agent whose parent can't be found.
export function partOf(self: string, agents: AgentRecord[]): Set<string> | null {
  const byId = new Map(agents.map((agent) => [agent.id, agent]));
  const parentOf = (agent: AgentRecord) => agent.labels?.[PARENT_LABEL];
  const isCoordinator = (agent: AgentRecord) => agent.labels?.role === "coordinator";
  let top = byId.get(self);
  if (!top) return null;
  const passed = new Set<string>();
  while (!isCoordinator(top)) {
    const parentId = parentOf(top);
    // Only `self` can have no parent here: the walk stops below such an agent.
    if (!parentId) return null;
    const parent = byId.get(parentId);
    if (!parent || passed.has(parent.id)) return null;
    if (!parentOf(parent) && !isCoordinator(parent)) break;
    passed.add(top.id);
    top = parent;
  }
  const children = new Map<string, string[]>();
  for (const agent of agents) {
    const parentId = parentOf(agent);
    if (!parentId) continue;
    const siblings = children.get(parentId);
    if (siblings) siblings.push(agent.id);
    else children.set(parentId, [agent.id]);
  }
  const part = new Set([top.id]);
  // A set's iterator also visits what is added to it on the way.
  for (const id of part) for (const child of children.get(id) ?? []) part.add(child);
  return part;
}
