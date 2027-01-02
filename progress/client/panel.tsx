import { type PluginWorkspacePanelProps, useRpc, useWorkspace } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { ClearedTickets } from "./cleared";
import { DeliverablesList } from "./deliverables";
import { LauncherBanner, SkillBanner, useToolsState } from "./launcher";
import { WhatsNewBanner } from "./whats-new";
import { HistoryRow } from "./history";
import { AnsweredQuestionsList, QuestionsSection } from "./questions";
import { WorkingIcon } from "./spinner";
import { IconSwap, PressScale, Presence, StaggerRoot, nativeDriver } from "./motion";
import { SectionTitle } from "./section-title";
import { raised } from "./surfaces";
import { unbroken, useNow, When } from "./when";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Animated, Platform, ScrollView, Text, View } from "react-native";
import {
  type Cleared,
  livenessOf,
  standing,
  statusLineState,
  type Dashboard,
  type FileIssue,
  type Liveness,
  type ProgressSegment,
  type StuckItem,
} from "../shared/dashboard";
import type { Levels } from "../shared/levels";
import { unsent } from "../shared/questions";
import { deliverableSections } from "../shared/deliverables";
import { buildTree, findUnit, type LogLine, lineCount, type Unit } from "../shared/units";
import { minutesSince } from "../shared/format";
import { clientHeadline, formatClientMinutes, formatClientWorkDone } from "./i18n";
import { markPanelOpened } from "../shared/rpc";
import { useDashboard } from "./dashboard-query";
import { TicketDialogs } from "./ticket-dialog";
import { StackedDialog } from "./dialog-stack";
import { LogList } from "./log";
import { lineAttachment, useSidebarOpener } from "./attachments";
import { TabStrip } from "./tabs";
import { Fold, UnitList, unitLiveness } from "./units";
import { notePanelOpened } from "./panel-opened";
import { NARROW_MAX, NarrowProvider, useNarrow } from "./narrow";
import { errorText } from "./errors";
import { useProgressLanguage } from "./language";

type Colors = PluginWorkspacePanelProps["theme"]["colors"];

const mono = () => (Platform.OS === "ios" ? "Menlo" : "monospace");

type PanelProps = PluginWorkspacePanelProps & { openSettings(): void };

export function ProgressPanel(props: PanelProps) {
  return <WorkspaceProgress key={`${props.host.id}:${props.workspaceId}`} {...props} />;
}

function WorkspaceProgress({ theme, workspaceId, host, layout, navigation, openSettings }: PanelProps) {
  const { messages: m } = useProgressLanguage();
  const colors = theme.colors;
  const directory = useWorkspace(workspaceId, (workspace) => workspace.directory);
  // Paseo marks the workspace running while any of its agents is. Since 0.11 a Claude
  // agent waiting on background subagents counts as idle, so those subagents record
  // progress themselves (see the skill).
  const agentRunning = useWorkspace(workspaceId, (workspace) => workspace.status === "running") ?? false;
  const query = useDashboard(host.id, workspaceId, directory);
  const result = query.data ?? null;
  useMarkPanelOpened(workspaceId, directory, Boolean(result?.configured && !result.panelOpened));
  const [narrow, setNarrow] = useState(false);
  // Tasks started from this workspace show even when nothing was recorded in it.
  const shown = Boolean(result && (result.configured || result.levels.tickets.length));

  return (
    <NarrowProvider value={narrow}>
      <ScrollView
        onLayout={(event) => setNarrow(event.nativeEvent.layout.width <= NARROW_MAX)}
        style={{ flex: 1, backgroundColor: colors.surface0 }}
        contentContainerStyle={{ paddingBottom: 16 }}
      >
        {query.isPending ? <ActivityIndicator color={colors.foregroundMuted} accessibilityLabel={m.loadingProgress} style={{ padding: 12 }} /> : null}
        {query.error ? (
          <Text accessibilityRole="alert" selectable style={{ color: colors.statusDanger, fontSize: 12, lineHeight: 18, padding: 12 }}>
            {m.readProgressError(errorText(query.error, m.unknownError))}
          </Text>
        ) : null}
        <WhatsNewBanner colors={colors} host={host} />
        <LauncherBanner colors={colors} host={host} />
        <SkillBanner colors={colors} host={host} />
        {/* Fades in like the dashboard's sections instead of popping in after the spinner. */}
        <Presence show={Boolean(result && !shown)}>
          {result && !shown ? <EmptyState colors={colors} hostId={host.id} file={result.file} openSettings={openSettings} /> : null}
        </Presence>
        {/* Keyed by run: a new run starts with fresh tabs, pages and dialogs. */}
        {result && shown ? (
          <DashboardView
            key={result.dashboard.run?.startedAt ?? "none"}
            colors={colors}
            openSettings={openSettings}
            hostId={host.id}
            dashboard={result.dashboard}
            cleared={result.cleared}
            levels={result.levels}
            agentRunning={agentRunning}
            compact={layout.compact}
            workspaceId={workspaceId}
            workspaceDirectory={result.root}
            file={result.file}
            navigation={navigation}
          />
        ) : null}
        {result?.inRepo && directory ? <HistoryRow colors={colors} workspaceId={workspaceId} directory={directory} savedTo={result.savedTo} /> : null}
      </ScrollView>
    </NarrowProvider>
  );
}

