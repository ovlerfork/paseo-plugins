// Side requests carry the conversation, or your own files and instructions, inside frames of
// Claude Code's words. Each is cut apart there, so that every part is listed as whose it is.
// Layouts as Claude Code 2.1.358 sends them.
import type { Origin } from "../shared/rpc.ts";

export type Piece = { text: string; origin: Origin };

/** What lies between `open` and `close`, or after `open` when there is no `close`, is `origin`'s. */
type Frame = { open: string; close: string | null; origin: Origin };

const frame = (open: string, close: string | null, origin: Origin): Frame => ({ open, close, origin });

export const FRAMES: Record<string, Frame[]> = {
  自动模式的安全检查: [frame("<transcript>\n", "</transcript>", "conversation"), frame("<user_claude_md>\n", "</user_claude_md>", "yours")],
  起会话标题: [frame("<session>\n", "\n</session>", "conversation")],
  自动起会话名: [frame("<conversation>\n", "\n</conversation>", "conversation")],
  工具调用的短标签: [frame("Tools completed:\n\n", "\n\nLabel:", "conversation")],
  "prompt 类 hook 或 /goal 的检查": [frame("Condition: ", null, "hook")],
  网页搜索: [frame("Perform a web search for the query: ", null, "conversation")],
  压缩对话: [frame("Additional Instructions:\n", "\n\nREMINDER: Do NOT", "yours")],
  "/insights 分析": [frame("DATA:\n", null, "conversation")],
};

/** Where `marker` first, or last, begins a line of `text`; -1 when it nowhere does. */
function onItsLine(text: string, marker: string, last: boolean) {
  let found = -1;
  for (let at = text.indexOf(marker); at >= 0; at = text.indexOf(marker, at + 1)) {
    if (!marker.startsWith("\n") && at > 0 && text[at - 1] !== "\n") continue;
    found = at;
    if (!last) break;
  }
  return found;
}

/** The text blocks of one message, cut at the frames. A frame may open in one block and close in a later one. */
export function unframe(frames: Frame[], blocks: Piece[]): Piece[] {
  const pieces: Piece[] = [];
  let inside: Frame | null = null;
  const add = (text: string, origin: Origin) => {
    if (text.trim()) pieces.push({ text, origin });
  };
  for (const block of blocks) {
    let rest = block.text;
    while (rest) {
      if (!inside) {
        const [next] = frames
          .map((each) => ({ each, at: onItsLine(rest, each.open, false) }))
          .filter(({ at }) => at >= 0)
          .toSorted((a, b) => a.at - b.at);
        if (!next) {
          add(rest, block.origin);
          break;
        }
        const end = next.at + next.each.open.length;
        add(rest.slice(0, end), block.origin);
        rest = rest.slice(end);
        inside = next.each;
      } else {
        const at: number = inside.close === null ? -1 : onItsLine(rest, inside.close, true);
        if (at < 0) {
          add(rest, inside.origin);
          break;
        }
        add(rest.slice(0, at), inside.origin);
        rest = rest.slice(at);
        inside = null;
      }
    }
  }
  return pieces;
}
