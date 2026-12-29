// The tickets of other worktrees that belong on a board's panel, and the agents behind them.
import type { Dashboard } from "../shared/dashboard.ts";
import { NO_LEVELS, placeTickets, type Board, type Levels } from "../shared/levels.ts";
import { type AgentRecord, readAgents } from "./agents.ts";
import { readProgress, readRun } from "./progress-file.ts";
import { listBoards } from "./store.ts";

interface AllBoards {
  boards: Array<Board & { directory: string }>;
  agents: Map<string, AgentRecord>;
}

let reading: Promise<AllBoards> | undefined;

// Every board and the agents on them. Calls that come in while it reads share
// the result: all the pills ask at the same moment, each for its workspace.
export function readBoards(): Promise<AllBoards> {
  reading ??= readAll().finally(() => {
    reading = undefined;
  });
  return reading;
}

async function readAll(): Promise<AllBoards> {
  const boards = await Promise.all(
    (await listBoards()).map(async ({ root, directory }) => ({
      root,
      directory,
      dashboard: (await readProgress(directory)).dashboard,
      events: await readRun(directory),
    })),
  );
  return { boards, agents: agentsOn(boards) };
}

export async function readLevels(root: string, workspaceId: string, own: { directory: string; dashboard: Dashboard }): Promise<Levels> {
  const { boards, agents } = await readBoards();
  const others = boards.filter(({ directory }) => directory !== own.directory);
  const shown: Board[] = [{ root, dashboard: own.dashboard, events: await readRun(own.directory) }, ...others];
  // A board whose folder doesn't say which worktree it is for isn't listed.
  const known = others.length < boards.length ? agents : agentsOn(shown);
  return known.size ? placeTickets(root, workspaceId, shown, known) : NO_LEVELS;
}

function agentsOn(boards: Board[]): Map<string, AgentRecord> {
  const ids = new Set(
    boards.flatMap(({ events }) => events.flatMap((event) => [event.by, "owner" in event ? event.owner : undefined])).filter((id) => id !== undefined),
  );
  return ids.size ? agentsOf(ids) : new Map();
}

// Without Paseo's list of agents the panel still shows its own board.
function agentsOf(ids: Set<string>): Map<string, AgentRecord> {
  try {
    return readAgents(ids);
  } catch (error) {
    console.error("Progress could not read Paseo's agents:", error);
    return new Map();
  }
}
