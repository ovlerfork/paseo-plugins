import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import * as React from "react";
import { clientHarness } from "../../test-support/client-harness.mjs";

const directory = fileURLToPath(new URL("..", import.meta.url));

type Element = { type: unknown; props: Record<string, any> };

const Markdown = () => null;
const deliverable = (id: string, path: string) => ({ id, title: id, path, kind: "file", addedAt: "2026-10-30T00:00:00Z" });

function draw(platform: string, deliverables: ReturnType<typeof deliverable>[], layout?: { open(target: unknown): void }) {
  let messages: unknown;
  const h = clientHarness(directory, {
    react: { ...React, useState: (initial: unknown) => [initial, () => {}], useContext: () => ({ locale: "en", messages }) },
    "react-native": { Platform: { OS: platform }, View: "View", Text: "Text" },
    "@getpaseo/plugin/client": { useRpc: () => async () => ({}), ...(layout ? { useWorkspaceLayout: () => layout } : {}) },
    "@getpaseo/plugin/client/ui": { Icon: () => null, Markdown, useToast: () => ({}), copyText: async () => {} },
  });
  messages = h.load("client/i18n.ts").messagesFor("en");
  const { DeliverablesList } = h.load("client/deliverables.tsx");
  const { deliverableSections } = h.load("shared/deliverables.ts");
  const [{ nodes }] = deliverableSections([{ root: "/repo", dashboard: { deliverables } }], {});
  const drawn = DeliverablesList({ colors: {}, now: Date.parse("2026-10-30T01:00:00Z"), workspaceId: "w", nodes });
  const elements: Element[] = [];
  const walk = (node: unknown) => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!node || typeof node !== "object") return;
    const element = node as Element;
    elements.push(element);
    if (typeof element.type === "function" && ["NodeList", "NodeRow", "FileRow", "TabLink", "PageLink", "RowButton"].includes(element.type.name))
      walk((element.type as (props: unknown) => unknown)(element.props));
    walk(element.props?.children);
  };
  walk(drawn);
  return elements;
}

function linkTargets(platform: string, deliverables = [deliverable("D1", "docs/My spec (v2).pdf"), deliverable("D2", "docs/notes.md")]): string[] {
  return draw(platform, deliverables).flatMap((element) =>
    element.type === Markdown ? [element.props.children.replace(/^\[[^\]]*\]\((.*)\)$/, "$1")] : [],
  );
}

test("a PDF deliverable's tab button opens its full path, on iPhone, iPad and desktop", () => {
  assert.deepEqual(linkTargets("ios"), ["/repo/docs/My%20spec%20%28v2%29.pdf"]);
  assert.deepEqual(linkTargets("web"), ["/repo/docs/My%20spec%20%28v2%29.pdf"]);
});

test("Android draws no tab button", () => {
  assert.deepEqual(linkTargets("android"), []);
});

test("an HTML deliverable's row links to its full path, so pressing it opens Paseo's preview in a tab on desktop and phones", () => {
  for (const platform of ["web", "ios", "android"]) {
    assert.deepEqual(linkTargets(platform, [deliverable("D1", "report/My report.html")]), ["/repo/report/My%20report.html"], platform);
  }
});

test("in a browser a page row's press clicks its hidden link once, and the click it sends back to the row is no second press", () => {
  const h = clientHarness(directory, {
    "react-native": { Platform: { OS: "web" }, View: "View", Text: "Text" },
    "@getpaseo/plugin/client": { useRpc: () => async () => ({}) },
    "@getpaseo/plugin/client/ui": { Icon: () => null, Markdown, useToast: () => ({}), copyText: async () => {} },
  });
  const { followPageLink } = h.load("client/attachments.tsx");
  let clicks = 0;
  const echoes: boolean[] = [];
  const link = {
    current: {
      querySelector: (selector: string) =>
        selector === "a"
          ? {
              click() {
                clicks++;
                echoes.push(followPageLink(link));
              },
            }
          : null,
    },
  };
  assert.equal(followPageLink(link), true);
  assert.equal(clicks, 1);
  assert.deepEqual(echoes, [false]);
});

test("with a handle on the tabs, every file row has a button that opens its full path in one, but not a folder or a page", () => {
  const opened: unknown[] = [];
  const buttons = draw(
    "web",
    [deliverable("D1", "docs/notes.md"), deliverable("D2", "/tmp/out.log"), deliverable("D3", "shots/"), deliverable("D4", "report/page.html")],
    { open: (target) => opened.push(target) },
  ).filter((element) => element.props?.accessibilityLabel?.endsWith("in a tab") && element.props.onPress);
  for (const button of buttons) button.props.onPress();
  assert.deepEqual(
    opened.map((target) => JSON.stringify(target)),
    ['{"panelId":"paseo/file","params":{"path":"/repo/docs/notes.md"}}', '{"panelId":"paseo/file","params":{"path":"/tmp/out.log"}}'],
  );
});

test("with Shift a file's title and tab button put it in a tab of the right sidebar, even one already open elsewhere", () => {
  const calls: unknown[][] = [];
  const layout = {
    open: (...args: unknown[]) => (calls.push(["open", ...args]), { tabId: "t1", paneId: "main" }),
    move: (...args: unknown[]) => calls.push(["move", ...args]),
    focus: (...args: unknown[]) => calls.push(["focus", ...args]),
    explorer: { show: () => calls.push(["show"]) },
  };
  const elements = draw("web", [deliverable("D1", "docs/notes.md")], layout);
  const press = (label: string, shiftKey: boolean) =>
    elements.find((element) => element.props?.accessibilityLabel === label)!.props.onPress({ nativeEvent: { shiftKey } });
  const file = { panelId: "paseo/file", params: { path: "/repo/docs/notes.md" } };
  for (const label of ["Open D1", "Open D1 in a tab"]) {
    calls.length = 0;
    press(label, true);
    assert.deepEqual(
      JSON.parse(JSON.stringify(calls)),
      [["open", file, { placement: { type: "explorer" } }], ["move", "t1", { type: "explorer" }], ["show"], ["focus", "t1"]],
      label,
    );
  }
  calls.length = 0;
  press("Open D1 in a tab", false);
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [["open", file]]);
});

test("Shift on an attached page opens it in the sidebar, and through its link when the sidebar can't take it", () => {
  const h = clientHarness(directory, {
    react: { ...React, useContext: () => ({ locale: "en", messages: { openItem: (title: string) => title, shiftHint: "" } }) },
    "react-native": { Platform: { OS: "web" }, View: "View", Text: "Text" },
    "@getpaseo/plugin/client": { useRpc: () => async () => ({}) },
    "@getpaseo/plugin/client/ui": { Icon: () => null, Markdown, useToast: () => ({}), copyText: async () => {} },
  });
  const { AttachmentList } = h.load("client/attachments.tsx");
  for (const taken of [true, false]) {
    let clicks = 0;
    let row: Element | undefined;
    const drawn = AttachmentList({ colors: {}, root: "/repo", attachments: [{ ref: "D1", title: "Page", path: "page.html" }], onOpen: () => taken });
    const walk = (node: unknown) => {
      if (Array.isArray(node)) return node.forEach(walk);
      if (!node || typeof node !== "object") return;
      const element = node as Element;
      if (element.props.accessibilityLabel === "Page") row = element;
      if (element.props.link) element.props.link.current = { querySelector: () => ({ click: () => clicks++ }) };
      walk(element.props.children);
    };
    walk(drawn);
    row!.props.onPress({ nativeEvent: { shiftKey: true } });
    assert.equal(clicks, taken ? 0 : 1, `sidebar took it: ${taken}`);
  }
});
