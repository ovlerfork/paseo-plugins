import type { PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { Icon, Modal } from "@getpaseo/plugin/client/ui";
import React, { useEffect, useRef, useState } from "react";
import type { GestureResponderEvent } from "react-native";
import { isFolder, isPage } from "../shared/attachments";
import { type Dashboard, type Liveness, type Question, EMPTY_DASHBOARD } from "../shared/dashboard";
import { type Attachment, attachmentIcon, isPreviewable, lineAttachment, useAttachmentOpener, useSidebarOpener } from "./attachments";
import { NarrowProvider } from "./narrow";
import { BackButton, galleryFiles, PreviewContent } from "./preview";
import { previewKind } from "../shared/attachments";
import { QuestionView } from "./questions";
import { TicketStoryView } from "./ticket-dialog";
import { ProgressLanguageProvider, useProgressLanguage } from "./language";
import { findUnit, type LogLine, type Unit } from "../shared/units";
import { EntryView } from "./entry";

type Colors = PluginWorkspacePanelProps["theme"]["colors"];
type AttachmentContext = { workspaceId: string; workspaceDirectory: string; navigation?: PluginWorkspacePanelProps["navigation"]; away?: boolean };

// What the dialog is showing. A preview keeps the files beside it for Previous and Next,
// and whether its image fills the window. `leftFullScreen` puts focus back on the
// Full screen button; it lives here because leaving can remount the preview.
// `board` is the worktree root a step reads from, when it isn't the dialog's own.
export type Step = { board?: string } & (
  | { kind: "ticket"; id: string; unitKey?: string }
  | { kind: "question"; id: string }
  | { kind: "entry"; line: LogLine; unitKey?: string }
  | { kind: "preview"; attachment: Attachment; group: Attachment[]; fullScreen: boolean; leftFullScreen?: boolean }
);

// The tickets and boards an Activity line can lead to.
export interface DialogTree {
  units: Unit[];
  boards: Array<{ root: string; dashboard: Dashboard }>;
  liveness(unit: Unit): Liveness;
}

// Paseo gives each dialog its own backdrop, so opening a second one darkens
// the screen while the first fades out; steps swap content inside this one instead.
export function StackedDialog({
  colors,
  root,
  onClose,
  questions = [],
  dashboard,
  unit,
  tree,
  now,
  liveness = "running",
  compact = false,
  context,
  onLeave,
}: {
  colors: Colors;
  root: Step | null;
  onClose(): void;
  // A file left the dialog for a tab of its own.
  onLeave?(): void;
  questions?: Question[];
  // Needed only when it opens on a ticket.
  dashboard?: Dashboard;
  // The ticket it opened on, with its parts.
  unit?: Unit;
  tree?: DialogTree;
  now: number;
  liveness?: Liveness;
  // Paseo's phone-sized layout; the ticket's tabs scroll sideways there.
  compact?: boolean;
  context: AttachmentContext;
}) {
  const { messages: m } = useProgressLanguage();
  // Paseo's Modal keeps drawing its content while it fades out, so closing keeps the steps.
  const [steps, setSteps] = useState<Step[]>(root ? [root] : []);
  const rootKey = root ? stepKey(root) : null;
  const [stepsFor, setStepsFor] = useState(rootKey);
  if (stepsFor !== rootKey) {
    setStepsFor(rootKey);
    if (root) setSteps([root]);
  }
  // The list an attachment was opened from, so its preview can step through the rest.
  const group = useRef<Attachment[]>([]);
  // What opens from a step reads the same board, unless it names another.
  const push = (step: Step) => setSteps((current) => [...current, { board: current.at(-1)?.board, ...step }]);
  const replaceTop = (step: Step) => setSteps((current) => [...current.slice(0, -1), step]);
  const top = steps.at(-1);
  const stepContext = top?.board ? { ...context, workspaceDirectory: top.board } : context;
  const opener = useAttachmentOpener({
    ...stepContext,
    onPreview: (attachment) => push({ kind: "preview", attachment, group: galleryFiles(group.current), fullScreen: false }),
  });
  // An Activity line names its own board, so it goes past the step's opener.
  const sidebar = useSidebarOpener(context);
  const openAttachment = (attachment: Attachment, from: Attachment[], event?: GestureResponderEvent) => {
    group.current = from;
    if (opener.openAside(attachment, event)) {
      // The sidebar is behind the dialog.
      onClose();
      onLeave?.();
      return true;
    }
    // A link or a page opens outside the dialog; close first so it isn't left behind it.
    if (attachment.url || isPage(attachment)) onClose();
    void opener.open(attachment);
  };
  // Opens the agent's chat in its workspace, with the dialog out of the way.
  const openAgent = context.navigation
    ? (agentId: string) => {
        onClose();
        context.navigation!.openAgent({ agentId });
      }
    : undefined;
  const openWorkspace = context.navigation
    ? (workspaceId: string) => {
        onClose();
        context.navigation!.openWorkspace({ workspaceId });
      }
    : undefined;
  const back = steps.length > 1 ? () => setSteps((current) => current.slice(0, -1)) : undefined;

  // The ticket a step is about, as the list has it now.
  const key = top?.kind === "ticket" || top?.kind === "entry" ? top.unitKey : undefined;
  const stepUnit = key ? findUnit(tree?.units ?? (unit ? [unit] : []), key) : undefined;
  // The feed's own dialog has no `dashboard`: its boards are all in `tree`.
  const boardNow =
    tree?.boards.find((candidate) => candidate.root === top?.board)?.dashboard ??
    (top?.board && top.board !== context.workspaceDirectory ? stepUnit?.dashboard : dashboard);
  const ticketUnit = key ? stepUnit : unit;
  const ticketBoard = key ? stepUnit?.dashboard : dashboard;
  const ticket = top?.kind === "ticket" ? ticketBoard?.tickets.find((candidate) => candidate.id === top.id) : undefined;
  const entry = top?.kind === "entry" ? top : undefined;
  const entryBoard = entry ? (boardNow ?? entry.line.dashboard) : EMPTY_DASHBOARD;
  const stepQuestions = top?.board && boardNow ? [...boardNow.questions.open, ...boardNow.questions.answered] : questions;
  const question = top?.kind === "question" ? stepQuestions.find((candidate) => candidate.id === top.id) : undefined;
  const preview = top?.kind === "preview" ? top : undefined;
  const setFullScreen = (on: boolean) => preview && replaceTop({ ...preview, fullScreen: on, leftFullScreen: !on });
  // The ticket or question it opened on went away (answered elsewhere, or a new run): close rather than show a blank dialog.
  const rootMissing =
    root !== null &&
    (root.kind === "ticket"
      ? !dashboard?.tickets.some((candidate) => candidate.id === root.id)
      : root.kind === "question"
        ? !questions.some((candidate) => candidate.id === root.id)
        : false);
  useEffect(() => {
    if (rootMissing) onClose();
  }, [rootMissing]);
  const [previewLong, setPreviewLong] = useState(false);
  const title = ticket
    ? `${ticket.id} · ${ticket.title}`
    : question
      ? `${question.id} · ${question.title}`
      : preview
        ? preview.attachment.title
        : entry
          ? m.activity
          : "";
  const icon = question ? "MessageCircleQuestion" : preview ? attachmentIcon(preview.attachment) : entry ? "Activity" : "ListChecks";
  const openLine = (line: LogLine, on?: Unit, event?: GestureResponderEvent) => {
    const file = lineAttachment(line);
    if (file && sidebar.open(file, line.board, event)) {
      onClose();
      onLeave?.();
      return;
    }
    push({ kind: "entry", line, unitKey: on?.key, board: line.board });
  };
  const openUnit = (on: Unit) => push({ kind: "ticket", id: on.ticket.id, unitKey: on.key, board: on.board });

  return (
    <Modal
      title={title}
      icon={<Icon name={icon} size={16} color={colors.foregroundMuted} />}
      open={Boolean(root)}
      onOpenChange={(next) => {
        if (next) return;
        // Esc leaves full screen first; the dialog stays open under it.
        if (preview?.fullScreen) setFullScreen(false);
        else onClose();
      }}
    >
      {/* One Modal.Content for every step: replacing it would re-present the sheet on phones.
          Full screen turns its scrolling off. The image's fixed position reaches the window only
          when no ancestor has a transform, and a scroll view has one. */}
      <Modal.Content scrollable={!(preview && (previewLong || preview.fullScreen))}>
        <ProgressLanguageProvider>
          {/* A dialog has room for clock times, however narrow the panel that opened it. */}
          <NarrowProvider value={false}>
            {preview ? (
              <PreviewContent
                colors={colors}
                attachment={preview.attachment}
                workspaceId={context.workspaceId}
                workspaceDirectory={stepContext.workspaceDirectory}
                onOpenOnHost={() => {
                  onClose();
                  void opener.openOnHost(preview.attachment);
                }}
                onOpenTab={
                  opener.openTab && preview.attachment.path && !isFolder(preview.attachment)
                    ? (event) => {
                        onClose();
                        onLeave?.();
                        if (!opener.openAside(preview.attachment, event)) opener.openTab!(preview.attachment);
                      }
                    : undefined
                }
                onCopyPath={() => void opener.copyPath(preview.attachment)}
                onBack={back}
                gallery={{
                  items: preview.group,
                  onSelect: (attachment) =>
                    replaceTop({
                      ...preview,
                      attachment,
                      fullScreen: preview.fullScreen && previewKind(attachment.path ?? "") === "image",
                      leftFullScreen: false,
                    }),
                }}
                onLong={setPreviewLong}
                ownScroll={previewLong || preview.fullScreen}
                fullScreen={preview.fullScreen}
                leftFullScreen={preview.leftFullScreen === true}
                onFullScreen={setFullScreen}
                onOpenEntry={openAttachment}
              />
            ) : (
              <>
                {back && (ticket || entry) ? <BackButton colors={colors} onPress={back} /> : null}
                {entry ? (
                  <EntryView
                    colors={colors}
                    line={entry.line}
                    unit={stepUnit}
                    dashboard={entryBoard}
                    now={now}
                    onOpenTicket={openUnit}
                    onOpenQuestion={(id) => push({ kind: "question", id })}
                    onOpenAttachment={openAttachment}
                    onOpenAgent={openAgent}
                  />
                ) : null}
                {ticket && ticketBoard ? (
                  <TicketStoryView
                    // Each ticket keeps its own chosen tab.
                    key={`${top?.board ?? ""} ${ticket.id}`}
                    colors={colors}
                    dashboard={ticketBoard}
                    ticket={ticket}
                    unit={ticketUnit}
                    onOpenLine={openLine}
                    onOpenTicket={openUnit}
                    now={now}
                    liveness={(key && stepUnit && tree?.liveness(stepUnit)) || liveness}
                    compact={compact}
                    context={stepContext}
                    onOpenAgent={openAgent}
                    onOpenWorkspace={openWorkspace}
                    onOpenAttachment={openAttachment}
                    onOpenQuestion={(id) => push({ kind: "question", id })}
                  />
                ) : null}
                {question ? (
                  <QuestionView
                    colors={colors}
                    question={question}
                    now={now}
                    root={stepContext.workspaceDirectory}
                    onAnswered={back ?? onClose}
                    onOpenAttachment={openAttachment}
                  >
                    {back ? <BackButton colors={colors} onPress={back} /> : null}
                  </QuestionView>
                ) : null}
              </>
            )}
          </NarrowProvider>
        </ProgressLanguageProvider>
      </Modal.Content>
    </Modal>
  );
}

// Opens the files of what is on screen, those that preview in a dialog over it.
// `onLeave` runs when a file opens somewhere else.
export function useFileDialog({ colors, now, context, onLeave }: { colors: Colors; now: number; context: AttachmentContext; onLeave?(): void }) {
  const [previewing, setPreviewing] = useState<{ attachment: Attachment; group: Attachment[] } | null>(null);
  const group = useRef<Attachment[]>([]);
  const opener = useAttachmentOpener({ ...context, onPreview: (attachment) => setPreviewing({ attachment, group: galleryFiles(group.current) }) });
  return {
    openFile(attachment: Attachment, from: Attachment[], event?: GestureResponderEvent) {
      group.current = from;
      if (opener.openAside(attachment, event)) {
        onLeave?.();
        return true;
      }
      if (!isPreviewable(attachment)) onLeave?.();
      void opener.open(attachment);
    },
    dialog: (
      <StackedDialog
        colors={colors}
        now={now}
        onClose={() => setPreviewing(null)}
        context={context}
        onLeave={onLeave}
        root={previewing ? { kind: "preview", ...previewing, fullScreen: false } : null}
      />
    ),
  };
}

function stepKey(step: Step): string {
  if (step.kind === "preview") return `preview:${step.attachment.ref}`;
  return step.kind === "entry" ? `entry:${step.line.key}:${step.line.at}` : `${step.kind}:${step.id}`;
}