// Once a run exists, opening the panel retires the "Progress" pill for
// this worktree, now and after restarts.
function useMarkPanelOpened(workspaceId: string, directory: string | null, needed: boolean) {
  const mark = useRpc(markPanelOpened);
  const sent = useRef(false);
  useEffect(() => {
    if (!needed || !directory || sent.current) return;
    sent.current = true;
    // Tell the pill only once the file exists, so its next poll agrees.
    mark({ workspaceId, workspaceDirectory: directory })
      .then(() => notePanelOpened(workspaceId))
      .catch(() => {
        sent.current = false;
      });
  }, [needed, directory, workspaceId, mark]);
}

// Optical: the 24px button centers on a 20 to 21px title line.
function SettingsButton({ colors, onPress }: { colors: Colors; onPress(): void }) {
  const { messages: m } = useProgressLanguage();
  return (
    <PressScale
      accessibilityRole="button"
      accessibilityLabel={m.openSettings}
      hitSlop={6}
      outerStyle={{ marginVertical: -2 }}
      onPress={onPress}
      style={({ pressed, hovered }) => ({ padding: 4, borderRadius: 4, backgroundColor: pressed ? colors.border : hovered ? colors.surface1 : "transparent" })}
    >
      <Icon name="Settings" size={16} color={colors.foregroundMuted} />
    </PressScale>
  );
}

