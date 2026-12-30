import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { channel } from "node:diagnostics_channel";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { makeZip, pngAtlas } from "./fixtures/archive.mjs";
import { readPetArchive } from "../backend/archive.mjs";
import { createLibrary } from "../backend/library.mjs";
import { createWindowServer } from "../backend/window-server.mjs";
import { activate } from "../backend/index.mjs";
import { DEFAULT_PET_KEY } from "../backend/builtin.mjs";

const MAID_PET_KEY="builtin:codexhost-otter-maid";
const cleanup = [];
afterEach(async () => {
  vi.unstubAllGlobals();
  for (const close of cleanup.splice(0).reverse()) await close();
});
const images = new Map([1, 2].map((version) => [version, pngAtlas(version)]));
const image = (version = 1) => images.get(version);
const archive = (extra = [], version = 1) =>
  makeZip([
    {
      name: "pet.json",
      data: JSON.stringify({
        id: "sample",
        displayName: "Sample",
        spritesheetPath: "atlas.png",
        spriteVersionNumber: version,
      }),
    },
    { name: "atlas.png", data: image(version), deflate: true },
    { name: "LICENSE.txt", data: "Test creator permission" },
    ...extra,
  ]);

it("reads both atlas versions, retains license text and ignores executable payloads", async () => {
  for (const version of [1, 2]) {
    const parsed = await readPetArchive(
      archive([{ name: "untrusted.mjs", data: "throw new Error('never evaluate')" }], version),
    );
    expect(parsed).toMatchObject({
      version,
      mime: "image/png",
      licenses: [{ name: "LICENSE.txt", text: "Test creator permission" }],
    });
    expect(parsed.image).toEqual(image(version));
  }
});

it.each([
  { name: "../escape.txt" },
  { name: "C:/escape.txt" },
  { name: "link", mode: 0xa000 },
  { name: "PET.JSON", data: "{}" },
])("rejects unsafe pet ZIP paths and ambiguous manifests: $name", async (extra) => {
  await expect(readPetArchive(archive([extra]))).rejects.toThrow(/Invalid pet package/u);
});

it("persists only validated sprites and reloads/removes a library without external file paths", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "pet-library-"));
  cleanup.push(() => rm(directory, { recursive: true, force: true }));
  const library = await createLibrary(directory);
  expect(library.list()).toMatchObject([
    { key: DEFAULT_PET_KEY, builtin: true, renderer: "otter" },
  ]);
  expect((await library.sprite(DEFAULT_PET_KEY)).subarray(0, 8)).toEqual(
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  );
  for (const key of [DEFAULT_PET_KEY, MAID_PET_KEY, "builtin:reserved"])
    await expect(library.install({ key, name: "Override" }, archive())).rejects.toThrow("cannot be replaced");
  for (const key of [DEFAULT_PET_KEY])
    await expect(library.remove(key)).rejects.toThrow("cannot be removed");
  await library.install({ key: "petdex:sample", name: "Sample" }, archive());
  const record = library.get("petdex:sample");
  const forged = { ...record, key: MAID_PET_KEY, name: "Forged built-in" };
  const digest = createHash("sha256").update(MAID_PET_KEY).digest("hex");
  await writeFile(path.join(directory, "pets", `${digest}.json`), JSON.stringify(forged));
  const restored = await createLibrary(directory);
  expect(restored.list()).toMatchObject([
    { key: DEFAULT_PET_KEY, builtin: true },
    { key: "petdex:sample", version: 1 },
  ]);
  expect(await restored.sprite("petdex:sample")).toEqual(image());
  await restored.remove("petdex:sample");
  expect((await createLibrary(directory)).list()).toMatchObject([
    { key: DEFAULT_PET_KEY },
  ]);
});

