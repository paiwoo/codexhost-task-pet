import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { activate } from "../backend/index.mjs";
import { activate as activateWeb } from "../web/index.mjs";
import {
  combineClientSyncs,
  extractDesktopReadIds,
  mergeActivityWithDesktop,
  sanitizeDesktopSync,
} from "../shared/desktop-sync.mjs";
import { groupSessionFamilies } from "../shared/session-families.mjs";
import { floatingSessionTiers } from "../shared/session-visibility.mjs";

const cleanups = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

it("cleans and bounds Desktop sync input", () => {
  const clean = sanitizeDesktopSync({
    parents: { self: "self", ok: "parent", bad: 42 },
    nodes: { task: { harnessId: "codex", status: "running", archived: false, title: "task" }, invalid: { status: "wat" } },
    unread: { task: false, invalid: null },
  });
  expect(clean.parents).toEqual({ ok: "parent" });
  expect(clean.nodes).toMatchObject({ task: { status: "running" }, invalid: { status: "unknown" } });
  expect(clean.unread).toEqual({ task: false });
  expect(sanitizeDesktopSync({ disconnect: true })).toEqual({ disconnect: true, parents: {}, nodes: {}, unread: {} });
});

it("adds real parent links and folds child sessions into the parent family", () => {
  const activity = { sessions: [{ threadId: "root", state: "running" }, { threadId: "worker", state: "running" }], notifications: [] };
  const merged = mergeActivityWithDesktop(activity, { parents: { worker: "root" }, nodes: {}, unread: {} });
  expect(merged.sessions[1].parentThreadId).toBe("root");
  expect(groupSessionFamilies(merged.sessions)).toMatchObject([{ session: { threadId: "root" }, agents: [{ threadId: "worker" }] }]);
  expect(floatingSessionTiers(groupSessionFamilies(merged.sessions), merged, new Map()).active[0].agents).toHaveLength(1);
});

it("seeds active sessions with ancestors and counters without fabricating completion notifications", () => {
  const desktop = {
    parents: { worker: "root", grandchild: "worker" },
    nodes: {
      root: { harnessId: "codex", status: "idle", archived: false, title: "root" },
      worker: { harnessId: "agent-x", harnessName: "Agent X", status: "running", archived: false, updatedAtMs: 4000 },
      grandchild: { harnessId: "codex", status: "waiting", archived: false, updatedAtMs: 5000 },
      archived: { harnessId: "codex", status: "running", archived: true },
    }, unread: {},
  };
  const merged = mergeActivityWithDesktop({ running: 0, waiting: 0, sessions: [], notifications: [] }, desktop);
  expect(merged.sessions.map(({ threadId }) => threadId)).toEqual(["grandchild", "worker", "root"]);
  expect(merged.sessions.find(({ threadId }) => threadId === "grandchild")).toMatchObject({ parentThreadId: "worker", state: "waiting" });
  expect(merged.sessions.find(({ threadId }) => threadId === "worker")).toMatchObject({ parentThreadId: "root", harness: { name: "Agent X" } });
  expect(merged.running).toBe(1);
  expect(merged.waiting).toBe(1);
  expect(merged.notifications).toEqual([]);
  const idleTree = { ...desktop, nodes: { ...desktop.nodes, worker: { ...desktop.nodes.worker, status: "idle" }, grandchild: { ...desktop.nodes.grandchild, status: "idle" } } };
  expect(mergeActivityWithDesktop({ running: 0, waiting: 0, sessions: [], notifications: [] }, idleTree).sessions).toEqual([]);
});

it("prefers updated Host sessions while filling only missing hierarchy and title", () => {
  const host = { threadId: "worker", title: "", project: "/repo", state: "waiting", harness: { id: "codex", name: "Codex" } };
  const result = mergeActivityWithDesktop({ sessions: [host], notifications: [] }, {
    parents: { worker: "root" }, nodes: { worker: { title: "fallback", status: "running" } }, unread: {},
  });
  expect(result.sessions[0]).toMatchObject({ threadId: "worker", parentThreadId: "root", title: "fallback", project: "/repo", state: "waiting" });
});

