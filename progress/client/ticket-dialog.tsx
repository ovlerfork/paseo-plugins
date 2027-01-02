import { type PluginWorkspacePanelProps, useAgent, useWorkspace } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import React, { useRef, useState } from "react";
import { type GestureResponderEvent, Text, View } from "react-native";
import type { Dashboard, Liveness, Ticket } from "../shared/dashboard";
import { answerLabel } from "../shared/questions";
import { formatClientMinutes, formatClientTimeOfDay, formatClientWorkDone, timelineLabel } from "./i18n";
import { onBoard } from "../shared/levels";
import { lineCount, type LogLine, type Unit } from "../shared/units";
import { type Link, ticketStory, type TimelineStep } from "../shared/ticket-story";
import { type Attachment, AttachmentList, deliverableAttachment, ticketSourceAttachment } from "./attachments";
import { type DialogTree, StackedDialog } from "./dialog-stack";
import { LogList } from "./log";
import { IconSwap } from "./motion";
import { QuestionState } from "./questions";
import { PressableRow } from "./row";
import { StillDot, WorkingIcon } from "./spinner";
import { StatusBadge } from "./status-badge";
import { type TabEntry, TabStrip } from "./tabs";
import { TimeBar } from "./time-bar";
import { WriteUp } from "./write-up";
import { useProgressLanguage } from "./language";

type Colors = PluginWorkspacePanelProps["theme"]["colors"];
type AttachmentContext = { workspaceId: string; workspaceDirectory: string; navigation?: PluginWorkspacePanelProps["navigation"] };

// A ticket's story, opened from its row: where its time went, and what came out
// of it. Its questions and previews open in the same dialog (see StackedDialog).
// Everything in it is read from the board the ticket is on.
export function TicketDialogs({
  colors,
  openKey,
  unit,
  onClose,
  now,
  liveness,
  compact,
  context,
  tree,
}: {
  // The whole list, so an Activity line can be followed to another ticket.
  tree?: DialogTree;
  colors: Colors;
  openKey: string | null;
  // The ticket of `openKey`, undefined once it is gone.
  unit: Unit | undefined;
  onClose(): void;
  now: number;
  liveness: Liveness;
  compact: boolean;
  context: AttachmentContext;
}) {
  // The dialog keeps drawing its content while it fades out.
  const last = useRef<Unit | undefined>(undefined);
  if (openKey) last.current = unit;
  const shown = last.current;
  return (
    <StackedDialog
      colors={colors}
      root={openKey ? { kind: "ticket", id: unit?.ticket.id ?? "" } : null}
      onClose={onClose}
      questions={shown ? [...shown.dashboard.questions.open, ...shown.dashboard.questions.answered] : []}
      dashboard={shown?.dashboard}
      unit={shown}
      tree={tree}
      now={now}
      liveness={liveness}
      compact={compact}
      context={{ ...context, workspaceDirectory: shown?.board ?? context.workspaceDirectory }}
    />
  );
}

