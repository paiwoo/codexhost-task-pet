import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { activate } from "../backend/index.mjs";

const cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const session = (threadId, state) => ({ threadId, state, title: "", project: "demo", updatedAt: 1 });
const notice = (threadId, revision, kind = "completed") => ({ threadId, revision, key: threadId + revision, kind });

async function companion(sessions, notifications) {
  const dataDir = await mkdtemp(path.join(tmpdir(), "pet-main-"));
  cleanups.push(() => rm(dataDir, { recursive: true, force: true }));
  let values = { mainSessionsOnly: true };
  let url;
  const handlers = new Map();
  const activity = {
    epoch: "test", revision: 10, sessions, notifications,
    running: sessions.filter(({ state }) => state === "running").length,
    waiting: sessions.filter(({ state }) => state === "waiting").length,
  };
  cleanups.push(await activate({
    extensionDir: path.resolve("."), dataDir,
    readSettings: async () => values,
    writeSettings: async (next) => (values = next),
    handle: (name, fn) => handlers.set(name, fn),
    activity: { read: async () => activity },
    windows: { available: true, open: async (options) => { url = options.url; }, close: async () => {} },
  }));
  await vi.waitFor(() => expect(url).toBeTruthy());
  return {
    sync: (input) => handlers.get("syncWeb")({ clientId: "web", ...input }),
    status: () => handlers.get("status")().activity,
    window: async () => (await (await fetch(new URL("state", url))).json()).activity,
    acknowledge: (revision) => handlers.get("acknowledge")({ epoch: activity.epoch, revision, completedOnly: true }),
    configure: (mainSessionsOnly) => handlers.get("configure")({ mainSessionsOnly }),
  };
}

it("counts the main task once, filters late child successes on both surfaces and keeps unknown sessions", async () => {
  const pet = await companion([
    session("main", "running"), session("assistant", "running"), session("nested", "running"),
    session("done", "completed"), session("unknown", "completed"),
  ], [notice("done", 1), notice("unknown", 2), notice("outside", 3)]);
  expect(pet.status().notifications).toHaveLength(3);
  await pet.sync({ parents: { assistant: "main", nested: "assistant", done: "assistant", outside: "missing" } });
  expect(pet.status()).toMatchObject({ running: 1, waiting: 0, notifications: [notice("unknown", 2)] });
  expect(await pet.window()).toEqual(pet.status());
  await pet.sync({ disconnect: true });
  expect(pet.status().notifications).toEqual([notice("unknown", 2)]);
  await pet.configure(false);
  expect(pet.status().notifications).toHaveLength(3);
});

it("acknowledges displayed successes without losing questions, approvals, failures or newer tasks", async () => {
  const urgent = [notice("build", 2, "failed"), notice("check", 3, "approval"), notice("ask", 4, "question")];
  const pet = await companion([
    session("root", "running"), session("check", "waiting"), session("ask", "waiting"), session("build", "failed"),
    session("done", "completed"), session("new", "completed"),
  ], [notice("done", 1), ...urgent, notice("new", 5)]);
  await pet.sync({ parents: { check: "root", ask: "root", build: "root" } });
  await pet.acknowledge(4);
  expect(pet.status()).toMatchObject({ running: 0, waiting: 1, notifications: [...urgent, notice("new", 5)] });
  expect(await pet.window()).toEqual(pet.status());
});

it("recovers an idle parent from the tree when only its workers are in the activity summary", async () => {
  const pet = await companion([session("left", "running"), session("right", "running")], []);
  await pet.sync({
    parents: { left: "root", right: "root" },
    nodes: { root: { status: "idle", title: "Example", harnessId: "codex" } },
  });
  expect(pet.status().running).toBe(1);
  expect(pet.status().sessions).toContainEqual(expect.objectContaining({ threadId: "root", title: "Example" }));
});

it("does not clear notifications from an unfocused tab, then clears the opened main session only", async () => {
  const pet = await companion([
    session("main", "completed"), session("child", "completed"), session("another", "completed"),
  ], [notice("child", 1), notice("main", 2), notice("another", 3)]);
  const input = { parents: { child: "main" }, activeThreadId: "main" };
  await pet.sync(input);
  expect(pet.status().notifications).toEqual([notice("main", 2), notice("another", 3)]);
  await pet.sync({ ...input, focused: true });
  expect(pet.status().notifications).toEqual([notice("another", 3)]);
  expect(await pet.window()).toEqual(pet.status());
});

it("keeps a failure visible until the failed session itself is read", async () => {
  const pet = await companion([session("main", "completed"), session("child", "failed")], [
    notice("main", 1), notice("child", 2, "failed"),
  ]);
  const input = { parents: { child: "main" }, focused: true };
  await pet.sync({ ...input, activeThreadId: "main" });
  expect(pet.status().notifications).toEqual([notice("child", 2, "failed")]);
  await pet.sync({ ...input, activeThreadId: "child" });
  expect(pet.status().notifications).toEqual([]);
});
