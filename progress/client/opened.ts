import { useState } from "react";

// What the user opened or closed, kept for the app session, so reopening the
// panel shows it the same way.
const opened = new Map<string, boolean>();

export function useOpened(key: string, byDefault: boolean): { open: boolean; toggle(): void } {
  const [, redraw] = useState(0);
  const open = opened.get(key) ?? byDefault;
  return {
    open,
    toggle() {
      opened.set(key, !open);
      redraw((count) => count + 1);
    },
  };
}
