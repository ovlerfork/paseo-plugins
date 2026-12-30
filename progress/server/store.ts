// Where a worktree's progress files live, and the run history a repo can opt
// in to saving. The working files never touch the repo: they live outside it,
// one folder per worktree, so git never sees them and nothing needs hiding.
// Only runs the user asks to save are written into the repo, one file per run.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { readdir, readFile, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join, normalize, resolve, sep } from "node:path";
import { latestRun, parseProgress } from "../shared/dashboard.ts";
import { hasQuestionsLeft } from "./progress-file.ts";
import { hasGitEntry, inGitFolder, outside } from "./paths.ts";
import { makeFoldersIn, moveIn, runProgram, writeFileIn } from "./system.ts";

const SAVE_RUNS_KEY = "paseo-progress.saveRuns";

// `directory` holds the working files. `shown` names it for people.
export type Store = { directory: string; shown: string };

// Git runs in the worktree through -C, never from it: a cloned repo can commit a git.exe.
export async function git(root: string, args: string[]): Promise<{ code: number; stdout: string }> {
  try {
    const { stdout } = await runProgram("git", ["-C", resolve(root), ...args]);
    return { code: 0, stdout };
  } catch (error) {
    const failed = error as { code?: number | string; stdout?: string };
    return { code: typeof failed.code === "number" ? failed.code : -1, stdout: failed.stdout ?? "" };
  }
}

// The plugin's per-user folder on this computer.
export function stateRoot(home = homedir()): string {
  return join(home, ".local", "state", "paseo-progress");
}

// One folder per worktree on this computer, named so a person can tell which
// worktree it belongs to.
export function outsideDirectory(root: string, home = homedir()): string {
  let real = root;
  try {
    real = realpathSync(root);
  } catch {}
  return join(stateRoot(home), folderName(real));
}

function folderName(root: string): string {
  return `${basename(root)}-${createHash("sha1").update(root).digest("hex").slice(0, 8)}`;
}

// The worktree a folder here belongs to. The folder's own name only has a hash of it.
const ROOT_NAME = "root";
// The repository of that worktree, which can't be looked up once the worktree is removed.
const REPOSITORY_NAME = "repository";

export async function rememberRoot(directory: string, root: string): Promise<void> {
  const real = await realpath(root);
  await remember(directory, ROOT_NAME, real);
  await remember(directory, REPOSITORY_NAME, repositoryOf(real));
}

async function remember(directory: string, name: string, value: string): Promise<void> {
  if ((await readFile(join(directory, name), "utf8").catch(() => "")) !== value) await writeFileIn(directory, name, value, { atomic: true });
}

// The .git folder all worktrees of a repository share, read without running git.
// Outside git, the folder itself.
export function repositoryOf(root: string): string {
  if (!hasGitEntry(root)) return root;
  const entry = join(root, ".git");
  const linked = /^gitdir:\s*(.+)$/m.exec(readIfThere(entry))?.[1];
  const own = linked ? resolve(root, linked) : entry;
  const shared = readIfThere(join(own, "commondir"));
  return shared ? resolve(own, shared) : own;
}

function readIfThere(file: string): string {
  try {
    return readFileSync(file, "utf8").trim();
  } catch {
    return "";
  }
}

export interface BoardFolder {
  root: string;
  directory: string;
  // The worktree was removed. Its board is still here for the questions on it.
  removed: boolean;
}

// A linked git worktree, not the repository's main checkout: its .git is a file.
export function isLinkedWorktree(root: string): boolean {
  return statSync(join(root, ".git"), { throwIfNoEntry: false })?.isFile() ?? false;
}

// Every worktree with progress on this computer.
export async function listBoards(home = homedir()): Promise<BoardFolder[]> {
  const boards = await Promise.all(
    (await foldersIn(stateRoot(home)))
      .map((name) => join(stateRoot(home), name))
      .map(async (directory) => {
        const root = await rootOf(directory);
        return { root, directory, removed: !existsSync(root) };
      }),
  );
  return boards.filter(({ root }) => root);
}

// Kept once read: a folder's name has the hash of its worktree's path, so it never belongs to another.
const rootsRead = new Map<string, string>();

async function rootOf(directory: string): Promise<string> {
  const root = rootsRead.get(directory) ?? (await readFile(join(directory, ROOT_NAME), "utf8").catch(() => ""));
  if (root) rootsRead.set(directory, root);
  return root;
}

const REMOVED_FOLDER = "removed-worktrees";

