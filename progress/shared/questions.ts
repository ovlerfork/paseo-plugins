// A question and what became of it, built from its events. The panel shows the
// ones of the latest run; the command and the plugin's server also read older
// runs, because a question's id is never used twice on a board.
import type { FileLink, ProgressEvent, QuestionOption } from "./events.ts";
import { QUESTION_MODE_RULES, type QuestionState } from "./question-modes.ts";

export interface Question {
  id: string;
  title: string;
  question: string;
  options: QuestionOption[];
  // The option the agent leans toward.
  recommended: string;
  // What the agent does while the question is open.
  state: QuestionState;
  // Why the question holds even in Keep building mode.
  big?: string;
  background?: string;
  files: FileLink[];
  raisedBy?: string;
  // The Paseo agent that asked. None when it was asked outside Paseo.
  askerId?: string;
  // The agents that want the answer too.
  followers: string[];
  ticketId?: string;
  // Asked before the run that is shown, and open since.
  fromEarlierRun?: boolean;
  askedAt: string;
  answer?: Answer;
  // The last try to send the answer, for each recipient that had one.
  deliveries: Delivery[];
}

export interface Answer {
  choice: string;
  words?: string;
  edited?: boolean;
  // The agent had built another option and changed course.
  changedCourse?: boolean;
  recipients: string[];
  at: string;
}

export interface Delivery {
  recipient: string;
  target?: string;
  messageId?: string;
  state: "sent" | "failed";
  error?: string;
}

type QuestionEvent = Extract<ProgressEvent, { type: `question.${string}` }>;

export function isQuestionEvent(event: ProgressEvent): event is QuestionEvent {
  return event.type.startsWith("question.");
}

// Returns what is wrong with an event that fits no question.
export function applyQuestionEvent(questions: Map<string, Question>, event: QuestionEvent): string | undefined {
  if (event.type === "question.ask") {
    questions.set(event.id, {
      id: event.id,
      title: event.title,
      question: event.question,
      options: event.options ?? [],
      recommended: event.recommend ?? event.default ?? "",
      state: event.mode ? QUESTION_MODE_RULES[event.mode].state(Boolean(event.big)) : event.default !== undefined && !event.waits ? "building" : "waiting",
      big: event.big,
      background: event.background,
      files: event.files ?? [],
      raisedBy: event.raisedBy,
      askerId: event.by,
      followers: [],
      ticketId: event.ticket,
      askedAt: event.ts,
      deliveries: [],
    });
    return undefined;
  }
  const question = questions.get(event.id);
  // An answer can still be on its way when the next run starts.
  if (!question) return event.type === "question.delivery" ? undefined : `unknown question ${event.id}`;
  switch (event.type) {
    case "question.answer": {
      const { choice, words, edited, changedCourse, recipients = [], ts: at } = event;
      question.answer = { choice, words, edited, changedCourse, recipients, at };
      question.deliveries = [];
      break;
    }
    case "question.follow":
      if (event.by && !question.followers.includes(event.by)) question.followers.push(event.by);
      break;
    case "question.delivery": {
      const { recipient, target, messageId, state, error } = event;
      question.deliveries = [...question.deliveries.filter((delivery) => delivery.recipient !== recipient), { recipient, target, messageId, state, error }];
      break;
    }
    case "question.update":
      if (event.question !== undefined) question.question = event.question;
      if (event.background !== undefined) question.background = event.background;
      if (event.files !== undefined) question.files = [...question.files, ...event.files];
      if (event.recommend !== undefined) question.recommended = event.recommend;
      break;
    case "question.remove":
      questions.delete(event.id);
      break;
  }
  return undefined;
}

export function reduceQuestions(events: ProgressEvent[]): Map<string, Question> {
  const questions = new Map<string, Question>();
  for (const event of events) if (isQuestionEvent(event)) applyQuestionEvent(questions, event);
  return questions;
}

// Who gets the answer. An agent that records it itself has it already.
export function recipientsOf(question: Question, recordedBy?: string): string[] {
  return [...new Set([question.askerId, ...question.followers])].filter((agent) => agent !== undefined && agent !== recordedBy) as string[];
}

// The recipients the answer has not reached.
export function unsent(question: Question): string[] {
  const sent = new Set(question.deliveries.flatMap((delivery) => (delivery.state === "sent" ? [delivery.recipient] : [])));
  return question.answer?.recipients.filter((recipient) => !sent.has(recipient)) ?? [];
}

export function chosenOption(question: Question): QuestionOption | undefined {
  return question.options.find((option) => option.letter === question.answer?.choice);
}

// What an answer's letter stands for: the option, or what the user made of it.
export function answerLabel(question: Question): string | undefined {
  return question.answer?.edited ? question.answer.words : chosenOption(question)?.label;
}

// An option's letter in either case, or the answer as it was given.
export function choiceOf(question: Pick<Question, "options">, raw: string): string {
  const letter = raw.trim().toUpperCase();
  return question.options.some((option) => option.letter === letter) ? letter : raw.trim();
}

export function isAsRecommended(question: Pick<Question, "recommended">, answer: Pick<Answer, "choice" | "edited">): boolean {
  return !answer.edited && answer.choice.toLowerCase() === question.recommended.toLowerCase();
}

// What the agent that asked does with the answer.
export function afterAnswer(question: Pick<Question, "recommended" | "state">, answer: Pick<Answer, "choice" | "edited">): string {
  if (question.state !== "building") return "Build it now.";
  if (isAsRecommended(question, answer)) return "Carry on with it.";
  return `Undo the work built on your recommendation and build ${answer.edited || answer.choice.length > 1 ? "this answer" : answer.choice} before anything else.`;
}

// The answer in words an agent can act on.
export function answerInWords(question: Question): string {
  const { choice, words, edited } = question.answer!;
  const option = chosenOption(question);
  if (option && edited) return `${choice} (${option.label}), but the user changed its text. Go by the changed text: ${words}`;
  const own = !option && question.options.length ? "The user's own answer, none of the options: " : "";
  return `${own}${choice}${option ? `: ${option.label}` : ""}${words ? `\nThe user's words: ${words}` : ""}`;
}
