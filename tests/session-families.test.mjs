import { describe, expect, it } from "vitest";
import { groupSessionFamilies } from "../shared/session-families.mjs";
import { floatingSessionTiers, parseSessionReadMarkers, sessionFamilyActivity, sessionReadThrough, visibleSessionFamilies } from "../shared/session-visibility.mjs";

const session = (threadId, parentThreadId) => ({
  threadId,
  ...(parentThreadId ? { parentThreadId } : {}),
});

describe("groupSessionFamilies", () => {
  it("attaches dispatched Agent sessions to their parent card", () => {
    const parent = session("parent");
    const agentA = session("agent-a", "parent");
    const agentB = session("agent-b", "parent");
    const otherParent = session("other-parent");

    expect(groupSessionFamilies([parent, agentA, agentB, otherParent])).toEqual([
      { session: parent, agents: [agentA, agentB] },
      { session: otherParent, agents: [] },
    ]);
  });

  it("preserves legacy and orphan roots for consumers to classify", () => {
    const legacy = session("legacy");
    const orphan = session("orphan", "not-present");

    expect(groupSessionFamilies([legacy, orphan])).toEqual([
      { session: legacy, agents: [] },
      { session: orphan, agents: [] },
    ]);
  });

  it("collects nested dispatched sessions under the top-level card", () => {
    const parent = session("parent");
    const agent = session("agent", "parent");
    const delegatedAgent = session("delegated-agent", "agent");

    expect(groupSessionFamilies([parent, agent, delegatedAgent])).toEqual([
      { session: parent, agents: [agent, delegatedAgent] },
    ]);
  });

  it("handles circular parent references without dropping sessions", () => {
    const first = session("first", "second");
    const second = session("second", "first");

    expect(groupSessionFamilies([first, second])).toEqual([
      { session: first, agents: [second] },
    ]);
  });

  it("orders dispatched child sessions stably by delegatedAtMs ascending and keeps undated children after", () => {
    const parent = session("parent");
    const undated = session("undated", "parent");
    const second = { ...session("second", "parent"), delegatedAtMs: 2000 };
    const first = { ...session("first", "parent"), delegatedAtMs: 1000 };
    const third = { ...session("third", "parent"), delegatedAtMs: 2000 };

    expect(groupSessionFamilies([parent, undated, second, first, third])).toEqual([
      { session: parent, agents: [first, second, third, undated] },
    ]);
  });
});

describe("floatingSessionTiers", () => {
  it("retains a working grandchild after hiding its successfully finished parent", () => {
    const sessions = [
      { ...session("main"), state: "completed" },
      { ...session("helper", "main"), state: "completed" },
      { ...session("nested", "helper"), state: "running" },
    ];
    const { active } = floatingSessionTiers(groupSessionFamilies(sessions), { sessions }, new Map(), new Map(), true);
    expect(active).toMatchObject([{ session: sessions[0], state: "running", agents: [sessions[2]] }]);
  });

  it("surfaces a blocked or failed child even after a parent finishes or drops out of the summary", () => {
    const sessions = [
      { ...session("parent"), state: "running" },
      { ...session("child", "parent"), state: "waiting" },
      { ...session("orphan", "gone"), state: "failed" },
    ];
    const activity = { epoch: "tasks", sessions, notifications: [
      { threadId: "child", revision: 1, kind: "approval" },
      { threadId: "orphan", revision: 2, kind: "failed" },
    ] };
    const read = () => floatingSessionTiers(groupSessionFamilies(sessions), activity, new Map(), new Map(), true);
    expect(read().active.map(({ state }) => state)).toEqual(["waiting", "failed"]);
    sessions[0].state = "completed";
    sessions[1].state = "failed";
    activity.notifications[0].kind = "failed";
    expect(read().active.map(({ state }) => state)).toEqual(["failed", "failed"]);
    expect(read().completed).toEqual([]);
  });

  it("keeps source order within each priority and never makes an orphan the hero", () => {
    const tasks = [
      { ...session("orphan-wait", "missing"), state: "waiting" },
      { ...session("first-run"), state: "running" },
      { ...session("done"), state: "completed" },
      { ...session("first-fail"), state: "failed" },
      { ...session("second-wait"), state: "waiting" },
      { ...session("orphan-end", "missing"), state: "failed" },
    ];
    const activity = { epoch: "tasks", sessions: tasks, notifications: [
      { threadId: "done", revision: 1 }, { threadId: "orphan-end", revision: 2 },
    ] };
    const { active, completed } = floatingSessionTiers(groupSessionFamilies(tasks), activity, new Map());
    expect(active.map(({ session, tier }) => [session.threadId, tier])).toEqual([
      ["orphan-wait", "secondary"], ["first-fail", "hero"], ["second-wait", "secondary"], ["first-run", "secondary"],
    ]);
    expect(completed.map(({ session }) => session.threadId)).toEqual(["done"]);
  });

  it("keeps a finished parent accessible while its child waits, then files the unread family as completed", () => {
    const parent = { ...session("parent"), state: "completed" };
    const child = { ...session("child", "parent"), state: "waiting" };
    const sessions = [parent, child];
    const activity = { epoch: "tasks", sessions, notifications: [{ threadId: "child", revision: 3 }] };
    const classify = () => floatingSessionTiers(groupSessionFamilies(sessions), activity, new Map());
    expect(classify().active).toMatchObject([{ session: parent, agents: [child], state: "waiting", tier: "hero" }]);
    child.state = "completed";
    expect(classify().active).toHaveLength(0);
    expect(classify().completed).toMatchObject([{ session: parent, agents: [child], tier: "completed" }]);
  });
});

