// The only module here that opens a file with a call that could change it. Session files
// are opened to read; the only files written are this plugin's own, in its data folder.
import { constants } from "node:fs";
import { mkdir, open, type FileHandle } from "node:fs/promises";
import { dirname, relative, sep } from "node:path";

export function openToRead(path: string): Promise<FileHandle> {
  return open(path, "r");
}

/** Writes `path`, which has to lie inside `root`, and does not follow a link there. */
export async function writeOwnFile(root: string, path: string, content: string) {
  const inside = relative(root, path);
  if (!inside || inside === ".." || inside.startsWith(`..${sep}`)) throw new Error("Refusing to write outside the plugin's data folder.");
  await mkdir(dirname(path), { recursive: true });
  const file = await open(path, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | (constants.O_NOFOLLOW ?? 0));
  try {
    await file.writeFile(content);
  } finally {
    await file.close();
  }
}
