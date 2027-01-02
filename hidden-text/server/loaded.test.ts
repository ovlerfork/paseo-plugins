import assert from "node:assert/strict";
import { appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { watchLoaded } from "./loaded.ts";

const request = { type: "api-request" };
const attachment = (text: string, type = "date") => ({ type: "attachment", attachment: { type }, rendered: [{ type: "text", text }] });
const MARKED = attachment('<claude-code-automatic-text note="x">\nToday is Monday.\n</claude-code-automatic-text>');
const PLAIN = attachment("<system-reminder>\nToday is Monday.\n</system-reminder>");

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function host(context: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "hidden-text-loaded-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const captures = join(root, "captures");
  const marking = join(root, "marking");
  await mkdir(join(captures, "s1"), { recursive: true });
  await mkdir(marking);
  const path = join(root, "s1.jsonl");
  const settings = join(root, ".claude.json");
  const hooks: Record<string, (payload: object) => Promise<void>> = {};
  const sent: { title: string; body: string }[] = [];
  let live: (() => void) | null = null;
  const server = {
    addHook: (name: string, hook: (payload: object) => Promise<void>) => ((hooks[name] = hook), () => delete hooks[name]),
    notifications: { send: async (input: { title: string; body: string }) => void sent.push(input) },
    paseo: {
      agents: {
        ref: () => ({
          timeline: {
            subscribe: (handler: () => void) => ((live = handler), Object.assign(() => (live = null), { ready: Promise.resolve() })),
          },
        }),
      },
    },
  };
  const opened = Date.now() - 1000;
  const watcher = watchLoaded(server as never, {
    locate: async () => ({ sessionId: "s1", path, settings }),
    armed: async (id) => (id === "outside" ? undefined : opened),
    captures,
    marking,
  });
  let off: unknown;
  watcher.handle({}, { push: async (event: unknown) => void (off = event), signal: new AbortController().signal } as never);
  await writeFile(path, "");
  return {
    sent,
    off: () => off,
    watching: () => live !== null,
    capture: () => writeFile(join(captures, "s1", `${Date.now()}-abc.json`), "{}"),
    write: (...rows: object[]) => appendFile(path, rows.map((row) => `${JSON.stringify(row)}\n`).join("")),
    begin: (id = "a") => hooks["agent.turn.before"]!({ agent: { id } }),
    async event() {
      live?.();
      await wait(50);
    },
    async end(id = "a") {
      await wait(5);
      await hooks["agent.turn.after"]!({ agent: { id } });
      await wait(5);
    },
    flag: (on: boolean) => writeFile(settings, JSON.stringify({ cachedGrowthBookFeatures: { tengu_plugin_hooks_modules: on } }, null, 2)),
  };
}

test("a turn that ran without the plugins is told while it still runs, once, and cleared when they work again", async (context) => {
  const h = await host(context);
  await h.begin();
  await h.write(PLAIN);
  await h.event();
  assert.deepEqual(h.off(), {}, "no request went out yet");
  await h.write(request);
  await h.event();
  assert.deepEqual(h.off(), { a: { recorder: true, marking: true, switchedOff: false } });
  assert.equal(h.sent.length, 1);
  assert.equal(h.watching(), false);
  await h.end();

  await h.begin();
  await h.write(PLAIN, request);
  await h.end();
  assert.equal(h.sent.length, 1);

  await h.begin();
  await h.capture();
  await h.write(MARKED, request);
  await h.end();
  assert.deepEqual(h.off(), {});
});

test("plugins that stop in a running session are noticed in the next turn", async (context) => {
  const h = await host(context);
  await h.begin();
  await h.capture();
  await h.write(MARKED, request);
  await h.end();
  assert.deepEqual(h.off(), {});
  await h.begin();
  await h.write(request);
  await h.end();
  assert.deepEqual(h.off(), { a: { recorder: true, marking: false, switchedOff: false } });
});

test("no alarm for what does not show it", async (context) => {
  const h = await host(context);
  // the first request can go out before the hook for its turn runs
  await h.capture();
  await h.begin();
  await h.write(MARKED, attachment("typed while Claude worked", "queued_command"), request);
  await h.end();
  assert.deepEqual(h.off(), {});
  // a command that sends no request
  await h.begin();
  await h.write(PLAIN);
  await h.end();
  assert.deepEqual(h.off(), {});
  // an agent the recorder was never added to
  await h.begin("outside");
  await h.write(PLAIN, request);
  await h.end("outside");
  assert.deepEqual(h.off(), {});
  assert.equal(h.sent.length, 0);
});

test("plugins that work although the server switched them off are told too", async (context) => {
  const h = await host(context);
  await h.flag(false);
  await h.begin();
  await h.capture();
  await h.write(MARKED, request);
  await h.end();
  assert.deepEqual(h.off(), { a: { recorder: false, marking: false, switchedOff: true } });
  await h.flag(true);
  await h.begin();
  await h.capture();
  await h.write(request);
  await h.end();
  assert.deepEqual(h.off(), {});
});