export function TicketStoryView({
  colors,
  dashboard,
  ticket,
  unit,
  now,
  liveness,
  compact,
  context,
  onOpenAttachment,
  onOpenQuestion,
  onOpenAgent,
  onOpenWorkspace,
  onOpenLine,
  onOpenTicket,
}: {
  onOpenLine(line: LogLine, unit?: Unit, event?: GestureResponderEvent): void;
  onOpenTicket(unit: Unit): void;
  colors: Colors;
  dashboard: Dashboard;
  ticket: Ticket;
  unit?: Unit;
  now: number;
  liveness: Liveness;
  // Paseo's phone-sized layout.
  compact: boolean;
  context: AttachmentContext;
  onOpenAttachment(attachment: Attachment, group: Attachment[], event?: GestureResponderEvent): boolean | void;
  onOpenQuestion(id: string): void;
  // Undefined where Paseo can't navigate to an agent.
  onOpenAgent?(agentId: string): void;
  onOpenWorkspace?(workspaceId: string): void;
}) {
  const { messages: m, locale } = useProgressLanguage();
  const story = ticketStory(
    ticket,
    {
      deliverables: dashboard.deliverables,
      questions: [...dashboard.questions.open, ...dashboard.questions.answered].sort((a, b) => Date.parse(a.askedAt) - Date.parse(b.askedAt)),
      activity: [...dashboard.activity].reverse(),
    },
    now,
  );
  const over = story.workedMin - ticket.estimateMin >= 1;
  const byTime = [...story.questions, ...(unit?.parts.length ? [] : story.activity)].some((item) => item.link === "by-time");
  const source = ticketSourceAttachment(ticket);
  // The ticker is run-wide: it's about this ticket when this ticket's agent set
  // it, or, without agents to go by, when this is the only ticket working.
  const ticker =
    dashboard.ticker &&
    ticket.status === "working" &&
    (dashboard.ticker.by ? dashboard.ticker.by === ticket.agentId : dashboard.tickets.filter((candidate) => candidate.status === "working").length === 1)
      ? dashboard.ticker.text
      : null;
  // What the badge doesn't say: the stage it's in, or what it waits for.
  const detail = ticket.waitingFor ? m.waitingDetail(ticket.waitingFor.id, ticket.waitingFor.title) : ticket.status === "working" ? ticket.stage : undefined;
  const timeline = story.timeline.map((step, index) => {
    const last = index === story.timeline.length - 1;
    // A current "Blocked" that's only waiting on another ticket reads as waiting, in the calm color.
    const shown =
      last && ticket.waitingFor && step.status === "blocked" ? { ...step, label: { kind: "waiting" as const, id: ticket.waitingFor.id }, waiting: true } : step;
    return <TimelineRow key={`${step.at}-${index}`} colors={colors} step={shown} last={last} now={now} liveness={liveness} />;
  });
  // Only tabs with something in them; the write-up leads when there is one.
  const tabs: Array<TabEntry<StoryTab> & { content: React.ReactNode }> = [
    ...(source
      ? [
          {
            id: "write-up" as const,
            label: m.writeUp,
            icon: "FileText",
            content: (
              <WriteUp
                colors={colors}
                source={source}
                workspaceId={context.workspaceId}
                workspaceDirectory={context.workspaceDirectory}
                onOpen={onOpenAttachment}
              />
            ),
          },
        ]
      : []),
    { id: "timeline", label: m.timeline, icon: "History", count: story.timeline.length, content: <View>{timeline}</View> },
    ...(unit?.parts.length
      ? [
          {
            id: "activity" as const,
            label: m.activity,
            icon: "Activity",
            count: lineCount([unit]),
            content: (
              <LogList
                colors={colors}
                place={`dialog ${unit.key}`}
                lines={unit.log}
                units={unit.parts}
                unit={unit}
                now={now}
                onOpenLine={onOpenLine}
                onOpenTicket={onOpenTicket}
              />
            ),
          },
        ]
      : story.activity.length
        ? [
            {
              id: "activity" as const,
              label: m.activity,
              icon: "Activity",
              count: story.activity.length,
              content: (
                <View>
                  {story.activity.map((entry) => (
                    <PressableRow
                      key={entry.id}
                      colors={colors}
                      onSurface1
                      accessibilityRole="button"
                      accessibilityLabel={m.openItem(entry.text)}
                      onPress={() =>
                        onOpenLine(
                          {
                            kind: "activity",
                            key: onBoard(context.workspaceDirectory, entry.id),
                            id: entry.id,
                            at: entry.at,
                            text: entry.text,
                            board: context.workspaceDirectory,
                            dashboard,
                          },
                          unit,
                        )
                      }
                      style={{ flexDirection: "row", gap: 12, paddingVertical: 4, paddingHorizontal: 4, marginHorizontal: -4, borderRadius: 4 }}
                    >
                      <Text style={{ flex: 1, color: colors.foreground, fontSize: 13, lineHeight: 19 }}>
                        {entry.text}
                        <LinkNote colors={colors} link={entry.link} />
                      </Text>
                      <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 19, fontVariant: ["tabular-nums"] }}>
                        {formatClientTimeOfDay(locale, entry.at, now)}
                      </Text>
                    </PressableRow>
                  ))}
                </View>
              ),
            },
          ]
        : []),
    ...(story.questions.length
      ? [
          {
            id: "questions" as const,
            label: m.questions,
            icon: "MessageCircleQuestion",
            count: story.questions.length,
            content: (
              <View>
                {story.questions.map((question) => {
                  const label = answerLabel(question);
                  return (
                    <PressableRow
                      key={question.id}
                      colors={colors}
                      onSurface1
                      accessibilityRole="button"
                      accessibilityLabel={m.openItem(question.id)}
                      onPress={() => onOpenQuestion(question.id)}
                      style={{ flexDirection: "row", gap: 8, paddingVertical: 4, paddingHorizontal: 4, marginHorizontal: -4, borderRadius: 4 }}
                    >
                      <Text
                        style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 18, fontWeight: "600", fontVariant: ["tabular-nums"], minWidth: 30 }}
                      >
                        {question.id}
                      </Text>
                      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                        <Text style={{ color: colors.foreground, fontSize: 13, lineHeight: 18 }}>
                          {question.title}
                          <LinkNote colors={colors} link={question.link} />
                        </Text>
                        {question.answer ? (
                          <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 17 }}>
                            {m.answered} <Text style={{ color: colors.statusSuccess, fontWeight: "600" }}>{question.answer.choice}</Text>
                            {label ? <Text style={{ color: colors.foreground }}>: {label}</Text> : null}
                          </Text>
                        ) : (
                          <QuestionState colors={colors} question={question} />
                        )}
                      </View>
                      <View style={{ paddingTop: 2 }}>
                        <Icon name="ChevronRight" size={14} color={colors.foregroundMuted} />
                      </View>
                    </PressableRow>
                  );
                })}
              </View>
            ),
          },
        ]
      : []),
    ...(story.deliverables.length
      ? [
          {
            id: "deliverables" as const,
            label: m.deliverables,
            icon: "Package",
            count: story.deliverables.length,
            content: (
              <AttachmentList
                colors={colors}
                attachments={story.deliverables.map(deliverableAttachment)}
                root={context.workspaceDirectory}
                onOpen={onOpenAttachment}
              />
            ),
          },
        ]
      : []),
  ];
  const tabKey = `${context.workspaceDirectory}:${ticket.id}`;
  const [chosen, setChosen] = useState<StoryTab | undefined>(() => storyTabs.get(tabKey));
  const current = tabs.find((entry) => entry.id === chosen) ?? tabs[0];
  const choose = (id: StoryTab) => {
    storyTabs.set(tabKey, id);
    setChosen(id);
  };
  return (
    <View style={{ gap: 20 }}>
      {/* The summary: where it stands, how its time compares to the estimate, and who's on it. */}
      <View style={{ gap: 10 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <StatusBadge colors={colors} status={ticket.status} waiting={Boolean(ticket.waitingFor)} />
          <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, color: colors.foreground, fontSize: 13, lineHeight: 18 }}>
            {detail}
          </Text>
          <Text
            accessibilityLabel={m.workedEstimate(formatClientMinutes(locale, story.workedMin), formatClientMinutes(locale, ticket.estimateMin))}
            style={{ color: over ? colors.statusDanger : colors.foregroundMuted, fontSize: 12, lineHeight: 18, fontVariant: ["tabular-nums"] }}
          >
            {formatClientWorkDone(locale, story.workedMin, ticket.estimateMin)}
          </Text>
        </View>
        <TimeBar colors={colors} workedMin={story.workedMin} estimateMin={ticket.estimateMin} />
        {ticker ? (
          <Text accessibilityLiveRegion="polite" style={{ color: colors.foregroundMuted, fontSize: 13, lineHeight: 19 }}>
            {ticker}
          </Text>
        ) : null}
        {ticket.note ? <Text style={{ color: colors.foreground, fontSize: 13, lineHeight: 19 }}>{ticket.note}</Text> : null}
        {(unit?.owner?.id ?? ticket.agentId) ? <AgentRow colors={colors} agentId={unit?.owner?.id ?? ticket.agentId!} onOpen={onOpenAgent} /> : null}
        {unit?.owner?.workspaceId && unit.owner.workspaceId !== context.workspaceId ? (
          <WorkspaceRow colors={colors} workspaceId={unit.owner.workspaceId} onOpen={onOpenWorkspace} />
        ) : null}
      </View>

      <View style={{ gap: 12 }}>
        {tabs.length > 1 ? <TabStrip colors={colors} tabs={tabs} selected={current.id} onSelect={choose} overflow={compact ? "scroll" : "fit"} /> : null}
        {current.content}
      </View>

      {byTime ? (
        <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 17 }}>{m.byTimeHint(ticket.id, dashboard.run?.itemLabel ?? "Ticket")}</Text>
      ) : null}
    </View>
  );
}

