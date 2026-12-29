// Brings the boards that earlier versions wrote up to date, once when the
// plugin starts. Each command does the same for its own board.
import { paseoWorktrees } from "./agents.ts";
import { bringOpenQuestionsBack, moveEarlierRuns } from "./progress-file.ts";
import { allFolders, rememberWorktrees } from "./store.ts";

// What fails is tried again at the next start.
export async function bringUpToDate(): Promise<void> {
  await logged("find out which worktrees older boards are for", () => rememberWorktrees(paseoWorktrees));
  await logged("list the boards", async () => {
    for (const directory of await allFolders()) {
      await logged(`move the earlier runs of ${directory}`, () => moveEarlierRuns(directory));
      await logged(`bring back the open questions of ${directory}`, () => bringOpenQuestionsBack(directory));
    }
  });
}

async function logged(what: string, work: () => Promise<void>): Promise<void> {
  await work().catch((error) => console.error(`Could not ${what}:`, error));
}
