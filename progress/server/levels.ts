// The tickets of other worktrees that belong on a board's panel, and the agents behind them.
import type { Dashboard } from "../shared/dashboard.ts";
import { NO_LEVELS, placeTickets, type Board, type Levels } from "../shared/levels.ts";
import { type AgentRecord, readAgents } from "./agents.ts";
import { readProgress, readRun } from "./progress-file.ts";
import { listBoards } from "./store.ts";

export async function readLevels(root: string, workspaceId: string, own: { directory: string; dashboard: Dashboard }): Promise<Levels> {
  const others = (await listBoards()).filter(({ directory }) => directory !== own.directory);
  const boards: Board[] = await Promise.all([
    readRun(own.directory).then((events) => ({ root, dashboard: own.dashboard, events })),
    ...others.map(async (board) => ({
      root: board.root,
      dashboard: (await readProgress(board.directory)).dashboard,
      events: await readRun(board.directory),
    })),
  ]);
  const ids = new Set(
    boards.flatMap(({ events }) => events.flatMap((event) => [event.by, "owner" in event ? event.owner : undefined])).filter((id) => id !== undefined),
  );
  if (!ids.size) return NO_LEVELS;
  return placeTickets(root, workspaceId, boards, agentsOf(ids));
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
