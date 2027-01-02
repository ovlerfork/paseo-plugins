import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Text, View } from "react-native";
import type { RpcOutput } from "@getpaseo/plugin";
import { useRpc, type PluginAgentPanelProps } from "@getpaseo/plugin/client";
import { FlatList, Icon } from "@getpaseo/plugin/client/ui";
import { readReport, readText, type Occurrence } from "../shared/rpc";
import { Badge, Body, Chip, Muted, TextCard, mono, type Colors, type Load } from "./parts";
import { filterNote, kept, type Whose } from "./filter";
import { IP_REMINDER, SERVER_NOTES, UNMEASURED_KINDS, UNRECORDED_KINDS } from "./unrecorded";

type Report = RpcOutput<typeof readReport>;
type Tab = "limits" | "system" | "injected" | "tools" | "params" | "changes" | "missing";

const TABS: [Tab, string][] = [
  ["limits", "限制"],
  ["system", "系统提示"],
  ["injected", "插入对话的内容"],
  ["tools", "工具说明"],
  ["params", "请求参数"],
  ["changes", "变化"],
  ["missing", "没有记录的"],
];

const time = (value: string) => {
  const date = new Date(value);
  return value && !Number.isNaN(date.getTime())
    ? date.toLocaleString([], { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" })
    : "";
};

type Row = { key: string; node: React.ReactNode };

function rows(report: Report, tab: Tab, whose: Whose, load: Load, colors: Colors, opened: Set<string>, open: (what: string) => void): Row[] {
  const entries = new Map(report.texts.map((entry) => [entry.id, entry]));
  const card = (id: string, key: string, extra?: { heading?: string; sentences?: readonly string[] }) => {
    const entry = entries.get(id)!;
    return { key, node: <TextCard entry={entry} load={load} colors={colors} {...extra} /> };
  };
  const note = (key: string, text: string) => ({ key, node: <Muted colors={colors}>{text}</Muted> });
  const title = (key: string, text: string) => ({
    key,
    node: <Text style={{ color: colors.foreground, fontSize: 13, fontWeight: "600", marginTop: 8 }}>{text}</Text>,
  });

  if (tab === "limits") {
    const groups: [string, string][] = [
      ["system", "系统提示里的"],
      ["injected", "插入对话里的"],
      ["tool", "工具说明里的"],
      ["record", "记录里另存的"],
      ["field", "请求字段里、会话记录没写的"],
    ];
    const current = new Set([...report.system, ...report.tools]);
    const out: Row[] = [
      note(
        "how",
        "按字面挑出带 don't / do not / never / must not / cannot / refuse / instead of / only if / unless / 不要 / 不得 / 禁止 等词的句子，换种说法的限制可能漏掉。点标题看全文。",
      ),
    ];
    for (const [group, label] of groups) {
      const found = report.texts.filter((entry) => entry.group === group && entry.restrictions.length && kept(entry.origin, whose));
      if (!found.length) continue;
      out.push(title(`h-${group}`, `${label}（${found.length} 段）`));
      // What is in force now comes first.
      found.sort((a, b) => Number(current.has(b.id)) - Number(current.has(a.id)));
      out.push(...found.map((entry) => card(entry.id, `${group}-${entry.id}`, { sentences: entry.restrictions })));
    }
    const restricted = report.texts.filter((entry) => entry.restrictions.length);
    const hidden = filterNote(restricted.length, restricted.filter((entry) => kept(entry.origin, whose)).length, whose);
    if (hidden) out.splice(1, 0, note("hidden", hidden));
    else if (out.length === 1) out.push(note("none", "这里没有找到带这些词的句子。"));
    return out;
  }

  if (tab === "system") {
    if (!report.system.length) return [note("none", "记录里没有系统提示。见上面的提示。")];
    return [
      note("how", `最近一次主请求的系统提示，按发送顺序分 ${report.system.length} 段。会话中途改过的话，看“变化”。`),
      ...report.system.map((id, index) => card(id, `s-${index}`, { heading: `${index + 1}. ${entries.get(id)!.title}` })),
    ];
  }

  if (tab === "injected") {
    const shown = report.injected.filter((item) => kept(entries.get(item.textId)!.origin, whose));
    const hidden = filterNote(report.injected.length, shown.length, whose);
    const out: Row[] = [];
    if (hidden) out.push(note("hidden", hidden));
    else if (!report.injected.length) out.push(note("none", "没有插入的内容。见上面的提示。"));
    out.push(
      ...shown.map((item: Occurrence, index) => {
        const entry = entries.get(item.textId)!;
        return {
          key: `i-${index}`,
          node: (
            <View style={{ gap: 4 }}>
              <Muted colors={colors}>
                {item.request ? `第 ${item.request} 个请求` : "未见于任何请求"} · {time(item.time)} · {item.where}
              </Muted>
              <TextCard entry={entry} load={load} colors={colors} heading={entry.group === "tool" ? `中途加入工具 ${entry.title}` : entry.title} />
            </View>
          ),
        };
      }),
    );
    if (report.extra.length) {
      out.push(title("extra", `记录里另存、主请求里没见到的文字（${report.extra.length}）`));
      out.push(...report.extra.map((id, index) => card(id, `x-${index}`)));
    }
    return out;
  }

  if (tab === "tools") {
    const shown = report.tools.filter((id) => kept(entries.get(id)!.origin, whose));
    const hidden = filterNote(report.tools.length, shown.length, whose);
    return [
      note("how", `最近一次主请求带着的 ${report.tools.length} 个工具的说明和参数定义。`),
      ...(hidden ? [note("hidden", hidden)] : []),
      ...shown.map((id, index) => card(id, `t-${index}`)),
    ];
  }

  if (tab === "params") {
    const out: Row[] = [
      note("how", "最近一次主请求的参数。中途变过的话，看“变化”。"),
      ...report.params.map((param) => ({
        key: param.name,
        node: (
          <View style={{ gap: 2 }}>
            <Text style={{ color: colors.foreground, fontSize: 12, fontWeight: "600" }}>{param.name}</Text>
            <Body text={param.value} colors={colors} />
          </View>
        ),
      })),
    ];
    out.push(title("fields", "请求里实际带着、会话文件没有记的字段（来自记录插件）"));
    if (!report.captured.fields.length) {
      out.push(
        note(
          "fields-none",
          report.captured.total
            ? "抓到的请求里没有这类字段。"
            : "这个会话没有抓到请求，看不到这类字段。已知会发的有 safeguards（auto 模式下服务器端安全检查的设置和你的权限规则）、data_flow、diagnostics。",
        ),
      );
    }
    for (const field of report.captured.fields) {
      const expanded = opened.has(field.name);
      out.push(title(`field-${field.name}`, field.name));
      out.push(note(`field-${field.name}-count`, `抓到的 ${report.captured.total} 个请求里 ${field.requests} 个带了它，共 ${field.values.length} 种取值。`));
      if (field.values.length > 1) {
        out.push({
          key: `field-${field.name}-open`,
          node: (
            <View style={{ flexDirection: "row" }}>
              <Chip
                label={expanded ? "只看最后一种" : `展开全部 ${field.values.length} 种`}
                active={expanded}
                onPress={() => open(field.name)}
                colors={colors}
              />
            </View>
          ),
        });
      }
      for (const [at, value] of field.values.entries()) {
        if (!expanded && at !== field.values.length - 1) continue;
        out.push(note(`field-${field.name}-${at}`, `第 ${at + 1} 种 · 首次 ${time(value.time)} · ${value.count} 个请求`));
        out.push(...value.texts.map((id, part) => card(id, `field-${field.name}-${at}-${part}`)));
      }
    }
    return out;
  }

  if (tab === "changes") {
    if (!report.changes.length)
      return [note("none", report.requestCount ? "这个会话里每个请求的系统提示、工具和参数都没变过。" : "没有请求记录，看不出变化。")];
    return report.changes.map((change) => ({
      key: `c-${change.request}`,
      node: (
        <View style={{ gap: 6 }}>
          <Text style={{ color: colors.foreground, fontSize: 12, fontWeight: "600" }}>
            第 {change.request} 个请求 · {time(change.time)}
          </Text>
          {change.items.map((item, index) => (
            <View key={index} style={{ gap: 4 }}>
              <Muted colors={colors}>{item.label}</Muted>
              {item.diff.length ? (
                <View style={{ backgroundColor: colors.surface1, borderRadius: 6, padding: 8 }}>
                  {item.diff.map((line, at) => (
                    <Text
                      key={at}
                      selectable
                      style={{
                        color: line.kind === "add" ? colors.statusSuccess : line.kind === "del" ? colors.statusDanger : colors.foregroundMuted,
                        fontFamily: mono(),
                        fontSize: 11,
                        lineHeight: 16,
                      }}
                    >
                      {line.kind === "add" ? "+ " : line.kind === "del" ? "− " : "  "}
                      {line.text}
                    </Text>
                  ))}
                </View>
              ) : item.textId ? (
                <TextCard entry={entries.get(item.textId)!} load={load} colors={colors} />
              ) : null}
            </View>
          ))}
        </View>
      ),
    }));
  }

  const out: Row[] = [title("server", "服务器追加的内容")];
  out.push(...SERVER_NOTES.map((text, index) => note(`server-${index}`, text)));
  out.push({
    key: "ip",
    node: (
      <View style={{ borderWidth: 1, borderColor: colors.border, borderRadius: 8, padding: 10, gap: 6 }}>
        <View style={{ flexDirection: "row", gap: 6, alignItems: "center" }}>
          <Text style={{ color: colors.foreground, fontSize: 12, fontWeight: "600" }}>ip_reminder</Text>
          <Badge text="来自测试，不是本会话的记录" color={colors.statusWarning} />
        </View>
        <Body text={IP_REMINDER} colors={colors} />
      </View>
    ),
  });
  out.push(title("signs", `本会话思考里提到提醒的地方（${report.signs.length}）`));
  out.push(note("signs-how", "在思考摘要里按字面找 reminder / 提醒 和“被要求”之类的说法。找不到不等于没有追加：思考可能为空，或者不提。"));
  for (const [index, sign] of [...report.signs].sort((a, b) => Number(b.unexplained) - Number(a.unexplained)).entries()) {
    out.push({
      key: `sign-${index}`,
      node: (
        <View style={{ gap: 3, borderLeftWidth: 2, borderLeftColor: sign.unexplained ? colors.statusDanger : colors.border, paddingLeft: 8 }}>
          <Muted colors={colors}>{time(sign.time)}</Muted>
          <Text selectable style={{ color: colors.foreground, fontSize: 12, lineHeight: 18 }}>
            {sign.quote}
          </Text>
          <Text style={{ color: sign.unexplained ? colors.statusDanger : colors.foregroundMuted, fontSize: 11 }}>{sign.verdict}</Text>
        </View>
      ),
    });
  }
  const captured = report.captured;
  out.push(title("captured", `记录插件抓到、会话文件里没有的请求（${captured.unrecorded.length}）`));
  out.push(
    note(
      "captured-how",
      captured.total
        ? `本会话抓到 ${captured.total} 个请求，其中 ${captured.matched} 个会话文件里也有。只记正文，不记请求头；正文里的 metadata（设备和账户的标识）也不保存。`
        : "这个会话没有抓到请求：记录插件只对装好这个面板之后由 Paseo 打开的 agent 生效，子代理的记录里也不单独列。",
    ),
  );
  for (const [index, call] of captured.unrecorded.entries()) {
    out.push(title(`captured-${index}`, `${call.kind} · ${time(call.time)} · ${call.model}`));
    out.push(note(`captured-${index}-params`, call.params.map((param) => `${param.name}=${param.value.slice(0, 120)}`).join("  ")));
    if (call.note) out.push(note(`captured-${index}-note`, call.note));
    const expanded = opened.has(`call-${index}`);
    out.push({
      key: `captured-${index}-open`,
      node: (
        <View style={{ flexDirection: "row" }}>
          <Chip label={`${expanded ? "收起" : "展开"} ${call.texts.length} 段`} active={expanded} onPress={() => open(`call-${index}`)} colors={colors} />
        </View>
      ),
    });
    if (expanded) out.push(...call.texts.map((id, at) => card(id, `captured-${index}-${at}`)));
  }
  if (captured.billing)
    out.push(title("billing", "每个请求开头的计费头（会话文件里没有。版本号后几位每个请求不同，这里是最后抓到的一个）"), {
      key: "billing-text",
      node: <Body text={captured.billing} colors={colors} />,
    });
  out.push(title("side", "会话记录里只记了头部的旁路调用"));
  if (!report.sideCalls.length) out.push(note("side-none", "没有记到。标题生成等调用连头部也不记，见下面。"));
  out.push(
    ...report.sideCalls.map((call, index) => note(`side-${index}`, `${call.source}（${call.model}）${call.count} 次，最近 ${time(call.last)}。正文未记录。`)),
  );
  out.push(title("kinds", "会话文件从不记录的请求（在 Claude Code 2.1.358 上测得）"));
  out.push(...UNRECORDED_KINDS.map((kind, index) => note(`kind-${index}`, `• ${kind.name}：${kind.when}`)));
  out.push(note("unmeasured", UNMEASURED_KINDS));
  return out;
}

export function HiddenTextPanel({ params, theme }: PluginAgentPanelProps) {
  const agentId = params.agentId;
  const colors = theme.colors;
  const fetchReport = useRpc(readReport);
  const fetchText = useRpc(readText);
  const [report, setReport] = useState<Report | null>(null);
  const [subagent, setSubagent] = useState<string>("");
  const [picking, setPicking] = useState(false);
  const [tab, setTab] = useState<Tab>("limits");
  const [whose, setWhose] = useState<Whose>("claude");
  const [busy, setBusy] = useState(false);
  const [opened, setOpened] = useState(() => new Set<string>());
  const [error, setError] = useState<string | null>(null);
  const request = useRef(0);

  const refresh = useCallback(async () => {
    const id = ++request.current;
    setBusy(true);
    setError(null);
    try {
      const result = await fetchReport({ agentId, subagent: subagent || undefined });
      if (request.current === id) setReport(result);
    } catch (reason) {
      if (request.current !== id) return;
      setReport(null);
      setError(reason instanceof Error ? reason.message : "读取会话记录失败。");
    } finally {
      if (request.current === id) setBusy(false);
    }
  }, [agentId, subagent]);

  useEffect(() => {
    void refresh();
    return () => {
      request.current++;
    };
  }, [refresh]);

  const load: Load = useCallback((id, offset) => fetchText({ agentId, subagent: subagent || undefined, id, offset }), [agentId, subagent]);
  const open = useCallback(
    (what: string) => setOpened((before) => new Set(before.has(what) ? [...before].filter((item) => item !== what) : [...before, what])),
    [],
  );
  const data = useMemo(() => (report ? rows(report, tab, whose, load, colors, opened, open) : []), [report, tab, whose, load, colors, opened, open]);
  const chosen = report?.subagents.find((item) => item.id === subagent);
  const filtered = tab === "limits" || tab === "injected" || tab === "tools";

  return (
    <View style={{ flex: 1, minHeight: 0, backgroundColor: colors.surface0 }}>
      <View style={{ paddingHorizontal: 12, paddingTop: 8, gap: 6, borderBottomWidth: 1, borderBottomColor: colors.border, paddingBottom: 8 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Icon name="ScanEye" size={14} color={colors.foreground} />
          <Text style={{ color: colors.foreground, fontSize: 13, fontWeight: "600", flex: 1 }}>隐藏文本</Text>
          {report?.subagents.length ? (
            <Chip
              label={`${chosen ? chosen.label.slice(0, 30) : "主会话"} ▾（${report.subagents.length} 个子代理）`}
              active={picking}
              onPress={() => setPicking(!picking)}
              colors={colors}
            />
          ) : subagent ? (
            <Chip label="回到主会话" active={false} onPress={() => setSubagent("")} colors={colors} />
          ) : null}
          {busy ? (
            <ActivityIndicator size="small" color={colors.foregroundMuted} />
          ) : (
            <Chip label="刷新" active={false} onPress={() => void refresh()} colors={colors} />
          )}
        </View>
        {picking && report ? (
          <View style={{ maxHeight: 220 }}>
            <FlatList
              data={[{ id: "", label: "主会话" }, ...report.subagents]}
              keyExtractor={(item) => item.id || "main"}
              renderItem={({ item }) => (
                <Chip
                  label={item.label}
                  active={item.id === subagent}
                  colors={colors}
                  onPress={() => {
                    setPicking(false);
                    setSubagent(item.id);
                  }}
                />
              )}
            />
          </View>
        ) : null}
        {report ? (
          <Muted colors={colors}>
            {report.requestCount} 个请求记录，{report.verified} 个重建后和摘要一致
            {report.mismatched ? `，${report.mismatched} 个不一致` : ""}
            {report.unchecked ? `，${report.unchecked} 个没法核对` : ""} · Claude Code {report.versions.join(", ") || "版本未知"}
          </Muted>
        ) : null}
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 2 }}>
          {TABS.map(([id, label]) => (
            <Chip key={id} label={label} active={tab === id} onPress={() => setTab(id)} colors={colors} />
          ))}
        </View>
        {filtered ? (
          <View style={{ flexDirection: "row", gap: 2, alignItems: "center" }}>
            <Muted colors={colors}>看谁的：</Muted>
            <Chip label="Claude Code 的" active={whose === "claude"} onPress={() => setWhose("claude")} colors={colors} />
            <Chip label="你的和你装的" active={whose === "yours"} onPress={() => setWhose("yours")} colors={colors} />
            <Chip label="全部" active={whose === "all"} onPress={() => setWhose("all")} colors={colors} />
          </View>
        ) : null}
      </View>
      {error ? (
        <View style={{ flexDirection: "row", gap: 8, padding: 16 }}>
          <Icon name="CircleAlert" size={16} color={colors.statusDanger} />
          <Text accessibilityRole="alert" style={{ flex: 1, color: colors.statusDanger, fontSize: 13, lineHeight: 20 }}>
            {error}
          </Text>
        </View>
      ) : null}
      {report?.problems.map((problem, index) => (
        <View key={index} style={{ flexDirection: "row", gap: 8, paddingHorizontal: 12, paddingTop: 8 }}>
          <Icon
            name={problem.level === "info" ? "Info" : "CircleAlert"}
            size={14}
            color={problem.level === "error" ? colors.statusDanger : colors.statusWarning}
          />
          <Text selectable style={{ flex: 1, color: problem.level === "error" ? colors.statusDanger : colors.foreground, fontSize: 12, lineHeight: 18 }}>
            {problem.text}
          </Text>
        </View>
      ))}
      <FlatList
        key={`${subagent}-${tab}-${whose}`}
        data={data}
        keyExtractor={(row) => row.key}
        style={{ flex: 1, minHeight: 0 }}
        contentContainerStyle={{ padding: 12, gap: 8 }}
        renderItem={({ item }) => <>{item.node}</>}
        ListEmptyComponent={<Muted colors={colors}>{busy ? "正在读取会话记录…大的会话要几秒钟。" : ""}</Muted>}
      />
    </View>
  );
}
