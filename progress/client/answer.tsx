// Answering a question: its options, what is sent, and who gets it. Needs only
// the question and a folder of the worktree it was asked in, which need not be
// the open workspace's.
import { type PluginWorkspacePanelProps, useRpc } from "@getpaseo/plugin/client";
import { Icon, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import React, { useRef, useState } from "react";
import { Pressable, Text, type TextInput as Input, View } from "react-native";
import type { Question } from "../shared/questions";
import { type Addressee, answerQuestion, getAddressees, sendAnswerAgain } from "../shared/rpc";
import { POLL_MS } from "./dashboard-query";
import { errorText } from "./errors";
import { useProgressLanguage } from "./language";
import type { ProgressMessages } from "./messages";
import { PressScale } from "./motion";
import { raised, tint } from "./surfaces";

type Colors = PluginWorkspacePanelProps["theme"]["colors"];
type Props = { colors: Colors; question: Question; directory: string };

// The row for an answer that is none of the options.
const OWN = "";

const nameOf = (m: ProgressMessages, agent: { title: string | null }) => agent.title?.trim() || m.untitledAgent;

function useAddressees({ question, directory }: Props): Addressee[] | undefined {
  const fetchAddressees = useRpc(getAddressees);
  return useQuery({
    // The time tells apart two hosts that have the same folder.
    queryKey: ["progress", "addressees", directory, question.id, question.askedAt],
    queryFn: () => fetchAddressees({ directory, id: question.id }),
    refetchInterval: POLL_MS,
  }).data;
}

// Reports what became of a send. True when everyone the answer is for has it.
function useReport() {
  const { messages: m } = useProgressLanguage();
  const toast = useToast();
  const client = useQueryClient();
  return async (send: () => Promise<Addressee[]>): Promise<boolean> => {
    try {
      const addressees = await send();
      const missed = addressees.filter(({ state }) => state !== "sent");
      const names = (list: Addressee[]) => list.map((entry) => nameOf(m, entry.receiver ?? entry)).join(m.listSeparator);
      if (missed.length) toast.error(m.answerNotDelivered(names(missed)));
      else toast.show(addressees.length ? m.answerSent(names(addressees)) : m.answerOnRecord, { variant: "success" });
      return !missed.length;
    } catch (error) {
      toast.error(errorText(error, m.answerFailure));
      return false;
    } finally {
      void client.invalidateQueries({ queryKey: ["progress"] });
    }
  };
}

// `children` lays out the options and, under them, the box with Send.
export function AnswerForm({
  onAnswered,
  children,
  ...props
}: Props & { onAnswered?(): void; children(options: React.ReactNode, reply: React.ReactNode): React.ReactNode }) {
  const { colors, question, directory } = props;
  const { messages: m } = useProgressLanguage();
  const answer = useRpc(answerQuestion);
  const report = useReport();
  const addressees = useAddressees(props);
  const input = useRef<Input>(null);
  const [picked, setPicked] = useState<string>();
  // What was typed, by the option it was typed on, so that a look at another option loses nothing.
  const [texts, setTexts] = useState<Record<string, string>>({});
  const [height, setHeight] = useState<number>();
  const [sending, setSending] = useState(false);
  // Until the user picks one it is the recommendation, also when the agent changes that.
  const choice = picked ?? question.options.find(({ letter }) => letter === question.recommended)?.letter ?? OWN;
  const option = question.options.find(({ letter }) => letter === choice);
  const text = texts[choice] ?? option?.label ?? (question.options.length ? "" : question.recommended);
  const ready = Boolean(text.trim()) && !sending;
  const pick = (letter: string) => {
    setPicked(letter);
    setHeight(undefined);
    if (letter === OWN) input.current?.focus();
  };
  const send = async () => {
    setSending(true);
    const sent = await report(() => answer({ directory, id: question.id, ...(option ? { choice } : {}), text: text.trim() }));
    setSending(false);
    if (sent) onAnswered?.();
  };
  const options = question.options.length ? (
    <View accessibilityRole="radiogroup" style={{ gap: 8 }}>
      {question.options.map((entry) => (
        <Choice key={entry.letter} colors={colors} checked={choice === entry.letter} onPress={() => pick(entry.letter)} mark={entry.letter}>
          <Text style={{ color: colors.foreground, fontSize: 13, lineHeight: 18 }}>
            {entry.label}
            {entry.letter === question.recommended ? <Text style={{ color: colors.accent }}>{"  " + m.recommended}</Text> : null}
          </Text>
          {entry.consequence ? <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 17 }}>{entry.consequence}</Text> : null}
        </Choice>
      ))}
      <Choice colors={colors} checked={choice === OWN} onPress={() => pick(OWN)}>
        <Text style={{ color: colors.foreground, fontSize: 13, lineHeight: 18 }}>{m.ownAnswer}</Text>
      </Choice>
    </View>
  ) : null;
  const reply = (
    <View style={{ gap: 8 }}>
      <TextInput
        ref={input}
        accessibilityLabel={m.answerInput}
        multiline
        editable={!sending}
        value={text}
        onChangeText={(next) => setTexts((current) => ({ ...current, [choice]: next }))}
        // A textarea on the web keeps its height, however long the text.
        onContentSizeChange={(event) => setHeight(event.nativeEvent.contentSize.height)}
        placeholder={m.answerPlaceholder}
        placeholderTextColor={colors.foregroundMuted}
        style={{
          color: colors.foreground,
          backgroundColor: colors.surface0,
          fontSize: 13,
          lineHeight: 18,
          minHeight: Math.max(56, height ?? 0),
          padding: 8,
          borderWidth: 1,
          borderColor: colors.border,
          borderRadius: 8,
        }}
      />
      <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
        <View style={{ flex: 1, minWidth: 0 }}>
          {option && text.trim() !== option.label ? (
            <Text style={{ color: colors.foreground, fontSize: 12, lineHeight: 17 }}>{m.optionChanged(option.letter)}</Text>
          ) : null}
          {addressees ? (
            <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 17 }}>
              {addressees.length ? whoGetsIt(m, addressees).join("\n") : m.nobodyWaits}
            </Text>
          ) : null}
        </View>
        <PressScale
          accessibilityRole="button"
          disabled={!ready}
          onPress={() => void send()}
          hitSlop={6}
          style={{ paddingHorizontal: 14, paddingVertical: 7, borderRadius: 8, backgroundColor: colors.accent, opacity: ready ? 1 : 0.5 }}
        >
          <Text style={{ color: colors.accentForeground, fontSize: 13, lineHeight: 18, fontWeight: "600" }}>{sending ? m.sendingAnswer : m.sendAnswer}</Text>
        </PressScale>
      </View>
    </View>
  );
  return children(options, reply);
}

