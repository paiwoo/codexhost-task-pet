import { it, expect } from "vitest";
import { nativeVisibility, fingerprint } from "../backend/native-visibility.mjs";
const row = (threadId, state = "running") => ({
  threadId,
  state,
  title: "Socrates",
  harness: { id: "codex" },
});
it("filters native children by source even if renamed, and never by name", () => {
  const filter = nativeVisibility(null);
  const sessions = [row("real"), { ...row("child"), source: { subAgent: {} } }];
  const a = { sessions, running: 2, waiting: 0, notifications: [{ threadId: "child", kind: "approval" }] };
  expect(filter.project(a)).toEqual({ ...a, sessions: [sessions[0]], running: 1, notifications: [] });
  delete sessions[1].source;
  expect(filter.project(a).sessions).toEqual([sessions[0]]);
});
it("removes native running, completed, failed, approvals and questions even after a late visible title", () => {
  const children = ["a", "b", "c", "d", "e"];
  const filter = nativeVisibility({
    requireEvidence: true,
    children: children.map(fingerprint),
    ordinary: [fingerprint("root")],
  });
  const a = {
    running: 4,
    waiting: 2,
    notifications: children.map((threadId, i) => ({
      threadId,
      kind: ["completed", "failed", "approval", "question", "completed"][i],
    })),
    sessions: [
      row("root"),
      row("a"),
      row("b", "completed"),
      row("c", "waiting"),
      row("d", "waiting"),
      row("e", "failed"),
      row("unknown"),
      { ...row("other"), harness: { id: "claude" } },
    ],
  };
  filter.remember(children);
  const result = filter.project(a);
  expect(result.running).toBe(2);
  expect(result.waiting).toBe(0);
  expect(result.notifications).toEqual([]);
  expect(result.sessions.map((r) => r.threadId)).toEqual(["root", "other"]);
  filter.remember(["unknown"]);
  expect(filter.project(a).running).toBe(3);
});
