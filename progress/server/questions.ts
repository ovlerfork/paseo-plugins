import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { createHash } from "node:crypto";
import type { Question } from "../shared/dashboard.ts";
import type { EventDraft } from "./progress-file.ts";
import { findRoot } from "./paths.ts";
import { appendProgress, readProgress } from "./progress-file.ts";
import { findStore, listBoards, saveRunCopy } from "./store.ts";
import { readAgents } from "./agents.ts";

type AnswerInput = {
  workspaceId: string;
  workspaceDirectory: string;
  id: string;
  choice: string;
  words?: string;
};

type DeliveryResult = {
  questionId: string;
  answerId: string;
  target?: string;
  state: "sent" | "failed" | "unavailable";
  error?: string;
};

function answerId(question: Question, choice: string, words: string | undefined): string {
  return createHash("sha256")
    .update(`${question.id}\0${choice}\0${words ?? ""}`)
    .digest("hex")
    .slice(0, 32);
}

function messageId(answer: string, target: string): string {
  return `progress-question-${createHash("sha256").update(`${answer}\0${target}`).digest("hex").slice(0, 32)}`;
}

function deliveryId(answer: string, target: string): string {
  return `delivery-${createHash("sha256").update(`${answer}\0${target}`).digest("hex").slice(0, 32)}`;
}

function normalChoice(question: Question, raw: string): string {
  const choice = raw.trim();
  if (!choice) throw new Error("Choice cannot be empty.");
  if (!/^[A-Za-z]$/.test(choice)) return choice;
  const upper = choice.toUpperCase();
  if (question.options.length && !question.options.some((option) => option.letter === upper)) {
    throw new Error(`${question.id} has options ${question.options.map((option) => option.letter).join(", ")}, not ${upper}.`);
  }
  return upper;
}

function deliveryFor(question: Question, target: string, answer: string) {
  return question.deliveries.find((delivery) => delivery.target === target && delivery.messageId === answer);
}

async function refreshAgent(context: PluginHandlerContext, id: string) {
  try {
    const handle = context.paseo.agents.ref(id);
    const result = await handle.refresh();
    return result?.agent ?? handle.current();
  } catch {
    return null;
  }
}

async function receiver(context: PluginHandlerContext, asker: string): Promise<{ id: string; status: string | null; unavailable?: boolean }> {
  const first = await refreshAgent(context, asker);
  if (!first?.archivedAt) return { id: asker, status: first?.status ?? null };

  // An archived asker cannot receive a turn. Walk its parent chain and use the
  // nearest open agent, which keeps the answer in the task's live branch.
  const records = readAgents([asker]);
  let next = records.get(asker)?.parentId ?? null;
  while (next) {
    const record = records.get(next);
    const current = await refreshAgent(context, next);
    if (current && !current.archivedAt) return { id: next, status: current.status };
    next = record?.parentId ?? null;
  }
  return { id: asker, status: first.status, unavailable: true };
}

function answerText(question: Question, choice: string, words: string | undefined): string {
  return [`${question.id} (${question.title}): ${choice}`, words ? words : "", "This answer was sent from Progress. Continue with the user's choice."]
    .filter(Boolean)
    .join("\n");
}

async function send(context: PluginHandlerContext, target: string, status: string | null, text: string, id: string): Promise<void> {
  const handle = context.paseo.agents.ref(target);
  const options = { messageId: id, ...(status === "running" ? { activeTurnBehavior: "steer" as const } : {}) };
  await handle.send(text, options);
}

function failed(questionId: string, answer: string, target: string | undefined, error: unknown): DeliveryResult {
  return {
    questionId,
    answerId: answer,
    ...(target ? { target } : {}),
    state: "failed",
    error: error instanceof Error ? error.message : String(error),
  };
}

