import type { NotLoaded } from "../shared/rpc.ts";

/** What the pill says: normally only where the panel is, and what does not work when something does not. */
export function face(off: NotLoaded | undefined) {
  if (!off) return { title: "隐藏文本", label: "隐藏文本", icon: "ScanEye" } as const;
  const label = !off.marking && !off.recorder ? "服务器关了插件" : off.marking && off.recorder ? "插件没生效" : off.marking ? "标记和移除没生效" : "抓取没生效";
  const lost = [off.marking && "自动文字没有标记，要移除的提示词段落照样发出", off.recorder && "请求没有被记下"].filter(Boolean);
  const why = off.switchedOff ? "Claude Code 的服务器关掉了插件。" : "";
  const title = lost.length
    ? `Claude Code 的插件在这个对话里没有生效：${lost.join("；")}。${why}`
    : `${why}它们在这个对话里还有效。以后新开的对话里可能没有，或者为了保住插件而不取服务器的开关，少一些功能。怎样恢复见插件说明。`;
  return { title, label, icon: "TriangleAlert" } as const;
}