it("keeps newer known states across clients and prefers Desktop on ties", () => {
  const web = { source: "web", nodes: {
    done: { status: "running", updatedAtMs: 1, title: "Task" },
    active: { status: "running", updatedAtMs: 3 },
    tie: { status: "running", updatedAtMs: 2 },
    pending: { status: "waiting", updatedAtMs: 1 },
  } };
  const desktop = { source: "desktop", nodes: {
    done: { status: "idle", updatedAtMs: 2 },
    active: { status: "idle", updatedAtMs: 2 },
    tie: { status: "idle", updatedAtMs: 2 },
    pending: { status: "unknown", updatedAtMs: 2 },
  } };
  expect(combineClientSyncs([desktop, web]).nodes).toMatchObject({
    done: { status: "idle", title: "Task" }, active: { status: "running" },
    tie: { status: "idle" }, pending: { status: "waiting" },
  });
});

it("does not revive a completed local task after it leaves the Host summary", () => {
  const tree = { nodes: { done: { status: "running", harnessId: "codex" } } };
  const done = { threadId: "done", state: "completed" };
  const notifications = [{ threadId: "done", kind: "completed", revision: 1 }];
  const host = { running: 0, sessions: [done], notifications };
  expect(mergeActivityWithDesktop(host, tree)).toMatchObject(host);
  expect(mergeActivityWithDesktop({ ...host, sessions: [] }, tree)).toMatchObject({
    running: 0, sessions: [], notifications,
  });
  expect(mergeActivityWithDesktop({ running: 0, sessions: [] }, tree).sessions).toEqual([]);
});

it("fills only unlisted Host running slots with the newest local details without counting twice", () => {
  const long = { threadId: "long", state: "running", updatedAt: 1 };
  const tree = { nodes: {
    long: { harnessId: "codex", status: "idle", updatedAtMs: 5000 },
    stale: { status: "running", updatedAtMs: 1000 },
    fresh: { harnessId: "codex", status: "running", updatedAtMs: 2000 },
  } };
  expect(mergeActivityWithDesktop({ running: 2, sessions: [long] }, tree)).toMatchObject({
    running: 2, sessions: [long, { threadId: "fresh", state: "running" }],
  });
  expect(mergeActivityWithDesktop({ running: 1, sessions: [long] }, tree)).toMatchObject({
    running: 1, sessions: [long],
  });
  expect(mergeActivityWithDesktop({ sessions: [] }, tree).running).toBe(2);
});

it("does not spend a missing running slot on a task with a terminal Host notification", () => {
  const notifications = [
    { threadId: "done", kind: "completed", revision: 1 },
    { threadId: "error", kind: "failed", revision: 2 },
  ];
  const tree = { nodes: {
    done: { harnessId: "codex", status: "running", updatedAtMs: 3000 },
    error: { harnessId: "codex", status: "running", updatedAtMs: 2000 },
    long: { harnessId: "codex", status: "running" },
  } };
  expect(mergeActivityWithDesktop({ running: 1, sessions: [], notifications }, tree)).toMatchObject({
    running: 1, sessions: [{ threadId: "long", state: "running" }], notifications,
  });
});

it("keeps a stale ancestor as idle context without suppressing a real worker or remote Host task", () => {
  const tree = { parents: { worker: "root" }, nodes: {
    root: { harnessId: "codex", status: "running", title: "Root" },
  } };
  const worker = { threadId: "worker", state: "waiting" };
  const remote = { threadId: "remote", state: "running", isRemote: true };
  const merged = mergeActivityWithDesktop({ running: 1, waiting: 1, sessions: [worker, remote] }, tree, {
    includeActiveParents: true,
  });
  expect(merged).toMatchObject({ running: 1, waiting: 1, sessions: [
    { ...worker, parentThreadId: "root" }, remote,
    { threadId: "root", state: "idle", title: "Root" },
  ] });
});

it("exposes explicit Desktop read ids and lets native read state override local markers", () => {
  const family = { session: { threadId: "done" }, agents: [] };
  const activity = { epoch: "e", notifications: [{ threadId: "done", revision: 1 }] };
  const tiers = floatingSessionTiers([family], activity, new Map(), new Map([["done", false]]));
  expect(tiers.completed).toEqual([]);
  expect(floatingSessionTiers([family], activity, new Map([["done", { epoch: "e", revision: 1 }]]), new Map([["done", true]])).completed).toHaveLength(1);
  expect(extractDesktopReadIds({ unread: { done: false, other: true, unknown: null } })).toEqual(["done"]);
});

