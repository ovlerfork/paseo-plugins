import { type PluginWorkspacePanelProps, useRpc } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import React from "react";
import { ActivityIndicator, Text, View, type GestureResponderEvent } from "react-native";
import type { Dashboard } from "../shared/dashboard";
import type { EntryChange } from "../shared/entry";
import { getEntry } from "../shared/rpc";
import type { TicketStatus } from "../shared/events";
import type { LogLine, Unit } from "../shared/units";
import { type Attachment, AttachmentList, deliverableAttachment } from "./attachments";
import { errorText } from "./errors";
import { formatClientClock, formatClientMinutes, formatClientTimeOfDay, logLineText, type ProgressMessages, type ProgressLocale } from "./i18n";
import { useProgressLanguage } from "./language";
import { iconOf } from "./log";
import { AgentRow, PlaceRow } from "./ticket-dialog";

type Colors = PluginWorkspacePanelProps["theme"]["colors"];

// One line of the Activity feed, opened: what it says in full, who wrote it and
// when, what else changed with it, and what that agent had just written.
export function EntryView({
  colors,
  line,
  unit,
  dashboard,
  now,
  onOpenTicket,
  onOpenQuestion,
  onOpenAttachment,
  onOpenAgent,
}: {
  colors: Colors;
  line: LogLine;
  // The ticket the feed lists the line under.
  unit?: Unit;
  // The board the line is on, as it is now.
  dashboard: Dashboard;
  now: number;
  onOpenTicket(unit: Unit): void;
  onOpenQuestion(id: string): void;
  onOpenAttachment(attachment: Attachment, group: Attachment[], event?: GestureResponderEvent): boolean | void;
  onOpenAgent?(agentId: string): void;
}) {
  const { messages: m, locale } = useProgressLanguage();
  const fetchEntry = useRpc(getEntry);
  const { board, kind, id, at } = line;
  const detail = useQuery({ queryKey: ["progress", "entry", board, kind, id, at], queryFn: () => fetchEntry({ board, kind, id, at }) });
  const icon = iconOf(colors, line);
  const question =
    line.kind === "asked" || line.kind === "answered"
      ? [...dashboard.questions.open, ...dashboard.questions.answered].find((candidate) => candidate.id === id)
      : undefined;
  const deliverable = line.kind === "deliverable" ? dashboard.deliverables.find((candidate) => candidate.id === id) : undefined;
  const muted = { color: colors.foregroundMuted, fontSize: 12, lineHeight: 17 } as const;
  const body = { color: colors.foreground, fontSize: 13, lineHeight: 19 } as const;
  const { agent, changes = [], earlier = [], said } = detail.data ?? {};
  return (
    <View style={{ gap: 16 }}>
      <View style={{ flexDirection: "row", gap: 8 }}>
        <View style={{ paddingTop: 4 }}>
          <Icon name={icon.name} size={12} color={icon.color} />
        </View>
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <Text selectable style={body}>
            {logLineText(m, line)}
          </Text>
          <Text style={muted}>{formatClientClock(locale, at)}</Text>
        </View>
      </View>

      <View style={{ gap: 2 }}>
        {unit ? (
          <PlaceRow
            colors={colors}
            icon="ListChecks"
            name={`${unit.ticket.id} · ${unit.ticket.title}`}
            alert={null}
            action={m.open}
            accessibilityLabel={m.openItem(unit.ticket.title)}
            onPress={() => onOpenTicket(unit)}
          />
        ) : null}
        {question ? (
          <PlaceRow
            colors={colors}
            icon="MessageCircleQuestion"
            name={`${question.id} · ${question.title}`}
            alert={null}
            action={m.open}
            accessibilityLabel={m.openItem(question.title)}
            onPress={() => onOpenQuestion(question.id)}
          />
        ) : null}
        {agent ? <AgentRow colors={colors} agentId={agent.id} recordedTitle={agent.title} onOpen={onOpenAgent} /> : null}
      </View>

      {deliverable ? <AttachmentList colors={colors} attachments={[deliverableAttachment(deliverable)]} root={board} onOpen={onOpenAttachment} /> : null}

      {changes.length ? (
        <View style={{ gap: 2 }}>
          {changes.map((change) => (
            <Text key={change.field} selectable style={body}>
              <Text style={{ color: colors.foregroundMuted }}>
                {m.changedField[change.field]}
                {m.colon}
              </Text>
              {change.from === undefined ? "" : `${shown(m, locale, change, change.from)} → `}
              {change.to === undefined ? m.cleared : shown(m, locale, change, change.to)}
            </Text>
          ))}
        </View>
      ) : null}

      {earlier.length ? (
        <View style={{ gap: 4 }}>
          <Text style={{ ...muted, fontWeight: "600" }}>{m.earlierWording}</Text>
          {earlier.map((version) => (
            <View key={version.at} style={{ flexDirection: "row", gap: 12 }}>
              <Text selectable style={{ ...body, flex: 1 }}>
                {version.text}
              </Text>
              <Text style={muted}>{formatClientTimeOfDay(locale, version.at, now)}</Text>
            </View>
          ))}
        </View>
      ) : null}

      {said ? (
        <View style={{ gap: 4 }}>
          <Text style={{ ...muted, fontWeight: "600" }}>{m.saidBefore(formatClientTimeOfDay(locale, said.at, now))}</Text>
          {/* As written: an agent's words are not rendered, so a link or image in them does nothing. */}
          <Text selectable style={{ ...body, backgroundColor: colors.surface1, borderRadius: 6, padding: 10 }}>
            {said.text}
          </Text>
        </View>
      ) : null}

      {detail.isPending ? <ActivityIndicator color={colors.foregroundMuted} style={{ alignSelf: "flex-start" }} /> : null}
      {detail.error ? (
        <Text accessibilityRole="alert" style={{ color: colors.statusDanger, fontSize: 12, lineHeight: 17 }}>
          {m.readProgressError(errorText(detail.error, m.unknownError))}
        </Text>
      ) : null}
    </View>
  );
}

function shown(m: ProgressMessages, locale: ProgressLocale, { field }: EntryChange, value: string | number): string {
  if (field === "status") return m.status[value as TicketStatus];
  if (field === "estimate") return formatClientMinutes(locale, Number(value));
  return String(value);
}