it("serves only authenticated window assets and denies cross-origin writes", async () => {
  let acknowledged = false;
  const service = await createWindowServer({
    extensionDir: path.resolve("."),
    state: () => ({ selected: null }),
    sprite: async () => null,
    action: async (input) => {
      if (input.type === "acknowledge") acknowledged = true;
    },
  });
  cleanup.push(() => service.close());
  expect((await fetch(new URL("/state", service.url))).status).toBe(404);
  const renderer = await fetch(new URL("shared/maid.mjs", service.url));
  expect(renderer.status).toBe(404);
  const resultEvents = await fetch(new URL("shared/result-events.mjs", service.url));
  expect(resultEvents.status).toBe(200);
  expect(resultEvents.headers.get("content-type")).toContain("text/javascript");
  expect(await resultEvents.text()).toContain("export function createResultEvents");
  expect((await fetch(new URL("backend/builtin.mjs", service.url))).status).toBe(404);
  expect(await (await fetch(new URL("state", service.url))).json()).toEqual({ selected: null });
  expect(
    (
      await fetch(new URL("action", service.url), {
        method: "POST",
        headers: { origin: "https://example.com", "content-type": "application/json" },
        body: JSON.stringify({ type: "acknowledge" }),
      })
    ).status,
  ).toBe(403);
  expect(acknowledged).toBe(false);
  expect(
    (
      await fetch(new URL("action", service.url), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ type: "acknowledge" }),
      })
    ).status,
  ).toBe(204);
  expect(acknowledged).toBe(true);
});

it("keeps a polling window alive, reopens after lost contact and respects hide/show", async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "pet-window-life-"));
  cleanup.push(() => rm(dataDir, { recursive: true, force: true }));
  let settings = { desktopVisible: true };
  const handlers = new Map();
  const open = vi.fn(async () => {});
  const close = vi.fn(async () => {});
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  try {
    cleanup.push(await activate({
      dataDir, extensionDir: path.resolve("."), windows: { available: true, open, close },
      readSettings: async () => settings,
      writeSettings: async (next) => (settings = next),
      activity: { read: async () => ({ epoch: "test", revision: 0, running: 0, waiting: 0, sessions: [], notifications: [] }) },
      handle: (name, handler) => handlers.set(name, handler),
    }));
    const advance = (ms) => vi.advanceTimersByTimeAsync(ms);
    await advance(0);
    const state = new URL("state", open.mock.calls[0][0].url);
    const configure = handlers.get("configure");
    for (let cycle = 0; cycle < 4; cycle++) {
      await advance(16_500);
      expect((await (await fetch(state)).json()).settings.desktopVisible).toBe(true);
    }
    expect(open).toHaveBeenCalledTimes(1);
    await configure({ size: 188 });
    await advance(1500);
    expect(open).toHaveBeenCalledTimes(1);
    await advance(30_000);
    expect(open).toHaveBeenCalledTimes(2);
    await configure({ desktopVisible: false });
    await advance(33_000);
    expect(close).toHaveBeenCalled();
    expect(open).toHaveBeenCalledTimes(2);
    await configure({ desktopVisible: true });
    await advance(0);
    expect(open).toHaveBeenCalledTimes(3);
  } finally {
    vi.useRealTimers();
  }
});

it("isolates an asynchronous write error to the affected floating window", async () => {
  const service = await createWindowServer({ extensionDir: path.resolve("."), state: () => ({}) });
  cleanup.push(() => service.close());
  const events = new URL("events", service.url);
  const requests = channel("http.server.request.start");
  let broken;
  const capture = ({ request, response }) => {
    if (request.url === events.pathname) broken = response;
  };
  requests.subscribe(capture);
  try {
    await fetch(events);
  } finally {
    requests.unsubscribe(capture);
  }
  const reader = (await fetch(events)).body.getReader();
  await reader.read();
  broken.emit("error", Object.assign(new Error("write failed"), { code: "EPIPE" }));
  expect(broken.destroyed).toBe(true);
  service.publish({ type: "state" });
  expect(new TextDecoder().decode((await reader.read()).value)).toContain('"type":"state"');
  await reader.cancel();
  expect((await fetch(new URL("state", service.url))).ok).toBe(true);
});

