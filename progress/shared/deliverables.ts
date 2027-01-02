// The Deliverables list as the panel draws it: what the user would open at the
// top, and under each what is folded away beneath it (see levels.ts).
import type { Dashboard, Deliverable } from "./dashboard.ts";
import { onBoard, type Fold } from "./levels.ts";

// `at` is when it was added, and for a task's row when the last one under it was.
export type DeliverableNode = { key: string; at: string; parts: DeliverableNode[] } & (
  | { kind: "file"; board: string; deliverable: Deliverable }
  // `unit` is the key of the task's ticket, when the list has one.
  | { kind: "task"; title: string; unit?: string }
);

export interface DeliverableSection {
  root: string;
  dashboard: Dashboard;
  nodes: DeliverableNode[];
}

const newestFirst = (nodes: DeliverableNode[]) => nodes.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));

// One section for each board that has something at the top, in the order of `boards`.
export function deliverableSections(boards: Array<{ root: string; dashboard: Dashboard }>, folded: Record<string, Fold>): DeliverableSection[] {
  const files = new Map(
    boards.flatMap(({ root, dashboard }) =>
      dashboard.deliverables.map((deliverable) => {
        const key = onBoard(root, deliverable.id);
        return [key, { kind: "file", key, at: deliverable.addedAt, parts: [], board: root, deliverable } as DeliverableNode] as const;
      }),
    ),
  );
  const tops = new Map<string, DeliverableNode[]>(boards.map(({ root }) => [root, []]));
  const tasks = new Map<string, Extract<DeliverableNode, { kind: "task" }> & { root: string }>();
  for (const node of files.values()) {
    if (node.kind !== "file") continue;
    const fold = folded[node.key];
    if (!fold) tops.get(node.board)!.push(node);
    else if ("under" in fold) {
      const parent = files.get(fold.under);
      // One whose parent isn't shown stays in sight.
      (parent ? parent.parts : tops.get(node.board)!).push(node);
    } else {
      let task = tasks.get(fold.task);
      if (!task) tasks.set(fold.task, (task = { kind: "task", key: `task:${fold.task}`, at: node.at, parts: [], title: fold.title, unit: fold.unit, root: node.board }));
      // With this worktree's own, when any of the task's is on its board.
      if (node.board === boards[0].root) task.root = node.board;
      if (Date.parse(node.at) > Date.parse(task.at)) task.at = node.at;
      task.parts.push(node);
    }
  }
  for (const { root, ...task } of tasks.values()) tops.get(root)!.push(task);
  for (const node of files.values()) newestFirst(node.parts);
  for (const task of tasks.values()) newestFirst(task.parts);
  return boards.flatMap(({ root, dashboard }) => (tops.get(root)!.length ? [{ root, dashboard, nodes: newestFirst(tops.get(root)!) }] : []));
}

// Every file under these rows, theirs included, in the order listed.
export function filesIn(nodes: DeliverableNode[]): Array<Extract<DeliverableNode, { kind: "file" }>> {
  return nodes.flatMap((node) => [...(node.kind === "file" ? [node] : []), ...filesIn(node.parts)]);
}
