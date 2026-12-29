import { type PluginButtonContentProps, useWorkspace } from "@getpaseo/plugin/client";
import { Icon, ScrollView } from "@getpaseo/plugin/client/ui";
import React, { useRef, useState } from "react";
import { Text, View } from "react-native";
import { onBoard } from "../shared/levels";
import { type ForUser, forUser } from "../shared/units";
import { useDashboard } from "./dashboard-query";
import { PressScale } from "./motion";
import { useFileDialog } from "./dialog-stack";
import { AnswerForm } from "./answer";
import { QuestionBackground, QuestionState } from "./questions";
import { errorText } from "./errors";
import { raised, withAlpha } from "./surfaces";
import { useProgressLanguage } from "./language";

type Colors = PluginButtonContentProps["theme"]["colors"];
type Asked = ForUser["questions"][number];

const keyOf = ({ board, question }: Asked) => onBoard(board, question.id);

const TOUCH_TARGET = 44;

// Paseo unmounts the popover when it closes, so reopening comes back to where the user was.
const shownQuestions = new Map<string, string>();

// What the pill opens: the open questions, to answer without leaving the chat,
// and anything stuck.
export function AttentionPopover({ theme, host, layout, workspaceId, close, openPanel }: PluginButtonContentProps & { openPanel(): void }) {
  const { messages: m } = useProgressLanguage();
  const colors = theme.colors;
  // Paseo draws the desktop popover on surface1 and the phone sheet on surface0.
  const onSurface1 = !layout.compact;
  // Pressed with a finger: the phone apps, and any phone-sized screen, browsers included.
  const touch = layout.compact || layout.platform !== "web";
  const directory = useWorkspace(workspaceId, (workspace) => workspace.directory);
  const query = useDashboard(host.id, workspaceId, directory);
  const result = query.data;
  const waiting = result && forUser(result.root, result.dashboard, result.levels);
  return (
    <View style={{ width: layout.compact ? "100%" : 384, flexShrink: 1, minHeight: 0, gap: 8, padding: 12 }}>
      {waiting ? (
        <AttentionList colors={colors} waiting={waiting} workspaceId={workspaceId} root={result!.root} touch={touch} onSurface1={onSurface1} close={close} />
      ) : (
        <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>
          {query.error ? m.readProgressError(errorText(query.error, m.unknownError)) : m.loading}
        </Text>
      )}
      <View style={{ paddingTop: touch ? 12 : 8, borderTopWidth: 1, borderTopColor: colors.border }}>
        {/* A full 44pt touch target on phones; desktop keeps the compact button. */}
        <PressScale
          accessibilityRole="button"
          onPress={() => {
            close();
            openPanel();
          }}
          style={({ pressed }) => ({
            flexDirection: "row",
            justifyContent: "center",
            alignItems: "center",
            gap: touch ? 8 : 6,
            paddingVertical: 6,
            minHeight: touch ? TOUCH_TARGET : undefined,
            borderRadius: touch ? 8 : 4,
            ...raised(colors),
            backgroundColor: onSurface1 ? (pressed ? colors.surface1 : colors.surface2) : pressed ? colors.surface2 : colors.surface1,
          })}
        >
          {/* Beside the chat on desktop; on a phone it opens as its own tab, shown with the tab's icon. */}
          <Icon name={touch ? "ListChecks" : "PanelRight"} size={touch ? 16 : 12} color={colors.foreground} />
          <Text style={{ color: colors.foreground, fontSize: touch ? 15 : 12, lineHeight: touch ? 20 : 16, fontWeight: "600" }}>{m.openProgress}</Text>
        </PressScale>
      </View>
    </View>
  );
}

// Takes the height that is left between what stays in view above and below it.
// Paseo caps the popover, and a phone's sheet, and scrolls neither.
function List({ surface, children }: { surface: string; children: React.ReactNode }) {
  const [moreBelow, setMoreBelow] = useState(false);
  const size = useRef({ viewport: 0, content: 0, offset: 0 });
  const measure = (next: Partial<typeof size.current>) => {
    const s = Object.assign(size.current, next);
    const below = s.offset + s.viewport < s.content - 1;
    if (below !== moreBelow) setMoreBelow(below);
  };
  return (
    <View style={{ position: "relative", flexShrink: 1, minHeight: 0 }}>
      <ScrollView
        style={{ flexGrow: 0, flexShrink: 1 }}
        contentContainerStyle={{ gap: 12 }}
        scrollEventThrottle={16}
        onLayout={(event) => measure({ viewport: event.nativeEvent.layout.height })}
        onContentSizeChange={(_, height) => measure({ content: height })}
        onScroll={(event) => measure({ offset: event.nativeEvent.contentOffset.y })}
      >
        {children}
      </ScrollView>
      {moreBelow ? <BottomFade color={surface} /> : null}
    </View>
  );
}

const FADE_SLICES = 8;

// React Native Web 0.21 has no experimental_backgroundImage, so no single gradient style draws on both desktop and iPad.
function BottomFade({ color }: { color: string }) {
  return (
    <View pointerEvents="none" style={{ position: "absolute", left: 0, right: 0, bottom: 0 }}>
      {Array.from({ length: FADE_SLICES }, (_, i) => (
        <View key={i} style={{ height: 3, backgroundColor: withAlpha(color, (0.9 * i) / (FADE_SLICES - 1)) ?? undefined }} />
      ))}
    </View>
  );
}

