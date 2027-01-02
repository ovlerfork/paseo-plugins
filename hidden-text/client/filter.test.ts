import assert from "node:assert/strict";
import { test } from "node:test";
import { filterNote, kept } from "./filter.ts";

test("a list the filter emptied says how much it holds, not that there is nothing", () => {
  const origins = ["hook", "yours"] as const;
  const shown = origins.filter((origin) => kept(origin, "claude"));
  assert.equal(shown.length, 0);
  assert.match(filterNote(origins.length, shown.length, "claude")!, /共 2 段，这里显示 0 段。另外 2 段/);
  assert.equal(filterNote(2, 2, "all"), null);
});
