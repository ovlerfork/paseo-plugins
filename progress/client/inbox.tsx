// The open questions of every worktree: a screen to answer them on, and its row in the sidebar.
import { type PluginScreenProps, type PluginSidebarItemProps, useSubscription } from "@getpaseo/plugin/client";
import { Icon, Markdown, ScrollView, SidebarRow } from "@getpaseo/plugin/client/ui";
import React, { useEffect, useRef, useState } from "react";
import { ActivityIndicator, type ScrollView as Scroller, Text, View } from "react-native";
import { onBoard } from "../shared/levels";
import { type InboxQuestion, watchInbox } from "../shared/rpc";
import { AnswerForm } from "./answer";
import { useFileDialog } from "./dialog-stack";
import { errorText } from "./errors";
import { useProgressLanguage } from "./language";
import { NARROW_MAX, NarrowProvider } from "./narrow";
import { QuestionBackground, QuestionState, QuestionView } from "./questions";
import { PressableRow } from "./row";
import { raised } from "./surfaces";
import { agentTitle, PlaceRow } from "./ticket-dialog";
import { useNow } from "./when";

export const QUESTIONS_SCREEN = "questions";

type Colors = PluginScreenProps["theme"]["colors"];

const keyOf = ({ board, question }: InboxQuestion) => onBoard(board, question.id);

export function InboxRow({ theme, currentScreen, openScreen }: PluginSidebarItemProps) {
  const { messages: m } = useProgressLanguage();
  const [list, setList] = useState<InboxQuestion[]>([]);
  useSubscription(watchInbox, {}, setList);
  const count = list.filter(({ question }) => !question.answer).length;
  return (
    <SidebarRow
      icon="MessageCircleQuestion"
      label={m.openQuestions}
      active={currentScreen?.screenId === QUESTIONS_SCREEN}
      onPress={() => openScreen({ screenId: QUESTIONS_SCREEN })}
      trailing={
        count ? (
          <View
            style={{ minWidth: 20, alignItems: "center", backgroundColor: theme.colors.accent, borderRadius: 999, paddingHorizontal: 6, paddingVertical: 1 }}
          >
            <Text style={{ color: theme.colors.accentForeground, fontSize: 11, lineHeight: 16, fontWeight: "600", fontVariant: ["tabular-nums"] }}>
              {count}
            </Text>
          </View>
        ) : undefined
      }
    />
  );
}

// Which questions are unfolded once the list has changed. When the last one
// that was is answered, the next unfolds. When the user folded them all, they stay so.
export function unfoldedIn(keys: string[], unfolded: string[] | undefined): string[] | undefined {
  if (!keys.length) return undefined;
  const left = unfolded?.filter((key) => keys.includes(key));
  return left && (left.length || !unfolded!.length) ? left : [keys[0]];
}

// A notification opens it with the question it is about in `params`, which comes first and unfolded.
export function InboxScreen({ theme, params, layout, navigation }: PluginScreenProps) {
  const { messages: m } = useProgressLanguage();
  const colors = theme.colors;
  const { board, id } = params;
  const named = board && id ? onBoard(board, id) : undefined;
  const [sent, setSent] = useState<{ list: InboxQuestion[]; named?: string }>();
  const subscription = useSubscription(watchInbox, named ? { board, id } : {}, (list) => setSent({ list, named }));
  const [unfolded, setUnfolded] = useState<string[]>();
  const [unfoldedFor, setUnfoldedFor] = useState<string>();
  const now = useNow(15_000);
  const scroller = useRef<Scroller>(null);
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    if (named) scroller.current?.scrollTo({ y: 0, animated: false });
  }, [named]);

  const all = sent?.list ?? [];
  const list = [...all.filter((entry) => keyOf(entry) === named), ...all.filter((entry) => keyOf(entry) !== named)];
  const current = sent !== undefined && sent.named === named;
  if (named !== unfoldedFor) {
    setUnfoldedFor(named);
    if (named) setUnfolded([named, ...(unfolded ?? [])]);
  } else if (current) {
    const next = unfoldedIn(list.map(keyOf), unfolded);
    if (next?.join() !== unfolded?.join()) setUnfolded(next);
  }
  const fold = (key: string) => setUnfolded((keys = []) => (keys.includes(key) ? keys.filter((other) => other !== key) : [...keys, key]));

  return (
    <NarrowProvider value={narrow}>
      <ScrollView
        ref={scroller}
        onLayout={(event) => setNarrow(event.nativeEvent.layout.width <= NARROW_MAX)}
        // So that Send takes the first press while the keyboard is up, and the box stays above it.
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets
        style={{ flex: 1, backgroundColor: colors.surface0 }}
        contentContainerStyle={{ width: "100%", maxWidth: 720, alignSelf: "center", padding: layout.compact ? 12 : 24, gap: 12 }}
      >
        {subscription.status === "error" ? (
          <Text accessibilityRole="alert" selectable style={{ color: colors.statusDanger, fontSize: 13, lineHeight: 19 }}>
            {m.readProgressError(errorText(subscription.error, m.unknownError))}
          </Text>
        ) : !sent ? (
          <ActivityIndicator color={colors.foregroundMuted} accessibilityLabel={m.loadingProgress} />
        ) : null}
        {current && named && !list.some((entry) => keyOf(entry) === named) ? <Note colors={colors} icon="CircleSlash" text={m.questionGone} /> : null}
        {sent && !list.length ? <Note colors={colors} icon="CircleCheck" text={m.noOpenQuestions} /> : null}
        {list.map((entry) => (
          <InboxEntry
            key={keyOf(entry)}
            colors={colors}
            entry={entry}
            unfolded={unfolded?.includes(keyOf(entry)) ?? false}
            onFold={() => fold(keyOf(entry))}
            now={now}
            navigation={navigation}
          />
        ))}
      </ScrollView>
    </NarrowProvider>
  );
}