export async function handleAnswerQuestion(input: AnswerInput, context: PluginHandlerContext): Promise<DeliveryResult> {
  const root = findRoot(input.workspaceDirectory);
  const directory = (await findStore(root)).directory;
  const words = input.words?.trim() || undefined;
  const { dashboard } = await readProgress(directory);
  const question = [...dashboard.questions.open, ...dashboard.questions.answered].find((candidate) => candidate.id.toUpperCase() === input.id.toUpperCase());
  if (!question) throw new Error(`No question ${input.id.toUpperCase()} in this run.`);
  const choice = normalChoice(question, input.choice);
  const id = answerId(question, choice, words);
  const asker = question.askerId;
  if (!asker) return failed(question.id, id, undefined, "This question has no asking agent to receive the answer.");
  const target = await receiver(context, asker);
  const msg = messageId(id, target.id);
  const existing = deliveryFor(question, target.id, msg);
  if (question.answer && existing?.state === "sent") {
    return { questionId: question.id, answerId: id, target: target.id, state: "sent" };
  }

  await appendProgress(
    directory,
    () => new Date(),
    ({ dashboard: current }) => {
      const currentQuestion = [...current.questions.open, ...current.questions.answered].find((candidate) => candidate.id === question.id);
      if (!currentQuestion) throw new Error(`No question ${question.id} in this run.`);
      const answer = currentQuestion.answer;
      const currentDelivery = deliveryFor(currentQuestion, target.id, msg);
      if (answer && (answer.choice !== choice || answer.words !== words)) {
        throw new Error(`${question.id} was already answered, so its answer cannot change.`);
      }
      const events: EventDraft[] = [];
      if (!answer) {
        events.push({ type: "question.answer", id: question.id, choice, words, answerId: id, recipients: [target.id] });
      }
      if (!currentDelivery || currentDelivery.state !== "sent") {
        events.push({
          type: "question.delivery",
          id: deliveryId(id, target.id),
          question: question.id,
          target: target.id,
          messageId: msg,
          state: "pending",
          attempts: (currentDelivery?.attempts ?? 0) + 1,
        });
      }
      return { event: events, result: undefined };
    },
    async (text) => saveRunCopy(root, text),
  );

  if (target.unavailable) {
    const reason = "The asking agent is archived and no open parent could receive this answer.";
    await recordDelivery(directory, question.id, id, target.id, msg, "unavailable", reason);
    return { questionId: question.id, answerId: id, target: target.id, state: "unavailable", error: reason };
  }

  try {
    await send(context, target.id, target.status, answerText(question, choice, words), msg);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    await recordDelivery(directory, question.id, id, target.id, msg, "failed", reason);
    return failed(question.id, id, target.id, reason);
  }
  await recordDelivery(directory, question.id, id, target.id, msg, "sent");
  return { questionId: question.id, answerId: id, target: target.id, state: "sent" };
}

// Pending deliveries are durable. Paseo hooks can accelerate this work, but a
// reload still drains the outbox so an answer recorded just before a restart
// reaches its asker.
export async function retryPendingQuestionDeliveries(paseo: PluginHandlerContext["paseo"]): Promise<void> {
  for (const board of await listBoards()) {
    const dashboard = (await readProgress(board.directory)).dashboard;
    for (const question of [...dashboard.questions.open, ...dashboard.questions.answered]) {
      if (!question.answer) continue;
      for (const delivery of question.deliveries) {
        if (delivery.state !== "pending" && delivery.state !== "failed") continue;
        const target = await refreshAgent({ paseo } as PluginHandlerContext, delivery.target);
        if (!target || target.archivedAt) continue;
        try {
          await send(
            { paseo } as PluginHandlerContext,
            delivery.target,
            target.status,
            answerText(question, question.answer.choice, question.answer.words),
            delivery.messageId,
          );
          await recordDelivery(
            board.directory,
            question.id,
            question.answer.answerId ?? answerId(question, question.answer.choice, question.answer.words),
            delivery.target,
            delivery.messageId,
            "sent",
          );
        } catch (error) {
          await recordDelivery(
            board.directory,
            question.id,
            question.answer.answerId ?? answerId(question, question.answer.choice, question.answer.words),
            delivery.target,
            delivery.messageId,
            "failed",
            error instanceof Error ? error.message : String(error),
          );
        }
      }
    }
  }
}

async function recordDelivery(
  directory: string,
  questionId: string,
  answer: string,
  target: string,
  msg: string,
  state: "sent" | "failed" | "unavailable",
  error?: string,
) {
  await appendProgress(
    directory,
    () => new Date(),
    ({ dashboard }) => {
      const question = [...dashboard.questions.open, ...dashboard.questions.answered].find((candidate) => candidate.id === questionId);
      const current = question && deliveryFor(question, target, msg);
      return {
        event: {
          type: "question.delivery" as const,
          id: deliveryId(answer, target),
          question: questionId,
          target,
          messageId: msg,
          state,
          attempts: current?.attempts ?? 1,
          error,
        },
        result: undefined,
      };
    },
  );
}
