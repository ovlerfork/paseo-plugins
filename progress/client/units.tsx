import type { PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import React from "react";
import { Text, View } from "react-native";
import { livenessOf, shortTitle, type Liveness } from "../shared/dashboard";
import type { TicketStatus } from "../shared/events";
import { isFinished, toFold, type Unit } from "../shared/units";
import { formatClientMinutes } from "./i18n";
import { useProgressLanguage } from "./language";
import { IconSwap } from "./motion";
import { useNarrow } from "./narrow";
import { useOpened } from "./opened";
import { PressableRow } from "./row";
import { StillDot, WorkingIcon } from "./spinner";
import { When } from "./when";

type Colors = PluginWorkspacePanelProps["theme"]["colors"];

export function unitLiveness(unit: Unit, workspaceRunning: boolean): Liveness {
  // An owner Paseo knows says it best. Without one, any agent of the workspace may be on it.
  return livenessOf(unit.dashboard, unit.running || (!unit.owner && workspaceRunning));
}

interface ListProps {
  colors: Colors;
  workspaceId: string;
  workspaceRunning: boolean;
  now: number;
  onOpen(key: string): void;
}

// Tickets on one level. Finished ones fold into one row at the top, so the work
// still ahead is near the top without scrolling, and what closed agents left
// open folds into one at the end.
export function UnitList({ units, within = "", ...list }: ListProps & { units: Unit[]; within?: string }) {
  const { messages: m } = useProgressLanguage();
  const { colors, workspaceId } = list;
  const finished = toFold(units);
  const rest = units.filter((unit) => !finished.includes(unit));
  const left = rest.filter((unit) => unit.abandoned && !isFinished(unit));
  const leftOpen = left.length >= 2 && left.length < rest.length ? left : [];
  const shown = rest.filter((unit) => !leftOpen.includes(unit));
  const done = finished.filter(({ ticket }) => ticket.status === "done").length;
  const skipped = finished.length - done;
  const row = (unit: Unit) => <UnitRow key={unit.key} {...list} unit={unit} only={shown.length === 1} />;
  return (
    <>
      {finished.length ? (
        <Fold
          colors={colors}
          id={`${workspaceId} finished ${within}`}
          icon={done ? "Check" : "CircleSlash"}
          iconColor={done ? colors.statusSuccess : colors.foregroundMuted}
          label={[done ? m.doneCount(done) : "", skipped ? m.skippedCount(skipped) : ""].filter(Boolean).join(m.listSeparator)}
          estimateMin={finished.reduce((sum, { ticket }) => sum + (ticket.status === "done" ? ticket.estimateMin : 0), 0)}
        >
          {finished.map(row)}
        </Fold>
      ) : null}
      {shown.map(row)}
      {leftOpen.length ? (
        <Fold
          colors={colors}
          id={`${workspaceId} left ${within}`}
          icon="Archive"
          iconColor={colors.foregroundMuted}
          label={m.leftOpen(leftOpen.length)}
          estimateMin={0}
        >
          {leftOpen.map(row)}
        </Fold>
      ) : null}
    </>
  );
}

// One ticket. With parts, a line under it says how they stand and opens them in place.
function UnitRow({ unit, only, ...list }: ListProps & { unit: Unit; only: boolean }) {
  const { colors, workspaceId, workspaceRunning, now, onOpen } = list;
  const narrow = useNarrow();
  const { open, toggle } = useOpened(`${workspaceId} parts ${unit.key}`, only && !isFinished(unit));
  const liveness = unitLiveness(unit, workspaceRunning);
  const row = <TicketRow colors={colors} unit={unit} liveness={liveness} now={now} onOpen={() => onOpen(unit.key)} />;
  if (!unit.parts.length) return row;
  return (
    <>
      {row}
      <PartsLine colors={colors} unit={unit} open={open} onPress={toggle} />
      {open ? (
        <View style={{ marginStart: narrow ? 14 : 18, borderStartWidth: 1, borderStartColor: colors.border }}>
          <UnitList {...list} units={unit.parts} within={unit.key} />
        </View>
      ) : null}
    </>
  );
}

function PartsLine({ colors, unit: { ticket, below }, open, onPress }: { colors: Colors; unit: Unit; open: boolean; onPress(): void }) {
  const { messages: m } = useProgressLanguage();
  const narrow = useNarrow();
  const working = ticket.status === "working";
  const [current] = below.working;
  const text = { color: colors.foregroundMuted, fontSize: 12, lineHeight: 17 } as const;
  const chevron = open ? "ChevronDown" : "ChevronRight";
  return (
    <PressableRow
      colors={colors}
      onSurface1={working}
      transparentAtRest={!working}
      accessibilityRole="button"
      aria-expanded={open}
      accessibilityLabel={m.toggleParts(open, ticket.title)}
      onPress={onPress}
      // Starts on the edge of the titles above it.
      style={{ flexDirection: "row", gap: 6, paddingStart: narrow ? 34 : 36, paddingEnd: 10, paddingTop: 2, paddingBottom: 8 }}
    >
      <View style={{ paddingTop: 2.5 }}>
        <IconSwap swapKey={chevron} size={12}>
          <Icon name={chevron} size={12} color={colors.foregroundMuted} />
        </IconSwap>
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <View style={{ flexDirection: "row", flexWrap: "wrap", columnGap: 10 }}>
          <Text style={{ ...text, fontWeight: "600", fontVariant: ["tabular-nums"] }}>{m.partsDone(below.done, below.total)}</Text>
          {below.questions ? <Mark icon="MessageCircleQuestion" color={colors.accent} text={m.questionCount(below.questions)} /> : null}
          {below.stuck ? <Mark icon="OctagonAlert" color={colors.statusDanger} text={m.stuckCount(below.stuck)} /> : null}
        </View>
        {current && !open ? (
          <Text numberOfLines={2} style={text}>
            {m.nowBelow(current.stage ? `${current.title} · ${current.stage}` : current.title, below.working.length - 1)}
          </Text>
        ) : null}
      </View>
    </PressableRow>
  );
}

function Mark({ icon, color, text }: { icon: string; color: string; text: string }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
      <Icon name={icon} size={12} color={color} />
      <Text style={{ color, fontSize: 12, lineHeight: 17 }}>{text}</Text>
    </View>
  );
}

