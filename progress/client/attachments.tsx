import { openExternalUrl, type PluginWorkspaceLayout, type PluginWorkspacePanelProps, useRpc, useWorkspaceLayout } from "@getpaseo/plugin/client";
import { copyText, Icon, Markdown, useToast } from "@getpaseo/plugin/client/ui";
import React, { createRef, type RefObject } from "react";
import { type GestureResponderEvent, Platform, Text, View } from "react-native";
import { type Attachment, attachmentIcon, canPreview, isFolder, isPage, opensOnHost, shortName } from "../shared/attachments";
import { localLinkTarget } from "../shared/markdown";
import type { LogLine } from "../shared/units";
import { deliverableAttachment } from "../shared/attachments";
import { errorText } from "./errors";
import { PressableRow } from "./row";
import { openDeliverable } from "../shared/rpc";
import { useProgressLanguage } from "./language";

export { type Attachment, attachmentIcon, deliverableAttachment, questionAttachments, shortName, ticketSourceAttachment } from "../shared/attachments";

type Colors = PluginWorkspacePanelProps["theme"]["colors"];
type Navigation = PluginWorkspacePanelProps["navigation"];

// Shown in Paseo's preview dialog rather than handed to another app.
export function isPreviewable(attachment: Attachment): boolean {
  return canPreview(attachment, { browser: Platform.OS === "web" });
}

// Whether Open hands it to the host's default app. The server makes the same
// check on the file itself.
export function isHostOpenable(attachment: Attachment): boolean {
  return Boolean(attachment.path) && !isFolder(attachment) && opensOnHost(attachment.path!);
}

// Full path on the daemon host for a stored path. `root` is the worktree
// root the dashboard was read from, not the workspace directory.
export function absolutePath(path: string, root: string): string {
  if (path.startsWith("/") || /^[A-Za-z]:[\\/]/.test(path)) return path;
  const base = root.replace(/[\\/]+$/, "");
  return path === "./" ? `${base}/` : `${base}/${path}`;
}

// Apps before 0.19 have no handle on a workspace's tabs.
const useLayout: (workspaceId: string) => PluginWorkspaceLayout | null = useWorkspaceLayout ?? (() => null);

// The file an Activity line reports, when it is a deliverable.
export function lineAttachment(line: LogLine): Attachment | null {
  const deliverable = line.kind === "deliverable" ? line.dashboard.deliverables.find((candidate) => candidate.id === line.id) : undefined;
  return deliverable ? deliverableAttachment(deliverable) : null;
}

export function shiftHeld(event: GestureResponderEvent | undefined): boolean {
  return (event?.nativeEvent as { shiftKey?: boolean } | undefined)?.shiftKey === true;
}

// Says what Shift does, as the browser's tooltip. React Native has no prop for one.
export function titleHint(text: string | undefined) {
  return (node: unknown) => {
    if (text) (node as { setAttribute?(name: string, value: string): void } | null)?.setAttribute?.("title", text);
  };
}

// Shift on a press that would open a file puts it in a tab of the right sidebar,
// where the Progress panel is, with no dialog.
export function useSidebarOpener({ workspaceId, navigation, away }: { workspaceId: string; navigation?: Navigation; away?: boolean }) {
  const layout = useLayout(workspaceId);
  // A browser, which the desktop app is too: phones have no Shift. A tab shows one file, so no folder.
  const fits = (attachment: Attachment) =>
    Boolean(layout) && Platform.OS === "web" && Boolean(attachment.path) && !attachment.url && !isFolder(attachment);
  // False when the press should do what it always does.
  function open(attachment: Attachment, root: string, event: GestureResponderEvent | undefined): boolean {
    if (!shiftHeld(event) || !fits(attachment)) return false;
    try {
      const target = { panelId: "paseo/file", params: { path: absolutePath(attachment.path!, root) } };
      const { tabId } = layout!.open(target, { placement: { type: "explorer" } });
      // Paseo leaves a tab that is already open where it is, so bring it over.
      layout!.move(tabId, { type: "explorer" });
      layout!.explorer.show();
      layout!.focus(tabId);
      if (away) navigation?.openWorkspace({ workspaceId });
      return true;
    } catch {
      // Such as a question whose agent Paseo no longer has: there is no
      // workspace to put a tab in.
      return false;
    }
  }
  return { fits, open };
}