type StoryTab = "write-up" | "timeline" | "activity" | "questions" | "deliverables";
// The tab chosen per ticket, kept for the app session, so coming back from a
// preview or reopening the ticket shows the same one.
const storyTabs = new Map<string, StoryTab>();

// Paseo titles a chat from the first line of its first message, cut at 60
// characters without an ellipsis (create-agent-title.ts); add the one it left off.
const PASEO_TITLE_CUT = 60;
export function agentTitle(raw: string | null, fallback: string): string {
  const title = raw?.trim();
  if (!title) return fallback;
  return title.length === PASEO_TITLE_CUT ? `${title.trimEnd()}…` : title;
}

// Whose ticket it is, by its chat title. Pressing it opens that chat. Shown only while Paseo knows the agent; an archived one
// leaves nothing to open. Its state shows only when it needs the user.
// With `recordedTitle`, one Paseo no longer lists still shows by that name.
export function AgentRow({
  colors,
  agentId,
  recordedTitle,
  onOpen,
}: {
  colors: Colors;
  agentId: string;
  recordedTitle?: string | null;
  onOpen?(agentId: string): void;
}) {
  const { messages: m } = useProgressLanguage();
  const agent = useAgent(agentId, (snapshot) => ({
    title: snapshot.title,
    needsPermission: snapshot.requiresAttention && snapshot.attentionReason === "permission",
    hasError: snapshot.status === "error",
  }));
  if (!agent && !recordedTitle) return null;
  if (!agent) {
    const name = agentTitle(recordedTitle!, m.untitledAgent);
    return <PlaceRow colors={colors} icon="Bot" name={name} alert={null} action="" accessibilityLabel={name} />;
  }
  const title = agentTitle(agent.title, m.untitledAgent);
  const alert = agent.needsPermission ? { text: m.permissionNeeded, danger: false } : agent.hasError ? { text: m.agentError, danger: true } : null;
  return (
    <PlaceRow
      colors={colors}
      icon="Bot"
      name={title}
      alert={alert}
      action={m.openChat}
      accessibilityLabel={m.openAgentChat(title)}
      onPress={onOpen && (() => onOpen(agentId))}
    />
  );
}

