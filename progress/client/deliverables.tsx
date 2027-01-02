import type { PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { Icon, Markdown } from "@getpaseo/plugin/client/ui";
import React, { useState } from "react";
import { type GestureResponderEvent, Platform, Text, View } from "react-native";
import { isFolder, isPage, opensInTab } from "../shared/attachments";
import { filesIn, type DeliverableNode } from "../shared/deliverables";
import { localLinkTarget } from "../shared/markdown";
import {
  type Attachment,
  absolutePath,
  attachmentIcon,
  deliverableAttachment,
  followPageLink,
  PageLink,
  pageLinkRef,
  shortName,
  titleHint,
  useAttachmentOpener,
} from "./attachments";
import { formatClientAgo } from "./i18n";
import { IconSwap, PressScale } from "./motion";
import { StackedDialog } from "./dialog-stack";
import { useOpened } from "./opened";
import { galleryFiles } from "./preview";
import { PressableRow } from "./row";
import { ShowMoreRow, usePaged } from "./show-more";
import { useProgressLanguage } from "./language";

export { absolutePath } from "./attachments";

type Colors = PluginWorkspacePanelProps["theme"]["colors"];
type Navigation = PluginWorkspacePanelProps["navigation"];
type FileNode = Extract<DeliverableNode, { kind: "file" }>;
type TaskNode = Extract<DeliverableNode, { kind: "task" }>;

const ROW_GAP = 8;
const BUTTON_PAIR_GAP = 4;
const TAP_AREA_FILL = Array(8).fill("████").join(" ");

interface Shared {
  colors: Colors;
  now: number;
  workspaceId: string;
  navigation: Navigation;
  // `board` is the worktree root the file's path is relative to.
  onPreview(attachment: Attachment, board: string): void;
  // Opens the ticket a task's row stands for, when the list has it.
  onOpenTask?(unit: string): void;
}

// The Deliverables tab: what the user would open, newest first and 10 at a time
// (see usePaged). The arrow of a row opens what is folded under it in place, and
// the rest of the row opens the file, like a task in the Activity feed.
export function DeliverablesList({ nodes, ...list }: Omit<Shared, "onPreview"> & { nodes: DeliverableNode[] }) {
  const [previewing, setPreviewing] = useState<{ attachment: Attachment; board: string } | null>(null);
  const { colors, now, workspaceId, navigation } = list;
  // Previous and Next step through the files of one board: a dialog reads only one.
  const beside = previewing ? filesIn(nodes).filter((file) => file.board === previewing.board) : [];
  return (
    <View>
      <NodeList {...list} nodes={nodes} onPreview={(attachment, board) => setPreviewing({ attachment, board })} />
      <StackedDialog
        colors={colors}
        now={now}
        onClose={() => setPreviewing(null)}
        context={{ workspaceId, workspaceDirectory: previewing?.board ?? "", navigation }}
        root={
          previewing
            ? {
                kind: "preview",
                attachment: previewing.attachment,
                group: galleryFiles(beside.map((file) => deliverableAttachment(file.deliverable))),
                fullScreen: false,
              }
            : null
        }
      />
    </View>
  );
}

function NodeList({ nodes, ...list }: Shared & { nodes: DeliverableNode[] }) {
  const paged = usePaged(nodes);
  return (
    <View>
      {paged.shown.map((node, index) => (
        <View key={node.key} style={{ borderTopWidth: index ? 1 : 0, borderTopColor: list.colors.border }}>
          <NodeRow {...list} node={node} only={nodes.length === 1} />
        </View>
      ))}
      <ShowMoreRow colors={list.colors} total={nodes.length} paged={paged} />
    </View>
  );
}

function NodeRow({ node, only, ...list }: Shared & { node: DeliverableNode; only: boolean }) {
  const { open, toggle } = useOpened(`${list.workspaceId} deliverable ${node.key}`, only);
  return (
    <>
      {node.kind === "file" ? (
        <FileRow {...list} node={node} open={open} onToggle={toggle} />
      ) : (
        <TaskRow {...list} node={node} open={open} onToggle={toggle} />
      )}
      {open && node.parts.length ? (
        <View style={{ marginStart: 16, borderStartWidth: 1, borderStartColor: list.colors.border }}>
          <NodeList {...list} nodes={node.parts} />
        </View>
      ) : null}
    </>
  );
}

// Takes the place of the row's icon, so that the titles stay in one line.
function Chevron({ colors, open, title, onPress }: { colors: Colors; open: boolean; title: string; onPress(): void }) {
  const { messages: m } = useProgressLanguage();
  const chevron = open ? "ChevronDown" : "ChevronRight";
  return (
    <PressableRow
      colors={colors}
      accessibilityRole="button"
      aria-expanded={open}
      accessibilityLabel={m.toggleFolded(open, title)}
      onPress={onPress}
      style={{ width: 10 + 14 + ROW_GAP, paddingStart: 10, paddingTop: 10 }}
    >
      <IconSwap swapKey={chevron} size={14}>
        <Icon name={chevron} size={14} color={colors.foregroundMuted} />
      </IconSwap>
    </PressableRow>
  );
}

function Lines({ colors, title, meta, hint }: { colors: Colors; title: string; meta: Array<string | undefined>; hint?: string }) {
  return (
    <View ref={titleHint(hint)} style={{ flex: 1, minWidth: 0, gap: 1 }}>
      {/* What the agent found is the headline; the row itself is what opens. */}
      <Text numberOfLines={3} style={{ color: colors.foreground, fontSize: 13, lineHeight: 18 }}>
        {title}
      </Text>
      <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 17 }}>
        {meta.filter(Boolean).join(" · ")}
      </Text>
    </View>
  );
}