it("runs the browser Desktop bridge once, debounces updates, contains errors, and cleans subscriptions", async () => {
  vi.useFakeTimers();
  const script = await readFile("desktop/index.js", "utf8");
  const define = vi.fn((extension) => extension);
  const subscriptions = [];
  const invoke = vi.fn(async () => {});
  let tree;
  let rows;
  let unread;
  const api = {
    backend: { invoke },
    threads: {
      watchTree(callback) { tree = callback; const off = vi.fn(); subscriptions.push(off); return off; },
      watchUnread(ids, callback) { unread = callback; expect(ids).toContain("local"); const off = vi.fn(); subscriptions.push(off); return off; },
    },
    sidebar: { observeRows(callback) { rows = callback; const off = vi.fn(); subscriptions.push(off); return off; } },
    harnesses: { describe: () => ({ name: "Codex" }) },
  };
  runInNewContext(script, { define, setTimeout, clearTimeout });
  expect(define).toHaveBeenCalledTimes(1);
  const cleanup = define.mock.calls[0][0].activate(api);
  tree({ parents: { child: "parent" }, nodes: { parent: { harnessId: "codex", status: "idle", archived: false }, child: { harnessId: "codex", status: "running", archived: false } } });
  rows([{ isLocal: true, threadId: "local" }]);
  await vi.advanceTimersByTimeAsync(120);
  unread({ child: false, local: true });
  await vi.advanceTimersByTimeAsync(100);
  await Promise.resolve();
  expect(invoke).toHaveBeenCalledWith("syncDesktop", expect.objectContaining({ parents: { child: "parent" }, unread: { child: false, local: true } }));
  expect(() => tree(null)).not.toThrow();
  cleanup();
  expect(subscriptions.every((unsubscribe) => unsubscribe.mock.calls.length === 1)).toBe(true);
  expect(invoke).toHaveBeenLastCalledWith("syncDesktop", { disconnect: true });
  expect(vi.getTimerCount()).toBe(0);
});

it("allows seeded sessions through backend harness and open checks, then clears on disconnect", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "desktop-sync-"));
  cleanups.push(() => rm(directory, { recursive: true, force: true }));
  const handlers = new Map();
  let url;
  const opened = vi.fn();
  const close = await activate({
    extensionDir: path.resolve("."), dataDir: directory,
    readSettings: async () => ({}), writeSettings: async (settings) => settings,
    activity: { read: async () => ({ epoch: "e", revision: 1, running: 1, waiting: 0, sessions: [], notifications: [] }) },
    harnesses: { describe: async (id) => ({ id, name: "Codex" }) },
    windows: { available: true, open: async ({ url: value }) => { url = value; }, close: async () => {}, openSession: opened },
    handle: (name, handler) => handlers.set(name, handler),
  });
  cleanups.push(close);
  await vi.waitFor(() => expect(url).toBeTruthy());
  await handlers.get("syncDesktop")({ parents: {}, nodes: { active: { harnessId: "codex", status: "running", archived: false, title: "Active" } }, unread: {} });
  expect((await (await fetch(new URL("state", url))).json()).activity.sessions).toMatchObject([{ threadId: "active", state: "running" }]);
  expect(await (await fetch(new URL("harness?id=codex", url))).json()).toMatchObject({ name: "Codex" });
  await fetch(new URL("action", url), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ type: "open", threadId: "active" }) });
  expect(opened).toHaveBeenCalledWith("active");
  await handlers.get("syncDesktop")({ disconnect: true });
  expect((await (await fetch(new URL("state", url))).json()).activity.sessions).toEqual([]);
});