it("routes native actions through current sessions and acknowledges only the displayed revision", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "pet-window-actions-"));
  cleanup.push(() => rm(directory, { recursive: true, force: true }));
  let settings = {};
  let windowUrl;
  let opened;
  let openedSession;
  let activity = {
    epoch: "actions",
    revision: 1,
    running: 0,
    waiting: 1,
    sessions: [
      {
        threadId: "task#1",
        title: "Review",
        project: "demo",
        state: "waiting",
        updatedAt: 1,
        harness: { id: "claude-code", name: "Claude Code" },
      },
    ],
    notifications: [
      { threadId: "task#1", key: "first", kind: "question", revision: 1 },
      { threadId: "task#2", key: "finished", kind: "completed", revision: 1 },
    ],
  };
  const handlers = new Map();
  cleanup.push(
    await activate({
      extensionDir: path.resolve("."),
      dataDir: directory,
      readSettings: async () => settings,
      writeSettings: async (next) => {
        settings = next;
        return settings;
      },
      activity: { read: async () => activity },
      harnesses: {
        describe: async (id) => ({ id, name: "Claude Code", icon: "data:image/png;base64,AAAA" }),
      },
      windows: {
        available: true,
        open: async ({ url }) => {
          windowUrl = url;
        },
        close: async () => undefined,
        showHost: async (route) => {
          opened = route;
        },
        openSession: async (threadId) => {
          openedSession = threadId;
        },
      },
      handle: (method, handler) => handlers.set(method, handler),
    }),
  );
  await expect.poll(() => windowUrl).toBeTruthy();
  expect(handlers.get("status")().settings.completionPopup).toBe(true);
  expect(await (await fetch(new URL("harness?id=claude-code", windowUrl))).json()).toMatchObject({
    id: "claude-code",
    name: "Claude Code",
  });
  expect((await fetch(new URL("harness?id=unobserved", windowUrl))).status).toBe(404);
  const action = (input) =>
    fetch(new URL("action", windowUrl), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
    });
  expect((await action({
    type: "open",
    threadId: "task#1",
    readThrough: { epoch: "actions", revision: 1 },
  })).status).toBe(204);
  expect(openedSession).toBe("task#1");
  expect(opened).toBeUndefined();
  expect(handlers.get("status")().sessionRead).toEqual([
    ["task#1", { epoch: "actions", revision: 1 }],
  ]);
  expect(handlers.get("status")().activity.notifications).toHaveLength(2);
  expect((await action({ type: "open", threadId: "missing" })).status).toBe(500);
  activity = {
    ...activity,
    revision: 3,
    notifications: [
      ...activity.notifications,
      { threadId: "task#1", key: "later", kind: "approval", revision: 3 },
    ],
  };
  await expect.poll(() => handlers.get("status")().activity.revision, { timeout: 4000 }).toBe(3);
  expect((await action({ type: "acknowledge", epoch: "actions", revision: 1 })).status).toBe(204);
  const state = await (await fetch(new URL("state", windowUrl))).json();
  expect(state.activity.notifications).toMatchObject([{ key: "later" }]);
  expect(state.activity.waiting).toBe(1);
  expect(
    (
      await action({
        type: "configure",
        values: { hoverExpand: false, completionPopup: false, lockPosition: true, showStatus: false },
      })
    ).status,
  ).toBe(204);
  expect(settings).toMatchObject({ hoverExpand: false, completionPopup: false, lockPosition: true, showStatus: false });
  expect(handlers.get("status")().settings.completionPopup).toBe(false);
  expect((await action({ type: "configure", values: { completionPopup: "yes" } })).status).toBe(500);
  expect((await action({ type: "configure", values: { selectedKey: "unknown" } })).status).toBe(
    500,
  );
  expect((await action({ type: "hide" })).status).toBe(204);
  expect(settings.desktopVisible).toBe(false);

  await cleanup.at(-1)();
  const reactivated = await activate({
    extensionDir: path.resolve("."),
    dataDir: directory,
    readSettings: async () => settings,
    writeSettings: async (next) => { settings = next; return settings; },
    activity: { read: async () => activity },
    handle: (method, handler) => handlers.set(method, handler),
  });
  cleanup.push(reactivated);
  expect(handlers.get("status")().sessionRead).toEqual([
    ["task#1", { epoch: "actions", revision: 1 }],
  ]);
});
