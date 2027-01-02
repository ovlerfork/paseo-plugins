import type { PluginButtonRegistration, PluginClientContext } from "@getpaseo/plugin/client";
import { watchNotLoaded, type NotLoaded } from "../shared/rpc";
import { observeDirectory, type PaseoAgentUpdate } from "./directory";

export const PANEL = "hidden-text";

/** What the pill says: normally only where the panel is, and what does not work when something does not. */
function face(off: NotLoaded | undefined) {
  if (!off) return { title: "隐藏文本", label: "隐藏文本", icon: "ScanEye" } as const;
  const label =
    !off.marking && !off.recorder ? "服务器关了插件，已绕开" : off.marking && off.recorder ? "插件没生效" : off.marking ? "标记和移除没生效" : "抓取没生效";
  const lost = [off.marking && "自动文字没有标记，要移除的提示词段落照样发出", off.recorder && "请求没有被记下"].filter(Boolean);
  const why = off.switchedOff ? "Claude Code 的服务器关掉了插件。" : "";
  const title = lost.length
    ? `Claude Code 的插件在这个对话里没有生效：${lost.join("；")}。${why}`
    : `${why}这个对话没有取服务器的开关，所以插件还在用，但少了靠开关打开的功能。`;
  return { title, label, icon: "TriangleAlert" } as const;
}

/** A pill above the composer of each Claude Code agent, opening its panel. */
export function contributePills(client: PluginClientContext) {
  const pills = new Map<string, { workspaceId: string; pill: PluginButtonRegistration }>();
  let off: Record<string, NotLoaded> = {};
  const remove = (id: string) => {
    pills.get(id)?.pill.remove();
    pills.delete(id);
  };
  const register = (agent: { id: string; provider?: string; workspaceId?: string | null; archivedAt?: string | null }) => {
    const { id, workspaceId } = agent;
    if (!workspaceId || agent.archivedAt || !agent.provider?.startsWith("claude")) return remove(id);
    const existing = pills.get(id);
    if (existing?.workspaceId === workspaceId) return;
    remove(id);
    pills.set(id, {
      workspaceId,
      pill: client.addComposerPill({
        id: PANEL,
        workspaceId,
        agentId: id,
        button: {
          ...face(off[id]),
          behavior: { kind: "action", onPress: () => void client.workspaceLayout(workspaceId).open({ panelId: PANEL, params: { agentId: id } }) },
        },
      }),
    });
  };
  const stop = observeDirectory({
    list: (options) => client.paseo.agents.list({ ...options, filter: { includeArchived: false } }),
    select: (message) => (message.type === "agent_update" ? message.payload : undefined),
    snapshot: (entries) => {
      const ids = new Set(entries.map(({ agent }) => agent.id));
      for (const id of pills.keys()) if (!ids.has(id)) remove(id);
      for (const { agent } of entries) register(agent);
    },
    update: (update: PaseoAgentUpdate) => {
      if (update.kind === "remove") remove(update.agentId);
      else register(update.agent);
    },
  });
  const unwatch = client.subscribe(watchNotLoaded, {}, (next) => {
    off = next;
    for (const [id, { pill }] of pills) pill.update(face(off[id]));
  });
  return () => {
    stop();
    unwatch();
    for (const id of pills.keys()) remove(id);
  };
}
