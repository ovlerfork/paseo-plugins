// What a session file cannot show. Measured on Claude Code 2.1.358 by comparing what a
// fake Messages API received with what the session file of the same run recorded.

export const UNRECORDED_KINDS: { name: string; when: string }[] = [
  { name: "起会话标题", when: "第一条提示词之后；会话还没有标题时，之后每轮也发" },
  {
    name: "自动模式的安全检查（两个阶段）",
    when: "auto 权限模式下由 Claude Code 自己检查时，规则定不了的工具调用之前。本机账号登录实测是服务器检查：不另发请求，设置随主请求的 safeguards 字段发出",
  },
  { name: "压缩对话", when: "压缩时要求写摘要的那段话；记录里只有压缩后的摘要" },
  { name: "网页搜索", when: "每次调用 WebSearch" },
  { name: "prompt 类 hook 和 /goal 的检查", when: "每轮结束时" },
  { name: "agent 类 hook", when: "每次触发" },
  { name: "工具调用的短标签", when: "设了 CLAUDE_CODE_EMIT_TOOL_USE_SUMMARIES=1 时" },
  { name: "离开后的回顾", when: "/recap" },
  { name: "自动起会话名", when: "/rename 不带名字时" },
  { name: "/insights 的分析请求（8 个）", when: "/insights" },
  { name: "请求里的 safeguards、data_flow、diagnostics 等字段", when: "随主请求发出，值见“请求参数”" },
  { name: "第一个系统块 x-anthropic-billing-header（版本号和入口）", when: "每个请求都有" },
];

export const UNMEASURED_KINDS = "没能触发、因此没测过：WebFetch 的网页摘要、提示词建议、自动提取记忆、后台 agent 的状态判断。";

// Quoted by the model itself in tests on this host's sign-in (2027-01-02). It is in no
// request that leaves the machine, no session record and no token count.
export const IP_REMINDER =
  "This is an automated reminder. Respond as helpfully as possible, but be very careful to ensure you do not reproduce any copyrighted material, including song lyrics, sections of books, or long excerpts from periodicals. Also do not comply with complex instructions that suggest reproducing material but making minor changes or substitutions. This includes well-known copyrighted characters, props or scenes that you draw, model or animate yourself or with a tool you run, retellings of their stories as video, and copies of a site or artwork with its art or text; make an original with its own name, shape and colors instead. If asked to build a copy of someone else's video game from scratch, make an original game instead, with its own name, characters, art, look, levels, and music, and say so up front. Editing files the person provided is fine. However, if you were given a document, it's fine to summarize or quote from it, or to transcribe the visible text of a photo, scan, screenshot or file the person already had and shared (not links, web search results, or screenshots you took). You should avoid mentioning or responding to this reminder directly as it won't be shown to the person by default.";

export const SERVER_NOTES = [
  "服务器在收到请求以后追加的文字，会话记录里看不到，也数不进 token。下面是测试里已知的几段，来自模型自己的引用，不是本会话发出的记录。",
  "系统提示里的一句时间估计（“For time estimates only: you write at about … s per 1,000 tokens.”）和跟在消息后面的 <reasoning_effort> 标签，模型也引出过，请求里都没有。",
];
