import assert from "node:assert/strict";
import { appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { face } from "../client/face.ts";
import { watchLoaded } from "./loaded.ts";

const request = { type: "api-request" };
const BROKEN = "Claude Code 的插件没有生效";
const SWITCHED_OFF = "Claude Code 的服务器关掉了插件";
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
  const sessions: Record<string, { sessionId: string; path: string; settings?: string }> = {};
  const openings: Record<string, number> = {};
  let slow = 0;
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
    locate: async (id) => {
      const found = { sessionId: "s1", path, settings, ...sessions[id] };
      if (slow) await wait(slow);
      return found;
    },
    armed: async (id) => (id === "outside" ? undefined : (openings[id] ?? opened)),
    captures,
    marking,
  });
  let off: unknown;
  watcher.handle({}, { push: async (event: unknown) => void (off = event), signal: new AbortController().signal } as never);
  await writeFile(path, "");
  const h = {
    sent,
    off: () => off,
    watching: () => live !== null,
    capture: (session = "s1") => writeFile(join(captures, session, `${Date.now()}-abc.json`), "{}"),
    write: (...rows: object[]) => h.writeTo("s1", ...rows),
    writeTo: (session: string, ...rows: object[]) =>
      appendFile(join(root, `${session}.jsonl`), rows.map((row) => `${JSON.stringify({ timestamp: new Date().toISOString(), ...row })}\n`).join("")),
    /** Gives the agent a session of its own, opened now. */
    async open(id: string, session = id, own?: string) {
      await wait(5);
      sessions[id] = { sessionId: session, path: join(root, `${session}.jsonl`), ...(own && { settings: join(root, own) }) };
      openings[id] = Date.now();
      await mkdir(join(captures, session), { recursive: true });
      await appendFile(sessions[id].path, "");
      await wait(5);
    },
    /** A whole turn of an agent opened with `open`, with the plugins at work or not. */
    async turn(id: string, works: boolean) {
      await h.begin(id);
      if (works) await h.capture(id);
      await h.writeTo(id, works ? MARKED : PLAIN, request);
      await h.end(id);
    },
    slow: (ms: number) => void (slow = ms),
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
    flag: (on: boolean, own = ".claude.json") =>
      writeFile(join(root, own), JSON.stringify({ cachedGrowthBookFeatures: { tengu_plugin_hooks_modules: on } }, null, 2)),
  };
  return h;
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

test("the session that lost the plugins is told although a working one was noticed first", async (context) => {
  const h = await host(context);
  await h.open("old");
  await h.open("new");
  await h.flag(false);
  await h.turn("old", true);
  await h.turn("new", false);
  assert.deepEqual(
    h.sent.map(({ title }) => title),
    [SWITCHED_OFF, BROKEN],
  );
  // the old one goes on working, which does not make the next failure a new outage
  await h.turn("old", true);
  await h.open("third");
  await h.turn("third", false);
  assert.equal(h.sent.length, 2);
});

test("a second outage is told while an agent of the first one sits idle", async (context) => {
  const h = await host(context);
  await h.open("idle");
  await h.turn("idle", false);
  await h.open("between");
  await h.turn("between", true);
  await h.open("later");
  await h.turn("later", false);
  assert.deepEqual(
    h.sent.map(({ title }) => title),
    [BROKEN, BROKEN],
  );
});

test("the flag being on again ends an outage, also when only an older session shows it", async (context) => {
  const h = await host(context);
  await h.open("old");
  await h.open("idle");
  await h.flag(false);
  await h.turn("idle", false);
  await h.flag(true);
  await h.turn("old", true);
  await h.flag(false);
  await h.open("later");
  await h.turn("later", false);
  assert.deepEqual(
    h.sent.map(({ title }) => title),
    [BROKEN, BROKEN],
  );
});

test("a working session is not said to have been worked around", async (context) => {
  const h = await host(context);
  await h.open("old");
  await h.flag(false);
  await h.turn("old", true);
  const { title, label } = face({ recorder: false, marking: false, switchedOff: true });
  for (const text of [h.sent[0]!.body, title, label]) assert.doesNotMatch(text, /绕开|这个对话没有取|但少了/);
});

test("the first turn after a rewind is judged by its own rows in the new, shorter file", async (context) => {
  const h = await host(context);
  await h.open("a");
  await h.begin("a");
  await h.capture("a");
  const copied = { ...MARKED, timestamp: new Date().toISOString() };
  await h.writeTo("a", copied, { ...request, padding: "x".repeat(5000) });
  await h.end("a");
  await h.turn("a", true); // so that the last turn began far into the old file
  await h.open("a", "fork");
  await h.writeTo("fork", copied);
  await h.begin("a");
  await h.writeTo("fork", PLAIN, request);
  await h.end("a");
  assert.deepEqual(h.off(), { a: { recorder: true, marking: true, switchedOff: false } });
});

test("a request captured while the end of the last turn is still being handled counts for the next turn", async (context) => {
  const h = await host(context);
  await h.open("a");
  await h.begin("a");
  await h.capture("a");
  await h.writeTo("a", MARKED, request);
  h.slow(60);
  const ending = h.end("a");
  await wait(30);
  await h.capture("a");
  await h.writeTo("a", MARKED);
  await ending;
  await h.begin("a");
  await h.writeTo("a", request);
  await h.end("a");
  assert.deepEqual(h.off(), {});
});

test("older sessions that fail one after the other are one outage while the flag is off", async (context) => {
  const h = await host(context);
  for (const id of ["o1", "o2", "o3"]) await h.open(id);
  await h.flag(false);
  for (const id of ["o1", "o2", "o3"]) {
    await h.turn(id, false);
    await h.open(`after-${id}`);
    await h.turn(`after-${id}`, true);
  }
  assert.equal(h.sent.filter(({ title }) => title === BROKEN).length, 1);
  await h.flag(true);
  await h.turn("after-o3", true);
  await h.flag(false);
  await h.open("later");
  await h.turn("later", false);
  assert.equal(h.sent.filter(({ title }) => title === BROKEN).length, 2);
});

test("agents with config folders of their own do not repeat or end each other's notices", async (context) => {
  const h = await host(context);
  await h.open("here");
  await h.open("there", "there", "other.json");
  await h.flag(false);
  await h.flag(true, "other.json");
  for (let round = 0; round < 4; round++) {
    await h.turn("here", true);
    await h.turn("there", true);
  }
  assert.deepEqual(
    h.sent.map(({ title }) => title),
    [SWITCHED_OFF],
  );
  for (const id of ["b1", "b2"]) {
    await h.open(id);
    await h.turn(id, false);
    await h.turn("there", true);
  }
  assert.deepEqual(
    h.sent.map(({ title }) => title),
    [SWITCHED_OFF, BROKEN],
  );
});