describe("visibleSessionFamilies", () => {
  it("keeps only active parents and families with unread activity", () => {
    const running = session("running");
    running.state = "running";
    const completed = session("completed");
    completed.state = "completed";
    const answeredParent = session("answered-parent");
    answeredParent.state = "completed";
    const answeredChild = session("answered-child", "answered-parent");
    answeredChild.state = "completed";
    const waitingParent = session("waiting-parent");
    waitingParent.state = "completed";
    const waitingChild = session("waiting-child", "waiting-parent");
    waitingChild.state = "waiting";
    const families = groupSessionFamilies([
      running,
      completed,
      answeredParent,
      answeredChild,
      waitingParent,
      waitingChild,
    ]);
    const activity = {
      epoch: "visibility",
      notifications: [
        { threadId: "completed", revision: 2 },
        { threadId: "answered-parent", revision: 3 },
        { threadId: "answered-child", revision: 4 },
      ],
    };
    const readMarkers = parseSessionReadMarkers([
      ["answered-parent", { epoch: "visibility", revision: 3 }],
      ["answered-child", { epoch: "visibility", revision: 4 }],
    ]);

    expect(visibleSessionFamilies(families, activity, readMarkers).map(({ session }) => session.threadId))
      .toEqual(["running", "completed", "waiting-parent"]);
    expect(sessionFamilyActivity(families[1], activity, readMarkers).unread).toHaveLength(1);
  });

  it("tracks only the opened thread, keeps siblings unread, and recognizes a newer notification", () => {
    const parent = session("parent");
    parent.state = "completed";
    const child = session("child", "parent");
    child.state = "completed";
    const families = groupSessionFamilies([parent, child]);
    const readMarkers = parseSessionReadMarkers([
      ["parent", { epoch: "visibility", revision: 2 }],
    ]);
    const activity = {
      epoch: "visibility",
      notifications: [
        { threadId: "parent", revision: 2 },
        { threadId: "child", revision: 3 },
      ],
    };

    expect(sessionFamilyActivity(families[0], activity, readMarkers).unread.map(({ threadId }) => threadId))
      .toEqual(["child"]);
    expect(sessionReadThrough(activity, "parent")).toEqual({ epoch: "visibility", revision: 2 });
    activity.notifications.push({ threadId: "parent", revision: 4 });
    expect(sessionFamilyActivity(families[0], activity, readMarkers).unread.map(({ threadId }) => threadId))
      .toEqual(["child", "parent"]);
    expect(visibleSessionFamilies(families, { ...activity, epoch: "new-run" }, readMarkers))
      .toHaveLength(1);
  });

  it("ignores malformed and expired read-marker entries", () => {
    const markers = parseSessionReadMarkers([
      ["valid", { epoch: "one", revision: 5 }],
      ["negative", { epoch: "one", revision: -1 }],
      ["unsafe", { epoch: "one", revision: Number.MAX_SAFE_INTEGER + 1 }],
      ["malformed", undefined],
      ["valid", { epoch: "two", revision: 2 }],
    ]);

    expect([...markers]).toEqual([["valid", { epoch: "two", revision: 2 }]]);
    expect(parseSessionReadMarkers("not an array")).toEqual(new Map());

    const bounded = parseSessionReadMarkers(Array.from({ length: 257 }, (_, index) => [
      `thread-${index}`,
      { epoch: "one", revision: index },
    ]));
    expect(bounded).toHaveLength(256);
    expect(bounded.has("thread-0")).toBe(false);
    expect(bounded.has("thread-256")).toBe(true);
  });
});