// A task whose reports are in, while the task itself has handed none in.
function TaskRow({ node, open, onToggle, colors, now, onOpenTask }: Omit<Shared, "onPreview"> & { node: TaskNode; open: boolean; onToggle(): void }) {
  const { messages: m, locale } = useProgressLanguage();
  const { unit, title } = node;
  const ticket = unit && onOpenTask ? () => onOpenTask(unit) : undefined;
  return (
    <View style={{ flexDirection: "row" }}>
      <Chevron colors={colors} open={open} title={title} onPress={onToggle} />
      <PressableRow
        colors={colors}
        accessibilityRole="button"
        accessibilityLabel={ticket ? m.details(title) : m.toggleFolded(open, title)}
        onPress={ticket ?? onToggle}
        style={{ flex: 1, minWidth: 0, flexDirection: "row", paddingEnd: 10, paddingVertical: 8 }}
      >
        <Lines colors={colors} title={title} meta={[m.foldedCount(node.parts.length), formatClientAgo(locale, node.at, now)]} />
      </PressableRow>
    </View>
  );
}

function FileRow({
  node,
  open: expanded,
  onToggle,
  colors,
  now,
  workspaceId,
  navigation,
  onPreview,
}: Shared & { node: FileNode; open: boolean; onToggle(): void }) {
  const { messages: m, locale } = useProgressLanguage();
  const { deliverable, board, parts } = node;
  const { open, copyPath, openTab, openAside, fitsAside } = useAttachmentOpener({
    workspaceId,
    workspaceDirectory: board,
    navigation,
    onPreview: (attachment) => onPreview(attachment, board),
  });
  const attachment = deliverableAttachment(deliverable);
  // A page's row already opens it in a tab, and a tab shows no folder.
  const tabbed = openTab && deliverable.path && !isFolder(attachment) && !isPage(attachment) ? openTab : null;
  // Without a handle on the tabs, a link in the row can still open a PDF in one.
  const linked = !openTab && opensInTab(attachment, { platform: Platform.OS });
  const tab = Boolean(tabbed || linked);
  const link = pageLinkRef(attachment);
  return (
    <View style={{ flexDirection: "row" }}>
      {parts.length ? <Chevron colors={colors} open={expanded} title={deliverable.title} onPress={onToggle} /> : null}
      <PressableRow
        colors={colors}
        accessibilityRole={deliverable.url ? "link" : "button"}
        accessibilityLabel={m.openItem(deliverable.title)}
        onPress={(event) => {
          if (openAside(attachment, event)) return;
          if (link && !followPageLink(link)) return;
          void open(attachment);
        }}
        style={{ flex: 1, minWidth: 0, flexDirection: "row", gap: ROW_GAP, paddingStart: parts.length ? 0 : 10, paddingEnd: 10, paddingVertical: 8 }}
      >
        {parts.length ? null : (
          // Optical: centers the 14px icon on the 18px title line.
          <View style={{ paddingTop: 2 }}>
            <Icon name={attachmentIcon(attachment)} size={14} color={colors.foregroundMuted} />
          </View>
        )}
        {/* The full path is one press of Copy away. */}
        <Lines
          colors={colors}
          title={deliverable.title}
          hint={fitsAside(attachment) ? m.shiftHint : undefined}
          // The count first: a narrow row cuts the line off at its end.
          meta={[
            parts.length ? m.foldedCount(parts.length) : undefined,
            shortName(attachment),
            deliverable.ticketLabel ?? deliverable.ticketId,
            formatClientAgo(locale, deliverable.addedAt, now),
          ]}
        />
        {/* Under Copy, so Copy still takes its own presses. */}
        {link ? <PageLink link={link} path={absolutePath(deliverable.path!, board)} /> : null}
        {linked ? <TabLink colors={colors} label={m.openInTab(deliverable.title)} target={localLinkTarget(absolutePath(deliverable.path!, board))} /> : null}
        {tabbed ? (
          <RowButton
            colors={colors}
            icon="SquareArrowOutUpRight"
            label={m.openInTab(deliverable.title)}
            hint={fitsAside(attachment) ? m.shiftHint : undefined}
            paired
            onPress={(event) => {
              if (!openAside(attachment, event)) tabbed(attachment);
            }}
          />
        ) : null}
        {deliverable.path ? (
          <RowButton
            colors={colors}
            icon="Copy"
            label={m.copyItemPath(deliverable.title)}
            hitSlop={tab ? { top: 6, bottom: 6, left: BUTTON_PAIR_GAP / 2, right: 6 } : 6}
            onPress={() => void copyPath(attachment)}
          />
        ) : (
          <View style={{ paddingTop: 2 }}>
            <Icon name="ExternalLink" size={14} color={colors.foregroundMuted} />
          </View>
        )}
      </PressableRow>
    </View>
  );
}