// The boards moved aside since a time: those of the worktrees removed since then.
export async function boardsRemovedSince(since: string, home = homedir()): Promise<BoardFolder[]> {
  const removed = join(stateRoot(home), REMOVED_FOLDER);
  const from = since.replace(/[:.]/g, "-");
  const boards = await Promise.all(
    (await foldersIn(removed))
      .filter((name) => name.slice(-from.length) >= from)
      .map(async (name) => {
        const directory = join(removed, name);
        return { root: await rootOf(directory), directory, removed: true };
      }),
  );
  return boards.filter(({ root }) => root);
}

// The folder of every board, those moved aside included.
export async function allFolders(home = homedir()): Promise<string[]> {
  const removed = join(stateRoot(home), REMOVED_FOLDER);
  return [
    ...(await foldersIn(stateRoot(home))).filter((name) => name !== REMOVED_FOLDER).map((name) => join(stateRoot(home), name)),
    ...(await foldersIn(removed)).map((name) => join(removed, name)),
  ];
}

// The folders of every worktree of the same repository, those removed since included.
export async function projectFolders(root: string, home = homedir()): Promise<string[]> {
  const repository = repositoryOf(await realpath(root));
  const folders = await Promise.all(
    (await allFolders(home)).map(async (directory) => {
      const own = await rootOf(directory);
      const its = existsSync(own) ? repositoryOf(own) : await readFile(join(directory, REPOSITORY_NAME), "utf8").catch(() => "");
      return its === repository ? [directory] : [];
    }),
  );
  return folders.flat();
}

// Boards from before the folder said which worktree and repository it is for.
// The folder's name has the hash of the worktree's path, so for a removed one
// the list of the worktrees Paseo made tells.
export async function rememberWorktrees(made: () => Array<{ root: string; main: string }>, home = homedir()): Promise<void> {
  let byName: Map<string, { root: string; main: string }> | undefined;
  for (const directory of await allFolders(home)) {
    const root = await rootOf(directory);
    if (root && readIfThere(join(directory, REPOSITORY_NAME))) continue;
    if (existsSync(root)) {
      await remember(directory, REPOSITORY_NAME, repositoryOf(root));
      continue;
    }
    byName ??= new Map(made().map((worktree) => [folderName(worktree.root), worktree]));
    const worktree = byName.get(/^.*?-[0-9a-f]{8}(?=$|-\d{4}-)/.exec(basename(directory))?.[0] ?? "");
    if (!worktree) continue;
    await remember(directory, ROOT_NAME, worktree.root);
    await remember(directory, REPOSITORY_NAME, repositoryOf(worktree.main));
  }
}

// Moves the folders of worktrees that Paseo made and has since removed into
// one folder beside the others, once nobody waits for a question on them.
// Paseo keeps worktrees at ~/.paseo/worktrees/<project>/<name>. The folder of
// any other checkout stays.
export async function clearRemovedWorktrees(now: Date, home = homedir()): Promise<void> {
  const worktrees = join(home, ".paseo", "worktrees") + sep;
  for (const { root, directory, removed } of await listBoards(home)) {
    if (!removed || !root.startsWith(worktrees) || (await hasQuestionsLeft(directory))) continue;
    const name = basename(directory);
    // Dated: a later worktree can have the same path.
    await moveIn(stateRoot(home), name, join(REMOVED_FOLDER, `${name}-${now.toISOString().replace(/[:.]/g, "-")}`)).catch((error: NodeJS.ErrnoException) => {
      // Another command moved it first.
      if (error.code !== "ENOENT") throw error;
    });
  }
}