export function useAttachmentOpener({
  workspaceId,
  workspaceDirectory,
  navigation,
  onPreview,
  away,
}: {
  workspaceId: string;
  workspaceDirectory: string;
  navigation?: Navigation;
  onPreview?(attachment: Attachment): void;
  // Drawn on a screen of its own, so a tab is only seen after going to its workspace.
  away?: boolean;
}) {
  const { messages: m } = useProgressLanguage();
  const toast = useToast();
  const openOnHostRpc = useRpc(openDeliverable);
  async function copyPath(attachment: Attachment, prefix = "") {
    try {
      await copyText(absolutePath(attachment.path!, workspaceDirectory));
      toast.show(`${prefix}${m.copyPathDone}`, { variant: prefix ? "warning" : "success" });
    } catch {
      toast.error(m.copyPathFailure);
    }
  }
  async function openOnHost(attachment: Attachment) {
    try {
      await openOnHostRpc({ workspaceId, workspaceDirectory, ref: attachment.ref });
      toast.show(m.opened(attachment.title), { variant: "success" });
    } catch (error) {
      await copyPath(attachment, `${errorText(error, m.openFailure)}. `);
    }
  }
  async function open(attachment: Attachment) {
    if (attachment.url) {
      try {
        if (navigation?.openBrowser) navigation.openBrowser({ url: attachment.url, workspaceId });
        else await openExternalUrl(attachment.url);
      } catch {
        toast.error(m.linkFailure);
      }
      return;
    }
    // A page's row is a link to it, which already opened it in a tab.
    if (isPage(attachment)) return;
    if (onPreview && isPreviewable(attachment)) {
      onPreview(attachment);
      return;
    }
    if (isHostOpenable(attachment)) await openOnHost(attachment);
    else await copyPath(attachment, `${m.openRefused}. `);
  }
  const layout = useLayout(workspaceId);
  // A file in Paseo's own tab, outside the dialog. A tab shows one file, so no folder.
  const openTab = layout
    ? (attachment: Attachment) => {
        try {
          layout.open({ panelId: "paseo/file", params: { path: absolutePath(attachment.path!, workspaceDirectory) } });
          if (away) navigation?.openWorkspace({ workspaceId });
        } catch (error) {
          toast.error(errorText(error, m.openFailure));
        }
      }
    : null;
  const sidebar = useSidebarOpener({ workspaceId, navigation, away });
  const openAside = (attachment: Attachment, event: GestureResponderEvent | undefined) => sidebar.open(attachment, workspaceDirectory, event);
  return { open, openOnHost, copyPath, openTab, openAside, fitsAside: sidebar.fits };
}

export const ATTACHMENT_ROW = { gap: 2, paddingVertical: 3, lineHeight: 17 };

const PAGE_LINK_FILL = Array(200).fill("████").join(" ");

// A Paseo Markdown link to a local file is the only way a plugin can open a tab,
// so a page's row holds a link to the page. On a phone the link covers the row,
// almost clear, because iOS ignores a view under 1% opaque. In a browser it stays
// hidden and the row clicks it, so the row stays one keyboard stop.
export function PageLink({ link, path }: { link: RefObject<View | null>; path: string }) {
  const target = localLinkTarget(path);
  if (Platform.OS === "web") {
    return (
      <View ref={link} style={{ display: "none" }}>
        <Markdown>{`[page](${target})`}</Markdown>
      </View>
    );
  }
  return (
    <View style={{ position: "absolute", top: 0, bottom: 0, start: 0, end: 0, overflow: "hidden", opacity: 0.011 }}>
      <Markdown>{`[${PAGE_LINK_FILL}](${target})`}</Markdown>
    </View>
  );
}