// The workspace a ticket is worked on in, when that is another one.
function WorkspaceRow({ colors, workspaceId, onOpen }: { colors: Colors; workspaceId: string; onOpen?(workspaceId: string): void }) {
  const { messages: m } = useProgressLanguage();
  const name = useWorkspace(workspaceId, (workspace) => workspace.title || workspace.name);
  if (!name) return null;
  return (
    <PlaceRow
      colors={colors}
      icon="FolderGit2"
      name={name}
      alert={null}
      action={m.openWorkspace}
      accessibilityLabel={m.openWorkspaceOf(name)}
      onPress={onOpen && (() => onOpen(workspaceId))}
    />
  );
}

// A quiet line in the summary: who's on it or where, and the way there.
export function PlaceRow({
  colors,
  icon,
  name,
  alert,
  action,
  accessibilityLabel,
  onPress,
}: {
  colors: Colors;
  icon: string;
  name: string;
  alert: { text: string; danger: boolean } | null;
  action: string;
  accessibilityLabel: string;
  onPress?(): void;
}) {
  return (
    <PressableRow
      colors={colors}
      onSurface1
      disabled={!onPress}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      onPress={onPress}
      style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingVertical: 3, paddingHorizontal: 6, marginHorizontal: -6, borderRadius: 4 }}
    >
      <Icon name={icon} size={12} color={colors.foregroundMuted} />
      <Text numberOfLines={1} style={{ flexShrink: 1, color: colors.foregroundMuted, fontSize: 12, lineHeight: 17 }}>
        {name}
      </Text>
      {alert ? (
        <Text numberOfLines={1} style={{ flexShrink: 0, color: alert.danger ? colors.statusDanger : colors.statusWarning, fontSize: 12, lineHeight: 17 }}>
          {alert.text}
        </Text>
      ) : null}
      <View style={{ flex: 1 }} />
      {onPress ? (
        <Text numberOfLines={1} style={{ flexShrink: 0, color: colors.foregroundMuted, fontSize: 12, lineHeight: 17, fontWeight: "500" }}>
          {action}
        </Text>
      ) : null}
    </PressableRow>
  );
}