it("keeps seeded ancestor parents inside the 32-session cap and preserves nodes without updatedAtMs", async () => {
  const filler = Array.from({ length: 31 }, (_, i) => ({
    threadId: `done-${i}`, title: `Done ${i}`, project: "demo", state: "completed", updatedAt: i,
  }));
  const merged = mergeActivityWithDesktop({ sessions: filler, running: 0, waiting: 0, notifications: [] }, {
    parents: { activeChild: "idleParent" },
    nodes: {
      idleParent: { harnessId: "codex", status: "idle", archived: false, title: "Parent" },
      activeChild: { harnessId: "pi", status: "running", archived: false, title: "Child" },
    },
    unread: {},
  });
  expect(merged.sessions).toHaveLength(32);
  expect(merged.sessions.map(({ threadId }) => threadId)).toEqual(expect.arrayContaining(["activeChild", "idleParent"]));

  vi.useFakeTimers();
  const script = await readFile("desktop/index.js", "utf8");
  const define = vi.fn((extension) => extension);
  const invoke = vi.fn(async () => {});
  let tree;
  runInNewContext(script, { define, setTimeout, clearTimeout });
  const cleanup = define.mock.calls[0][0].activate({
    backend: { invoke },
    threads: { watchTree(callback) { tree = callback; return () => {}; } },
    harnesses: { describe: async () => ({ name: "Async Harness" }) },
  });
  tree({
    parents: { codexChild: "codexParent" },
    nodes: {
      codexParent: { harnessId: "codex", status: "idle", archived: false },
      codexChild: { harnessId: "custom", status: "idle", archived: false },
    },
  });
  await vi.advanceTimersByTimeAsync(120);
  await Promise.resolve();
  await vi.advanceTimersByTimeAsync(120);
  expect(invoke).toHaveBeenLastCalledWith("syncDesktop", expect.objectContaining({
    parents: { codexChild: "codexParent" },
    nodes: expect.objectContaining({
      codexChild: expect.objectContaining({ harnessName: "Async Harness" }),
    }),
  }));
  cleanup();
});

it("preserves delegation timestamps across sync merge and isolates multiple client sources", () => {
  const desktop = {
    source: "desktop",
    ...sanitizeDesktopSync({
      parents: { childB: "root", childA: "root" },
      delegations: { childB: { createdAtMs: 2000 }, childA: 1000, bad: -1 },
      nodes: { root: { harnessId: "codex", status: "idle", archived: false, title: "Root" } },
      unread: { root: false },
    }),
  };
  const web = {
    source: "web",
    ...sanitizeDesktopSync({
      parents: { childA: "root", childB: "root" },
      delegations: { childA: { createdAtMs: 1000 } },
      nodes: {
        childA: { harnessId: "pi", harnessName: "Pi", status: "running", archived: false, updatedAtMs: 5000 },
        childB: { harnessId: "codex", status: "running", archived: false, updatedAtMs: 9000 },
      },
      activeThreadId: "root",
    }),
  };
  const combined = combineClientSyncs([desktop, web]);
  expect(combined.delegations).toEqual({ childA: 1000, childB: 2000 });
  expect(combined.unread).toEqual({ root: false });
  expect(combined.activeThreadIds).toEqual(["root"]);
  const merged = mergeActivityWithDesktop({ running: 1, waiting: 0, sessions: [], notifications: [] }, combined);
  expect(merged.running).toBe(2);
  const families = groupSessionFamilies(merged.sessions);
  expect(families[0].agents.map(({ threadId }) => threadId)).toEqual(["childA", "childB"]);
});

it.each([true, false])("answers Web sync before a slow read-marker save finishes (success: %s)", async (success) => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "pet-slow-sync-"));
  cleanups.push(() => rm(dataDir, { recursive: true, force: true }));
  const handlers = new Map();
  const saved = Promise.withResolvers();
  let settings = { mainSessionsOnly: true, desktopVisible: false };
  const writeSettings = vi.fn(async (next) => {
    await saved.promise;
    return (settings = next);
  });
  cleanups.push(await activate({
    extensionDir: path.resolve("."), dataDir,
    readSettings: async () => settings, writeSettings,
    handle: (name, handler) => handlers.set(name, handler),
    activity: { read: async () => ({
      epoch: "test", revision: 5, running: 0, waiting: 0,
      sessions: [{ threadId: "done", state: "completed" }],
      notifications: [{ threadId: "done", kind: "completed", key: "done5", revision: 5 }],
    }) },
  }));
  const status = handlers.get("status");
  await vi.waitFor(() => expect(status().activity.epoch).toBe("test"));
  vi.useFakeTimers();
  const replied = vi.fn();
  const sync = handlers.get("syncWeb")({ clientId: "tab", activeThreadId: "done", focused: true }).then(replied);
  await vi.advanceTimersByTimeAsync(1000);
  expect(writeSettings).toHaveBeenCalledTimes(1);
  expect(replied).toHaveBeenCalledWith(null);
  expect(status().sessionRead).toEqual([]);
  await vi.advanceTimersByTimeAsync(10500);
  if (success) saved.resolve();
  else saved.reject(new Error("settings unavailable"));
  await vi.advanceTimersByTimeAsync(0);
  await sync;
  expect(status().sessionRead).toEqual(success ? [["done", { epoch: "test", revision: 5 }]] : []);
  expect(writeSettings).toHaveBeenCalledTimes(1);
});

