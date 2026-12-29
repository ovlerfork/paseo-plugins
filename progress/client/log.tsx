import type { PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import React from "react";
import { Text, View } from "react-native";
import type { LogLine, Unit } from "../shared/units";
import { formatClientAgo, formatClientTimeOfDay, logLineText } from "./i18n";
import { useProgressLanguage } from "./language";
import { IconSwap } from "./motion";
import { useNarrow } from "./narrow";
import { useOpened } from "./opened";
import { PressableRow } from "./row";
import { ShowMoreRow, usePaged } from "./show-more";
import { unbroken } from "./when";

type Colors = PluginWorkspacePanelProps["theme"]["colors"];

interface LogProps {
  colors: Colors;
  // Keeps what is opened here apart from other places that show the same tasks.
  place: string;
  now: number;
}

// What happened, newest first. A task is one line with the last thing that
// happened on it, and opens in place to its own lines and those of its parts.
export function LogList({ lines, units, ...log }: LogProps & { lines: LogLine[]; units: Unit[] }) {
  const entries = [
    ...lines.map((line) => ({ at: line.at, key: line.key, row: <LineRow {...log} line={line} /> })),
    ...units.map((unit) => ({ at: unit.latest.line.at, key: unit.key, row: <UnitLog {...log} unit={unit} only={units.length === 1} /> })),
  ].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  const paged = usePaged(entries);
  return (
    <View>
      {paged.shown.map(({ key, row }, index) => (
        <View key={key} style={{ borderTopWidth: index ? 1 : 0, borderTopColor: log.colors.border }}>
          {row}
        </View>
      ))}
      <ShowMoreRow colors={log.colors} total={entries.length} paged={paged} />
    </View>
  );
}

function UnitLog({ unit, only, ...log }: LogProps & { unit: Unit; only: boolean }) {
  const { messages: m } = useProgressLanguage();
  const { colors, place, now } = log;
  const { open, toggle } = useOpened(`${place} log ${unit.key}`, only);
  const { line, on } = unit.latest;
  const chevron = open ? "ChevronDown" : "ChevronRight";
  return (
    <>
      <PressableRow
        colors={colors}
        accessibilityRole="button"
        aria-expanded={open}
        accessibilityLabel={m.toggleLog(open, unit.ticket.title)}
        onPress={toggle}
        style={{ flexDirection: "row", gap: 6, paddingHorizontal: 10, paddingVertical: 8 }}
      >
        <View style={{ width: 14, paddingTop: 2, alignItems: "center" }}>
          <IconSwap swapKey={chevron} size={14}>
            <Icon name={chevron} size={14} color={colors.foregroundMuted} />
          </IconSwap>
        </View>
        <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
          <Text style={{ color: colors.foreground, fontSize: 13, lineHeight: 18 }}>{unit.ticket.title}</Text>
          {open ? null : (
            <Text numberOfLines={2} style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 17 }}>
              {on === unit ? "" : `${on.ticket.title}${m.colon}`}
              {logLineText(m, line)}
            </Text>
          )}
        </View>
        <Time colors={colors} at={line.at} now={now} />
      </PressableRow>
      {open ? (
        <View style={{ marginStart: 16, borderStartWidth: 1, borderStartColor: colors.border }}>
          <LogList {...log} lines={unit.log} units={unit.parts} />
        </View>
      ) : null}
    </>
  );
}

function LineRow({ colors, line, now }: LogProps & { line: LogLine }) {
  const { messages: m } = useProgressLanguage();
  const icon = iconOf(colors, line);
  return (
    <View style={{ flexDirection: "row", gap: 6, paddingHorizontal: 10, paddingVertical: 6 }}>
      <View style={{ width: 14, paddingTop: 3, alignItems: "center" }}>
        <Icon name={icon.name} size={12} color={icon.color} />
      </View>
      {/* Muted: a log to glance at, not something to act on. */}
      <Text selectable style={{ flex: 1, minWidth: 0, color: colors.foregroundMuted, fontSize: 13, lineHeight: 18 }}>
        {logLineText(m, line)}
      </Text>
      <Time colors={colors} at={line.at} now={now} />
    </View>
  );
}

// The clock time where there is room for it, else how long ago.
function Time({ colors, at, now }: { colors: Colors; at: string; now: number }) {
  const { locale } = useProgressLanguage();
  const narrow = useNarrow();
  return (
    <Text style={{ flexShrink: 0, color: colors.foregroundMuted, opacity: 0.8, fontSize: 11, lineHeight: 18, fontVariant: ["tabular-nums"] }}>
      {narrow ? unbroken(formatClientAgo(locale, at, now)) : formatClientTimeOfDay(locale, at, now)}
    </Text>
  );
}

function iconOf(colors: Colors, line: LogLine): { name: string; color: string } {
  switch (line.kind) {
    case "opened":
      return { name: "CirclePlus", color: colors.foregroundMuted };
    case "asked":
      return { name: "MessageCircleQuestion", color: colors.accent };
    case "answered":
      return { name: "MessageCircleReply", color: colors.statusSuccess };
    case "deliverable":
      return { name: "Package", color: colors.foregroundMuted };
    case "activity":
      return { name: "Activity", color: colors.foregroundMuted };
    case "stuck":
      return { name: "Flag", color: colors.statusDanger };
    case "finished":
      return { name: "CircleCheck", color: colors.statusSuccess };
    case "change":
      break;
  }
  switch (line.change.status) {
    case "done":
      return { name: "CircleCheck", color: colors.statusSuccess };
    case "blocked":
      return { name: "Ban", color: colors.statusDanger };
    case "skipped":
      return { name: "CircleSlash", color: colors.foregroundMuted };
    default:
      return { name: "CircleDot", color: colors.accent };
  }
}