function EmptyState({ colors, hostId, file, openSettings }: { colors: Colors; hostId: string; file: string; openSettings(): void }) {
  const { messages: m } = useProgressLanguage();
  const tools = useToolsState(hostId);
  return (
    <View style={{ padding: 12, paddingTop: 20, gap: 10 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Icon name="ListChecks" size={18} color={colors.foregroundMuted} />
        <Text accessibilityRole="header" style={{ color: colors.foreground, fontSize: 14, lineHeight: 20, fontWeight: "500" }}>
          {m.noProgress}
        </Text>
        <View style={{ flex: 1 }} />
        <SettingsButton colors={colors} onPress={openSettings} />
      </View>
      {tools === "on" ? (
        <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>{m.emptyIntroTools}</Text>
      ) : (
        <>
          <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>
            {m.emptyIntro[0]}
            <Text style={{ color: colors.foreground }}>paseo-progress</Text>
            {m.emptyIntro[1]}
          </Text>
          <View style={{ backgroundColor: colors.surface1, borderRadius: 6, padding: 10 }}>
            <Text selectable style={{ color: colors.foreground, fontFamily: mono(), fontSize: 12, lineHeight: 18 }}>
              {`paseo-progress start "Build the export feature"\npaseo-progress ticket add "Ticket 01: Export button" --estimate 60`}
            </Text>
          </View>
        </>
      )}
      {/* The other way to start, next to the command it replaces. */}
      {tools === "off" ? (
        <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>
          <Text style={{ color: colors.foreground, fontWeight: "600" }}>{m.toolsNote[0]}</Text> {m.toolsNote[1]}
        </Text>
      ) : null}
      {/* So people know nothing lands in the repo. */}
      <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>
        {m.savedOutside[0]}
        <Text selectable style={{ color: colors.foreground }}>
          {file}
        </Text>
        {m.savedOutside[1]}
      </Text>
    </View>
  );
}

// A 12px icon hung beside 12/18 text. Top-aligned with an optical nudge so the
// icon stays on the first line when the text wraps.
function StatusLine({ icon, children }: { icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <View style={{ flexDirection: "row", gap: 6 }}>
      <View style={{ paddingTop: 3 }}>{icon}</View>
      <View style={{ flex: 1, minWidth: 0 }}>{children}</View>
    </View>
  );
}

const WIDE_MIN = 760;

function DashboardView({
  colors,
  hostId,
  dashboard,
  cleared,
  levels,
  agentRunning,
  compact,
  workspaceId,
  workspaceDirectory,
  file,
  navigation,
  openSettings,
}: {
  openSettings(): void;
  colors: Colors;
  hostId: string;
  dashboard: Dashboard;
  cleared: Cleared;
  levels: Levels;
  agentRunning: boolean;
  compact: boolean;
  workspaceId: string;
  workspaceDirectory: string;
  file: string;
  navigation: PluginWorkspacePanelProps["navigation"];
}) {
  const { messages: m, locale } = useProgressLanguage();
  const tree = useMemo(() => buildTree(workspaceDirectory, dashboard, levels), [workspaceDirectory, dashboard, levels]);
  const headline = clientHeadline(locale, tree, dashboard.run?.itemLabel, cleared);
  // Once finished tickets were cleared, those left are no measure of the work.
  const showsShare = tree.progress.totalMin > 0 && !standing(dashboard.tickets, cleared);
  const now = useNow(15_000);
  const lines = tree.log.length + lineCount(tree.units);
  const boards = [{ root: workspaceDirectory, dashboard }, ...levels.boards];
  const answered = boards.filter((board) => board.dashboard.questions.answered.length);
  const delivered = deliverableSections(boards, levels.folded);
  const hasHistory = lines + answered.length + delivered.length > 0;
  const liveness = livenessOf(dashboard, agentRunning || tree.units.some((unit) => unit.running));
  const statusLine = statusLineState(dashboard, liveness);
  // Two columns when opened as a wide tab; one in the narrow Explorer pane.
  const [wide, setWide] = useState(false);
  const attachmentContext = { workspaceId, workspaceDirectory, navigation };
  const sidebar = useSidebarOpener(attachmentContext);
  const [openTicket, setOpenTicket] = useState<string | null>(null);
  const openUnit = openTicket ? findUnit(tree.units, openTicket) : undefined;
  // The Activity line that is open.
  const [openLine, setOpenLine] = useState<{ line: LogLine; unitKey?: string } | null>(null);
  const dialogTree = { units: tree.units, boards, liveness: (unit: Unit) => unitLiveness(unit, agentRunning) };
  // Questions of other worktrees are asked and answered on their own board.
  const asking = boards.filter(({ dashboard: { questions } }) => questions.open.length || questions.answered.some((question) => unsent(question).length));
  return (
    <StaggerRoot>
      <Presence show order={0}>
        <View style={{ paddingHorizontal: 12, paddingTop: 12, paddingBottom: 10, gap: 4, borderBottomWidth: 1, borderBottomColor: colors.border }}>
          <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
            <Text accessibilityRole="header" style={{ flex: 1, color: colors.foreground, fontSize: 15, lineHeight: 21, fontWeight: "600" }}>
              {dashboard.run?.title ?? (levels.boards.length ? m.tasksFromHere : "Progress")}
            </Text>
            <SettingsButton colors={colors} onPress={openSettings} />
          </View>
          {dashboard.run?.subtitle ? <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>{dashboard.run.subtitle}</Text> : null}
          {headline.length ? (
            <Text accessibilityLiveRegion="polite" style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>
              {headline.map((part, index) => (
                <Text key={part.text} style={part.tone === "danger" ? { color: colors.statusDanger } : undefined}>
                  {index ? m.listSeparator : ""}
                  {part.text}
                </Text>
              ))}
            </Text>
          ) : null}
          {dashboard.run?.finished || dashboard.ticker ? (
            <StatusLine
              icon={
                <IconSwap swapKey={statusLine} size={12}>
                  {statusLine === "finished" || statusLine === "settled" ? (
                    <Icon name="CircleCheck" size={12} color={colors.statusSuccess} />
                  ) : (
                    <WorkingIcon liveness={statusLine} accent={colors.accent} warning={colors.statusWarning} />
                  )}
                </IconSwap>
              }
            >
              {dashboard.run?.finished ? (
                <>
                  <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>
                    <Text style={{ color: colors.statusSuccess, fontWeight: "600" }}>{m.finished}</Text>{" "}
                    <When colors={colors} iso={dashboard.run.finished.at} now={now} />
                  </Text>
                  <Text style={{ color: colors.foreground, fontSize: 12, lineHeight: 18 }}>{dashboard.run.finished.outcome}</Text>
                </>
              ) : (
                <Text accessibilityLiveRegion="polite" style={{ color: colors.foreground, fontSize: 12, lineHeight: 18 }}>
                  {dashboard.ticker!.text}
                </Text>
              )}
            </StatusLine>
          ) : null}
          {/* A finished run takes no more updates, so its finish time already says this. */}
          {tree.updatedAt && !dashboard.run?.finished ? (
            <StatusLine icon={<Icon name="Clock" size={12} color={colors.foregroundMuted} />}>
              <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>
                {m.lastUpdated}
                <When colors={colors} iso={tree.updatedAt} now={now} />
              </Text>
            </StatusLine>
          ) : null}
        </View>
      </Presence>
      <Presence show={Boolean(liveness === "stalled" && dashboard.updatedAt)} order={1}>
        {liveness === "stalled" && dashboard.updatedAt ? (
          <View
            accessibilityRole="alert"
            style={{
              flexDirection: "row",
              gap: 8,
              margin: 12,
              marginBottom: 0,
              padding: 10,
              borderWidth: 1,
              borderColor: colors.statusWarning,
              borderRadius: 6,
            }}
          >
            {/* Optical: centers the 14px icon on the first 18px line. */}
            <View style={{ paddingTop: 2 }}>
              <Icon name="TriangleAlert" size={14} color={colors.statusWarning} />
            </View>
            <Text style={{ flex: 1, color: colors.statusWarning, fontSize: 12, lineHeight: 18 }}>
              {m.staleWarning(unbroken(formatClientMinutes(locale, minutesSince(dashboard.updatedAt, now))))}
            </Text>
          </View>
        ) : null}
      </Presence>
      <Presence show={Boolean(dashboard.issues.length)} order={1}>
        {dashboard.issues.length ? <IssuesNotice colors={colors} issues={dashboard.issues} file={file} /> : null}
      </Presence>
      <Presence show={showsShare} order={2}>
        {showsShare ? <ProgressBar colors={colors} progress={tree.progress} liveness={liveness} /> : null}
      </Presence>
      <View
        onLayout={(event) => setWide(event.nativeEvent.layout.width >= WIDE_MIN)}
        style={{ flexDirection: wide ? "row" : "column", alignItems: "flex-start" }}
      >
        <View style={{ flex: wide ? 3 : undefined, alignSelf: "stretch", minWidth: 0 }}>
          {asking.map((board) => (
            <Presence key={board.root} show order={3}>
              <QuestionsSection
                colors={colors}
                questions={board.dashboard.questions.open}
                answered={board.dashboard.questions.answered}
                from={board.root === workspaceDirectory ? undefined : board.dashboard.run?.title}
                now={now}
                context={{ ...attachmentContext, workspaceDirectory: board.root }}
              />
            </Presence>
          ))}
          <Presence show={tree.stuck.live.length + tree.stuck.abandoned.length > 0} order={3}>
            {tree.stuck.live.length + tree.stuck.abandoned.length ? (
              <StuckSection colors={colors} workspaceId={workspaceId} items={tree.stuck.live} abandoned={tree.stuck.abandoned} now={now} />
            ) : null}
          </Presence>
          <Presence show order={4}>
            <Card colors={colors} icon="ListChecks" title={m.itemHeading(dashboard.run?.itemLabel ?? "Ticket")}>
              {tree.units.length === 0 ? (
                <Text
                  style={{
                    color: colors.foregroundMuted,
                    fontSize: 12,
                    lineHeight: 18,
                    paddingHorizontal: 10,
                    paddingVertical: 8,
                    borderTopWidth: 1,
                    borderTopColor: colors.border,
                  }}
                >
                  {m.noItems(dashboard.run?.itemLabel ?? "Ticket")}
                </Text>
              ) : (
                <UnitList colors={colors} units={tree.units} workspaceId={workspaceId} workspaceRunning={agentRunning} now={now} onOpen={setOpenTicket} />
              )}
              <ClearedTickets
                colors={colors}
                hostId={hostId}
                workspaceId={workspaceId}
                workspaceDirectory={workspaceDirectory}
                cleared={cleared}
                compact={compact}
                navigation={navigation}
                now={now}
              />
              <TicketDialogs
                colors={colors}
                openKey={openTicket}
                unit={openUnit}
                onClose={() => setOpenTicket(null)}
                now={now}
                liveness={openUnit ? unitLiveness(openUnit, agentRunning) : liveness}
                compact={compact}
                context={attachmentContext}
                tree={dialogTree}
              />
              <StackedDialog
                colors={colors}
                root={openLine ? { kind: "entry", ...openLine, board: openLine.line.board } : null}
                onClose={() => setOpenLine(null)}
                tree={dialogTree}
                now={now}
                liveness={liveness}
                compact={compact}
                context={attachmentContext}
              />
            </Card>
          </Presence>
        </View>
        <View style={{ flex: wide ? 2 : undefined, alignSelf: "stretch", minWidth: 0 }}>
          <Presence show={hasHistory} order={5}>
            {hasHistory ? (
              <HistoryCard
                colors={colors}
                workspaceId={workspaceId}
                tabs={[
                  {
                    id: "activity",
                    label: m.activity,
                    icon: "Activity",
                    count: lines,
                    empty: m.noActivity,
                    content: (
                      <LogList
                        colors={colors}
                        place={workspaceId}
                        lines={tree.log}
                        units={tree.units}
                        now={now}
                        onOpenLine={(line, unit, event) => {
                          const file = lineAttachment(line);
                          if (!file || !sidebar.open(file, line.board, event)) setOpenLine({ line, unitKey: unit?.key });
                        }}
                        onOpenTicket={(unit) => setOpenTicket(unit.key)}
                      />
                    ),
                  },
                  {
                    id: "answered",
                    label: m.answered,
                    icon: "CircleCheck",
                    count: answered.reduce((sum, board) => sum + board.dashboard.questions.answered.length, 0),
                    empty: m.noAnswers,
                    content: (
                      <PerBoard colors={colors} own={workspaceDirectory} boards={answered}>
                        {(board) => (
                          <AnsweredQuestionsList
                            colors={colors}
                            questions={board.dashboard.questions.answered}
                            now={now}
                            context={{ ...attachmentContext, workspaceDirectory: board.root }}
                          />
                        )}
                      </PerBoard>
                    ),
                  },
                  {
                    id: "deliverables",
                    label: m.deliverables,
                    icon: "Package",
                    // The rows at the top: what is folded under them is not counted.
                    count: delivered.reduce((sum, section) => sum + section.nodes.length, 0),
                    empty: m.noDeliverables,
                    content: (
                      <PerBoard colors={colors} own={workspaceDirectory} boards={delivered}>
                        {(section) => (
                          <DeliverablesList
                            colors={colors}
                            nodes={section.nodes}
                            now={now}
                            workspaceId={workspaceId}
                            navigation={navigation}
                            onOpenTask={(unit) => setOpenTicket(unit)}
                          />
                        )}
                      </PerBoard>
                    ),
                  },
                ]}
              />
            ) : null}
          </Presence>
        </View>
      </View>
    </StaggerRoot>
  );
}

// One list for each board, because files are opened and answers sent through the
// board they are on. Those of other worktrees are headed by their task.
function PerBoard<Shown extends Levels["boards"][number]>({
  colors,
  own,
  boards,
  children,
}: {
  colors: Colors;
  own: string;
  boards: Shown[];
  children(board: Shown): React.ReactNode;
}) {
  return (
    <>
      {boards.map((board, index) => (
        <View key={board.root} style={{ borderTopWidth: index ? 1 : 0, borderTopColor: colors.border }}>
          {board.root === own ? null : (
            <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 17, fontWeight: "600", paddingHorizontal: 10, paddingTop: 8 }}>
              {board.dashboard.run?.title}
            </Text>
          )}
          {children(board)}
        </View>
      ))}
    </>
  );
}

