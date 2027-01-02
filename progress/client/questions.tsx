import type { PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { Icon, Markdown } from "@getpaseo/plugin/client/ui";
import React, { useState } from "react";
import { Text, View, type GestureResponderEvent } from "react-native";
import { answerLabel, type Question, unsent } from "../shared/questions";
import { AnswerForm, AnswerStatus } from "./answer";
import { AttachmentList, type Attachment, questionAttachments } from "./attachments";
import { PressableRow } from "./row";
import { ShowMoreRow, usePaged } from "./show-more";
import { StackedDialog } from "./dialog-stack";
import { When } from "./when";
import { useProgressLanguage } from "./language";

type Colors = PluginWorkspacePanelProps["theme"]["colors"];

// Where a question's attachments open: the panel's workspace, and its browser.
export interface AttachmentContext {
  workspaceId: string;
  workspaceDirectory: string;
  navigation?: PluginWorkspacePanelProps["navigation"];
}

// Questions waiting on the user, and answers that still have to reach an agent.
// They sit at the top of the panel.
export function QuestionsSection({
  colors,
  questions,
  answered,
  from,
  now,
  context,
}: {
  colors: Colors;
  questions: Question[];
  // The task they are about, when it runs in another worktree.
  from?: string;
  // So a question answered while its dialog is open shows the answer instead of vanishing.
  answered: Question[];
  now: number;
  context: AttachmentContext;
}) {
  const { messages: m } = useProgressLanguage();
  const [openId, setOpenId] = useState<string | null>(null);
  const undelivered = answered.filter((question) => unsent(question).length);
  return (
    <View style={{ margin: 12, marginBottom: 0, borderWidth: 1, borderColor: colors.accent, borderRadius: 6, overflow: "hidden" }}>
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          flexWrap: "wrap",
          gap: 8,
          paddingHorizontal: 10,
          paddingVertical: 8,
          borderBottomWidth: 1,
          borderBottomColor: colors.border,
        }}
      >
        <Icon name="MessageCircleQuestion" size={14} color={colors.accent} />
        <Text accessibilityRole="header" style={{ color: colors.foreground, fontSize: 13, lineHeight: 18, fontWeight: "600" }}>
          {m.questions}
        </Text>
        {questions.length ? (
          <View
            style={{ borderWidth: 1, borderColor: colors.accent, backgroundColor: colors.accent, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 1 }}
          >
            <Text style={{ color: colors.accentForeground, fontSize: 11, lineHeight: 16 }}>{m.waitingCount(questions.length)}</Text>
          </View>
        ) : null}
        {from ? (
          <Text numberOfLines={1} style={{ flexShrink: 1, color: colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>
            {from}
          </Text>
        ) : null}
      </View>
      {[...questions, ...undelivered].map((question, index) => (
        <QuestionRow key={question.id} colors={colors} question={question} first={index === 0} onOpen={() => setOpenId(question.id)} />
      ))}
      <StackedDialog
        colors={colors}
        root={openId ? { kind: "question", id: openId } : null}
        onClose={() => setOpenId(null)}
        questions={[...questions, ...answered]}
        now={now}
        context={context}
      />
    </View>
  );
}

// Settled questions, one line each (title and the choice). Press a row for the rest.
// Rows only: the panel's tabbed card supplies the frame.
export function AnsweredQuestionsList({ colors, questions, now, context }: { colors: Colors; questions: Question[]; now: number; context: AttachmentContext }) {
  const { messages: m } = useProgressLanguage();
  const [openId, setOpenId] = useState<string | null>(null);
  const paged = usePaged(questions);
  return (
    <View>
      {paged.shown.map((question, index) => {
        const answer = question.answer!;
        const label = answerLabel(question);
        return (
          <View key={question.id} style={{ borderTopWidth: index ? 1 : 0, borderTopColor: colors.border }}>
            <PressableRow
              colors={colors}
              accessibilityRole="button"
              accessibilityLabel={m.details(question.id)}
              onPress={() => setOpenId(question.id)}
              style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 10, paddingVertical: 8 }}
            >
              {/* Room for two-digit ids so titles line up; longer ones widen instead of wrapping. */}
              <Text
                numberOfLines={1}
                style={{
                  color: colors.foregroundMuted,
                  fontSize: 12,
                  lineHeight: 17,
                  fontWeight: "600",
                  fontVariant: ["tabular-nums"],
                  minWidth: 30,
                  flexShrink: 0,
                }}
              >
                {question.id}
              </Text>
              <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, color: colors.foregroundMuted, fontSize: 12, lineHeight: 17 }}>
                {question.title}
                {"  "}
                <Text style={{ color: colors.statusSuccess, fontWeight: "600" }}>{answer.choice}</Text>
                {label ? <Text style={{ color: colors.foreground }}> {label}</Text> : null}
              </Text>
              <Icon name="ChevronRight" size={14} color={colors.foregroundMuted} />
            </PressableRow>
          </View>
        );
      })}
      <ShowMoreRow colors={colors} total={questions.length} paged={paged} />
      <StackedDialog
        colors={colors}
        root={openId ? { kind: "question", id: openId } : null}
        onClose={() => setOpenId(null)}
        questions={questions}
        now={now}
        context={context}
      />
    </View>
  );
}

