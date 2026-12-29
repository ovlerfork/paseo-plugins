// Tells of each change to a board. The command writes to them outside the
// plugin, so the files are watched, once for everyone who listens.
import { type FSWatcher, watch } from "node:fs";
import { basename, dirname, join } from "node:path";
import { PROGRESS_FILE_NAME } from "../shared/events.ts";
import { stateRoot } from "./store.ts";

type Listener = (directory: string) => void;

const listeners = new Set<Listener>();
let watcher: FSWatcher | undefined;

export function onBoardChange(listener: Listener): () => void {
  listeners.add(listener);
  watcher ??= start();
  return () => {
    listeners.delete(listener);
    if (listeners.size) return;
    watcher?.close();
    watcher = undefined;
  };
}

function start(): FSWatcher {
  const root = stateRoot();
  const started = watch(root, { recursive: true }, (_event, name) => {
    if (!name || basename(name) !== PROGRESS_FILE_NAME) return;
    for (const listener of listeners) listener(join(root, dirname(name)));
  });
  started.on("error", (error) => console.error("Could not watch the progress files:", error));
  return started;
}

// Does `work` now and again after every change, one at a time: what changes
// meanwhile is seen by one more turn.
export function followBoards(work: () => Promise<void>, what: string): () => void {
  let working = false;
  let changed = false;
  const run = async () => {
    changed = true;
    if (working) return;
    working = true;
    while (changed) {
      changed = false;
      await work().catch((error) => console.error(`Could not ${what}:`, error));
    }
    working = false;
  };
  const stop = onBoardChange(() => void run());
  void run();
  return () => {
    stop();
    changed = false;
  };
}
