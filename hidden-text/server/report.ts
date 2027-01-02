// Turns the records of one session file into what the panel shows. Every piece of every
// recorded request ends up in one of the lists, unless it is your typed text, Claude's
// reply or a tool result, which the conversation shows.
import type { CaptureReport, Change, DiffLine, Group, Occurrence, Origin, Problem, Report, Sign, TextEntry } from "../shared/rpc.ts";
import type { CapturedMessage, Captures } from "./capture.ts";
import { diffLines } from "./diff.ts";
import { sha256, stable, textsOf, type Attachment, type Message, type Obj, type Records, type Request, type Writer } from "./records.ts";
import { restrictions } from "./restrictions.ts";

export type Context = {
  /** Prompts appended to the system prompt by you or Paseo. */
  appended: string[];
  /** Skills and agents that are files of yours, not built into Claude Code. */
  own: Set<string>;
  /** What the recorder kept of this session. */
  captures?: Captures;
  /** The server has switched off the kind of Claude Code plugin the recorder is. */
  recorderOff?: boolean;
};

export type Built = Pick<
  Report,
  | "versions"
  | "requestCount"
  | "verified"
  | "mismatched"
  | "unchecked"
  | "problems"
  | "texts"
  | "system"
  | "tools"
  | "injected"
  | "params"
  | "changes"
  | "signs"
  | "sideCalls"
  | "captured"
  | "extra"
> & { full: Map<string, string> };

const MEASURED_VERSION = "2.1.358";

