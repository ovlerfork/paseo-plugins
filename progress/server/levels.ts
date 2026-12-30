// The tickets of other worktrees that belong on a board's panel, and the agents behind them.
import { isSettled, type Dashboard } from "../shared/dashboard.ts";
import { NO_LEVELS, onOpenTask, placeTickets, type Board, type Levels } from "../shared/levels.ts";
import { type AgentRecord, readAgents, type Recorded } from "./agents.ts";
import { readProgress, readRecorded, readRun } from "./progress-file.ts";
import { type BoardFolder, boardsRemovedSince, isLinkedWorktree, listBoards } from "./store.ts";

type RecordedBoard = Board & { recorded: Recorded };

interface AllBoards {
  // Those of removed worktrees too: a question on them can still be open.
  boards: Array<RecordedBoard & { directory: string; removed: boolean }>;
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
  return withAgents(await listBoards());
}

// Which agents work on an unfinished task, over every worktree's board.
export async function openTasks(): Promise<(agent: string | undefined) => boolean> {
  const { boards, agents } = await readBoards();
  return onOpenTask(
    boards.filter(({ removed }) => !removed),
    agents,
  );
}

export async function withAgents(folders: BoardFolder[]): Promise<AllBoards> {
  const boards = await Promise.all(
    folders.map(async ({ root, directory, removed }) => ({
      root,
      directory,
      removed,
      // Only worktrees are removed with their task.
      ofOneTask: removed || isLinkedWorktree(root),
      dashboard: (await readProgress(directory)).dashboard,
      events: await readRun(directory),
      recorded: await readRecorded(directory),
    })),
  );
  return { boards, agents: agentsOn(boards) };
}

export async function readLevels(root: string, workspaceId: string, own: { directory: string; dashboard: Dashboard }): Promise<Levels> {
  const { boards, agents } = await readBoards();
  const others = boards.filter(({ directory, removed }) => directory !== own.directory && !removed);
  const shown: RecordedBoard[] = [
    {
      root,
      ofOneTask: isLinkedWorktree(root),
      dashboard: own.dashboard,
      events: await readRun(own.directory),
      recorded: await readRecorded(own.directory),
    },
    ...others,
  ];
  // A board whose folder doesn't say which worktree it is for isn't listed.
  let known = boards.some(({ directory }) => directory === own.directory) ? agents : agentsOn(shown);
  const since = own.dashboard.run?.startedAt;
  const gone = since ? await finishedOnRemoved(since, boards, own.directory) : [];
  if (gone.length) {
    const roots = new Set(shown.map((board) => board.root));
    for (const board of gone) {
      // A later worktree can have the same path, and its board the same ticket ids.
      shown.push(roots.has(board.root) ? { ...board, root: `${board.root}#${shown.length}` } : board);
      roots.add(board.root);
    }
    // What a board recorded of an agent can be needed for another's.
    known = agentsOn([...boards, ...shown]);
  }
  return known.size ? placeTickets(root, workspaceId, shown, known) : NO_LEVELS;
}

// What was finished in worktrees that are removed by now, so that a task still
// counts those parts of it. Nothing there can be opened or answered any more.
async function finishedOnRemoved(since: string, listed: AllBoards["boards"], own: string): Promise<RecordedBoard[]> {
  const folders = [...listed.filter(({ removed, directory }) => removed && directory !== own), ...(await boardsRemovedSince(since))];
  const { boards } = await withAgents(folders);
  return boards.map(({ dashboard, ...board }) => ({
    ...board,
    dashboard: {
      ...dashboard,
      tickets: dashboard.tickets.filter(isSettled).map(({ source: _source, ...ticket }) => ticket),
      questions: { open: [], answered: dashboard.questions.answered },
      deliverables: [],
      stuck: [],
    },
  }));
}

// The agents on these boards and one that may not have written on any yet.
export function withAgent(boards: RecordedBoard[], id: string | undefined): Map<string, AgentRecord> {
  return agentsOn(boards, id ? [id] : []);
}

function agentsOn(boards: RecordedBoard[], more: string[] = []): Map<string, AgentRecord> {
  const ids = new Set(
    boards
      .flatMap(({ events, dashboard }) => [
        ...events.flatMap((event) => [event.by, "owner" in event ? event.owner : undefined]),
        ...dashboard.questions.open.map(({ askerId }) => askerId),
      ])
      .filter((id) => id !== undefined)
      .concat(more),
  );
  // An agent above another may be recorded on a different board than its own.
  const recorded: Recorded = boards.reduce(
    (all, board) => {
      for (const [id, said] of board.recorded) all.set(id, { ...all.get(id), ...said });
      return all;
    },
    new Map() as Map<string, object>,
  );
  return ids.size ? agentsOf(ids, recorded) : new Map();
}

// Without Paseo's list of agents the panel still shows its own board.
function agentsOf(ids: Set<string>, recorded: Recorded): Map<string, AgentRecord> {
  try {
    return readAgents(ids, recorded);
  } catch (error) {
    console.error("Progress could not read Paseo's agents:", error);
    return new Map();
  }
}