// One line for the agents that get it themselves, and one for each where something else happens.
function whoGetsIt(m: ProgressMessages, addressees: Addressee[]): string[] {
  const plain: string[] = [];
  const other: string[] = [];
  for (const { receiver, reopens, ...waiting } of addressees) {
    const name = nameOf(m, waiting);
    if (!receiver) other.push(m.agentGone(name));
    else if (receiver.id !== waiting.agentId) other.push(m.goesToOther(name, nameOf(m, receiver)));
    else if (reopens) other.push(m.goesToClosed(name));
    else plain.push(name);
  }
  return [...(plain.length ? [m.goesTo(plain.join(m.listSeparator))] : []), ...other];
}

function Choice({
  colors,
  checked,
  mark,
  onPress,
  children,
}: {
  colors: Colors;
  checked: boolean;
  // The option's letter; without one, a pencil.
  mark?: string;
  onPress(): void;
  children: React.ReactNode;
}) {
  const [hovered, setHovered] = useState(false);
  return (
    <Pressable
      accessibilityRole="radio"
      aria-checked={checked}
      onPress={onPress}
      onHoverIn={() => setHovered(true)}
      onHoverOut={() => setHovered(false)}
      style={{
        flexDirection: "row",
        alignItems: "flex-start",
        gap: 8,
        padding: 8,
        borderRadius: 12,
        borderWidth: 1,
        borderColor: checked ? colors.accent : colors.border,
        backgroundColor: checked ? tint(colors.accent, colors) : hovered ? colors.surface2 : "transparent",
      }}
    >
      <View style={{ width: 14, minHeight: 18, justifyContent: "center" }}>
        {mark ? (
          <Text style={{ color: colors.foreground, fontSize: 13, lineHeight: 18, fontWeight: "600" }}>{mark}</Text>
        ) : (
          <Icon name="Pencil" size={12} color={colors.foreground} />
        )}
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>{children}</View>
    </Pressable>
  );
}

// Under an answer: who has it, and a way to send it to who doesn't.
export function AnswerStatus(props: Props) {
  const { colors, question, directory } = props;
  const { messages: m } = useProgressLanguage();
  const again = useRpc(sendAnswerAgain);
  const report = useReport();
  const [sending, setSending] = useState(false);
  const addressees = useAddressees(props) ?? [];
  const send = async () => {
    setSending(true);
    await report(() => again({ directory, id: question.id }));
    setSending(false);
  };
  return (
    <View style={{ gap: 6 }}>
      {addressees.map((entry) => {
        const name = nameOf(m, entry.receiver ?? entry);
        const failed = entry.state === "failed" && !sending;
        return (
          <View key={entry.agentId} style={{ flexDirection: "row", alignItems: "flex-start", gap: 6 }}>
            <View style={{ paddingTop: 2.5 }}>
              <Icon
                name={failed ? "CircleAlert" : entry.state === "sent" ? "Check" : "Send"}
                size={12}
                color={failed ? colors.statusDanger : colors.foregroundMuted}
              />
            </View>
            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
              <Text style={{ color: failed ? colors.statusDanger : colors.foregroundMuted, fontSize: 12, lineHeight: 17 }}>
                {failed ? m.answerNotDelivered(name) : entry.state === "sent" ? m.answerSent(name) : m.sendingAnswerTo(name)}
              </Text>
              {failed ? (
                <Text selectable style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 17 }}>
                  {entry.error}
                </Text>
              ) : null}
            </View>
          </View>
        );
      })}
      {addressees.some(({ state }) => state === "failed") ? (
        <PressScale
          accessibilityRole="button"
          disabled={sending}
          onPress={() => void send()}
          hitSlop={6}
          outerStyle={{ alignSelf: "flex-start" }}
          style={{
            paddingHorizontal: 10,
            paddingVertical: 5,
            borderRadius: 8,
            ...raised(colors),
            backgroundColor: colors.surface2,
            opacity: sending ? 0.5 : 1,
          }}
        >
          <Text style={{ color: colors.foreground, fontSize: 12, lineHeight: 16, fontWeight: "600" }}>{sending ? m.sendingAnswer : m.sendAgain}</Text>
        </PressScale>
      ) : null}
    </View>
  );
}
