import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";
import type { Cleared, Dashboard } from "./dashboard.ts";
import { ENTRY_KINDS, type EntryChange, type EntryFacts } from "./entry.ts";
import type { Levels } from "./levels.ts";
import type { Question } from "./questions.ts";
import type { WhatsNew } from "./whats-new.ts";

// `panelOpened`: the Progress panel has been opened for this worktree before.
// `root`: the worktree root the file was read from, which stored paths are
// relative to. It can sit above the workspace directory.
// `file`: where the progress file is, for people. `savedTo`: the repo folder
// each run is saved to, or null when history stays on this computer.
// `inRepo`: saving history needs a git repo to keep the choice in.
// `cleared`: how many finished tickets were cleared from the run.
// `levels`: which ticket is a part of which, with those of other worktrees.
// `version` changes whenever anything else in the result does.
export type DashboardResult = {
  configured: boolean;
  dashboard: Dashboard;
  cleared: Cleared;
  levels: Levels;
  panelOpened: boolean;
  file: string;
  savedTo: string | null;
  inRepo: boolean;
  root: string;
  version: string;
};

export const getDashboard = defineRpc({
  name: "progress.get",
  input: z.object({
    workspaceId: z.string().min(1),
    workspaceDirectory: z.string().min(1),
    // The version the caller already has; if it's current, the reply is `unchanged`.
    since: z.string().optional(),
  }),
  output: z.custom<DashboardResult | { unchanged: true; version: string }>(),
});

// The finished tickets that were cleared from the run, with what is recorded on
// them. They are read when the user opens the list: a long run has hundreds.
export const getCleared = defineRpc({
  name: "progress.cleared",
  input: z.object({ workspaceDirectory: z.string().min(1) }),
  output: z.custom<Dashboard>(),
});

// What an Activity line opens to. `agent` wrote it, `said` is the last thing
// that agent had written to its chat by then.
export type EntryDetail = {
  agent: { id: string; title: string | null } | null;
  changes: EntryChange[];
  earlier: EntryFacts["earlier"];
  said: { at: string; text: string } | null;
};

// `board` is the worktree root of the board the line is on.
export const getEntry = defineRpc({
  name: "progress.entry",
  input: z.object({ board: z.string().min(1), kind: z.enum(ENTRY_KINDS), id: z.string().min(1), at: z.string().min(1) }),
  output: z.custom<EntryDetail>(),
});

// `questions` and `stuck` count what the workspace's panel shows, the tasks in other worktrees included.
export type RunState = "closed" | "ticketsLeft" | "ticketsSettled";
export type AttentionResult = { configured: boolean; questions: number; stuck: number; run: RunState; panelOpened: boolean };

export const getAttention = defineRpc({
  name: "progress.attention",
  input: z.object({
    workspaceId: z.string().min(1),
    workspaceDirectory: z.string().min(1),
  }),
  output: z.custom<AttentionResult>(),
});

// An agent that waits for a question's answer. `receiver` is the one that gets
// it: another when the agent is archived, null when there is none. `reopens`:
// sending opens the archived agent again.
const addressee = z.object({
  agentId: z.string(),
  title: z.string().nullable(),
  receiver: z.object({ id: z.string(), title: z.string().nullable() }).nullable(),
  reopens: z.boolean(),
  state: z.enum(["due", "sent", "failed"]),
  error: z.string().optional(),
});
export type Addressee = z.infer<typeof addressee>;

// `directory` is any folder of the worktree the question was asked in.
const questionRef = z.object({ directory: z.string().min(1), id: z.string().min(1) });

export const getAddressees = defineRpc({ name: "progress.question.addressees", input: questionRef, output: z.array(addressee) });

// Records the answer, then sends it to every agent that waits for it.
// `choice` is the letter of the option the user pressed, and `text` what they
// sent: the option's own label, or what they made of it.
export const answerQuestion = defineRpc({
  name: "progress.question.answer",
  input: questionRef.extend({ choice: z.string().optional(), text: z.string().trim().min(1) }),
  output: z.array(addressee),
});

export const sendAnswerAgain = defineRpc({ name: "progress.question.send-again", input: questionRef, output: z.array(addressee) });

// A question of any worktree, with what the user needs to place it.
export interface InboxQuestion {
  // The root of the worktree it was asked in.
  board: string;
  question: Question;
  // The ticket it is about, or else the run.
  task: string | null;
  asker: { id: string; title: string | null; workspaceId: string | null } | null;
}

// Sends the open questions of every worktree, now and whenever they change,
// and with them the answers that have not reached their agents. The question
// `id` on `board` is sent whatever became of it, unless it was withdrawn.
export const watchInbox = defineSubscription({
  name: "progress.inbox",
  input: z.object({ board: z.string().optional(), id: z.string().optional() }),
  event: z.custom<InboxQuestion[]>(),
});

// Records that the Progress panel was opened, so the "Progress" pill goes away for good.
export const markPanelOpened = defineRpc({
  name: "progress.panel.opened",
  input: z.object({
    workspaceId: z.string().min(1),
    workspaceDirectory: z.string().min(1),
  }),
  output: z.object({}),
});

