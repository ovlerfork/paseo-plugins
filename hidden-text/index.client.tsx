import type { PluginClientContext } from "@getpaseo/plugin/client";
import { HiddenTextPanel } from "./client/panel";
import { PANEL, contributePills } from "./client/pills";

export default function contribute(client: PluginClientContext) {
  const stopPanel = client.addAgentPanel({ id: PANEL, title: "隐藏文本", icon: "ScanEye", Component: HiddenTextPanel });
  const stopCommand = client.addCommandCenterItem({
    id: "open-hidden-text",
    title: "打开隐藏文本面板",
    icon: "ScanEye",
    keywords: ["system prompt", "reminder", "hidden", "提示"],
    context: "agent",
    onSelect({ agent, workspaceLayout }) {
      workspaceLayout.open({ panelId: PANEL, params: { agentId: agent.id } });
    },
  });
  const stopPills = contributePills(client);
  return () => {
    stopPills();
    void stopCommand();
    void stopPanel();
  };
}
