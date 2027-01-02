// The only module here that opens a file with a call that could change it. This one opens to read.
import { open, type FileHandle } from "node:fs/promises";

export function openToRead(path: string): Promise<FileHandle> {
  return open(path, "r");
}