function Note({ colors, icon, text }: { colors: Colors; icon: string; text: string }) {
  return (
    <View style={{ flexDirection: "row", gap: 8 }}>
      {/* Optical: centers the 14px icon on the 19px first line. */}
      <View style={{ paddingTop: 2.5 }}>
        <Icon name={icon} size={14} color={colors.foregroundMuted} />
      </View>
      <Text style={{ flex: 1, color: colors.foregroundMuted, fontSize: 13, lineHeight: 19 }}>{text}</Text>
    </View>
  );
}

function InboxEntry({
  colors,
  entry,
  unfolded,
  onFold,
  now,
  navigation,
}: {
  colors: Colors;
  entry: InboxQuestion;
  unfolded: boolean;
  onFold(): void;
  now: number;
  navigation: PluginScreenProps["navigation"];
}) {
  const { messages: m } = useProgressLanguage();
  const { question, task, asker } = entry;
  const name = asker ? agentTitle(asker.title, m.untitledAgent) : question.raisedBy;
  // A worker is often named after its task.
  const from = [...new Set([task, name])].filter(Boolean).join(" · ");
  return (
    <View style={{ ...raised(colors), borderRadius: 8, overflow: "hidden" }}>
      <PressableRow
        colors={colors}
        accessibilityRole="button"
        aria-expanded={unfolded}
        onPress={onFold}
        style={{ flexDirection: "row", alignItems: "flex-start", gap: 8, paddingHorizontal: 12, paddingVertical: 10 }}
      >
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <Text style={{ color: colors.foreground, fontSize: 14, lineHeight: 20, fontWeight: "600" }}>{question.title}</Text>
          {from ? (
            <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 17 }}>
              {from}
            </Text>
          ) : null}
        </View>
        {/* Optical: centers the 14px chevron on the 20px title line. */}
        <View style={{ paddingTop: 3 }}>
          <Icon name={unfolded ? "ChevronDown" : "ChevronRight"} size={14} color={colors.foregroundMuted} />
        </View>
      </PressableRow>
      {unfolded ? (
        <View style={{ gap: 10, padding: 12, borderTopWidth: 1, borderTopColor: colors.border }}>
          <InboxAnswer colors={colors} entry={entry} now={now} navigation={navigation} />
          {asker && name ? (
            <PlaceRow
              colors={colors}
              icon="Bot"
              name={name}
              alert={null}
              action={m.openChat}
              accessibilityLabel={m.openAgentChat(name)}
              onPress={navigation && (() => navigation.openAgent({ agentId: asker.id }))}
            />
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

function InboxAnswer({ colors, entry, now, navigation }: { colors: Colors; entry: InboxQuestion; now: number; navigation: PluginScreenProps["navigation"] }) {
  const { board, question, asker } = entry;
  const { openFile, dialog } = useFileDialog({
    colors,
    now,
    context: { workspaceId: asker?.workspaceId ?? board, workspaceDirectory: board, navigation, away: true },
  });
  const shared = { colors, question, now, root: board, onOpenAttachment: openFile };
  return (
    <>
      {question.answer ? (
        <QuestionView {...shared} />
      ) : (
        <>
          <View style={{ gap: 2 }}>
            <Markdown>{question.question}</Markdown>
            <QuestionState colors={colors} question={question} />
          </View>
          {/* Read before the answer: here the user has no chat beside it to go by. */}
          <QuestionBackground {...shared} />
          <AnswerForm colors={colors} question={question} directory={board}>
            {(options, reply) => (
              <>
                {options}
                {reply}
              </>
            )}
          </AnswerForm>
        </>
      )}
      {dialog}
    </>
  );
}
