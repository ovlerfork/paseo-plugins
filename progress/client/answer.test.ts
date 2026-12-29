import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import * as React from "react";
import { clientHarness } from "../../test-support/client-harness.mjs";

const directory = fileURLToPath(new URL("..", import.meta.url));

type Element = { type: unknown; props: Record<string, any> };

const plain = (value: unknown) => JSON.parse(JSON.stringify(value));

function all(node: unknown, matches: (props: Record<string, any>) => boolean, found: Element[] = []): Element[] {
  if (Array.isArray(node)) for (const child of node) all(child, matches, found);
  else if (node && typeof node === "object") {
    const element = node as Element;
    if (matches(element.props ?? {})) found.push(element);
    all(element.props?.children, matches, found);
  }
  return found;
}

function text(node: unknown): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(text).join("");
  return node && typeof node === "object" ? text((node as Element).props?.children) : "";
}

const question = {
  id: "Q1",
  title: "Colour",
  question: "Which colour?",
  options: [
    { letter: "A", label: "Blue" },
    { letter: "B", label: "Green", consequence: "Calmer" },
  ],
  recommended: "A",
  state: "waiting",
  files: [],
  followers: [],
  deliveries: [],
  askedAt: "2026-12-29T06:00:00Z",
};
const painter = { agentId: "a1", title: "Painter", receiver: { id: "a1", title: "Painter" }, reopens: false, state: "due" };

// The form as the user meets it: what is in the box, and what pressing does.
function form(asked: Record<string, unknown> = question, { waiting = [painter], reply = [{ ...painter, state: "sent" }] }: Record<string, any[]> = {}) {
  const slots: unknown[] = [];
  let slot = 0;
  let messages: unknown;
  const calls: unknown[] = [];
  const toasts: string[] = [];
  let answered = 0;
  const h = clientHarness(directory, {
    react: {
      ...React,
      useContext: () => ({ locale: "en", messages }),
      useRef: () => ({ current: { focus() {} } }),
      useState(initial: unknown) {
        const index = slot++;
        if (!(index in slots)) slots[index] = initial;
        return [slots[index], (next: any) => (slots[index] = typeof next === "function" ? next(slots[index]) : next)];
      },
    },
    "react-native": { View: "View", Text: "Text", Pressable: "Pressable" },
    "@tanstack/react-query": { useQuery: () => ({ data: waiting }), useQueryClient: () => ({ invalidateQueries: async () => {} }) },
    "@getpaseo/plugin/client": { useRpc: () => async (input: unknown) => (calls.push(input), reply) },
    "@getpaseo/plugin/client/ui": {
      Icon: "Icon",
      TextInput: "TextInput",
      useToast: () => ({ show: (message: string) => toasts.push(message), error: (message: string) => toasts.push(`! ${message}`) }),
    },
  });
  messages = h.load("client/i18n.ts").messagesFor("en");
  const { AnswerForm } = h.load("client/answer.tsx");
  const colors = new Proxy({}, { get: () => "#112233" });
  const draw = () => {
    slot = 0;
    return AnswerForm({ colors, question: asked, directory: "/elsewhere", onAnswered: () => answered++, children: (...parts: unknown[]) => parts });
  };
  const box = () => all(draw(), (props) => "onChangeText" in props)[0].props;
  return {
    calls,
    toasts,
    get answered() {
      return answered;
    },
    words: () => text(draw()),
    box: () => box().value as string,
    type: (value: string) => box().onChangeText(value),
    checked: () =>
      all(draw(), (props) => "checked" in props)
        .filter((element) => element.props.checked)
        .map((element) => text(element)),
    pick: (label: string) =>
      all(draw(), (props) => "checked" in props)
        .find((element) => text(element).startsWith(label))!
        .props.onPress(),
    async send() {
      const button = all(draw(), (props) => props.accessibilityRole === "button")[0].props;
      if (button.disabled) return false;
      button.onPress();
      await new Promise((resolve) => setTimeout(resolve, 0));
      return true;
    },
  };
}

test("the recommendation is ready to send with one press, to the agent named beside the button", async () => {
  const f = form();
  assert.deepEqual(f.checked(), ["Blue  Recommended"]);
  assert.equal(f.box(), "Blue");
  assert.match(f.words(), /Goes to Painter/);
  assert.equal(f.words().split("Green").length, 2, "each option is on screen once");
  await f.send();
  assert.deepEqual(plain(f.calls), [{ directory: "/elsewhere", id: "Q1", choice: "A", text: "Blue" }]);
  assert.deepEqual(f.toasts, ["Sent to Painter"]);
  assert.equal(f.answered, 1);
});

test("pressing an option puts its text in the box; a change is said, kept and sent with the option", async () => {
  const f = form();
  f.pick("Green");
  assert.equal(f.box(), "Green");
  assert.doesNotMatch(f.words(), /You changed/);
  f.type("Green, but darker");
  assert.match(f.words(), /You changed B/);
  f.pick("Blue");
  assert.equal(f.box(), "Blue");
  assert.doesNotMatch(f.words(), /You changed/);
  f.pick("Green");
  assert.equal(f.box(), "Green, but darker", "a look at another option loses nothing");
  await f.send();
  assert.deepEqual(plain(f.calls), [{ directory: "/elsewhere", id: "Q1", choice: "B", text: "Green, but darker" }]);
});

test("the user's own answer goes without an option, and an empty one does not go", async () => {
  const f = form();
  f.pick("Your own answer");
  assert.equal(f.box(), "");
  assert.equal(await f.send(), false);
  f.type("Neither");
  await f.send();
  assert.deepEqual(plain(f.calls), [{ directory: "/elsewhere", id: "Q1", text: "Neither" }]);
  const word = form({ ...question, options: [], recommended: "Looks right" });
  assert.equal(word.box(), "Looks right");
  assert.doesNotMatch(word.words(), /Your own answer/);
});

test("the form says when the answer goes elsewhere, and stays when it did not arrive", async () => {
  const other = { ...painter, receiver: { id: "a2", title: "Foreman" } };
  assert.match(form(question, { waiting: [other] }).words(), /Goes to Foreman, because Painter is closed/);
  assert.match(form(question, { waiting: [{ ...painter, reopens: true }] }).words(), /Painter, which is closed and opens again/);
  assert.match(form(question, { waiting: [] }).words(), /No Paseo agent waits/);
  const f = form(question, { reply: [{ ...painter, state: "failed", error: "down" }] });
  await f.send();
  assert.deepEqual(f.toasts, ["! Not delivered to Painter"]);
  assert.equal(f.answered, 0);
});