// The plugin compiles without the DOM's types.
type LinkElement = { querySelector(selector: string): { click(): void } | null };
let clickingPageLink = false;

// Opens a page row's link from the row's press, and is false for the press that
// click sends back to the row, which the first one already handled. On a phone
// the press landed on the link itself.
export function followPageLink(link: RefObject<View | null>): boolean {
  if (Platform.OS !== "web") return true;
  if (clickingPageLink) return false;
  clickingPageLink = true;
  try {
    (link.current as unknown as LinkElement | null)?.querySelector("a")?.click();
  } finally {
    clickingPageLink = false;
  }
  return true;
}

export function pageLinkRef(attachment: Attachment): RefObject<View | null> | null {
  return isPage(attachment) ? createRef<View>() : null;
}

// A question's attachments as pressable rows.
// Drawn in dialogs and the popover (surface1) unless `onSurface1` is false.
// `onOpen` also gets the whole list, so a preview can step through its siblings.
// `root` is the worktree root their paths are relative to.
export function AttachmentList({
  colors,
  attachments,
  root,
  onOpen,
  onSurface1 = true,
}: {
  colors: Colors;
  attachments: Attachment[];
  root: string;
  // `event` is the press, which says whether Shift was held. True when that put
  // the file in the sidebar.
  onOpen(attachment: Attachment, group: Attachment[], event?: GestureResponderEvent): boolean | void;
  onSurface1?: boolean;
}) {
  const { messages: m } = useProgressLanguage();
  if (!attachments.length) return null;
  return (
    <View style={{ gap: ATTACHMENT_ROW.gap }}>
      {attachments.map((attachment) => {
        const link = pageLinkRef(attachment);
        return (
          <PressableRow
            key={attachment.ref}
            colors={colors}
            onSurface1={onSurface1}
            accessibilityRole={attachment.url ? "link" : "button"}
            accessibilityLabel={m.openItem(attachment.title)}
            ref={titleHint(attachment.path && !isFolder(attachment) && Platform.OS === "web" ? m.shiftHint : undefined)}
            onPress={(event) => {
              // With Shift a page is offered to the sidebar first: its link opens it
              // in the main area, which is for when the sidebar can't take it.
              if (link && shiftHeld(event) && onOpen(attachment, attachments, event)) return;
              if (link && !followPageLink(link)) return;
              onOpen(attachment, attachments, link ? undefined : event);
            }}
            style={{
              flexDirection: "row",
              gap: 6,
              alignItems: "center",
              paddingVertical: ATTACHMENT_ROW.paddingVertical,
              paddingHorizontal: 4,
              marginHorizontal: -4,
              borderRadius: 4,
            }}
          >
            {/* A 14px slot, like a section icon, so the title lines up with the heading above. */}
            <View style={{ width: 14, alignItems: "center" }}>
              <Icon name={attachmentIcon(attachment)} size={12} color={colors.foregroundMuted} />
            </View>
            {/* The row is the target, so nothing in it is styled as a link. */}
            <Text numberOfLines={1} style={{ flexShrink: 1, color: colors.foreground, fontSize: 12, lineHeight: ATTACHMENT_ROW.lineHeight }}>
              {attachment.title}
            </Text>
            {shortName(attachment) !== attachment.title ? (
              <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, color: colors.foregroundMuted, fontSize: 11, lineHeight: 16 }}>
                {shortName(attachment)}
              </Text>
            ) : (
              <View style={{ flex: 1 }} />
            )}
            {link ? <PageLink link={link} path={absolutePath(attachment.path!, root)} /> : null}
          </PressableRow>
        );
      })}
    </View>
  );
}