type HistoryTab = "activity" | "answered" | "deliverables";
type HistoryTabEntry = { id: HistoryTab; label: string; icon: string; count: number; empty: string; content: React.ReactNode };
// Below this width the tab icons drop, so all three labels fit in the Explorer pane.
const TAB_ICONS_MIN = 370;

// The tab chosen per workspace, kept for the app session so reopening the
// panel shows the same one.
const historyTabs = new Map<string, HistoryTab>();

// Activity, answered questions and deliverables share one card: they're rarely wanted at once.
function HistoryCard({ colors, workspaceId, tabs }: { colors: Colors; workspaceId: string; tabs: HistoryTabEntry[] }) {
  const [tab, setTab] = useState<HistoryTab>(() => historyTabs.get(workspaceId) ?? "activity");
  const [showIcons, setShowIcons] = useState(true);
  const narrow = useNarrow();
  const choose = (next: HistoryTab) => {
    historyTabs.set(workspaceId, next);
    setTab(next);
  };
  const current = tabs.find((entry) => entry.id === tab) ?? tabs[0];
  return (
    <View
      onLayout={(event) => setShowIcons(event.nativeEvent.layout.width >= TAB_ICONS_MIN)}
      style={{ margin: 12, marginBottom: 0, ...raised(colors), borderRadius: 6, overflow: "hidden" }}
    >
      <TabStrip
        colors={colors}
        narrow={narrow}
        tabs={tabs.map((entry) => ({ ...entry, icon: showIcons ? entry.icon : null }))}
        selected={current.id}
        onSelect={choose}
        style={{ paddingHorizontal: narrow ? 8 : 10 }}
      />
      {current.count === 0 ? (
        <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 18, paddingHorizontal: 10, paddingVertical: 8 }}>{current.empty}</Text>
      ) : (
        current.content
      )}
    </View>
  );
}

