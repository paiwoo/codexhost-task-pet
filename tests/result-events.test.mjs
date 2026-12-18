import { expect, it } from "vitest";
import { createCompletionEvents, createResultEvents, mergeResults } from "../shared/result-events.mjs";

const activity = (revision, notifications = [], epoch = "run-1") => ({
  epoch, revision, notifications,
});
const result = (kind, revision, key = `${kind}-${revision}`) => ({
  threadId: "thread-1", kind, revision, key,
});

it("uses the first snapshot as history and only emits new completed or failed events", () => {
  const events = createResultEvents();
  expect(events.read(activity(9, [result("failed", 9)]))).toBeNull();
  expect(events.read(activity(9, [result("failed", 9)]))).toBeNull();
  expect(events.read(activity(12, [
    result("question", 10), result("completed", 11), result("approval", 12),
  ]))).toEqual({ ...result("completed", 11), epoch: "run-1" });
  expect(events.read(activity(12, [result("failed", 12)]))).toBeNull();
});

it("handles unsorted notification batches and gives failures priority", () => {
  const events = createResultEvents();
  events.read(activity(1));
  expect(events.read(activity(8, [
    result("completed", 7), result("failed", 3), result("completed", 4),
  ]))).toEqual({ ...result("failed", 3), epoch: "run-1" });
  expect(mergeResults(
    { ...result("failed", 3), epoch: "run-1" },
    { ...result("completed", 8), epoch: "run-1" },
  )).toEqual({ ...result("failed", 3), epoch: "run-1" });
  expect(mergeResults(
    { ...result("completed", 3), epoch: "run-1" },
    { ...result("failed", 8), epoch: "run-1" },
  )).toEqual({ ...result("failed", 8), epoch: "run-1" });
});

it("resets the event cursor when the host epoch changes", () => {
  const events = createResultEvents();
  events.read(activity(7));
  expect(events.read(activity(1, [result("failed", 1)], "run-2"))).toBeNull();
  expect(events.read(activity(2, [result("failed", 2)], "run-2"))).toEqual({
    ...result("failed", 2), epoch: "run-2",
  });
});

it("ignores empty startup state, acknowledgements, stale polls and unrelated activity revisions", () => {
  const events = createResultEvents();
  expect(events.read(activity(0, [], ""))).toBeNull();
  expect(events.read(activity(4, [result("failed", 4)]))).toBeNull();
  expect(events.read(activity(6, [result("failed", 4)]))).toBeNull();
  expect(events.read(activity(6))).toBeNull();
  expect(events.read(activity(3, [result("failed", 3)]))).toBeNull();
  const source = activity(8, [result("completed", 7), result("approval", 8)]);
  const before = structuredClone(source);
  expect(events.read(source)).toEqual({ ...result("completed", 7), epoch: "run-1" });
  expect(source).toEqual(before);
  expect(events.read(activity(8))).toBeNull();
});

it("reads all newly completed threads once and ignores existing results and failures", () => {
  const events = createCompletionEvents();
  expect(events.read(activity(4, [result("completed", 4)])).length).toBe(0);
  expect(events.read(activity(8, [
    { ...result("completed", 6), threadId: "first" },
    { ...result("failed", 7), threadId: "failure" },
    { ...result("completed", 8), threadId: "second" },
    { ...result("completed", 3), threadId: "stale" },
  ]))).toMatchObject([
    { kind: "completed", revision: 6, threadId: "first", epoch: "run-1" },
    { kind: "completed", revision: 8, threadId: "second", epoch: "run-1" },
  ]);
  expect(events.read(activity(8, [result("completed", 8)]))).toEqual([]);
  expect(events.read(activity(9, [result("completed", 9)], "run-2"))).toEqual([]);
});
