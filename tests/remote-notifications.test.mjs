import { afterEach, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { activate } from "../backend/index.mjs";
import { createRemoteNotifications } from "../backend/remote-notifications.mjs";
import { petState } from "../shared/sprite.mjs";

const kinds = ["completed", "failed", "approval", "question"];
const event = (index, sourceHostId = "remote-peer:demo", room = false) => {
  const target = (id) => Buffer.from(JSON.stringify([sourceHostId, id])).toString("base64url");
  return {
    sourceHostId, kind: kinds[index % 4], key: index.toString(16).padStart(32, "0"),
    epoch: "6d962ef9-baad-490b-8db2-786815be24b7", revision: 500 + index, timestamp: Date.now(),
    threadId: "web-remote:" + target("same"), ...(room ? { roomId: "remote:" + target("shared") } : {}),
  };
};

let dispose;
let dataDir;
afterEach(async () => {
  await dispose?.();
  dispose = undefined;
  if (dataDir) await rm(dataDir, { recursive: true, force: true });
  dataDir = undefined;
  vi.restoreAllMocks();
});

async function start(settings = {}, capability = "enabled") {
  dataDir = await mkdtemp(path.join(tmpdir(), "task-pet-test-"));
  const activity = {
    epoch: "local", revision: 1, running: 1, waiting: 0,
    sessions: ["running", "completed"].map(state => ({ threadId: state, title: state, state, updatedAt: 1 })),
    notifications: [{ threadId: "completed", revision: 1, kind: "completed", key: event(0).key }],
  };
  const handlers = {};
  const writeSettings = vi.fn(async next => (settings = next));
  const watchUnread = vi.fn();
  const unsubscribe = vi.fn();
  const subscribe = vi.fn(() => {
    if (capability === "denied") throw Error("disabled");
    return unsubscribe;
  });
  const windows = { available: true, open: vi.fn(), close: vi.fn(), showHost: vi.fn(), openSession: vi.fn() };
  dispose = await activate({
    dataDir, extensionDir: path.resolve("."), extensionId: "pet-companion-focus",
    handle: (name, handler) => { handlers[name] = handler; },
    readSettings: async () => settings, writeSettings, windows,
    activity: { read: async () => structuredClone(activity), watchUnread },
    notifications: capability === "absent" ? undefined : { subscribe },
  });
  await vi.waitFor(() => expect(windows.open).toHaveBeenCalledOnce());
  const url = windows.open.mock.calls[0][0].url;
  const post = (input) => fetch(new URL("action", url), {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(input),
  });
  const state = async () => (await (await fetch(new URL("state", url))).json()).activity;
  const remote = () => handlers.status().activity.remoteNotifications ?? [];
  return { activity, handlers, writeSettings, watchUnread, windows, subscribe, unsubscribe,
    receive: subscribe.mock.calls[0]?.[0], post, state, remote };
}

it.each([true, false])("keeps remote events across local refreshes without replay or local state changes (%s)", async mainSessionsOnly => {
  const { activity, handlers, subscribe, unsubscribe, receive, remote, state, writeSettings, watchUnread } =
    await start({ mainSessionsOnly });
  expect(subscribe).toHaveBeenCalledWith(expect.any(Function), { includeRemote: true });
  const local = await state();
  receive(activity.notifications[0]);
  receive({ ...event(6), sourceHostId: undefined });
  receive({ ...event(6), roomId: "https://invalid.example" });
  receive({ ...event(6), threadId: "javascript:invalid" });
  receive({ ...event(6), kind: "running" });
  expect(remote()).toEqual([]);
  kinds.forEach((_, i) => receive(event(i)));
  receive({ ...event(0), revision: 700 });
  receive(event(0, "remote-peer:second"));
  const pending = remote();
  expect(pending.map(item => item.kind)).toEqual([...kinds, "completed"]);
  expect(new Set(pending.map(item => item.remoteId)).size).toBe(5);
  for (const item of pending) expect(Object.keys(item).sort()).toEqual(["kind", "remoteId"]);
  expect(await state()).toEqual({ ...local, remoteNotifications: pending });
  expect(petState(await state(), { epoch: "local", revision: 1 }).unread).toEqual(pending);
  expect(handlers.status().titleIds).not.toContain(event(0).threadId);
  expect(watchUnread).not.toHaveBeenCalled();
  expect(writeSettings).not.toHaveBeenCalled();
  activity.epoch = "new-local";
  activity.revision = 2;
  await handlers.configure({ showStatus: false });
  await vi.waitFor(() => expect(handlers.status().activity.epoch).toBe("new-local"));
  expect((await state()).remoteNotifications).toEqual(pending);
  await dispose();
  dispose = undefined;
  expect(unsubscribe).toHaveBeenCalledOnce();
  receive(event(8));
  expect(remote()).toEqual([]);
});

it("uses only stored destinations, keeps failed opens and retires only the clicked event", async () => {
  const { receive, remote, windows, post, writeSettings } = await start();
  const room = event(0, undefined, true);
  const thread = event(1);
  receive(room);
  receive(thread);
  const [first, second] = remote();
  const open = (remoteId) => post({ type: "open", remoteId, route: "https://invalid.example", roomId: "other" });
  expect((await open("unknown")).ok).toBe(false);
  expect(windows.showHost).not.toHaveBeenCalled();
  windows.showHost.mockRejectedValueOnce(Error("unavailable"));
  expect((await open(first.remoteId)).ok).toBe(false);
  expect(remote()).toHaveLength(2);
  expect((await open(first.remoteId)).ok).toBe(true);
  expect(windows.showHost).toHaveBeenLastCalledWith("/?room=" + encodeURIComponent(room.roomId));
  expect((await open(first.remoteId)).ok).toBe(false);
  expect(remote()).toEqual([second]);
  expect((await open(second.remoteId)).ok).toBe(true);
  expect(windows.showHost).toHaveBeenLastCalledWith("/?session=" + encodeURIComponent(thread.threadId));
  expect(windows.openSession).not.toHaveBeenCalled();
  expect(writeSettings).not.toHaveBeenCalled();
  receive(room);
  expect(remote()).toEqual([]);
});

it("dismisses only displayed remote completions, without writing remote receipts or moving the local cursor", async () => {
  const { receive, remote, state, handlers, post, writeSettings } = await start();
  kinds.forEach((_, i) => receive(event(i)));
  const remoteIds = remote().map(item => item.remoteId);
  receive(event(4));
  const batch = { type: "read-completed", epoch: "local", revisions: [], remoteIds };
  expect((await post(batch)).ok).toBe(true);
  expect(remote().map(item => item.kind)).toEqual(["failed", "approval", "question", "completed"]);
  expect(writeSettings).not.toHaveBeenCalled();
  expect((await state()).notifications).toHaveLength(1);
  expect((await post({ type: "dismiss-remote", remoteId: remoteIds[1] })).ok).toBe(true);
  expect((await post({ ...batch, revisions: [1], remoteIds: remote().map(item => item.remoteId) })).ok).toBe(true);
  expect((await state()).notifications).toHaveLength(0);
  expect(writeSettings.mock.calls[0][0].completedRead).toHaveLength(1);
  expect(remote().map(item => item.kind)).toEqual(["approval", "question"]);
  receive(event(8));
  handlers.acknowledge({ remoteOnly: true, completedOnly: true, remoteIds: remote().map(item => item.remoteId) });
  expect(remote().map(item => item.kind)).toEqual(["approval", "question"]);
  await handlers.configure({ mainSessionsOnly: false });
  handlers.acknowledge({ remoteOnly: true, remoteIds });
  expect(remote()).toEqual([]);
});

it.each(["strictRoots", "statusOnly"])("drops queued and incoming events under %s without replay", async key => {
  const { receive, remote, handlers } = await start();
  receive(event(0));
  await handlers.configure({ [key]: true });
  receive(event(1));
  expect(remote()).toEqual([]);
  await handlers.configure({ [key]: false });
  receive(event(0));
  receive(event(1));
  expect(remote()).toEqual([]);
  receive(event(2));
  expect(remote()).toHaveLength(1);
});

it.each(["absent", "denied"])("retains local alerts when notifications are %s", async capability => {
  const { state, activity } = await start({}, capability);
  expect((await state()).notifications).toEqual(activity.notifications);
});

it("opens the same reminder once across simultaneous drawer and toast clicks", async () => {
  const queue = createRemoteNotifications();
  queue.receive(event(0), {});
  const id = queue.list({})[0].remoteId;
  const windows = { showHost: vi.fn(async () => {}) };
  await Promise.all([queue.open(id, {}, windows), queue.open(id, {}, windows)]);
  expect(windows.showHost).toHaveBeenCalledOnce();
  expect(queue.list({})).toEqual([]);
});

it("limits event memory, honors disabled output channels and expires reminders by local arrival time", () => {
  const queue = createRemoteNotifications();
  const now = vi.spyOn(Date, "now").mockReturnValue(100);
  expect(queue.receive(event(0), { desktopVisible: false, faviconNotifications: false })).toBe(false);
  expect(queue.receive(event(0), {})).toBe(false);
  for (let i = 1; i <= 4096; i++) queue.receive(event(i), {});
  expect(queue.list({})).toHaveLength(32);
  expect(queue.receive(event(0), {})).toBe(true);
  expect(queue.receive(event(4096), {})).toBe(false);
  now.mockReturnValue(300100);
  expect(queue.list({})).toEqual([]);
});