// Small and non-blocking: the rest of the dashboard still renders.
function IssuesNotice({ colors, issues, file }: { colors: Colors; issues: FileIssue[]; file: string }) {
  const { messages: m } = useProgressLanguage();
  const shown = issues.slice(0, 5);
  return (
    <View style={{ flexDirection: "row", gap: 8, margin: 12, marginBottom: 0, padding: 8, borderRadius: 6, backgroundColor: colors.surface1 }}>
      <View style={{ paddingTop: 1.5 }}>
        <Icon name="FileWarning" size={14} color={colors.statusWarning} />
      </View>
      <Text selectable style={{ flex: 1, color: colors.foregroundMuted, fontSize: 12, lineHeight: 17 }}>
        {m.skippedLines(issues.length, file)}
        {m.issueList(
          shown.map((issue) => m.issueLine(issue.line, issue.reason)),
          issues.length - shown.length,
        )}
      </Text>
    </View>
  );
}

function Card({ colors, icon, title, children }: { colors: Colors; icon: string; title: string; children: React.ReactNode }) {
  return (
    <View style={{ margin: 12, marginBottom: 0, ...raised(colors), borderRadius: 6, overflow: "hidden" }}>
      <SectionTitle colors={colors} icon={icon} title={title} />
      {children}
    </View>
  );
}

