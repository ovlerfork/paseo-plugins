import type { PluginButtonRegistration, PluginClientContext } from "@getpaseo/plugin/client";
import { observeDirectory, type PaseoAgentUpdate } from "./directory";

export const PANEL = "hidden-text";

/** A pill above the composer of each Claude Code agent, opening its panel. */
export function contributePills(client: PluginClientContext) {
  const pills = new Map<string, { workspaceId: string; pill: PluginButtonRegistration }>();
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
          title: "隐藏文本",
          label: "隐藏文本",
          icon: "ScanEye",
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
  return () => {
    stop();
    for (const id of pills.keys()) remove(id);
  };
}