function AnswerSummary({ colors, question, now }: { colors: Colors; question: Question; now: number }) {
  const { messages: m } = useProgressLanguage();
  const answer = question.answer!;
  const chosen = question.options.find((option) => option.letter === answer.choice);
  return (
    <View style={{ gap: 2 }}>
      <Text selectable style={{ color: colors.foreground, fontSize: 13, lineHeight: 19 }}>
        <Text style={{ color: colors.statusSuccess, fontWeight: "600" }}>{answer.choice}</Text>
        {chosen ? ` ${chosen.label}.` : ""}
        {answer.edited ? ` ${m.optionChangedTo}` : null}
        {answer.words ? <Text style={{ color: answer.edited ? colors.foreground : colors.foregroundMuted }}> “{answer.words}”</Text> : null}
        <Text style={{ color: colors.foregroundMuted }}>{answer.changedCourse ? m.changedCourse : ""}</Text>
      </Text>
      <Text style={{ color: colors.foregroundMuted, fontSize: 11, lineHeight: 16 }}>
        {m.answerRecorded}
        <When colors={colors} iso={answer.at} now={now} />
        {question.raisedBy ? m.raisedBy(question.raisedBy) : ""}
      </Text>
    </View>
  );
}

function QuestionRow({ colors, question, first, onOpen }: { colors: Colors; question: Question; first: boolean; onOpen(): void }) {
  const { messages: m } = useProgressLanguage();
  const failed = question.deliveries.some((delivery) => delivery.state === "failed");
  return (
    <View style={{ borderTopWidth: first ? 0 : 1, borderTopColor: colors.border }}>
      <PressableRow
        colors={colors}
        accessibilityRole="button"
        accessibilityLabel={m.questionChoices(question.id)}
        onPress={onOpen}
        style={{ flexDirection: "row", alignItems: "flex-start", gap: 8, paddingHorizontal: 10, paddingVertical: 10 }}
      >
        <Text
          numberOfLines={1}
          style={{ minWidth: 26, flexShrink: 0, color: colors.foreground, fontSize: 13, lineHeight: 19, fontWeight: "600", fontVariant: ["tabular-nums"] }}
        >
          {question.id}
        </Text>
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <Text style={{ color: colors.foreground, fontSize: 13, lineHeight: 19 }}>{question.question}</Text>
          {question.answer ? (
            <Text style={{ color: failed ? colors.statusDanger : colors.foregroundMuted, fontSize: 12, lineHeight: 17 }}>
              {failed ? m.answerUndelivered : m.answerOnItsWay}
            </Text>
          ) : (
            <QuestionState colors={colors} question={question} />
          )}
        </View>
        {/* Optical: centers the 14px chevron on the 19px first line. */}
        <View style={{ paddingTop: 2.5 }}>
          <Icon name="ChevronRight" size={14} color={colors.foregroundMuted} />
        </View>
      </PressableRow>
    </View>
  );
}

// A question dialog's body, also shown inside a ticket's dialog. `children` go at the end.
export function QuestionView({
  colors,
  question,
  now,
  root,
  onAnswered,
  onOpenAttachment,
  children,
}: {
  colors: Colors;
  question: Question;
  now: number;
  // The root of the worktree it was asked in, which the attachments' paths are relative to.
  root: string;
  onAnswered?(): void;
  onOpenAttachment(attachment: Attachment, group: Attachment[], event?: GestureResponderEvent): boolean | void;
  children?: React.ReactNode;
}) {
  return (
    <View style={{ gap: 10 }}>
      <View style={{ gap: 2 }}>
        <Markdown>{question.question}</Markdown>
        {!question.answer ? <QuestionState colors={colors} question={question} /> : null}
      </View>
      {question.answer ? <AnswerSummary colors={colors} question={question} now={now} /> : null}
      <QuestionDetail colors={colors} question={question} now={now} root={root} onAnswered={onAnswered} onOpenAttachment={onOpenAttachment} />
      {children}
    </View>
  );
}