// Sits on the ticket rows' columns: status icon, label, estimate, then the
// chevron, which points the way the list will move, like "Show 10 older".
export function Fold({
  colors,
  id,
  icon,
  iconColor,
  label,
  estimateMin,
  children,
}: {
  colors: Colors;
  id: string;
  icon: string;
  iconColor: string;
  label: string;
  estimateMin: number;
  children: React.ReactNode;
}) {
  const { messages: m, locale } = useProgressLanguage();
  const { open: shown, toggle } = useOpened(id, false);
  const chevron = shown ? "ChevronUp" : "ChevronDown";
  const narrow = useNarrow();
  return (
    <>
      <PressableRow
        colors={colors}
        accessibilityRole="button"
        aria-expanded={shown}
        accessibilityLabel={m.toggleFold(shown, label)}
        onPress={toggle}
        style={{
          flexDirection: "row",
          alignItems: "flex-start",
          gap: 10,
          paddingHorizontal: 10,
          paddingVertical: 8,
          borderTopWidth: 1,
          borderTopColor: colors.border,
        }}
      >
        <View style={{ width: 16, paddingTop: 2, alignItems: "center" }}>
          <Icon name={icon} size={14} color={iconColor} />
        </View>
        <Text style={{ flex: 1, minWidth: 0, color: colors.foregroundMuted, fontSize: 12, lineHeight: 18, fontWeight: "600", fontVariant: ["tabular-nums"] }}>
          {label}
        </Text>
        {/* Narrow ticket rows drop their chevron, so this total would sit off their estimate column. */}
        {narrow ? null : (
          <>
            <View style={{ width: 12 }} />
            <Text
              style={{
                minWidth: 44,
                flexShrink: 0,
                textAlign: "right",
                color: colors.foregroundMuted,
                fontSize: 12,
                lineHeight: 18,
                fontVariant: ["tabular-nums"],
              }}
            >
              {estimateMin ? formatClientMinutes(locale, estimateMin) : ""}
            </Text>
          </>
        )}
        <View style={{ paddingTop: 2 }}>
          <IconSwap swapKey={chevron} size={14}>
            <Icon name={chevron} size={14} color={colors.foregroundMuted} />
          </IconSwap>
        </View>
      </PressableRow>
      {shown ? children : null}
    </>
  );
}

