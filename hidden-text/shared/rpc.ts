import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

/** Whose text it is. */
export const origin = z.enum([
  "claude", // Claude Code's own text
  "yours", // your CLAUDE.md, memory, appended prompt
  "hook", // text a hook of yours added
  "extension", // from a skill, agent, MCP server or plugin you installed
  "environment", // Claude Code's sentence around facts about your machine
  "conversation", // a reply, a tool result or your own words, as a recorded side request repeated them
]);
export type Origin = z.infer<typeof origin>;

export const group = z.enum(["system", "injected", "tool", "record", "field"]);
export type Group = z.infer<typeof group>;

/** One distinct text. Its full words are read with `readText`. */
export const textEntry = z.object({
  id: z.string(),
  group,
  origin,
  /** What it is, in Chinese. */
  title: z.string(),
  /** The program's own name for it: attachment type, tool name, section heading. */
  name: z.string(),
  role: z.string(),
  length: z.number(),
  preview: z.string(),
  /** Sentences that forbid or limit something. */
  restrictions: z.array(z.string()),
  /** Chinese remarks about this text. */
  notes: z.array(z.string()),
  /** How many requests first carried it at a separate place in the conversation. */
  times: z.number(),
});
export type TextEntry = z.infer<typeof textEntry>;

export const occurrence = z.object({
  textId: z.string(),
  /** 1-based number of the first request that carried it; 0 when no recorded request did. */
  request: z.number(),
  time: z.string(),
  /** Where it stood in that request, in Chinese. */
  where: z.string(),
});
export type Occurrence = z.infer<typeof occurrence>;

export const diffLine = z.object({ kind: z.enum(["same", "add", "del", "skip"]), text: z.string() });
export type DiffLine = z.infer<typeof diffLine>;

export const change = z.object({
  request: z.number(),
  time: z.string(),
  /** Each is one thing that differs from the request before it, in Chinese. */
  items: z.array(
    z.object({
      label: z.string(),
      textId: z.string().nullable(),
      diff: z.array(diffLine),
    }),
  ),
});
export type Change = z.infer<typeof change>;

export const problem = z.object({ level: z.enum(["error", "warning", "info"]), text: z.string() });
export type Problem = z.infer<typeof problem>;

export const sign = z.object({ time: z.string(), quote: z.string(), verdict: z.string(), unexplained: z.boolean() });
export type Sign = z.infer<typeof sign>;

export const captures = z.object({
  /** Requests the recorder kept for this session, and how many of them the session file has too. */
  total: z.number(),
  matched: z.number(),
  /** The first system block of every request, which the session file never holds. */
  billing: z.string().nullable(),
  /** Fields the captured requests carried that the session file has no copy of. */
  fields: z.array(
    z.object({
      name: z.string(),
      /** How many captured requests carried it. */
      requests: z.number(),
      /** Each distinct value, in the order first sent; one value may be shown as several texts. */
      values: z.array(z.object({ time: z.string(), count: z.number(), texts: z.array(z.string()) })),
    }),
  ),
  /** The others, with their texts. */
  unrecorded: z.array(
    z.object({
      time: z.string(),
      kind: z.string(),
      model: z.string(),
      params: z.array(z.object({ name: z.string(), value: z.string() })),
      texts: z.array(z.string()),
      /** What of the request was not kept, in Chinese. */
      note: z.string().nullable(),
    }),
  ),
});
export type CaptureReport = z.infer<typeof captures>;

export const report = z.object({
  path: z.string(),
  modifiedAt: z.string(),
  bytes: z.number(),
  versions: z.array(z.string()),
  requestCount: z.number(),
  verified: z.number(),
  mismatched: z.number(),
  unchecked: z.number(),
  problems: z.array(problem),
  texts: z.array(textEntry),
  /** The system prompt of the latest request, in the order it was sent. */
  system: z.array(z.string()),
  /** The tool descriptions in force at the latest request. */
  tools: z.array(z.string()),
  /** Text put into the conversation, in the order it was sent. */
  injected: z.array(occurrence),
  params: z.array(z.object({ name: z.string(), value: z.string() })),
  changes: z.array(change),
  signs: z.array(sign),
  captured: captures,
  /** Texts the file keeps that no main request carried. */
  extra: z.array(z.string()),
  sideCalls: z.array(z.object({ source: z.string(), model: z.string(), count: z.number(), last: z.string() })),
  subagents: z.array(z.object({ id: z.string(), label: z.string() })),
});
export type Report = z.infer<typeof report>;

const target = { agentId: z.string().min(1), subagent: z.string().optional() };

export const readReport = defineRpc({
  name: "hidden-text.report",
  input: z.object(target),
  output: report,
});

export const readText = defineRpc({
  name: "hidden-text.text",
  input: z.object({ ...target, id: z.string(), offset: z.number().int().min(0).default(0) }),
  output: z.object({ text: z.string(), length: z.number(), nextOffset: z.number().nullable() }),
});

/** What was wrong in a session's latest turn. */
export const notLoaded = z.object({
  /** The recorder did not take effect. */
  recorder: z.boolean(),
  /** The plugin that marks automatic text did not take effect. */
  marking: z.boolean(),
  /** The flags Claude Code saved on this host say that such plugins are off. */
  switchedOff: z.boolean(),
});
export type NotLoaded = z.infer<typeof notLoaded>;

/** The agents with something wrong in their latest turn, sent at once and on every change. */
export const watchNotLoaded = defineSubscription({
  name: "hidden-text.not-loaded",
  input: z.object({}),
  event: z.record(z.string(), notLoaded),
});
