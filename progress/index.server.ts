import type { PluginServerContext } from "@getpaseo/plugin/server";
import { handleGetAttention, handleGetCleared, handleGetDashboard, handleListFolders, handleMarkPanelOpened, handleSetHistoryFolder } from "./server/dashboard";
import { handleGetEntry } from "./server/entry";
import { handleWatchInbox, startNotifying } from "./server/inbox";
import { handleInstallLauncher, handleLauncherStatus } from "./server/launcher";
import { handleCanOpenOnHost, handleOpenDeliverable, handlePreviewDeliverable, handleReadDeliverablePiece } from "./server/open";
import { mirrorQuestionMode } from "./server/question-mode";
import { handleAnswerQuestion, handleGetAddressees, handleSendAnswerAgain, sendWhatFailedTo, startSendingAnswers } from "./server/questions";
import { handleInstallSkill, handleReadSkill, handleSkillStatus, repairSkill } from "./server/skill";
import { stateRoot } from "./server/store";
import { makeFolder } from "./server/system";
import { attachProgressTools, handleToolsStatus } from "./server/tool";
import { bringUpToDate } from "./server/upkeep";
import { handleDismissWhatsNew, handleGetWhatsNew } from "./server/whats-new";
import {
  canOpenOnHost,
  dismissWhatsNew,
  getAttention,
  answerQuestion,
  getAddressees,
  getCleared,
  getDashboard,
  getEntry,
  getLauncherStatus,
  getSkillStatus,
  getToolsStatus,
  getWhatsNew,
  installLauncher,
  installSkill,
  listFolders,
  readSkill,
  markPanelOpened,
  openDeliverable,
  previewDeliverable,
  readDeliverablePiece,
  sendAnswerAgain,
  setHistoryFolder,
  watchInbox,
} from "./shared/rpc";
import { displaySettings, questionSettings } from "./shared/settings";

export default async function contribute(server: PluginServerContext) {
  server.handle(getDashboard, handleGetDashboard);
  server.handle(getCleared, handleGetCleared);
  server.handle(getEntry, handleGetEntry);
  server.handle(getAttention, handleGetAttention);
  server.handle(answerQuestion, handleAnswerQuestion);
  server.handle(getAddressees, handleGetAddressees);
  server.handle(sendAnswerAgain, handleSendAnswerAgain);
  server.handle(watchInbox, handleWatchInbox);
  server.handle(markPanelOpened, handleMarkPanelOpened);
  server.handle(getLauncherStatus, handleLauncherStatus);
  server.handle(installLauncher, handleInstallLauncher);
  server.handle(openDeliverable, handleOpenDeliverable);
  server.handle(canOpenOnHost, handleCanOpenOnHost);
  server.handle(previewDeliverable, handlePreviewDeliverable);
  server.handle(readDeliverablePiece, handleReadDeliverablePiece);
  server.handle(getSkillStatus, handleSkillStatus);
  server.handle(installSkill, handleInstallSkill);
  server.handle(readSkill, handleReadSkill);
  server.handle(listFolders, handleListFolders);
  server.handle(setHistoryFolder, handleSetHistoryFolder);
  server.handle(getToolsStatus, handleToolsStatus);
  server.handle(getWhatsNew, handleGetWhatsNew);
  server.handle(dismissWhatsNew, handleDismissWhatsNew);
  // Settles a new install before any panel opens. Opening one makes a
  // worktree folder, which would look like an earlier version's.
  void handleGetWhatsNew().catch(() => {});
  void repairSkill();
  attachProgressTools(server);
  server.registerSettings(displaySettings);
  const mirror = mirrorQuestionMode(server.registerSettings(questionSettings));
  await makeFolder(stateRoot());
  void bringUpToDate();
  const stopSending = startSendingAnswers(server.paseo);
  const stopNotifying = await startNotifying(server.notifications, server.dataDir);
  // Not awaited: the agent opens only once this returns.
  server.addHook("agent.open.before", async ({ request }) => {
    if (request.purpose === "interactive") sendWhatFailedTo(server.paseo, request.agentId);
  });
  return async () => {
    stopSending();
    stopNotifying();
    await mirror.stop();
  };
}
