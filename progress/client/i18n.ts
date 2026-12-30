import { type Cleared, type HeadlinePart, NOTHING_CLEARED, standing } from "../shared/dashboard";
import { answerLabel } from "../shared/questions";
import type { LanguagePreference } from "../shared/settings";
import type { TimelineLabel } from "../shared/ticket-story";
import { isFinished, type LogLine, type Tree } from "../shared/units";
import type { ProgressMessages } from "./messages";
import { messages as en } from "./locales/en";
import { messages as zhCN } from "./locales/zh-CN";

export type { ProgressMessages } from "./messages";
export type ProgressLocale = "en" | "zh-CN";

export function systemLocale(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().locale;
  } catch {
    return "en";
  }
}

export function resolveLocale(preference: LanguagePreference, system = systemLocale()): ProgressLocale {
  if (preference !== "system") return preference;
  const [language, ...rest] = system.replaceAll("_", "-").toLowerCase().split("-");
  // Extensions like "-u-nu-hanidec" say nothing about the script.
  const singleton = rest.findIndex((part) => part.length === 1);
  const subtags = singleton === -1 ? rest : rest.slice(0, singleton);
  if (language !== "zh") return "en";
  // A script tag beats the region: zh-Hans-HK is Simplified.
  if (subtags.includes("hans")) return "zh-CN";
  if (subtags.includes("hant")) return "en";
  return subtags.length === 0 || subtags.some((part) => ["cn", "sg"].includes(part)) ? "zh-CN" : "en";
}

export function messagesFor(locale: ProgressLocale): ProgressMessages {
  return locale === "zh-CN" ? zhCN : en;
}

export function formatClientMinutes(locale: ProgressLocale, totalMin: number): string {
  const m = messagesFor(locale);
  const whole = Math.max(0, Math.floor(totalMin));
  if (whole < 1) return m.lessThanMinute;
  const hours = Math.floor(whole / 60);
  const minutes = whole % 60;
  return !hours ? m.minutes(minutes) : minutes ? m.hoursMinutes(hours, minutes) : m.hours(hours);
}

export function formatClientWorkDone(locale: ProgressLocale, doneMin: number, totalMin: number, tookMin?: number): string {
  if (tookMin !== undefined) return formatClientMinutes(locale, tookMin);
  const m = messagesFor(locale);
  return m.workDone(doneMin < 1 ? m.zeroMinutes : formatClientMinutes(locale, doneMin), formatClientMinutes(locale, totalMin));
}

export function formatClientClock(locale: ProgressLocale, iso: string): string {
  return new Intl.DateTimeFormat(locale, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(iso));
}

export function formatClientTimeOfDay(locale: ProgressLocale, iso: string, nowMs: number): string {
  const date = new Date(iso);
  const now = new Date(nowMs);
  const sameDay = date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth() && date.getDate() === now.getDate();
  return sameDay ? new Intl.DateTimeFormat(locale, { hour: "numeric", minute: "2-digit" }).format(date) : formatClientClock(locale, iso);
}

export function formatClientAgo(locale: ProgressLocale, iso: string, nowMs: number): string {
  const m = messagesFor(locale);
  const minutes = (nowMs - Date.parse(iso)) / 60_000;
  return minutes < 1 ? m.justNow : m.ago(formatClientMinutes(locale, minutes));
}

export function clientHeadline(
  locale: ProgressLocale,
  tree: Pick<Tree, "units" | "done" | "total" | "questions" | "stuck">,
  itemLabel = "Ticket",
  cleared: Cleared = NOTHING_CLEARED,
): HeadlinePart[] {
  const m = messagesFor(locale);
  const parts: HeadlinePart[] = standingTexts(m, tree, cleared)?.map((text) => ({ text, tone: "normal" })) ?? [
    { text: m.headlineDone(tree.done, tree.total, itemLabel), tone: "normal" },
  ];
  if (tree.questions) parts.push({ text: m.questionsWaiting(tree.questions), tone: "normal" });
  const stuck = tree.stuck.live.length;
  if (stuck) parts.push({ text: m.stuckCount(stuck), tone: "danger" });
  return parts;
}

// Counts the rows of the list below. What closed agents left open is not in progress.
function standingTexts(m: ProgressMessages, { units }: Pick<Tree, "units">, cleared: Cleared): string[] | undefined {
  const left = units.filter((unit) => unit.abandoned && !isFinished(unit));
  const counts = standing(
    units.filter((unit) => !left.includes(unit)).map(({ ticket }) => ticket),
    cleared,
  );
  if (!counts) return undefined;
  const { working, notStarted, done } = counts;
  return [
    working ? m.inProgressCount(working) : "",
    notStarted ? m.notStartedCount(notStarted) : "",
    left.length ? m.leftOpen(left.length) : "",
    done ? m.doneCount(done) : "",
  ].filter(Boolean);
}

export function logLineText(m: ProgressMessages, line: LogLine): string {
  switch (line.kind) {
    case "opened":
    case "change": {
      const { status, stage, note } = line.change;
      const what = [line.kind === "opened" ? m.added : status && m.status[status], stage && m.stageLabel(stage)].filter(Boolean).join(m.listSeparator);
      return [what, note].filter(Boolean).join(m.colon);
    }
    case "asked":
      return m.logAsked(line.question.id, line.question.title);
    case "answered": {
      const { answer, id, title } = line.question;
      return m.logAnswered(id, title, [answer!.choice, answerLabel(line.question)].filter(Boolean).join(" "));
    }
    case "deliverable":
      return m.logDeliverable(line.text);
    case "stuck":
      return m.logStuck(line.text);
    case "finished":
      return `${m.finished}${m.colon}${line.text}`;
    case "activity":
      return line.text;
  }
}

export function timelineLabel(m: ProgressMessages, label: TimelineLabel): string {
  switch (label.kind) {
    case "added":
      return m.added;
    case "reset":
      return m.resetStatus;
    case "stage":
      return m.stageLabel(label.stage);
    case "status":
      return m.status[label.status];
    case "waiting":
      return m.waitingForTicket(label.id);
  }
}