function ProgressBar({ colors, progress, liveness }: { colors: Colors; progress: Dashboard["progress"]; liveness: Liveness }) {
  const { messages: m, locale } = useProgressLanguage();
  const narrow = useNarrow();
  return (
    <View style={{ paddingHorizontal: 12, paddingTop: 12, paddingBottom: 12, gap: 8, borderBottomWidth: 1, borderBottomColor: colors.border }}>
      <View style={{ flexDirection: "row", alignItems: "baseline", gap: 8 }}>
        <Text style={{ flex: 1, color: colors.foregroundMuted, fontSize: 13, lineHeight: 18 }}>
          <Text style={{ color: colors.foreground, fontWeight: "600" }}>{progress.percent}%</Text> {narrow ? m.workDoneShort : m.workDoneLong}
        </Text>
        <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>
          {formatClientWorkDone(locale, progress.doneMin, progress.totalMin, progress.tookMin)}
        </Text>
      </View>
      <View
        accessibilityRole="progressbar"
        accessibilityValue={{ min: 0, max: 100, now: progress.percent }}
        style={{ flexDirection: "row", gap: 2, height: 8, borderRadius: 4, overflow: "hidden" }}
      >
        {progress.segments.map((segment) => (
          <Segment key={segment.id} colors={colors} segment={segment} liveness={liveness} />
        ))}
      </View>
    </View>
  );
}