it("syncs Web watchTree + active session auto-read, exposes sessionRead in window state, and pushes SSE updates", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "web-sync-"));
  cleanups.push(() => rm(directory, { recursive: true, force: true }));
  const handlers = new Map();
  let settings = {};
  let url;
  const close = await activate({
    extensionDir: path.resolve("."),
    dataDir: directory,
    readSettings: async () => settings,
    writeSettings: async (next) => {
      settings = next;
      return next;
    },
    activity: {
      read: async () => ({
        epoch: "ep-1",
        revision: 5,
        running: 0,
        waiting: 0,
        sessions: [
          { threadId: "done-1", title: "Done Task", project: "demo", state: "completed", updatedAt: 10 },
        ],
        notifications: [{ threadId: "done-1", key: "k1", kind: "completed", revision: 5 }],
      }),
    },
    harnesses: { describe: async (id) => ({ id, name: "Codex" }) },
    windows: { available: true, open: async ({ url: value }) => { url = value; }, close: async () => {} },
    handle: (name, handler) => handlers.set(name, handler),
  });
  cleanups.push(close);
  await vi.waitFor(() => expect(url).toBeTruthy());

  const abort = new AbortController();
  cleanups.push(() => abort.abort());
  const stream = await fetch(new URL("events", url), { signal: abort.signal });
  const reader = stream.body.getReader();
  await reader.read(); // initial size event
  const nextEvent = reader.read();

  // Web tab reports tree + currently viewed completed session.
  await handlers.get("syncWeb")({
    clientId: "tab-1",
    parents: { worker: "done-1" },
    delegations: { worker: 1234 },
    nodes: {
      "done-1": { harnessId: "codex", status: "idle", archived: false, title: "Done Task" },
      worker: { harnessId: "pi", harnessName: "Pi", status: "running", archived: false, updatedAtMs: 2000 },
    },
    activeThreadId: "done-1",
    focused: true,
  });

  const pushed = new TextDecoder().decode((await nextEvent).value);
  expect(pushed).toContain('"type":"state"');

  const winState = await (await fetch(new URL("state", url))).json();
  expect(winState.sessionRead).toEqual([["done-1", { epoch: "ep-1", revision: 5 }]]);
  expect(winState.activity.sessions).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ threadId: "worker", parentThreadId: "done-1", delegatedAtMs: 1234 }),
    ]),
  );

  // Switching to another thread or disconnecting tab-1 keeps done-1 marked read.
  await handlers.get("syncWeb")({ clientId: "tab-1", disconnect: true });
  const afterDisconnect = await (await fetch(new URL("state", url))).json();
  expect(afterDisconnect.sessionRead).toEqual([["done-1", { epoch: "ep-1", revision: 5 }]]);
  expect(afterDisconnect.activity.sessions.map(({ threadId }) => threadId)).toEqual(["done-1"]);
  abort.abort();
});

it("routes floating-window open to Desktop api.navigate.openThread when connected and falls back to showHost on failure", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "desktop-nav-"));
  cleanups.push(() => rm(directory, { recursive: true, force: true }));
  const handlers = new Map();
  let url;
  const showHost = vi.fn(async () => {});
  const close = await activate({
    extensionDir: path.resolve("."),
    dataDir: directory,
    readSettings: async () => ({}),
    writeSettings: async (next) => next,
    activity: {
      read: async () => ({
        epoch: "ep-nav",
        revision: 1,
        running: 1,
        waiting: 0,
        sessions: [{ threadId: "t-desk", title: "Task", project: "p", state: "running", updatedAt: 1 }],
        notifications: [],
      }),
    },
    windows: {
      available: true,
      open: async ({ url: value }) => { url = value; },
      close: async () => {},
      showHost,
    },
    handle: (name, handler) => handlers.set(name, handler),
  });
  cleanups.push(close);
  await vi.waitFor(() => expect(url).toBeTruthy());

  // Desktop declares navigation capability.
  await handlers.get("syncDesktop")({
    parents: {},
    nodes: {},
    unread: {},
    canNavigate: true,
    focused: true,
  });

  // Case 1: Desktop polls and successfully handles openThread -> showHost is NOT called.
  const openPromise = fetch(new URL("action", url), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ type: "open", threadId: "t-desk" }),
  });
  let req;
  await vi.waitFor(async () => {
    req = await handlers.get("pollOpen")({ afterId: 0 });
    expect(req).toMatchObject({ threadId: "t-desk" });
  });
  await handlers.get("ackOpen")({ id: req.id, ok: true });
  expect((await openPromise).status).toBe(204);
  expect(showHost).not.toHaveBeenCalled();

  // Case 2: Desktop reports open failure -> gracefully falls back to showHost.
  const fallbackPromise = fetch(new URL("action", url), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ type: "open", threadId: "t-desk" }),
  });
  let req2;
  await vi.waitFor(async () => {
    req2 = await handlers.get("pollOpen")({ afterId: req.id });
    expect(req2).toMatchObject({ threadId: "t-desk" });
  });
  await handlers.get("ackOpen")({ id: req2.id, ok: false });
  expect((await fallbackPromise).status).toBe(204);
  expect(showHost).toHaveBeenCalledWith("/?session=t-desk");
});

