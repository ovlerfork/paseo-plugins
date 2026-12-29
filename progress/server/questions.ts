// Records the user's answers and sends each one to the agents that wait for it.
// The answer is recorded first, with who is to get it. Each try to send it is
// recorded after it, so an answer whose agent it never reached is known from
// the file alone, and goes out when the plugin starts or the agent opens.
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { basename } from "node:path";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { afterAnswer, answerInWords, choiceOf, isAsRecommended, recipientsOf, unsent, type Delivery, type Question } from "../shared/questions.ts";
import type { Addressee } from "../shared/rpc.ts";
import { readAgents, type AgentRecord, type Recorded } from "./agents.ts";
import { onBoardChange } from "./board-changes.ts";
import { boardRoot } from "./paths.ts";
import { appendProgress, readAllQuestions, readQuestions, readRecorded } from "./progress-file.ts";
import { boardFolder, listBoards, saveRunCopy } from "./store.ts";

type Paseo = PluginHandlerContext["paseo"];
// `directory` is any folder of the worktree the question was asked in, which
// need not be the workspace that is open and may be removed by now.
type QuestionInput = { directory: string; id: string };

// The agent that gets what is meant for `recipient`: itself while it is open.
// For an archived one, the nearest open agent above it that works on the task,
// then the agent itself, opened again. The user's own session at the top only
// gets it when the agent's folder is gone, so that it can't be opened.
export function receiverOf(recipient: string, recorded: Recorded): { agent: AgentRecord; reopens: boolean } | null {
  const records = readAgents([recipient], recorded);
  const agent = records.get(recipient);
  if (!agent) return null;
  if (!agent.archived) return { agent, reopens: false };
  const above = new Set<AgentRecord>();
  for (let next = records.get(agent.parentId ?? ""); next && !above.has(next); next = records.get(next.parentId ?? "")) above.add(next);
  const open = [...above].filter((candidate) => !candidate.archived);
  const onTask = open.find((candidate) => candidate.parentId);
  if (onTask) return { agent: onTask, reopens: false };
  if (open.length && !(agent.cwd && existsSync(agent.cwd))) return { agent: open[0], reopens: false };
  return { agent, reopens: true };
}

function nameOf(agent: AgentRecord): string {
  return agent.title?.trim() || agent.id;
}

function messageFor(question: Question, recipient: string, receiver: AgentRecord, recorded: Recorded): string {
  return [
    `The user answered ${question.id} (${question.title}).`,
    answerInWords(question),
    "",
    `Progress adds: ${noteFor(question, recipient, receiver, recorded)}`,
  ].join("\n");
}

function noteFor(question: Question, recipient: string, receiver: AgentRecord, recorded: Recorded): string {
  const onRecord = "The answer is recorded, so don't run question answer for it.";
  if (receiver.id !== recipient) {
    const asker = readAgents([recipient], recorded).get(recipient);
    return `${asker ? nameOf(asker) : recipient}, an agent below you, waited for this answer and is closed. The question was: ${question.question}\n${onRecord}`;
  }
  if (recipient === question.askerId) return `${afterAnswer(question, question.answer!)} ${onRecord}`;
  return `You follow this question: ${question.question}\nIf you built on another answer, undo that work first. ${onRecord}`;
}

const hash = (value: string) => createHash("sha256").update(value).digest("hex").slice(0, 32);

// Paseo delivers one id once. Ids like Q1 are on every board, so the board is in it.
function messageIdFor(directory: string, question: Question, target: string): string {
  return `progress-${hash([basename(directory), question.id, question.answer!.at, target].join("\0"))}`;
}

// Paseo can't say whether the agent got the message: the turn ended while it
// was being sent, or an earlier try with this id broke off. It refuses the id
// from then on.
const UNSURE = /Active turn changed|agent_request_outcome_unknown|agent_request_key_conflict/;

// Looks through all of the agent's timeline. Its timestamps can come from another
// clock than the answer's, so they don't say where to stop.
async function hasArrived(paseo: Paseo, target: string, messageId: string): Promise<boolean> {
  const { timeline } = paseo.agents.ref(target);
  let page = await timeline.refetch({ direction: "tail", limit: 200 });
  while (true) {
    if (page.entries.some(({ item }) => item.type === "user_message" && [item.messageId, item.clientMessageId].includes(messageId))) return true;
    if (!page.hasOlder || !page.startCursor) return false;
    page = await timeline.refetch({ direction: "before", cursor: page.startCursor, limit: 200 });
  }
}

async function send(paseo: Paseo, target: string, text: string, messageId: string): Promise<string> {
  const agent = paseo.agents.ref(target);
  try {
    // "steer" joins a running turn, which goes on. An idle agent starts one, an archived one is opened.
    await agent.send(text, { messageId, activeTurnBehavior: "steer" });
    return messageId;
  } catch (error) {
    if (!UNSURE.test(String(error))) throw error;
    return (await hasArrived(paseo, target, messageId)) ? messageId : send(paseo, target, text, `progress-${hash(messageId)}`);
  }
}

// The agents a message is on its way to. Sending opens an agent, which must not send again.
const sendingTo = new Set<string>();