async function foldersIn(folder: string): Promise<string[]> {
  const entries = await readdir(folder, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
}

// Where the board of a worktree is now: moved aside, when the worktree was
// removed and nothing on it waits any more. The last one, when several had the path.
export async function boardFolder(root: string, home = homedir()): Promise<string> {
  const own = outsideDirectory(root, home);
  if (existsSync(own)) return own;
  const moved = (await foldersIn(join(stateRoot(home), REMOVED_FOLDER))).filter((name) => name.startsWith(`${basename(own)}-`)).toSorted();
  return moved.length ? join(stateRoot(home), REMOVED_FOLDER, moved.at(-1)!) : own;
}

// The worktree's working files, always outside the repo. Progress never reads
// a repo's .scratch, where 0.1.x kept them: a cloned repo could put anything there.
export function findStore(root: string, home = homedir()): Store {
  const directory = outsideDirectory(root, home);
  return { directory, shown: directory.startsWith(home) ? `~${directory.slice(home.length)}` : directory };
}

// The repo's saved-history folder, kept in its local git config, which every
// worktree of the repo shares and nothing commits. Polls cost one stat; git
// runs again only when the config file changes. A worktree with no .git
// entry is no repo; when git fails in one that has it, the next poll asks again.
const configFiles = new Map<string, string>();
const savedFolders = new Map<string, { mtimeMs: number; folder: string | null }>();

async function configFile(root: string): Promise<string | null> {
  if (!hasGitEntry(root)) return null;
  if (!configFiles.has(root)) {
    const { code, stdout } = await git(root, ["rev-parse", "--git-common-dir"]);
    if (code !== 0) return null;
    configFiles.set(root, join(resolve(root, stdout.trim()), "config"));
  }
  return configFiles.get(root)!;
}

// Whether git answers for the worktree's repo, which saving run history needs.
export async function inGitRepo(root: string): Promise<boolean> {
  return (await configFile(root)) !== null;
}

// The folder runs are saved to, relative to the worktree root, or null. A
// folder set outside Paseo gets the same check as one picked in it.
export async function historyFolder(root: string): Promise<string | null> {
  const file = await configFile(root);
  if (file === null) return null;
  const mtimeMs = (await stat(file).catch(() => null))?.mtimeMs ?? 0;
  const cached = savedFolders.get(file);
  if (cached && cached.mtimeMs === mtimeMs) return cached.folder;
  const { stdout } = await git(root, ["config", "--get", SAVE_RUNS_KEY]);
  const checked = checkFolder(stdout);
  const folder = "folder" in checked ? checked.folder : null;
  savedFolders.set(file, { mtimeMs, folder });
  return folder;
}

// A folder the user picked, as a clean path inside the worktree, or why not.
export function checkFolder(raw: string): { folder: string } | { error: string } {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) return { error: "Choose a folder" };
  const folder = normalize(trimmed);
  if (outside(folder) || folder === ".") return { error: "Choose a folder inside the repo" };
  if (inGitFolder(folder)) return { error: "Choose a folder outside .git" };
  return { folder };
}

// Starts or stops saving runs for the whole repo. Files already saved stay.
export async function setHistoryFolder(root: string, raw: string | null): Promise<string | null> {
  if (raw === null) {
    const { code } = await git(root, ["config", "--local", "--unset-all", SAVE_RUNS_KEY]);
    // 5: it wasn't set, which is what was asked for.
    if (code !== 0 && code !== 5) throw new Error("Could not change this repo's git settings.");
    return null;
  }
  const checked = checkFolder(raw);
  if ("error" in checked) throw new Error(checked.error);
  const { code } = await git(root, ["config", "--local", SAVE_RUNS_KEY, checked.folder]);
  if (code !== 0) throw new Error("Could not save this in the repo's git settings. Is it a git repo?");
  return checked.folder;
}

// "20261001-064512-warn-when-scratch.jsonl": when the run started, then its
// title as it was at the start, so the name never changes and two runs never
// share one.
export function runFileName(startedAt: string, title: string): string {
  const stamp = startedAt
    .replace(/\.\d+Z$/, "")
    .replace(/[-:]/g, "")
    .replace("T", "-");
  const slug = title
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60);
  return `${stamp}${slug ? `-${slug}` : ""}.jsonl`;
}

// After each change: when the repo saves runs, rewrite the current run's file
// with every event from its start. Runs before the first start aren't saved.
export async function saveRunCopy(root: string, text: string): Promise<void> {
  const folder = await historyFolder(root);
  if (!folder) return;
  // The run the dashboard shows. A start line it can't read is no run.
  const [start] = latestRun(parseProgress(text).events);
  if (start?.event.type !== "run.start") return;
  const lines = text
    .split("\n")
    .slice(start.line - 1)
    .filter((line) => line.trim());
  // The saved-runs folder in the real worktree, made one step at a time. None
  // when any step is a link or a file: a cloned repo can commit a link that
  // leads out of it.
  const directory = await makeFoldersIn(await realpath(root), folder);
  if (!directory) return;
  // A rename replaces a link at the run's file instead of writing through it.
  await writeFileIn(directory, runFileName(start.event.ts, start.event.title), `${lines.join("\n")}\n`, { atomic: true });
}

// The folders directly inside one folder of the worktree ("" is the top), for
// the folder picker. .git folders are left out; so are links, which could leave the repo.
export async function listFolders(root: string, folder: string): Promise<{ folder: string; folders: string[] }> {
  const checked = folder === "" ? { folder: "" } : checkFolder(folder);
  if ("error" in checked) throw new Error(checked.error);
  const folders = (await foldersIn(join(root, checked.folder))).filter((name) => !inGitFolder(name));
  return { folder: checked.folder, folders: folders.toSorted((a, b) => a.localeCompare(b)) };
}