function Segment({ colors, segment, liveness }: { colors: Colors; segment: ProgressSegment; liveness: Liveness }) {
  const working = segment.status === "working";
  const color =
    segment.status === "done"
      ? colors.accent
      : working
        ? colors.accent
        : segment.status === "blocked" && !segment.waiting
          ? colors.statusDanger
          : colors.surface2;
  return (
    <View style={{ flex: segment.estimateMin, backgroundColor: color, opacity: working ? 0.45 : 1, overflow: "hidden" }}>
      {working && liveness === "running" ? <Shimmer /> : null}
    </View>
  );
}

function Shimmer() {
  const value = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(value, { toValue: 1, duration: 900, useNativeDriver: nativeDriver() }),
        Animated.timing(value, { toValue: 0, duration: 900, useNativeDriver: nativeDriver() }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [value]);
  return <Animated.View style={{ flex: 1, backgroundColor: "#ffffff", opacity: value.interpolate({ inputRange: [0, 1], outputRange: [0, 0.35] }) }} />;
}

const STUCK_ICON: Record<StuckItem["kind"], string> = { blocked: "Ban", overdue: "Hourglass", manual: "Flag" };

// What closed agents left stuck folds into one line: nobody will clear it, and
// it would push what can be helped off the screen.
function StuckSection({
  colors,
  workspaceId,
  items,
  abandoned,
  now,
}: {
  colors: Colors;
  workspaceId: string;
  items: StuckItem[];
  abandoned: StuckItem[];
  now: number;
}) {
  const { messages: m } = useProgressLanguage();
  const row = (item: StuckItem) => <StuckRow key={item.key} colors={colors} item={item} now={now} />;
  return (
    <View style={{ margin: 12, marginBottom: 0, borderWidth: 1, borderColor: colors.statusDanger, borderRadius: 6, overflow: "hidden" }}>
      <SectionTitle colors={colors} icon="OctagonAlert" title={m.stuck} color={colors.statusDanger} />
      {items.map(row)}
      {abandoned.length > 1 ? (
        <Fold
          colors={colors}
          id={`${workspaceId} stuck`}
          icon="Archive"
          iconColor={colors.foregroundMuted}
          label={m.leftOpen(abandoned.length)}
          estimateMin={0}
        >
          {abandoned.map(row)}
        </Fold>
      ) : (
        abandoned.map(row)
      )}
    </View>
  );
}

function StuckRow({ colors, item, now }: { colors: Colors; item: StuckItem; now: number }) {
  const { messages: m, locale } = useProgressLanguage();
  const narrow = useNarrow();
  return (
    <View style={{ flexDirection: "row", gap: 8, paddingHorizontal: 10, paddingVertical: 8, borderTopWidth: 1, borderTopColor: colors.border }}>
      {/* Optical: centers the 14px icon on the 18px title line. */}
      <View style={{ paddingTop: 2 }}>
        <Icon name={STUCK_ICON[item.kind]} size={14} color={colors.statusDanger} />
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text style={{ color: colors.foreground, fontSize: 13, lineHeight: 18 }}>{item.title}</Text>
        <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 17 }}>
          {item.kind === "overdue" ? m.overdueUpdate(unbroken(formatClientMinutes(locale, item.estimateMin))) : null}
          {item.kind === "blocked" ? m.blockedSince(item.note, narrow) : null}
          {item.kind === "manual" ? `${item.ticketId ? `${item.reason}${m.sentenceBreak}` : ""}${m.flagged}` : null}
          <When colors={colors} iso={item.since} now={now} />
        </Text>
      </View>
    </View>
  );
}