async function deliverTo(paseo: Paseo, directory: string, question: Question, recipient: string): Promise<void> {
  let delivery: Delivery = { recipient, state: "failed" };
  try {
    const recorded = await readRecorded(directory);
    const receiver = receiverOf(recipient, recorded);
    if (!receiver) throw new Error("Paseo no longer has this agent.");
    const target = receiver.agent.id;
    delivery.target = target;
    // Two agents can have the same open agent above them.
    const same = question.deliveries.find((other) => other.state === "sent" && other.target === target);
    sendingTo.add(target);
    try {
      const messageId =
        same?.messageId ?? (await send(paseo, target, messageFor(question, recipient, receiver.agent, recorded), messageIdFor(directory, question, target)));
      delivery = { recipient, target, messageId, state: "sent" };
    } finally {
      sendingTo.delete(target);
    }
  } catch (error) {
    delivery.error = error instanceof Error ? error.message : String(error);
  }
  question.deliveries.push(delivery);
  await appendProgress(
    directory,
    () => new Date(),
    () => ({ event: { type: "question.delivery", id: question.id, ...delivery }, result: undefined }),
  );
}

// One at a time per board: a second look at the file must see what the first one sent.
const outbox = new Map<string, Promise<void>>();

function deliver(paseo: Paseo, directory: string, wanted: (question: Question, recipient: string, last: Delivery | undefined) => boolean): Promise<void> {
  const run = async () => {
    for (const question of await readQuestions(directory)) {
      for (const recipient of unsent(question)) {
        const last = question.deliveries.find((delivery) => delivery.recipient === recipient);
        if (wanted(question, recipient, last)) await deliverTo(paseo, directory, question, recipient);
      }
    }
  };
  const done = (outbox.get(directory) ?? Promise.resolve()).then(run, run);
  outbox.set(directory, done);
  return done;
}

function logged(work: Promise<unknown>, what: string): void {
  work.catch((error) => console.error(`Could not send answers ${what}:`, error));
}

function deliverEverywhere(paseo: Paseo, wanted: Parameters<typeof deliver>[2], what: string): void {
  logged(
    listBoards().then((boards) => {
      for (const { directory } of boards) logged(deliver(paseo, directory, wanted), `${what}, ${directory}`);
    }),
    what,
  );
}

// Sends what an earlier stop left, then each answer as it is recorded. The
// command that records an answer given in chat runs outside the plugin, so
// the files are watched. Returns what stops it.
export function startSendingAnswers(paseo: Paseo): () => void {
  const stop = onBoardChange((directory) => {
    // Not one that failed: recording that is a change as well.
    logged(
      deliver(paseo, directory, (_question, _recipient, last) => !last),
      `of ${directory}`,
    );
  });
  deliverEverywhere(paseo, () => true, "at start");
  return stop;
}

// An agent that opens gets what could not be sent to it before.
export function sendWhatFailedTo(paseo: Paseo, agentId: string): void {
  if (sendingTo.has(agentId)) return;
  deliverEverywhere(paseo, (_question, recipient, last) => recipient === agentId || last?.target === agentId, `to ${agentId}`);
}

function named(questions: Question[], id: string): Question {
  const question = questions.find((candidate) => candidate.id.toUpperCase() === id.toUpperCase());
  if (!question) throw new Error(`No question ${id} here.`);
  return question;
}

function addressees(question: Question, recorded: Recorded): Addressee[] {
  return (question.answer?.recipients ?? recipientsOf(question)).map((recipient) => {
    const last = question.deliveries.find((delivery) => delivery.recipient === recipient);
    const agents = readAgents([recipient, ...(last?.target ? [last.target] : [])], recorded);
    const receiver = last?.state === "sent" ? { agent: agents.get(last.target!), reopens: false } : receiverOf(recipient, recorded);
    return {
      agentId: recipient,
      title: agents.get(recipient)?.title ?? null,
      receiver: receiver?.agent ? { id: receiver.agent.id, title: receiver.agent.title } : null,
      reopens: receiver?.reopens ?? false,
      state: last?.state ?? "due",
      ...(last?.error ? { error: last.error } : {}),
    };
  });
}

export async function handleGetAddressees(input: QuestionInput): Promise<Addressee[]> {
  const directory = await boardFolder(boardRoot(input.directory));
  const questions = await readQuestions(directory);
  // A notification can open one from an earlier run.
  const known = questions.some(({ id }) => id === input.id) ? questions : await readAllQuestions(directory);
  return addressees(named(known, input.id), await readRecorded(directory));
}

// `text` is what the user sent. With the letter of an option they pressed, it
// is that option, or what they made of it.
export async function handleAnswerQuestion(input: QuestionInput & { choice?: string; text: string }, { paseo }: { paseo: Paseo }): Promise<Addressee[]> {
  const root = boardRoot(input.directory);
  const directory = await boardFolder(root);
  const recorded = await readRecorded(directory);
  await appendProgress(
    directory,
    () => new Date(),
    ({ dashboard }) => {
      const question = named([...dashboard.questions.open, ...dashboard.questions.answered], input.id);
      if (question.answer) throw new Error(`${question.id} is answered already: ${answerInWords(question)}`);
      const text = input.text.trim();
      const option = question.options.find(({ letter }) => letter === input.choice);
      const edited = option !== undefined && text !== option.label;
      const answer = { choice: option?.letter ?? choiceOf(question, text), ...(edited ? { words: text, edited } : {}) };
      const changedCourse = question.state === "building" && !isAsRecommended(question, answer) ? true : undefined;
      return {
        event: {
          type: "question.answer",
          id: question.id,
          ...answer,
          changedCourse,
          recipients: recipientsOf(question).filter((id) => receiverOf(id, recorded)),
        },
        result: undefined,
      };
    },
    (text) => saveRunCopy(root, text),
  );
  await deliver(paseo, directory, (question, _recipient, last) => question.id === input.id && !last);
  return handleGetAddressees(input);
}

export async function handleSendAnswerAgain(input: QuestionInput, { paseo }: { paseo: Paseo }): Promise<Addressee[]> {
  await deliver(paseo, await boardFolder(boardRoot(input.directory)), (question) => question.id === input.id);
  return handleGetAddressees(input);
}
