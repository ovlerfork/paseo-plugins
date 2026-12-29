import { defineTranslations, type PluginClientContext } from "@getpaseo/plugin/client";
import { Platform } from "react-native";
import { ProgressPanel } from "./client/panel";
import { InboxRow, InboxScreen, QUESTIONS_SCREEN } from "./client/inbox";
import { messages as en } from "./client/locales/en";
import { messages as zhCN } from "./client/locales/zh-CN";
import { contributePills, progressPanel } from "./client/pills";
import { QuestionSettings } from "./client/settings";
import { ProgressLanguageProvider } from "./client/language";
import { PdfPanel } from "./client/pdf";
import { showsPdfs } from "./shared/attachments";
import { CHAT_ROW_KIND, CHAT_ROW_VERSION, chatRowSchema, transformChatRow } from "./client/chat-row";
import { ChatRowView } from "./client/chat-row-view";

const SETTINGS_ID = "settings";
// What Paseo itself writes for the plugin follows the app's language.
const titles = defineTranslations({ resources: { en: { questions: en.openQuestions }, "zh-CN": { questions: zhCN.openQuestions } } });

export default function contribute(client: PluginClientContext) {
  const stopPills = contributePills(client);
  const panel = progressPanel();
  const stopPanel = client.addWorkspacePanel({
    id: panel.id,
    title: "Progress",
    icon: "ListChecks",
    locations: [panel.location],
    Component: (props) => (
      <ProgressLanguageProvider>
        <ProgressPanel {...props} openSettings={() => client.openSettings(SETTINGS_ID)} />
      </ProgressLanguageProvider>
    ),
  });
  const stopCommand = client.addCommandCenterItem({
    id: "open-progress",
    title: "Open Progress",
    icon: "ListChecks",
    keywords: ["dashboard", "tickets", "status", "questions"],
    context: "workspace",
    onSelect({ openPanel }) {
      openPanel(panel.id, { location: panel.location });
    },
  });
  const stopScreen = client.addScreen({
    id: QUESTIONS_SCREEN,
    title: titles.message("questions"),
    Component: (props) => (
      <ProgressLanguageProvider>
        <InboxScreen {...props} />
      </ProgressLanguageProvider>
    ),
  });
  const stopRow = client.addSidebarHeaderItem({
    id: QUESTIONS_SCREEN,
    title: titles.message("questions"),
    Component: (props) => (
      <ProgressLanguageProvider>
        <InboxRow {...props} />
      </ProgressLanguageProvider>
    ),
  });
  // The plugin's only notifications are about a question (server/inbox.ts).
  const stopNotifications = client.onNotificationOpen(({ event, openScreen }) => {
    openScreen({ screenId: QUESTIONS_SCREEN, params: event.data as { board: string; id: string } });
  });

  const stopPdf = showsPdfs(Platform.OS)
    ? client.addFilePanel({
        id: "pdf",
        title: "PDF",
        icon: "BookOpenText",
        files: { extensions: ["pdf"] },
        Component: (props) => (
          <ProgressLanguageProvider>
            <PdfPanel {...props} />
          </ProgressLanguageProvider>
        ),
      })
    : () => {};
  const stopSettings = client.addSettingsScreen({
    id: SETTINGS_ID,
    title: "Settings",
    icon: "Settings",
    Component: (props) => (
      <ProgressLanguageProvider>
        <QuestionSettings {...props} />
      </ProgressLanguageProvider>
    ),
  });
  const stopTransformer = client.addTimelineTransformer({ id: "tool-calls", query: { itemType: "tool_call" }, transform: transformChatRow });
  const stopRenderer = client.addTimelineRenderer({
    kind: CHAT_ROW_KIND,
    version: CHAT_ROW_VERSION,
    schema: chatRowSchema,
    Component: (props) => (
      <ProgressLanguageProvider>
        <ChatRowView {...props} />
      </ProgressLanguageProvider>
    ),
  });

  return () => {
    void stopTransformer();
    void stopRenderer();
    void stopPdf();
    void stopSettings();
    void stopPanel();
    void stopCommand();
    void stopScreen();
    void stopRow();
    stopNotifications();
    stopPills();
  };
}
