import { it, expect, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { activate } from "../backend/index.mjs";
import { displayLabels, preferredTitle } from "../shared/session-labels.mjs";
import { hideReadCompletions, markCompleted } from "../backend/completed-read.mjs";
import { combineClientSyncs, mergeActivityWithDesktop } from "../shared/desktop-sync.mjs";
const row = (threadId, state = "completed", title = "") => ({
  threadId,
  state,
  title,
  project: "demo",
  updatedAt: 4,
});
const note = (threadId, revision, kind = "completed") => ({
  threadId,
  kind,
  revision,
  key: JSON.stringify([threadId, "turn" + revision]),
});
const sample = () => ({
  epoch: "x",
  revision: 12,
  running: 1,
  waiting: 1,
  sessions: [row("a"), row("b"), row("c", "running"), row("d", "waiting"), row("e", "failed"), row("f")],
  notifications: [
    note("a", 1),
    note("b", 2),
    note("c", 3),
    note("d", 4, "approval"),
    note("d", 5, "question"),
    note("e", 6, "failed"),
    note("f", 7),
  ],
});
const state = (activity) => ({
  settings: { mainSessionsOnly: true },
  activity,
  desktopUnread: [],
  sessionRead: [],
});
const request = { type: "read-completed", epoch: "x", revisions: [1, 2] };
it("keeps stable short labels across reordering, prefers public titles and never uses message previews", () => {
  const rows = [
    row("a", "running", "   "),
    row("b", "completed", "未命名会话"),
    row("c", "completed", "Untitled session"),
    row("d", "idle", "Same"),
    row("e", "idle", "Same"),
  ];
  const labels = displayLabels(rows, (x) => "任务 " + x);
  expect(labels).toEqual(displayLabels([...rows].reverse(), (x) => "任务 " + x));
  expect(new Set(labels.values()).size).toBe(rows.length);
  expect(labels.get("a")).toMatch(/^任务 [0-9A-Z]{5}$/);
  expect(preferredTitle({ ...rows[0], preview: "ignored" })).toBe("");
  expect(preferredTitle({ ...rows[1], taskName: "校对" })).toBe("校对");
  expect(preferredTitle({ ...rows[0], title: "manual" }, { updatedAtMs: 3000, title: "old" })).toBe("manual");
  const sync = combineClientSyncs([
    { nodes: { a: { status: "running", title: "old", updatedAtMs: 4000 } } },
    { nodes: { a: { status: "idle", title: "manual", updatedAtMs: 5000 } } },
  ]);
  expect(mergeActivityWithDesktop({ sessions: [{ ...rows[0], title: "old" }] }, sync).sessions[0].title).toBe(
    "manual",
  );
});
it.each([true, false])(
  "never clears active, failed, input, hidden or later events (mainOnly=%s)",
  (mainSessionsOnly) => {
    const a = sample();
    const s = { ...state(a), settings: { mainSessionsOnly }, desktopUnread: [["b", false]] };
    const receipt = markCompleted(s, { ...request, revisions: [1, 2, 3, 4, 5, 6] });
    expect(receipt).toHaveLength(1);
    expect(hideReadCompletions(a, receipt).notifications.map((n) => n.revision)).toEqual([2, 3, 4, 5, 6, 7]);
    const again = { ...a, notifications: [note("a", 11), note("a", 1, "failed")] };
    expect(hideReadCompletions(again, receipt)).toEqual(again);
    expect(() => markCompleted(s, { ...request, epoch: "stale" })).toThrow();
    expect(() => markCompleted(s, { ...request, revisions: [100] })).toThrow();
  },
);
it("preserves a newly arrived turn, even when clicked group contained the same thread", () => {
  const a = sample();
  a.notifications[0] = note("a", 12);
  expect(
    hideReadCompletions(a, markCompleted(state(a), request)).notifications.map((n) => n.revision),
  ).toEqual([12, 3, 4, 5, 6, 7]);
});
it("persists exact completion receipts, handles failures and duplicate actions without opening a session", async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "task-card-"));
  let saved = { mainSessionsOnly: true, unrelated: 42 };
  let url;
  let fail = true;
  const active = sample();
  const opened = vi.fn();
  let writes = 0;
  const start = async () => {
    url = null;
    const close = await activate({
      dataDir,
      extensionDir: path.resolve("."),
      extensionId: "pet-companion-focus",
      handle() {},
      activity: { read: async () => structuredClone(active) },
      readSettings: async () => saved,
      writeSettings: async (next) => {
        if (fail) throw Error("no write");
        writes++;
        return (saved = next);
      },
      windows: {
        available: true,
        open: async (win) => {
          url = win.url;
        },
        close: async () => {},
        openSession: opened,
      },
    });
    await vi.waitFor(() => expect(url).toBeTruthy());
    return close;
  };
  const post = async () =>
    fetch(new URL("action", url), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(request),
    });
  const visible = async () =>
    (await (await fetch(new URL("state", url))).json()).activity.notifications.map((n) => n.revision);
  let close = await start();
  try {
    expect((await post()).ok).toBe(false);
    expect(await visible()).toEqual([1, 2, 3, 4, 5, 6, 7]);
    fail = false;
    expect((await Promise.all([post(), post()])).every((r) => r.ok)).toBe(true);
    expect(await visible()).toEqual([3, 4, 5, 6, 7]);
    expect(writes).toBe(1);
    expect(saved.unrelated).toBe(42);
    await close();
    close = await start();
    expect(await visible()).toEqual([3, 4, 5, 6, 7]);
    await close();
    active.epoch = "other";
    active.notifications[0].revision = 9;
    close = await start();
    expect(await visible()).toEqual([3, 4, 5, 6, 7]);
    expect((await post()).ok).toBe(false);
    expect(opened).not.toHaveBeenCalled();
  } finally {
    await close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

it("holds back completions from other families and known children after regrouping", () => {
  const a = sample();
  a.sessions[0].parentThreadId = "c";
  const s = state(a);
  s.settings.mainSessionsOnly = false;
  const receipts = markCompleted(s, request);
  expect(hideReadCompletions(a, receipts).notifications.map((n) => n.revision)).toEqual([1, 3, 4, 5, 6, 7]);
});
it("falls back to an exact epoch and revision for opaque providers", () => {
  const a = sample();
  a.notifications[0].key = "opaque";
  const saved = markCompleted(state(a), request);
  a.notifications[0].revision = 10;
  expect(hideReadCompletions(a, saved).notifications[0].revision).toBe(10);
});