export function AttentionList({
  colors,
  waiting,
  workspaceId,
  root,
  touch,
  onSurface1,
  close,
}: {
  colors: Colors;
  waiting: ForUser;
  workspaceId: string;
  // The workspace's own worktree root.
  root: string;
  touch: boolean;
  onSurface1: boolean;
  close(): void;
}) {
  const { messages: m } = useProgressLanguage();
  const [shownId, setShownId] = useState(() => shownQuestions.get(workspaceId));
  const open = waiting.questions;
  const found = open.findIndex((asked) => keyOf(asked) === shownId);
  const index = found === -1 ? 0 : found;
  const asked: Asked | undefined = open[index];
  // The last question can be answered while the popover is open.
  if (!asked && !waiting.stuck.live.length) {
    return <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>{m.nothingNeedsYou}</Text>;
  }
  const show = (target: Asked) => {
    shownQuestions.set(workspaceId, keyOf(target));
    setShownId(keyOf(target));
  };
  const step = { colors, touch, onSurface1, onPress: show };
  const stepping = open.length > 1;
  const position = m.questionPosition(open.length);
  const stuck = waiting.stuck.live.length ? (
    <View style={{ gap: 4 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <Icon name="OctagonAlert" size={12} color={colors.statusDanger} />
        <Text style={{ color: colors.statusDanger, fontSize: 12, lineHeight: 17, fontWeight: "600" }}>{m.stuck}</Text>
      </View>
      {waiting.stuck.live.map((item) => (
        <Text key={item.key} style={{ color: colors.foreground, fontSize: 12, lineHeight: 17 }}>
          {item.title}
          <Text style={{ color: colors.foregroundMuted }}>
            {item.kind === "overdue" ? m.overdueAside : item.kind === "blocked" ? m.blockedAside(item.note) : ""}
          </Text>
        </Text>
      ))}
    </View>
  ) : null;
  const surface = onSurface1 ? colors.surface1 : colors.surface0;
  return (
    <View style={{ flexShrink: 1, minHeight: 0, gap: 12 }}>
      {stepping ? (
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 17, fontVariant: ["tabular-nums"] }}>
            {position[0]}
            <Text style={{ color: colors.foreground, fontWeight: "600" }}>{index + 1}</Text>
            {position[1]}
          </Text>
          <View style={{ flexDirection: "row", gap: touch ? stepSlop * 2 : 4 }}>
            <StepButton {...step} icon="ChevronLeft" label={m.previousQuestion} target={open[index - 1]} />
            <StepButton {...step} icon="ChevronRight" label={m.nextQuestion} target={open[index + 1]} />
          </View>
        </View>
      ) : null}
      {asked ? (
        <AnswerForm
          key={keyOf(asked)}
          colors={colors}
          question={asked.question}
          directory={asked.board}
          onAnswered={() => open[index + 1] && show(open[index + 1])}
        >
          {(options, reply) => (
            <>
              <List surface={surface}>
                <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
                  <Text style={{ color: colors.foreground, fontSize: 13, lineHeight: 19, fontWeight: "600" }}>{asked.question.id}</Text>
                  <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                    {/* The task it is about, when that runs in another worktree. */}
                    {asked.board !== root && asked.dashboard.run ? (
                      <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 19 }}>
                        {asked.dashboard.run.title}
                      </Text>
                    ) : null}
                    <Text style={{ color: colors.foreground, fontSize: 13, lineHeight: 19 }}>{asked.question.question}</Text>
                    <QuestionState colors={colors} question={asked.question} />
                  </View>
                </View>
                {options}
                <Background colors={colors} asked={asked} workspaceId={workspaceId} close={close} />
                {stuck}
              </List>
              {/* Stays in view, however long the question is. */}
              {reply}
            </>
          )}
        </AnswerForm>
      ) : (
        <List surface={surface}>{stuck}</List>
      )}
    </View>
  );
}

// Previews open in a dialog over the popover, which stays open to return to.
// Links and other files leave Paseo, so the popover closes for those.
function Background({ colors, asked, workspaceId, close }: { colors: Colors; asked: Asked; workspaceId: string; close(): void }) {
  const now = Date.now();
  const { openFile, dialog } = useFileDialog({ colors, now, context: { workspaceId, workspaceDirectory: asked.board }, onLeave: close });
  return (
    <>
      <QuestionBackground colors={colors} question={asked.question} now={now} root={asked.board} onOpenAttachment={openFile} />
      {dialog}
    </>
  );
}

const stepSize = (touch: boolean) => (touch ? 36 : 24);
const stepSlop = (TOUCH_TARGET - stepSize(true)) / 2;

function StepButton({
  colors,
  touch,
  onSurface1,
  icon,
  label,
  target,
  onPress,
}: {
  colors: Colors;
  touch: boolean;
  onSurface1: boolean;
  icon: "ChevronLeft" | "ChevronRight";
  label: string;
  target: Asked | undefined;
  onPress(target: Asked): void;
}) {
  const button = onSurface1 ? { rest: colors.surface2, pressed: colors.surface1 } : { rest: colors.surface1, pressed: colors.surface2 };
  const size = stepSize(touch);
  return (
    <PressScale
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={!target}
      onPress={target ? () => onPress(target) : undefined}
      hitSlop={touch ? stepSlop : undefined}
      style={({ pressed }) => ({
        width: size,
        height: size,
        alignItems: "center",
        justifyContent: "center",
        borderRadius: touch ? 8 : 4,
        opacity: target ? 1 : 0.35,
        ...raised(colors),
        backgroundColor: pressed ? button.pressed : button.rest,
      })}
    >
      <Icon name={icon} size={touch ? 16 : 14} color={colors.foreground} />
    </PressScale>
  );
}
