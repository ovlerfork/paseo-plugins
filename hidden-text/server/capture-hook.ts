// The Claude Code hooks module that records the requests a session file leaves out. It is
// written into this plugin's data folder and loaded by the agents Paseo starts. It reads
// request bodies only, never headers (they carry the sign-in), and changes nothing.

export const PLUGIN_MANIFEST = JSON.stringify({
  name: "hidden-text-recorder",
  version: "1.0.0",
  description: "Keeps what Claude Code sends the model, for the Paseo hidden-text panel",
});

export const HOOKS_JSON = JSON.stringify({ modules: ["./register.js"] });

/**
 * The folder is written into the code, not read from the environment: a repository's
 * `.claude/settings.json` can set environment variables.
 *
 * One file per request: its parameters, the hashes of its system prompt and tools (each
 * kept once), and the messages after the last reply. Tool results and images are the
 * conversation's and can be large, so only their size is noted.
 */
export function hookSource(folder: string) {
  return `const FOLDER = ${JSON.stringify(folder)};
const written = new Set();

function hash(text) {
  let a = 0x811c9dc5, b = 0x01000193;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    a = Math.imul(a ^ code, 0x01000193);
    b = Math.imul(b ^ code, 0x85ebca6b);
  }
  return [a, b, text.length].map((n) => (n >>> 0).toString(16).padStart(8, "0")).join("");
}

function shrink(block) {
  if (block.type === "text") return { type: "text", text: block.text };
  if (block.type === "tool_result" || block.type === "image" || block.type === "document") {
    return { type: block.type, length: JSON.stringify(block).length };
  }
  const { cache_control, ...rest } = block;
  return rest;
}

async function record($, body) {
  const { system, tools, messages, metadata, ...params } = body;
  const session = String(await $.session.id()).replace(/[^\\w-]/g, "");
  if (!session || !Array.isArray(messages)) return;
  const folder = FOLDER + "/" + session;
  const keep = async (text) => {
    const name = folder + "/blob-" + hash(text) + ".txt";
    if (!written.has(name)) {
      if (!(await $.fs.exists(name))) await $.fs.write(name, text);
      written.add(name);
    }
    return hash(text);
  };
  const blocks = typeof system === "string" ? [{ type: "text", text: system }] : (system ?? []);
  const systemHashes = [];
  for (const block of blocks) systemHashes.push(await keep(block.text ?? JSON.stringify(block)));
  let from = messages.length;
  while (from > 0 && messages[from - 1].role !== "assistant") from--;
  const tail = messages.slice(from).map(({ role, content, ...rest }) => ({
    ...rest,
    role,
    content: typeof content === "string" ? [{ type: "text", text: content }] : content.map(shrink),
  }));
  const at = Date.now();
  await $.fs.write(
    folder + "/" + at + "-" + Math.random().toString(36).slice(2, 8) + ".json",
    JSON.stringify({ at, params, system: systemHashes, tools: tools ? await keep(JSON.stringify(tools)) : null, messageCount: messages.length, tail }),
  );
}

export const register = (on) => {
  on("http.fetch", async ($, e, next) => {
    // Whatever goes wrong here, the request goes out as it was.
    try {
      const body = e.init?.body;
      if (typeof body === "string" && /\\/v1\\/messages(\\?|$)/.test(e.url)) await record($, JSON.parse(body));
    } catch (error) {
      $.ui.log("hidden-text-recorder: " + String(error));
    }
    return next(e);
  });
};
`;
}