// The `paseo-progress` launcher on the daemon host. "foreign" means another
// file already sits at that path; the plugin leaves it alone.
const launcherStatus = z.object({
  path: z.string(),
  state: z.enum(["missing", "current", "outdated", "foreign"]),
  onPath: z.boolean(),
});
export type LauncherStatus = z.infer<typeof launcherStatus>;

export const getLauncherStatus = defineRpc({
  name: "progress.launcher.status",
  input: z.object({}),
  output: launcherStatus,
});

export const installLauncher = defineRpc({
  name: "progress.launcher.install",
  input: z.object({}),
  output: launcherStatus,
});

// Whether agents get the Progress tools: "unsupported" before Paseo 0.14, then
// whether the host's "Enable Paseo tools" setting is "on" or "off".
export const TOOLS_STATES = ["unsupported", "off", "on"] as const;
export type ToolsState = (typeof TOOLS_STATES)[number];

export const getToolsStatus = defineRpc({
  name: "progress.tools.status",
  input: z.object({}),
  output: z.object({ state: z.enum(TOOLS_STATES) }),
});

// The paseo-progress skill, linked into each agent's skills folder.
const skillState = z.enum(["missing", "current", "outdated", "foreign"]);
const skillStatus = z.object({
  state: skillState,
  targets: z.array(z.object({ path: z.string(), state: skillState })),
});
export type SkillStatus = z.infer<typeof skillStatus>;

export const getSkillStatus = defineRpc({
  name: "progress.skill.status",
  input: z.object({}),
  output: skillStatus,
});

export const installSkill = defineRpc({
  name: "progress.skill.install",
  input: z.object({}),
  output: skillStatus,
});

// The skill agents get: its SKILL.md without the frontmatter, and the
// frontmatter's description.
export const readSkill = defineRpc({
  name: "progress.skill.read",
  input: z.object({}),
  output: z.object({ markdown: z.string(), description: z.string() }),
});

// The folders inside one folder of the worktree ("" is the top), for the
// folder picker.
export const listFolders = defineRpc({
  name: "progress.folders.list",
  input: z.object({
    workspaceId: z.string().min(1),
    workspaceDirectory: z.string().min(1),
    folder: z.string(),
  }),
  output: z.object({ folder: z.string(), folders: z.array(z.string()) }),
});

// Starts saving each run to a folder in the repo (relative to the worktree
// root), for every worktree of the repo, or stops when `folder` is null.
export const setHistoryFolder = defineRpc({
  name: "progress.history.set",
  input: z.object({
    workspaceId: z.string().min(1),
    workspaceDirectory: z.string().min(1),
    folder: z.string().nullable(),
  }),
  output: z.object({ savedTo: z.string().nullable() }),
});

// Opens a recorded local deliverable on the daemon host with its default app.
export const openDeliverable = defineRpc({
  name: "progress.deliverable.open",
  input: z.object({
    workspaceId: z.string().min(1),
    workspaceDirectory: z.string().min(1),
    // A deliverable ("D3") or a question attachment ("Q7.2").
    ref: z.string().min(1),
  }),
  output: z.object({ opened: z.string() }),
});

export const canOpenOnHost = defineRpc({
  name: "progress.host.can-open",
  input: z.object({
    workspaceId: z.string().min(1),
    workspaceDirectory: z.string().min(1),
  }),
  output: z.object({ canOpen: z.boolean() }),
});

// An image, text or Markdown file's contents, for the preview dialog.
export const previewDeliverable = defineRpc({
  name: "progress.deliverable.preview",
  input: z.object({
    workspaceId: z.string().min(1),
    workspaceDirectory: z.string().min(1),
    // A deliverable ("D3") or a question attachment ("Q7.2").
    ref: z.string().min(1),
  }),
  output: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("image"), dataUri: z.string(), bytes: z.number() }),
    z.object({ kind: z.literal("video"), mimeType: z.string(), bytes: z.number() }),
    z.object({ kind: z.literal("pdf"), bytes: z.number() }),
    z.object({ kind: z.literal("text"), text: z.string(), bytes: z.number(), truncated: z.boolean() }),
    z.object({ kind: z.literal("markdown"), markdown: z.string(), bytes: z.number(), truncated: z.boolean() }),
    z.object({ kind: z.literal("folder"), entries: z.array(z.object({ name: z.string(), folder: z.boolean() })), truncated: z.boolean() }),
  ]),
});

export const readDeliverablePiece = defineRpc({
  name: "progress.deliverable.piece",
  input: z.object({
    workspaceId: z.string().min(1),
    workspaceDirectory: z.string().min(1),
    ref: z.string().min(1),
    offset: z.number().int().min(0),
  }),
  output: z.object({ data: z.string(), bytes: z.number() }),
});

// This version's changelog notes, once after an update; null otherwise.
// `headline` is the first sentence of the first note, without Markdown.
// A changelog bullet. `title` is its bold lead without Markdown, when it has
// one; `body` is the rest, Markdown kept.
export const getWhatsNew = defineRpc({
  name: "progress.whats-new.get",
  input: z.object({}),
  output: z.custom<WhatsNew | null>(),
});

// The user closed it; it stays away for this version.
export const dismissWhatsNew = defineRpc({
  name: "progress.whats-new.dismiss",
  input: z.object({ version: z.string().min(1) }),
  output: z.object({}),
});