it("wires Desktop openThread polling and Web watchTree/session bridge cleanly with zero leaked timers", async () => {
  vi.useFakeTimers();
  const script = await readFile("desktop/index.js", "utf8");
  const define = vi.fn((extension) => extension);
  const openThread = vi.fn(async () => {});
  const invoke = vi.fn(async (method) => {
    if (method === "pollOpen") return { id: 7, threadId: "desk-thread" };
    return null;
  });
  let tree;
  runInNewContext(script, { define, setTimeout, clearTimeout });
  const stopDesktop = define.mock.calls[0][0].activate({
    backend: { invoke },
    navigate: { openThread },
    threads: { watchTree(cb) { tree = cb; return () => {}; } },
  });
  tree({
    parents: { c1: "p1" },
    delegations: { c1: { createdAtMs: 4321 } },
    nodes: {
      p1: { harnessId: "codex", status: "idle", archived: false },
      c1: { harnessId: "codex", status: "running", archived: false },
    },
  });
  await vi.advanceTimersByTimeAsync(700);
  await Promise.resolve();
  expect(invoke).toHaveBeenCalledWith(
    "syncDesktop",
    expect.objectContaining({
      parents: { c1: "p1" },
      delegations: { c1: 4321 },
      canNavigate: true,
    }),
  );
  expect(openThread).toHaveBeenCalledWith("desk-thread");
  expect(invoke).toHaveBeenCalledWith("ackOpen", { id: 7, ok: true });
  stopDesktop();
  expect(invoke).toHaveBeenLastCalledWith("syncDesktop", { disconnect: true });
  expect(vi.getTimerCount()).toBe(0);

  // Web bridge works even without tabIcon, forwards tree + active session, and cleans up.
  const webInvoke = vi.fn(async () => null);
  let webTree;
  let webSession;
  const offTree = vi.fn();
  const offSession = vi.fn();
  const stopWeb = activateWeb({
    backend: { invoke: webInvoke },
    threads: { watchTree(cb) { webTree = cb; return offTree; } },
    session: {
      getActive: () => ({ id: "active-1", isBlank: false }),
      onChange(cb) { webSession = cb; return offSession; },
    },
    harnesses: { describe: () => ({ name: "Codex" }) },
  });
  webTree({
    parents: { child: "active-1" },
    delegations: { child: { createdAtMs: 999 } },
    nodes: {
      "active-1": { harnessId: "codex", status: "idle", archived: false, title: "Main" },
      child: { harnessId: "codex", status: "running", archived: false },
    },
  });
  await vi.advanceTimersByTimeAsync(120);
  expect(webInvoke).toHaveBeenCalledWith(
    "syncWeb",
    expect.objectContaining({
      parents: { child: "active-1" },
      delegations: { child: 999 },
      activeThreadId: "active-1",
    }),
  );
  webSession({ id: "active-2", isBlank: false });
  await vi.advanceTimersByTimeAsync(120);
  expect(webInvoke).toHaveBeenLastCalledWith(
    "syncWeb",
    expect.objectContaining({ activeThreadId: "active-2" }),
  );
  stopWeb();
  expect(offTree).toHaveBeenCalledTimes(1);
  expect(offSession).toHaveBeenCalledTimes(1);
  expect(webInvoke).toHaveBeenLastCalledWith("syncWeb", expect.objectContaining({ disconnect: true }));
  expect(vi.getTimerCount()).toBe(0);
});