// Under an open question: whether the agent stopped, waits, or builds its pick,
// and its pick when there are no lettered options to tag.
export function QuestionState({ colors, question }: { colors: Colors; question: Question }) {
  const { messages: m } = useProgressLanguage();
  const value = { color: colors.foreground };
  // The letter alone means nothing in the rows that don't list the options.
  const pick = question.options.find((option) => option.letter === question.recommended);
  return (
    <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 17 }}>
      {question.state === "building" ? (
        <>
          {m.buildingWith}
          <Text style={value}>
            {question.recommended}
            {pick ? `${m.colon}${pick.label}` : ""}
          </Text>
        </>
      ) : (
        <>
          {!question.options.length && question.recommended ? (
            <>
              {m.recommended}
              {m.colon}
              <Text style={value}>{question.recommended}</Text>
              {m.sentenceBreak}
            </>
          ) : null}
          {question.state === "stopped" ? m.agentStopped : m.waitingForYou}
          {question.big ? (
            <>
              {m.sentenceBreak}
              <Text style={value}>{m.big}</Text>
              {m.colon}
              {question.big}
            </>
          ) : null}
        </>
      )}
    </Text>
  );
}

function QuestionDetail({
  onAnswered,
  ...props
}: {
  colors: Colors;
  question: Question;
  now: number;
  root: string;
  onAnswered?(): void;
  onOpenAttachment(attachment: Attachment, group: Attachment[], event?: GestureResponderEvent): boolean | void;
}) {
  const { colors, question, root } = props;
  return (
    <View style={{ gap: 8, paddingTop: 2 }}>
      {question.answer ? (
        <>
          {question.answer.recipients.length ? <AnswerStatus colors={colors} question={question} directory={root} /> : null}
          <SettledOptions colors={colors} question={question} />
        </>
      ) : (
        <AnswerForm key={question.id} colors={colors} question={question} directory={root} onAnswered={onAnswered}>
          {(options, reply) => (
            <>
              {options}
              {reply}
            </>
          )}
        </AnswerForm>
      )}
      <QuestionBackground {...props} />
    </View>
  );
}

// What the agent wrote and attached for the question, and when it asked.
export function QuestionBackground({
  colors,
  question,
  now,
  root,
  onOpenAttachment,
}: {
  colors: Colors;
  question: Question;
  now: number;
  root: string;
  onOpenAttachment(attachment: Attachment, group: Attachment[], event?: GestureResponderEvent): boolean | void;
}) {
  const { messages: m } = useProgressLanguage();
  return (
    <View style={{ gap: 8 }}>
      {question.background ? <Markdown>{question.background}</Markdown> : null}
      <AttachmentList colors={colors} attachments={questionAttachments(question)} root={root} onOpen={onOpenAttachment} />
      <Text style={{ color: colors.foregroundMuted, fontSize: 11, lineHeight: 16 }}>
        {m.asked}
        <When colors={colors} iso={question.askedAt} now={now} />
        {question.raisedBy ? m.raisedBy(question.raisedBy) : ""}
      </Text>
    </View>
  );
}

function SettledOptions({ colors, question }: { colors: Colors; question: Question }) {
  const { messages: m } = useProgressLanguage();
  return question.options.map((option) => {
    const chosen = question.answer?.choice === option.letter;
    return (
      <View
        key={option.letter}
        style={{
          flexDirection: "row",
          alignItems: "flex-start",
          gap: 8,
          padding: 8,
          borderRadius: 12,
          borderWidth: 1,
          borderColor: chosen ? colors.statusSuccess : colors.border,
        }}
      >
        <Text style={{ color: colors.foreground, fontSize: 13, lineHeight: 18, fontWeight: "600", width: 14 }}>{option.letter}</Text>
        <View style={{ flex: 1, gap: 2 }}>
          <Text selectable style={{ color: colors.foreground, fontSize: 13, lineHeight: 18 }}>
            {option.label}
            {chosen ? <Text style={{ color: colors.statusSuccess }}>{"  " + m.yourAnswer}</Text> : null}
            {option.letter === question.recommended ? <Text style={{ color: colors.foregroundMuted }}>{"  " + m.recommended}</Text> : null}
          </Text>
          {option.consequence ? (
            <Text selectable style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 17 }}>
              {option.consequence}
            </Text>
          ) : null}
        </View>
      </View>
    );
  });
}
