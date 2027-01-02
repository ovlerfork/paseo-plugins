// The Claude Code hooks module that records the requests a session file leaves out. It is
// written into this plugin's data folder and loaded by the agents Paseo starts. It reads
// request bodies only, never headers (they carry the sign-in), and changes nothing.

export const PLUGIN_MANIFEST = JSON.stringify({
  name: "hidden-text-recorder",
  version: "1.1.0",
  description: "Keeps what Claude Code sends the model, for the Paseo hidden-text panel",
});

export const HOOKS_JSON = JSON.stringify({ modules: ["./register.js"] });

/**
 * The folder is written into the code, not read from the environment: a repository's
 * `.claude/settings.json` can set environment variables.
 *
 * Each system prompt block, tool list and message block is kept once, in a file named
 * after its hash and length. Each request is one file that lists them with its parameters.
 * A long text is cut in pieces because Claude Code refuses to write more than 4 MiB at
 * once. Images and documents are noted by size only.
 */
export function hookSource(folder: string) {
  return `const FOLDER = ${JSON.stringify(folder)};
const PIECE = 1000000;
const written = new Set();
const hashes = new Map();
let lost = 0;

function hash(text) {
  let a = 0x811c9dc5, b = 0x01000193;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    a = Math.imul(a ^ code, 0x01000193);
    b = Math.imul(b ^ code, 0x85ebca6b);
  }
  return [a, b, text.length].map((n) => (n >>> 0).toString(16).padStart(8, "0")).join("");
}

function slim(block) {
  const { cache_control, ...rest } = block;
  if (rest.type === "image" || rest.type === "document") return { type: rest.type, length: JSON.stringify(rest).length };
  if (Array.isArray(rest.content)) rest.content = rest.content.map(slim);
  return rest;
}

async function record($, folder, body) {
  const { system, tools, messages, metadata, ...params } = body;
  if (!Array.isArray(messages)) return;
  const keep = async (text) => {
    const refs = [];
    for (let from = 0; from < text.length || !refs.length; ) {
      let to = Math.min(from + PIECE, text.length);
      // Never between the two halves of one character.
      if (to < text.length && text.charCodeAt(to) >= 0xdc00 && text.charCodeAt(to) <= 0xdfff) to--;
      const piece = text.slice(from, to);
      // Every request carries the history again, so each text is hashed the first time only.
      let named = hashes.get(piece);
      if (named === undefined) hashes.set(piece, (named = hash(piece)));
      const name = folder + "/blob-" + named + ".txt";
      // Marked only once written: a failed write can leave half a file, which the next request writes over.
      if (!written.has(name)) {
        await $.fs.write(name, piece);
        written.add(name);
      }
      refs.push(named);
      from = to;
    }
    return refs.join("+");
  };
  const blocks = typeof system === "string" ? [{ type: "text", text: system }] : (system ?? []);
  const systemRefs = [];
  for (const block of blocks) systemRefs.push(await keep(block.text ?? JSON.stringify(block)));
  const kept = [];
  for (const { content, ...message } of messages) {
    const refs = [];
    for (const block of typeof content === "string" ? [{ type: "text", text: content }] : content) {
      refs.push(block.type === "text" ? ["t", await keep(block.text)] : ["j", await keep(JSON.stringify(slim(block)))]);
    }
    kept.push({ ...message, content: refs });
  }
  const at = Date.now();
  const missed = lost;
  await $.fs.write(
    folder + "/" + unique(at) + ".json",
    JSON.stringify({ v: 2, at, params, system: systemRefs, tools: tools ? await keep(JSON.stringify(tools)) : null, messages: kept, lost: missed }),
  );
  lost -= missed;
}

const unique = (at) => at + "-" + Math.random().toString(36).slice(2, 8);

export const register = (on) => {
  on("http.fetch", async ($, e, next) => {
    // Recorded while the request is on its way. Whatever goes wrong here, it goes out as it was.
    const recording = (async () => {
      const body = e.init?.body;
      if (typeof body !== "string" || !/\\/v1\\/messages(\\?|$)/.test(e.url)) return;
      const session = String(await $.session.id()).replace(/[^\\w-]/g, "");
      if (!session) return;
      const folder = FOLDER + "/" + session;
      try {
        await record($, folder, JSON.parse(body));
      } catch (error) {
        $.ui.log("hidden-text-recorder: " + String(error));
        // Said at once, in an empty file: that takes no room on a full disk, and no later
        // request may come to carry the count.
        await $.fs.write(folder + "/" + unique(Date.now()) + ".lost", "").catch(() => lost++);
      }
    })().catch((error) => {
      lost++;
      $.ui.log("hidden-text-recorder: " + String(error));
    });
    try {
      return await next(e);
    } finally {
      await recording;
    }
  });
};
`;
}