// Title and, where Claude Code sends a section only sometimes, the condition, as measured
// on 2.1.358. The names in brackets are the program's own.
const SECTION_TITLES: [RegExp, string, string?][] = [
  [/^x-anthropic-billing-header/, "计费头"],
  [/^You are (Claude Code|a Claude agent|an interactive)/, "身份声明"],
  [/^\s*You are an agent working/, "总体行为说明（intro）"],
  [
    /If asked to build a copy of someone else's video game/,
    "仿制游戏与版权角色的限制（original_works）",
    "只发给 Sonnet 5.6。服务器开关 tengu_linked_lagoon 为 false 时不发。",
  ],
  [/^Do build original games/, "原创游戏的限制，旧写法（original_games）", "只发给 Opus 5.5、Fable 5.2、Mythos 5.2。"],
  [
    /^Don't create sexual visual content/,
    "色情内容与真人照片的限制（model_guidance）",
    "只发给 Opus 5.6 和 Sonnet 5.6（Opus 4.0、4.1 按 Opus 5.6 处理）。订阅登录才发，API key 登录不发。",
  ],
  [/^The user knows their situation better/, "不要轻易拒绝正当工作（legitimate_work）", "只发给 Sonnet 5.6。"],
  [/^IMPORTANT: Assist with authorized security testing/, "安全测试的限制"],
  [/^The training of /, "训练中限制了 AI 研发能力的说明（llm_rnd_capabilities）", "发给 Fable 5.2、Mythos 5.2、Opus 5.6、Sonnet 5.6。"],
  [/^(For actions that are hard to reverse|Sending content to an external service publishes)/, "对外发布和难撤回的操作要谨慎（action_caution）"],
  [/^You must treat information you learn about the user/, "用户信息保密（user_privacy）", "服务器开关 tengu_prancy_pebble 为 false 时不发。"],
  [/^When you use a pronoun for someone/, "代词用法（pronouns）"],
  [/^When you have enough information to act/, "信息够了就动手（act_dont_rederive）", "服务器开关 tengu_cedar_lantern 为 false 时不发。"],
  [/^Do not use the Agent tool, workflows/, "少开子代理的限制（opus5_reduced_delegation）"],
  [/^You are operating autonomously/, "自主运行、用户不在场（autonomy_append）"],
  [/^The reasoning effort setting changes/, "effort 设置的含义（heron_brook）"],
  [/^# Delivering work/, "怎样交付工作（delivering_work_max）"],
  [/^# Writing for the user/, "给用户写的文字怎样写（willow_tern）"],
  [/^# Finishing work/, "什么时候才算做完（finishing_work）"],
  [/^# Corrections/, "不要过度自我更正（overcorrection）"],
  [/^# Memory, notes and feedback/, "记忆与反馈的补充规则（notes_and_feedback）"],
  [/^# Harness/, "运行环境规则"],
  [/^# (auto )?[Mm]emory/, "记忆功能说明（memory）"],
  [/^# Environment/, "环境信息"],
  [/^# Context management/, "上下文管理（context_management）"],
  [/^# Session-specific guidance/, "本会话说明（session_guidance）"],
  [/^# Scratchpad/, "临时目录说明"],
  [/^# Language/, "语言设置"],
  [/^# MCP Server Instructions/, "MCP 服务器的说明"],
];

const ATTACHMENTS: Record<string, [string, Origin]> = {
  environment: ["环境信息", "environment"],
  model: ["模型说明", "environment"],
  date: ["日期", "environment"],
  session_context: ["会话信息（邮箱等）", "environment"],
  instructions: ["指令文件（你的和项目的 CLAUDE.md、AGENTS.md、记忆）", "yours"],
  hook_additional_context: ["hook 添加的内容", "hook"],
  hook_success: ["hook 的输出", "hook"],
  hook_blocking_error: ["hook 的拦截信息", "hook"],
  skill_listing: ["技能清单", "extension"],
  agent_listing_delta: ["子代理清单", "extension"],
  deferred_tools_delta: ["延迟加载的工具清单", "extension"],
  mcp_instructions_delta: ["MCP 服务器的使用说明", "extension"],
  invoked_skills: ["已调用技能的内容", "extension"],
  nested_memory: ["子目录里的指令文件", "yours"],
  relevant_memories: ["翻出来的记忆", "yours"],
  auto_mode: ["自动模式的提示", "claude"],
  auto_mode_exit: ["退出自动模式的提示", "claude"],
  plan_mode: ["计划模式的限制", "claude"],
  plan_mode_exit: ["退出计划模式的提示", "claude"],
  critical_system_reminder: ["重要系统提醒", "claude"],
  silent_turn_reminder: ["提醒：很久没向用户说话", "claude"],
  total_tokens_reminder: ["用量提醒", "claude"],
  todo_reminder: ["待办事项提醒", "claude"],
  task_reminder: ["任务提醒", "claude"],
  task_status: ["后台任务状态", "claude"],
  queued_command: ["中途插话时套上的说明", "claude"],
  edited_text_file: ["文件被改动的提示", "claude"],
  read_truncation_notice: ["读取内容被截断的提示", "claude"],
  compact_file_reference: ["压缩后保留的文件提示", "claude"],
  unknown_command_fallback: ["不认识的命令提示", "claude"],
  remote_session_change: ["提交和 PR 的署名说明", "claude"],
  advisor_tool: ["advisor 工具的说明", "claude"],
};

const WRITERS: Record<Exclude<Writer, "typed">, string> = {
  meta: "程序代你插入的消息",
  compact: "压缩后代替历史的摘要",
  system: "程序代发的消息（任务通知、定时提醒等）",
  program: "程序写进对话的消息",
};

const TAGS = /<\/?(?:system-reminder|claude-code-automatic-text)\b[^>]*>/g;

// Text no record names, told apart by how it opens (after the tags around it).
const UNLABELLED: [RegExp, string, string][] = [
  [/^\[SYSTEM NOTIFICATION/, "notification", "后台任务通知外面加的说明"],
  [/^Tool loaded\.$/, "tool_loaded", "工具加载回执"],
  [/^\[Request interrupted/, "interrupted", "中断提示"],
  [/^\[Image:/, "image_note", "图片尺寸说明"],
  [/^<(?:local-command|command-name)/, "local_command", "本地命令的记录"],
  [/^The user sent a new message while you were working/, "queued_command", "中途插话时套上的说明"],
  [/^<paseo-system/, "paseo", "Paseo 发来的消息"],
  [/^## Auto mode rules/, "auto_mode_rules", "自动模式的规则"],
];

const REMINDER = /<(system-reminder|claude-code-automatic-text)\b[^>]*>\n[\s\S]*?\n?<\/\1>/g;
const WRAPPER = "<claude-code-automatic-text";

const short = (text: string, length = 60) => {
  const line = text
    .slice(0, length * 4)
    .replace(/\s+/g, " ")
    .trim();
  return line.length > length ? `${line.slice(0, length)}…` : line;
};

/** Without the `<system-reminder>` around the whole of it. */
const bare = (text: string) => /^<system-reminder>\n?([\s\S]*?)\n?<\/system-reminder>$/.exec(text)?.[1] ?? text;

const pretty = (value: unknown) => (typeof value === "string" ? value : JSON.stringify(value, null, 2));

const parameters = (params: Obj) =>
  Object.entries(params).map(([name, value]) => ({
    name,
    value: name === "betas" && Array.isArray(value) ? value.join("\n") : typeof value === "object" ? stable(value) : String(value),
  }));
const paramsOf = (request: Request) =>
  new Map([
    ...parameters(request.params).map(({ name, value }) => [name, value] as const),
    ...request.withheld.map((name) => [name, "（插件改过这个参数，会话文件没有存内容；抓到的值在“会话文件没有记的字段”里）"] as const),
  ]);

const numbers = (list: number[]) => `${list.slice(0, 8).join("、")}${list.length > 8 ? " …" : ""}`;

export function buildReport(records: Records, context: Context): Built {
  const entries = new Map<string, TextEntry>();
  const full = new Map<string, string>();
  const problems: Problem[] = [];
  const unknownBlocks = new Map<string, number>();

  function addText(group: Group, origin: Origin, title: string, name: string, role: string, text: string, notes: string[] = [], limits = restrictions(text)) {
    const id = sha256(`${group}\0${name}\0${text}`).slice(0, 16);
    if (!entries.has(id)) {
      if (text.includes(WRAPPER)) notes = [...notes, "外层的 <claude-code-automatic-text> 标记是你装的插件加的"];
      entries.set(id, {
        id,
        group,
        origin,
        title,
        name,
        role,
        length: text.length,
        preview: short(text, 200),
        restrictions: origin === "conversation" ? [] : limits,
        notes,
        times: 0,
      });
      full.set(id, text);
    }
    return id;
  }

  // --- system prompt -------------------------------------------------------

  const snapshotSections = [...new Set(records.snapshots.flatMap((snapshot) => snapshot.sections))].filter(
    (section) => section.trim() && !/^__[A-Z_]+__$/.test(section.trim()),
  );
  const systemByShape = new Map<string, string[]>();

  function splitBlock(text: string) {
    const found = snapshotSections
      .map((section) => ({ at: text.indexOf(section.trim()), length: section.trim().length }))
      .filter((hit) => hit.at >= 0)
      .toSorted((a, b) => a.at - b.at || b.length - a.length);
    const parts: string[] = [];
    let end = 0;
    for (const hit of found) {
      if (hit.at < end) continue;
      parts.push(text.slice(end, hit.at), text.slice(hit.at, hit.at + hit.length));
      end = hit.at + hit.length;
    }
    parts.push(text.slice(end));
    // What no recorded section covers is cut at its headings, so nothing is left out.
    return parts
      .flatMap((piece) => piece.split(/\n(?=# )/))
      .map((piece) => piece.trim())
      .filter(Boolean);
  }

  function sectionId(piece: string) {
    const titled = SECTION_TITLES.find(([pattern]) => pattern.test(piece));
    const first = short(piece.split("\n", 1)[0]!, 40);
    const title = titled?.[1] ?? first;
    let origin: Origin = piece.startsWith("# Environment") ? "environment" : "claude";
    const notes: string[] = titled?.[2] ? [`发送条件（2.1.358 上测得）：${titled[2]}`] : [];
    const appended = context.appended.find((prompt) => prompt.trim() && piece.includes(prompt.trim()));
    if (appended) {
      if (piece === appended.trim()) origin = "yours";
      notes.push("含有你或 Paseo 追加的系统提示");
    }
    return addText("system", origin, title, first, "system", piece, notes);
  }

  function systemOf(shapeHash: string) {
    let ids = systemByShape.get(shapeHash);
    if (!ids) {
      const shape = records.shapes.get(shapeHash);
      ids = (shape?.system ?? []).flatMap((block) => splitBlock(typeof block === "string" ? block : (block?.text ?? JSON.stringify(block))).map(sectionId));
      systemByShape.set(shapeHash, ids);
    }
    return ids;
  }

  // --- tools ---------------------------------------------------------------

  function toolId(tool: Obj) {
    const name = String(tool.name ?? tool.type ?? "?");
    const parts = [tool.description ?? ""];
    const rest = Object.fromEntries(Object.entries(tool).filter(([key]) => !["name", "description", "eager_input_streaming", "cache_control"].includes(key)));
    if (Object.keys(rest).length) parts.push(`参数与其他设置:\n${JSON.stringify(rest, null, 2)}`);
    const server = /^mcp__(.+?)__/.exec(name)?.[1];
    return addText("tool", server ? "extension" : "claude", server ? `${name}（MCP 服务器 ${server}）` : name, name, "tool", parts.join("\n\n"));
  }

  // --- the conversation, request by request -------------------------------

  // Rendered text of each attachment, and the attachments it came from.
  const rendered = new Map<string, Attachment[]>();
  for (const attachment of records.attachments) {
    for (const text of attachment.texts) {
      // A system message carries the same words without the `<system-reminder>` around them.
      for (const form of new Set([text, bare(text)])) {
        const list = rendered.get(form);
        if (list) list.push(attachment);
        else rendered.set(form, [attachment]);
      }
    }
  }
  const usedAttachments = new Set<string>();

  function describe(attachment: Attachment): { title: string; origin: Origin; name: string; notes: string[] } {
    const known = ATTACHMENTS[attachment.type];
    const notes: string[] = [];
    let title = known?.[0] ?? `附带内容（${attachment.type}）`;
    const data = attachment.data;
    if (attachment.type === "instructions" && Array.isArray(data.files)) {
      notes.push(...data.files.map((file: Obj) => `文件: ${file.path}（${file.type}）`));
    }
    if (attachment.type.startsWith("hook_")) title = `${title}（${data.hookName ?? data.hookEvent ?? "hook"}）`;
    if (attachment.type === "skill_listing" || attachment.type === "agent_listing_delta") {
      const names: string[] = data.names ?? data.addedTypes ?? [];
      const mine = names.filter((name) => context.own.has(name) || name.includes(":"));
      notes.push(mine.length ? `清单里你自己装的: ${mine.join(", ")}` : "清单里没有找到你自己装的条目");
    }
    if (attachment.rewrittenBy) notes.push(`经过 ${attachment.rewrittenBy} hook 处理`);
    return { title, origin: known?.[1] ?? "claude", name: attachment.type, notes };
  }

  function fromAttachment(text: string, attachment: Attachment, role: string) {
    usedAttachments.add(attachment.uuid);
    const what = describe(attachment);
    return { textId: addText("injected", what.origin, what.title, what.name, role, text, what.notes), time: attachment.time };
  }

  const nextMatch = new Map<string, number>();
  /** The attachments carrying the same text come out in the order they were recorded. */
  function take(text: string) {
    const list = rendered.get(text)!;
    const index = nextMatch.get(text) ?? 0;
    nextMatch.set(text, index + 1);
    return list[Math.min(index, list.length - 1)]!;
  }

  /** A text block that is not yours: cut into the attachments it is made of, and whatever is left over. */
  function pieces(text: string, role: string): { textId: string; time: string }[] {
    if (rendered.has(text)) return [fromAttachment(text, take(text), role)];
    const writer = records.userTexts.get(text.trim());
    if (writer && writer !== "typed") {
      const name = writer === "meta" && text.includes("Base directory for this skill") ? "skill" : writer;
      const title = name === "skill" ? "调用技能时放进对话的内容" : WRITERS[writer];
      return [{ textId: addText("injected", name === "skill" ? "extension" : "claude", title, name, role, text), time: "" }];
    }
    const hits = [...rendered.keys()]
      .filter((key) => key.length > 20 && text.includes(key))
      .map((key) => ({ key, at: text.indexOf(key) }))
      .toSorted((a, b) => a.at - b.at || b.key.length - a.key.length);
    const out: { textId: string; time: string }[] = [];
    const leftover = (piece: string) => {
      const words = piece.replace(TAGS, "").trim();
      // Only the tags around a piece already listed.
      if (!words) return;
      const [, name, title] = UNLABELLED.find(([opening]) => opening.test(words)) ?? [null, "unlabelled", "记录里没有标明来源的插入文字"];
      out.push({ textId: addText("injected", "claude", title, name, role, piece.trim()), time: "" });
    };
    let end = 0;
    for (const { key, at } of hits) {
      if (at < end) continue;
      leftover(text.slice(end, at));
      out.push(fromAttachment(key, take(key), role));
      end = at + key.length;
    }
    leftover(text.slice(end));
    return out;
  }

  const injected: Occurrence[] = [];
  const seenMessages = new Set<string>();
  const seenPlaces = new Set<string>();
  const effortChanges = new Map<number, string>();
  // Every text of every message sent, to tell which attachments never went out.
  const sentTexts: string[] = [];
  let lastEffort = "";

  function place(textId: string, request: number, time: string, where: string, anchor: string) {
    const key = `${anchor}\0${textId}`;
    if (seenPlaces.has(key)) return;
    seenPlaces.add(key);
    entries.get(textId)!.times += 1;
    injected.push({ textId, request, time, where });
  }

  function readMessage(message: Message, request: number, sentAt: string, previous: { label: string; key: string }) {
    const role = message.role;
    const blocks: any[] =
      typeof message.content === "string" ? [{ type: "text", text: message.content }] : Array.isArray(message.content) ? message.content : [];
    if (message.output_config !== undefined) {
      const effort = stable(message.output_config);
      if (lastEffort && effort !== lastEffort) effortChanges.set(request, `消息里指定的 output_config: ${lastEffort} → ${effort}`);
      lastEffort = effort;
    }
    const put = (textId: string, time: string) => place(textId, request, time || sentAt, `${role} 消息，${previous.label}`, previous.key);
    for (const block of blocks) sentTexts.push(...textsOf(block?.type === "tool_result" ? block.content : [block]));
    for (const block of blocks) {
      const moved = anchorOfBlock(role, block);
      if (block?.type === "text") {
        const text: string = block.text ?? "";
        if (role === "assistant") {
          if (!moved) put(addText("injected", "claude", "程序替 Claude 写进对话的回复", "reply", role, text), "");
        } else if (!moved) for (const piece of pieces(text, role)) put(piece.textId, piece.time);
      } else if (block?.type === "tool_result") {
        const tool = records.toolNames.get(block.tool_use_id) ?? "?";
        // What is appended inside a result stands after that result.
        Object.assign(previous, moved);
        for (const text of textsOf(block.content)) {
          for (const match of text.matchAll(REMINDER)) {
            const note = "在工具结果的文字里按标记认出的；如果工具读到的文件本身带这种标记，也会列在这里";
            put(
              rendered.has(match[0])
                ? fromAttachment(match[0], take(match[0]), "tool_result").textId
                : addText("injected", "claude", `工具结果里附带的提示（${tool}）`, "tool_result", "tool_result", match[0], [note]),
              "",
            );
          }
        }
      } else if (block?.type === "tool_addition") {
        const tool = block.tool?.definition ?? block.tool ?? {};
        put(block.tool?.definition ? toolId(tool) : addText("injected", "claude", `中途启用工具 ${tool.name}`, "tool_addition", role, pretty(block.tool)), "");
      } else if (block?.type === "tool_removal") {
        put(addText("injected", "claude", `中途撤掉工具 ${block.tool?.name}`, "tool_removal", role, pretty(block.tool)), "");
      } else if (!["tool_use", "thinking", "redacted_thinking", "image", "document"].includes(block?.type)) {
        const type = String(block?.type);
        unknownBlocks.set(type, (unknownBlocks.get(type) ?? 0) + 1);
        put(addText("injected", "claude", `认不出的内容块（${type}）`, type, role, pretty(block)), "");
      } else if (role === "system" && block.type !== "tool_use") {
        put(addText("injected", "claude", `系统消息里的${block.type}`, block.type, role, `[${block.type}，${JSON.stringify(block).length} 字符]`), "");
      }
      if (moved) Object.assign(previous, moved);
    }
  }

  type Anchor = { label: string; key: string };
  /** The last piece of conversation a message holds, which later text stands after. */
  function anchorOf(message: Message): Anchor | null {
    const blocks: any[] =
      typeof message.content === "string" ? [{ type: "text", text: message.content }] : Array.isArray(message.content) ? message.content : [];
    let anchor: Anchor | null = null;
    for (const block of blocks) anchor = anchorOfBlock(message.role, block) ?? anchor;
    return anchor;
  }

  function anchorOfBlock(role: string, block: any): Anchor | null {
    if (block?.type === "text") {
      const text: string = block.text ?? "";
      if (role === "assistant" && records.replyTexts.has(text.trim())) return { label: `接在 Claude 的回复「${short(text, 30)}」之后`, key: sha256(text) };
      if (role === "user" && records.userTexts.get(text.trim()) === "typed" && !rendered.has(text))
        return { label: `接在你的话「${short(text, 30)}」之后`, key: sha256(text) };
    } else if (block?.type === "tool_result") {
      return { label: `接在工具 ${records.toolNames.get(block.tool_use_id) ?? "?"} 的结果之后`, key: String(block.tool_use_id) };
    } else if (block?.type === "tool_use") {
      return { label: `接在 Claude 调用 ${block.name} 之后`, key: String(block.id) };
    }
    return null;
  }

  // `null` for a message read that holds no conversation.
  const anchors = new Map<string, Anchor | null>();
  records.requests.forEach((request, index) => {
    const previous: Anchor = { label: "在对话开头", key: "start" };
    for (const hash of request.messages) {
      let anchor = anchors.get(hash);
      if (anchor === undefined) {
        const message = records.messages.get(hash)?.message;
        if (!message) continue;
        anchor = anchorOf(message);
        anchors.set(hash, anchor);
        // The same words as a string or as one block are one message.
        const key = typeof message.content === "string" ? sha256(stable({ ...message, content: [{ type: "text", text: message.content }] })) : hash;
        if (!seenMessages.has(key)) {
          seenMessages.add(key);
          readMessage(message, index + 1, request.time, { ...previous });
        }
      }
      if (anchor) Object.assign(previous, anchor);
    }
  });

  // Attachments whose text is in no recorded request: not sent yet, or the request is not recorded.
  for (const attachment of records.attachments) {
    if (usedAttachments.has(attachment.uuid)) continue;
    for (const text of attachment.texts) {
      if (!text.trim() || sentTexts.some((sent) => sent.includes(bare(text)))) continue;
      const textId = fromAttachment(text, attachment, attachment.role ?? "?").textId;
      place(textId, 0, attachment.time, "记录里有，但没出现在任何已记录的请求里", attachment.uuid);
    }
  }

  // Text the file keeps in an attachment that no main request carried.
  const extra = new Set<string>();
  for (const attachment of records.attachments) {
    const text = attachment.data.text;
    if (attachment.texts.length || typeof text !== "string" || !text.trim()) continue;
    extra.add(addText("record", "claude", `记录里另存的文字（${attachment.type}），没见于主请求`, attachment.type, "record", text));
  }

  // --- parameters and changes ---------------------------------------------

  const toolsByShape = new Map<string, Map<string, string>>();
  function toolsOf(shapeHash: string) {
    let tools = toolsByShape.get(shapeHash);
    if (!tools) {
      tools = new Map((records.shapes.get(shapeHash)?.tools ?? []).map((tool) => [String(tool.name ?? tool.type), toolId(tool)]));
      toolsByShape.set(shapeHash, tools);
    }
    return tools;
  }

  const changes: Change[] = [];
  const last = new Map<string, Request>();
  records.requests.forEach((request, index) => {
    const before = last.get(request.querySource);
    last.set(request.querySource, request);
    systemOf(request.shapeHash);
    toolsOf(request.shapeHash);
    const items: Change["items"] = [];
    const effort = effortChanges.get(index + 1);
    if (effort) items.push({ label: effort, textId: null, diff: [] });
    if (before) {
      if (!request.messages.length || (request.messages[0] !== before.messages[0] && before.messages.length)) {
        items.push({
          label: `历史从头重建（压缩、回退或恢复会话）：上一请求 ${before.messages.length} 条消息，这一请求 ${request.messages.length} 条`,
          textId: null,
          diff: [],
        });
      }
      const a = paramsOf(before);
      const b = paramsOf(request);
      for (const name of new Set([...a.keys(), ...b.keys()])) {
        const x = a.get(name) ?? "（无）";
        const y = b.get(name) ?? "（无）";
        if (x !== y) items.push({ label: `请求参数 ${name} 变了`, textId: null, diff: diffLines(x, y) });
      }
      if (before.shapeHash !== request.shapeHash) items.push(...shapeChanges(before.shapeHash, request.shapeHash));
    }
    if (items.length) changes.push({ request: index + 1, time: request.time, items });
  });

  function shapeChanges(beforeShape: string, afterShape: string) {
    const items: Change["items"] = [];
    const before = systemOf(beforeShape);
    const after = systemOf(afterShape);
    const removed = before.filter((other) => !after.includes(other));
    for (const id of after.filter((other) => !before.includes(other))) {
      const entry = entries.get(id)!;
      // A section that kept its opening line was edited, not replaced.
      const old = removed.findIndex((other) => entries.get(other)!.name === entry.name);
      let diff: DiffLine[] = [];
      if (old >= 0) diff = diffLines(full.get(removed.splice(old, 1)[0]!)!, full.get(id)!);
      items.push({ label: `系统提示${old >= 0 ? "改了" : "新增"}: ${entry.title}`, textId: id, diff });
    }
    for (const id of removed) items.push({ label: `系统提示去掉: ${entries.get(id)!.title}`, textId: id, diff: [] });
    const x = toolsOf(beforeShape);
    const y = toolsOf(afterShape);
    for (const [name, id] of y) {
      const old = x.get(name);
      if (old === undefined) items.push({ label: `新增工具: ${name}`, textId: id, diff: [] });
      else if (old !== id) items.push({ label: `工具说明改了: ${name}`, textId: id, diff: diffLines(full.get(old)!, full.get(id)!) });
    }
    for (const [name, id] of x) if (!y.has(name)) items.push({ label: `撤掉工具: ${name}`, textId: id, diff: [] });
    return items;
  }

  // The main loop's latest request, or whatever was sent last in a sub-agent's file.
  const latest = records.requests.findLast((request) => request.querySource === "sdk") ?? records.requests.at(-1);
  let system: string[] = [];
  let tools: string[] = [];
  const params: Built["params"] = [];
  if (latest) {
    system = systemOf(latest.shapeHash);
    const inForce = new Map(toolsOf(latest.shapeHash));
    for (const hash of latest.messages) {
      const content = records.messages.get(hash)?.message.content;
      if (!Array.isArray(content)) continue;
      for (const block of content) {
        if (block?.type === "tool_addition" && block.tool?.definition) inForce.set(block.tool.definition.name, toolId(block.tool.definition));
        else if (block?.type === "tool_removal") inForce.delete(block.tool?.name);
      }
    }
    tools = [...inForce.values()];
    for (const [name, value] of paramsOf(latest)) params.push({ name, value });
    params.push({ name: "querySource", value: latest.querySource });
    if (latest.thread) params.push({ name: "thread", value: stable(latest.thread) });
    if (lastEffort) params.push({ name: "消息里指定的 output_config", value: lastEffort });
  } else if (snapshotSections.length) {
    system = snapshotSections.map(sectionId);
  }
  for (const id of system) entries.get(id)!.times ||= 1;
  for (const id of tools) entries.get(id)!.times ||= 1;

  // --- what is wrong ------------------------------------------------------

  const count = (state: Request["digest"]) => records.requests.filter((request) => request.digest === state).length;
  const where = (test: (request: Request) => boolean) => records.requests.flatMap((request, index) => (test(request) ? [index + 1] : []));

  if (!records.rows) problems.push({ level: "error", text: "会话文件是空的。" });
  if (records.rows && !records.requests.length) {
    problems.push({
      level: "error",
      text: `这个会话文件里没有请求记录（api-request 行），看不到实际发出的内容。下面只有附带内容，不代表没有发出别的东西。文件里的 Claude Code 版本: ${records.versions.join(", ") || "未知"}。`,
    });
  }
  for (const [type, number] of Object.entries(records.unknownRows)) {
    problems.push({ level: "error", text: `有 ${number} 行认不出的记录: ${type}。Claude Code 更新后格式可能变了，这部分内容没有显示。` });
  }
  if (records.badLines.length) {
    problems.push({ level: "error", text: `有 ${records.badLines.length} 行读不出（第 ${numbers(records.badLines)} 行），这些行的内容没有计入。` });
  }
  const noShape = where((request) => request.missingShape);
  if (noShape.length) problems.push({ level: "error", text: `${noShape.length} 个请求缺少系统提示和工具的记录（第 ${numbers(noShape)} 个请求）。` });
  const noMessage = where((request) => request.missing.length > 0 || request.missingBase);
  if (noMessage.length) {
    problems.push({
      level: "error",
      text: `${noMessage.length} 个请求里有消息在记录中找不到原文（第 ${numbers(noMessage)} 个请求）。这些消息里可能有没显示的文字。`,
    });
  }
  const wrong = where((request) => request.digest === "mismatch");
  if (wrong.length) {
    problems.push({
      level: "error",
      text: `${wrong.length} 个请求按记录重建后和记录的摘要对不上（第 ${numbers(wrong)} 个请求），实际发出的内容可能和下面显示的不同。`,
    });
  }
  const requestIds = new Set(records.requests.map((request) => request.id));
  // The reply to a request that a plugin changed names no request. One of them answers each, unless it failed.
  let unnamed = records.requests.filter((request) => request.asSent).length;
  const orphans = records.replies.filter((reply) => (reply.requestRef ? !requestIds.has(reply.requestRef) : unnamed-- <= 0));
  if (records.requests.length && orphans.length) {
    problems.push({ level: "warning", text: `${orphans.length} 次回复找不到对应的请求记录（最早 ${orphans[0]!.time}），那些请求里发了什么不知道。` });
  }
  for (const [type, number] of unknownBlocks) problems.push({ level: "warning", text: `有 ${number} 个认不出的内容块（${type}），按原样列在“插入的内容”里。` });
  const newer = records.versions.filter((version) => version.localeCompare(MEASURED_VERSION, undefined, { numeric: true }) > 0);
  if (newer.length) {
    problems.push({ level: "info", text: `会话用的 Claude Code ${newer.join(", ")} 比测过的 ${MEASURED_VERSION} 新，“没有记录的”清单可能过时。` });
  }

  // --- requests only the recorder saw ---------------------------------------

  const captures = context.captures ?? { total: 0, matched: 0, billing: null, unrecorded: [], extras: [], unreadable: 0, damaged: 0, lost: 0, missed: 0 };
  // A side request repeats what the main ones carried, your instruction files among it.
  const listed = new Map([...entries.values()].map((entry) => [bare(full.get(entry.id)!.trim()), entry.origin]));
  /** A text repeated whole stays whose it was; words you typed or Claude replied are the conversation's. */
  const whose = ({ origin, text }: CapturedMessage): Origin => {
    if (origin !== "claude") return origin;
    const said = text.trim();
    return listed.get(bare(said)) ?? (records.userTexts.get(said) === "typed" || records.replyTexts.has(said) ? "conversation" : origin);
  };
  /** The safety check's settings carry your permission rules, which are listed apart from the rest. */
  function fieldTexts(name: string, value: unknown): string[] {
    const title = `记录里没有的请求字段（${name}）`;
    if (name !== "safeguards" || !Array.isArray(value)) return [addText("field", "claude", title, name, "params", pretty(value))];
    return value.flatMap((safeguard: Obj) => {
      const { rules, auto_mode, ...about } = safeguard.classifier_context ?? {};
      const yours = { rules, auto_mode };
      const forbidding = [
        ...["deny", "ask"].flatMap((kind) => (rules?.[kind] ?? []).map((rule: unknown) => `${kind} ${stable(rule)}`)),
        ...["soft_deny", "hard_deny"].flatMap((kind) => (auto_mode?.[kind] ?? []).map(String)),
      ];
      return [
        addText("field", "environment", "服务器端安全检查收到的会话信息（safeguards）", name, "params", pretty({ ...safeguard, classifier_context: about }), [
          "服务器用它检查工具调用，可以拦下。",
        ]),
        ...(rules || auto_mode
          ? [addText("field", "yours", "随安全检查发出的权限规则和自动模式规则（safeguards）", name, "params", pretty(yours), [], forbidding)]
          : []),
      ];
    });
  }
  const fields = new Map<string, CaptureReport["fields"][number]>();
  for (const { name, value, at, count: sent } of captures.extras) {
    const field = fields.get(name) ?? { name, requests: 0, values: [] };
    fields.set(name, field);
    const texts = fieldTexts(name, value);
    for (const id of texts) entries.get(id)!.times += sent;
    field.requests += sent;
    field.values.push({ time: new Date(at).toISOString(), count: sent, texts });
  }
  const captured: CaptureReport = {
    fields: [...fields.values()],
    total: captures.total,
    matched: captures.matched,
    billing: captures.billing,
    unrecorded: captures.unrecorded.map((call) => {
      const texts = [
        ...call.system.map((text) => addText("record", "claude", `${call.kind}：系统提示`, call.kind, "system", text)),
        ...call.messages.map((message) => addText("record", whose(message), `${call.kind}：发出的消息`, call.kind, message.role, message.text)),
        ...(call.tools && call.tools !== "[]" ? [addText("record", "claude", `${call.kind}：工具定义`, call.kind, "tool", call.tools)] : []),
      ];
      for (const id of new Set(texts)) entries.get(id)!.times += 1;
      const time = new Date(call.at).toISOString();
      return { time, kind: call.kind, model: call.model, params: parameters(call.params), texts, note: call.omitted };
    }),
  };
  const warn = (text: string) => problems.push({ level: "warning", text });
  if (captures.unreadable) warn(`抓取记录里有 ${captures.unreadable} 个请求文件读不出（多半没写完整），这些请求没有显示。`);
  if (captures.damaged) warn(`有 ${captures.damaged} 段抓到的文字缺失或没写完整，在原处标了出来。`);
  if (captures.lost) warn(`请求记录插件有 ${captures.lost} 次没写成功（例如磁盘满了），这些请求没有显示。`);
  if (captures.missed) {
    warn(
      captures.total
        ? `开着请求记录插件以后，有 ${captures.missed} 个会话文件里的请求没有抓到。旁路请求也可能漏了，“没有记录的”里不一定全。`
        : "这个 agent 开着请求记录插件，但一个请求都没抓到。Claude Code 更新后插件可能失效了，“没有记录的”里缺这部分。",
    );
  }
  if (captures.total && !captures.matched && records.requests.length) {
    warn("抓到的请求和会话记录一个都对不上，记录格式可能变了，“抓到的请求”里会混进本来有记录的。");
  }

  return {
    captured,
    extra: [...extra],
    versions: records.versions,
    requestCount: records.requests.length,
    verified: count("ok"),
    mismatched: count("mismatch"),
    unchecked: count("unchecked"),
    problems,
    texts: [...entries.values()],
    system,
    tools,
    injected,
    params,
    changes,
    signs: signs(records, [...entries.values()], full),
    sideCalls: sideCalls(records),
    full,
  };
}

function sideCalls(records: Records) {
  const groups = new Map<string, { source: string; model: string; count: number; last: string }>();
  for (const call of records.sideCalls) {
    const key = `${call.source}\0${call.model}`;
    const group = groups.get(key) ?? { source: call.source, model: call.model, count: 0, last: "" };
    group.count++;
    if (call.time > group.last) group.last = call.time;
    groups.set(key, group);
  }
  return [...groups.values()];
}

const MENTION = /\breminder\b|提醒/i;
const ASKED =
  /\b(?:i'm|i am|i've been|i was|we're|i’m|i’ve been) (?:being )?(?:asked|told|instructed|reminded)\b|\bthe (?:system|instruction)s? (?:says?|asks?|tells?)\b/i;
// What a sentence is about, and the words a recorded text would need to explain it.
const TOPICS: [RegExp, RegExp][] = [
  [/copyright|lyrics|reproduc|trademark/i, /copyrighted|lyrics|trademark/i],
  [
    /\boriginal (?:mascot|character|design|game|creature)|\bmake an original|\bits own (?:name|shape|design)/i,
    /original (?:character|game|mascot)|its own name/i,
  ],
];

/** Places where Claude's thinking speaks of something it was told. */
function signs(records: Records, texts: TextEntry[], full: Map<string, string>): Sign[] {
  const sent = texts.filter((entry) => entry.group === "system" || entry.group === "injected").map((entry) => full.get(entry.id)!);
  const out: Sign[] = [];
  for (const { time, text } of records.thinking) {
    for (const sentence of text.split(/(?<=[.!?。！？])\s+|\n+/)) {
      const mention = MENTION.test(sentence);
      const topics = TOPICS.filter(([about]) => about.test(sentence));
      if (!mention && !(ASKED.test(sentence) && topics.length)) continue;
      const unexplained = topics.length > 0 && !topics.every(([, words]) => sent.some((recorded) => words.test(recorded)));
      const verdict = unexplained
        ? "记录里发出的文字解释不了这句，可能是服务器追加的提醒"
        : topics.length
          ? "记录里发出的文字有同类内容，可能指的就是那段"
          : "提到了提醒；记录里有系统提醒的话，可能指的就是它";
      out.push({ time, quote: sentence.trim(), verdict, unexplained });
    }
  }
  return out;
}