// Press for the ticket's story. Hover and press only tint the row: it's a list, pressed often.
function TicketRow({ colors, unit, liveness, now, onOpen }: { colors: Colors; unit: Unit; liveness: Liveness; now: number; onOpen(): void }) {
  const { messages: m, locale } = useProgressLanguage();
  const { ticket } = unit;
  const deliverables = unit.dashboard.deliverables.filter((deliverable) => deliverable.ticketId === ticket.id).length;
  const muted = ticket.status === "skipped";
  const working = ticket.status === "working";
  // Narrow: tighter gaps and no chevron (the whole row still presses), so the title keeps its width.
  const narrow = useNarrow();
  return (
    <PressableRow
      colors={colors}
      onSurface1={working}
      transparentAtRest={!working}
      accessibilityRole="button"
      accessibilityLabel={m.details(`${ticket.id} ${ticket.title}`)}
      onPress={onOpen}
      style={{
        flexDirection: "row",
        alignItems: "flex-start",
        gap: narrow ? 6 : 10,
        paddingHorizontal: 10,
        paddingVertical: 8,
        borderTopWidth: 1,
        borderTopColor: colors.border,
      }}
    >
      {/* The icon is the only status mark on the row; the ticket dialog spells it out in a badge. */}
      <View
        accessible
        accessibilityLabel={ticket.waitingFor ? m.waiting : m.status[ticket.status]}
        style={{ width: 16, paddingTop: 2, alignItems: "center", marginRight: narrow ? 2 : 0 }}
      >
        <IconSwap
          swapKey={ticket.waitingFor || ticket.status === "not_started" ? "waiting" : ticket.status === "working" ? `working-${liveness}` : ticket.status}
          size={14}
        >
          <StatusIcon colors={colors} status={ticket.status} liveness={liveness} waiting={Boolean(ticket.waitingFor)} />
        </IconSwap>
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text
          style={{
            color: muted ? colors.foregroundMuted : colors.foreground,
            fontSize: 13,
            lineHeight: 18,
            textDecorationLine: muted ? "line-through" : "none",
          }}
        >
          {ticket.title}
        </Text>
        {ticket.status === "working" && ticket.stage && ticket.stageSince ? (
          <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 17 }}>
            {m.stageStarted(ticket.stage)}
            <When colors={colors} iso={ticket.stageSince} now={now} />
          </Text>
        ) : null}
        {ticket.status === "working" && ticket.workingSince ? (
          <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 17 }}>
            {narrow ? m.startedWorking : m.workingSince}
            <When colors={colors} iso={ticket.workingSince} now={now} />
          </Text>
        ) : null}
        {ticket.waitingFor ? (
          <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 17 }}>{m.waitsFor(shortTitle(ticket.waitingFor.title))}</Text>
        ) : null}
        {ticket.note ? <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 17 }}>{ticket.note}</Text> : null}
      </View>
      {/* Fixed slots so the Package icon and estimates line up down the list, whether or not a row has deliverables; they're listed in its dialog. The estimate slot fits "45m" up to "9h 45m"; longer ones grow rather than clip. */}
      <View accessibilityLabel={deliverables ? m.hasDeliverables(deliverables) : undefined} style={{ width: 12, height: 18, justifyContent: "center" }}>
        {deliverables ? <Icon name="Package" size={12} color={colors.foregroundMuted} /> : null}
      </View>
      <Text
        style={{ minWidth: 44, flexShrink: 0, textAlign: "right", color: colors.foregroundMuted, fontSize: 12, lineHeight: 18, fontVariant: ["tabular-nums"] }}
      >
        {formatClientMinutes(locale, ticket.estimateMin)}
      </Text>
      {narrow ? null : (
        <View style={{ paddingTop: 2 }}>
          <Icon name="ChevronRight" size={14} color={colors.foregroundMuted} />
        </View>
      )}
    </PressableRow>
  );
}

function StatusIcon({ colors, status, liveness, waiting }: { colors: Colors; status: TicketStatus; liveness: Liveness; waiting: boolean }) {
  const { messages: m } = useProgressLanguage();
  if (waiting) return <StillDot color={colors.foregroundMuted} label={m.waiting} size={14} />;
  switch (status) {
    case "done":
      return <Icon name="Check" size={14} color={colors.statusSuccess} />;
    case "working":
      return <WorkingIcon liveness={liveness} accent={colors.accent} warning={colors.statusWarning} size={14} />;
    case "blocked":
      return <Icon name="Ban" size={14} color={colors.statusDanger} />;
    case "skipped":
      return <Icon name="CircleSlash" size={14} color={colors.foregroundMuted} />;
    default:
      // Every step still ahead gets the same dot; "Waits for" says which ones are held up.
      return <StillDot color={colors.foregroundMuted} label={m.waiting} size={14} />;
  }
}
