import React, { useState } from "react";
import { Pressable, Text, View, Platform } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon, copyText } from "@getpaseo/plugin/client/ui";
import type { Origin, TextEntry } from "../shared/rpc";

export type Colors = PluginTheme["colors"];
export const mono = () => (Platform.OS === "ios" ? "Menlo" : "monospace");

export const ORIGINS: Record<Origin, string> = {
  claude: "Claude Code 自带",
  yours: "你或项目的文件",
  hook: "你的 hook",
  extension: "你装的扩展/清单",
  environment: "环境信息",
  conversation: "对话内容",
};

export function Badge({ text, color }: { text: string; color: string }) {
  return (
    <View style={{ borderWidth: 1, borderColor: color, borderRadius: 4, paddingHorizontal: 5, paddingVertical: 1 }}>
      <Text style={{ color, fontSize: 10 }}>{text}</Text>
    </View>
  );
}

export function originColor(origin: Origin, colors: Colors) {
  return origin === "claude" ? colors.statusWarning : origin === "environment" || origin === "conversation" ? colors.foregroundMuted : colors.accent;
}

export function Chip({ label, active, onPress, colors }: { label: string; active: boolean; onPress(): void; colors: Colors }) {
  return (
    <Pressable
      accessibilityRole="button"
      aria-selected={active}
      onPress={onPress}
      style={{ paddingHorizontal: 10, paddingVertical: 6, borderRadius: 6, backgroundColor: active ? colors.surface2 : "transparent" }}
    >
      <Text style={{ color: active ? colors.foreground : colors.foregroundMuted, fontSize: 12 }}>{label}</Text>
    </Pressable>
  );
}

export function Muted({ children, colors }: { children: React.ReactNode; colors: Colors }) {
  return <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>{children}</Text>;
}

export function Body({ text, colors }: { text: string; colors: Colors }) {
  return (
    <Text selectable style={{ color: colors.foreground, fontFamily: mono(), fontSize: 11, lineHeight: 17 }}>
      {text}
    </Text>
  );
}

export type Load = (id: string, offset: number) => Promise<{ text: string; length: number; nextOffset: number | null }>;

/** One text. Closed it shows how it starts; open it shows every word. */
export function TextCard({
  entry,
  load,
  colors,
  heading,
  sentences,
}: {
  entry: TextEntry;
  load: Load;
  colors: Colors;
  heading?: string;
  sentences?: readonly string[];
}) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [next, setNext] = useState<number | null>(0);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");

  async function more(offset: number) {
    setBusy(true);
    setNote("");
    try {
      const piece = await load(entry.id, offset);
      setText((current) => (offset ? current + piece.text : piece.text));
      setNext(piece.nextOffset);
    } catch (error) {
      setNote(error instanceof Error ? error.message : "读取失败");
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    try {
      let all = "";
      for (let offset: number | null = 0; offset !== null;) {
        const piece: Awaited<ReturnType<Load>> = await load(entry.id, offset);
        all += piece.text;
        offset = piece.nextOffset;
      }
      await copyText(all);
      setNote("已复制");
    } catch {
      setNote("复制失败，可以直接选中文字。");
    }
  }

  return (
    <View style={{ borderWidth: 1, borderColor: colors.border, borderRadius: 8, padding: 10, gap: 6 }}>
      <Pressable
        accessibilityRole="button"
        aria-expanded={open}
        onPress={() => {
          setOpen(!open);
          if (!open && !text) void more(0);
        }}
        style={{ gap: 5 }}
      >
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
          <Icon name={open ? "ChevronDown" : "ChevronRight"} size={12} color={colors.foregroundMuted} />
          <Text style={{ color: colors.foreground, fontSize: 12, fontWeight: "600", flexShrink: 1 }}>{heading ?? entry.title}</Text>
          <Badge text={ORIGINS[entry.origin]} color={originColor(entry.origin, colors)} />
          <Muted colors={colors}>
            {entry.role} · {entry.length} 字符{entry.times > 1 ? ` · 出现 ${entry.times} 次` : ""}
          </Muted>
        </View>
        {!open && !sentences ? (
          <Text numberOfLines={2} style={{ color: colors.foregroundMuted, fontSize: 11, lineHeight: 16 }}>
            {entry.preview}
          </Text>
        ) : null}
      </Pressable>
      {sentences?.map((sentence, index) => (
        <Text key={index} selectable style={{ color: colors.foreground, fontSize: 12, lineHeight: 18 }}>
          • {sentence}
        </Text>
      ))}
      {entry.notes.map((line, index) => (
        <Muted key={index} colors={colors}>
          {line}
        </Muted>
      ))}
      {open ? (
        <View style={{ backgroundColor: colors.surface1, borderRadius: 6, padding: 10, gap: 8 }}>
          <Body text={text} colors={colors} />
          <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
            {busy ? <Muted colors={colors}>读取中…</Muted> : null}
            {next !== null && text && !busy ? <Chip label="继续加载" active onPress={() => void more(next)} colors={colors} /> : null}
            <Chip label="复制全文" active={false} onPress={() => void copy()} colors={colors} />
            {note ? <Muted colors={colors}>{note}</Muted> : null}
          </View>
        </View>
      ) : note ? (
        <Muted colors={colors}>{note}</Muted>
      ) : null}
    </View>
  );
}