// A 22px button that centers on the 18px title line.
function RowButton({
  colors,
  icon,
  label,
  hitSlop,
  hint,
  paired,
  onPress,
}: {
  colors: Colors;
  icon: string;
  label: string;
  hitSlop?: number | { top: number; bottom: number; left: number; right: number };
  hint?: string;
  // The first of two, which stand closer than the row's other parts.
  paired?: boolean;
  onPress(event: GestureResponderEvent): void;
}) {
  return (
    <PressScale
      ref={titleHint(hint)}
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={hitSlop ?? { top: 6, bottom: 6, left: 6, right: BUTTON_PAIR_GAP / 2 }}
      outerStyle={{ marginTop: -2, alignSelf: "flex-start", ...(paired ? { marginEnd: BUTTON_PAIR_GAP - ROW_GAP } : {}) }}
      onPress={onPress}
      // A step above the row's own hover tint (surface1), so it reads as its own target.
      style={({ pressed, hovered }) => ({
        padding: 4,
        borderRadius: 4,
        backgroundColor: pressed ? colors.border : hovered ? colors.surface2 : "transparent",
      })}
    >
      <Icon name={icon} size={14} color={colors.foregroundMuted} />
    </PressScale>
  );
}

function keepPressFromRow() {}

// A Paseo Markdown link to a local file is how an app without a handle on the
// tabs opens one. A browser sends touches to a clear view; iOS ignores a view
// under 1% opaque.
function TabLink({ colors, label, target }: { colors: Colors; label: string; target: string }) {
  const linkTakesFocus = Platform.OS === "web";
  return (
    <PressScale
      accessibilityRole="button"
      accessibilityLabel={label}
      focusable={!linkTakesFocus}
      outerStyle={{ marginTop: -2, marginEnd: BUTTON_PAIR_GAP - ROW_GAP, alignSelf: "flex-start" }}
      onPress={keepPressFromRow}
      style={({ pressed, hovered }) => ({
        padding: 4,
        borderRadius: 4,
        overflow: "hidden",
        backgroundColor: pressed ? colors.border : hovered ? colors.surface2 : "transparent",
      })}
    >
      <Icon name="Maximize2" size={14} color={colors.foregroundMuted} />
      <View style={{ position: "absolute", top: -24, start: -24, width: 72, height: 72, opacity: Platform.OS === "web" ? 0 : 0.011 }}>
        <Markdown>{`[${TAP_AREA_FILL}](${target})`}</Markdown>
      </View>
    </PressScale>
  );
}