function LinkNote({ colors, link }: { colors: Colors; link: Link }) {
  const { messages: m } = useProgressLanguage();
  return link === "by-time" ? <Text style={{ color: colors.foregroundMuted, opacity: 0.7 }}>{m.byTime}</Text> : null;
}

// The same icons as the ticket rows, so a step reads like the status it was.
// Past stage steps get an accent ringed dot: work that happened, now over.
function Marker({ colors, step }: { colors: Colors; step: TimelineStep & { waiting?: boolean } }) {
  const { messages: m } = useProgressLanguage();
  if (step.waiting || (step.status === "not_started" && step.label.kind !== "added")) return <StillDot color={colors.foregroundMuted} label={m.waiting} />;
  const icon =
    step.label.kind === "added"
      ? { name: "CirclePlus", color: colors.foregroundMuted }
      : step.status === "done"
        ? { name: "CircleCheck", color: colors.statusSuccess }
        : step.status === "blocked"
          ? { name: "Ban", color: colors.statusDanger }
          : step.status === "skipped"
            ? { name: "CircleSlash", color: colors.foregroundMuted }
            : { name: "CircleDot", color: colors.accent };
  return <Icon name={icon.name} size={12} color={icon.color} />;
}

// One line per step: its status icon, what it was, when it began and how long
// it took.
function TimelineRow({
  colors,
  step,
  last,
  now,
  liveness,
}: {
  colors: Colors;
  step: TimelineStep & { waiting?: boolean };
  last: boolean;
  now: number;
  liveness: Liveness;
}) {
  const { messages: m, locale } = useProgressLanguage();
  const current = last && step.minutes !== null;
  const working = current && step.status === "working";
  return (
    <View style={{ paddingVertical: 4, gap: 2 }}>
      {/* Same 14px slot and gap as attachment rows, so text lines up across sections. */}
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <View style={{ width: 14, alignItems: "center" }}>
          <IconSwap swapKey={working ? `working-${liveness}` : step.waiting ? "waiting" : step.status} size={12}>
            {working ? <WorkingIcon liveness={liveness} accent={colors.accent} warning={colors.statusWarning} /> : <Marker colors={colors} step={step} />}
          </IconSwap>
        </View>
        <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, color: colors.foreground, fontSize: 13, lineHeight: 18 }}>
          {timelineLabel(m, step.label)}
        </Text>
        <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 18, fontVariant: ["tabular-nums"] }}>
          {formatClientTimeOfDay(locale, step.at, now)}
        </Text>
        {/* A fixed column, so durations line up down the list. */}
        <Text
          numberOfLines={1}
          style={{
            minWidth: 84,
            textAlign: "right",
            color: current ? colors.foreground : colors.foregroundMuted,
            fontSize: 12,
            lineHeight: 18,
            fontVariant: ["tabular-nums"],
          }}
        >
          {step.minutes !== null ? (current ? m.soFar(formatClientMinutes(locale, step.minutes)) : formatClientMinutes(locale, step.minutes)) : ""}
        </Text>
      </View>
      {step.notes.map((note, index) => (
        <Text key={index} style={{ paddingStart: 20, color: colors.foregroundMuted, fontSize: 12, lineHeight: 17 }}>
          {note}
        </Text>
      ))}
    </View>
  );
}
