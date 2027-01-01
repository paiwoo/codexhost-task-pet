import { JSDOM } from "jsdom";
import { afterEach, expect, it, vi } from "vitest";

let dom;
let fetchMock;
let openedActions;
let fixtureState;
afterEach(() => {
  dom?.window.dispatchEvent(new dom.window.Event("pagehide"));
  dom?.window.close();
  fixtureState = undefined;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const mountWindow = async (activity = {}, sessionRead = [], settings = {}, language = "en-US") => {
  vi.useFakeTimers();
  dom = new JSDOM("<main id='pet'></main>", { url: "http://127.0.0.1/window/" });
  dom.window.codexhostWindow = { clickThroughSupported: false };
  vi.stubGlobal("window", dom.window);
  vi.stubGlobal("document", dom.window.document);
  Object.defineProperty(dom.window.navigator, "language", { value: language, configurable: true });
  vi.stubGlobal("navigator", dom.window.navigator);
  vi.stubGlobal("AbortController", dom.window.AbortController);
  dom.window.matchMedia = (query) => ({
    matches: false,
    media: query,
    addEventListener() {},
  });
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    disconnect() {}
  });
  openedActions = [];
  fixtureState = {
    selected: null,
    settings: { size: 192, hoverExpand: true, completionPopup: true, showStatus: true, lockPosition: false, ...settings },
    sessionRead,
    desktopUnread: [],
    activity: { epoch: "hover-test", revision: 4, running: 1, waiting: 0, sessions: [], notifications: [], ...activity },
  };
  fetchMock = vi.fn(async (resource, options = {}) => {
    if (resource === "state") return Response.json(fixtureState);
    if (resource === "harness?id=codex") return Response.json({ id: "codex", name: "Codex" });
    if (resource === "action") {
      const input = JSON.parse(options.body);
      openedActions.push(input);
      if (input.type === "open" && input.threadId) {
        const markers = new Map(fixtureState.sessionRead);
        markers.delete(input.threadId);
        const existing = markers.get(input.threadId);
        const readThrough = input.readThrough;
        if (readThrough?.epoch === fixtureState.activity.epoch) {
          markers.set(input.threadId, {
            epoch: readThrough.epoch,
            revision: Math.max(
              existing?.epoch === readThrough.epoch ? existing.revision : 0,
              readThrough.revision,
            ),
          });
        }
        fixtureState.sessionRead = [...markers].slice(-256);
        fixtureState.settings.sessionRead = fixtureState.sessionRead;
      }
      if (input.type === "configure")
        fixtureState.settings = { ...fixtureState.settings, ...input.values };
      return new Response(null, { status: 204 });
    }
    throw new Error(`Unexpected window request: ${resource}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  vi.resetModules();
  await import("../window/index.mjs");
  await vi.waitFor(() => expect(document.querySelector(".status strong").textContent).not.toBe(""), { timeout: 1000 });
  return dom.window.document.querySelector(".companion");
};

const dispatch = (target, type, properties = {}) => {
  const event = new dom.window.Event(type, { bubbles: true, cancelable: true });
  for (const [key, value] of Object.entries(properties))
    Object.defineProperty(event, key, { value });
  target.dispatchEvent(event);
};

const advance = async (milliseconds) => {
  await vi.advanceTimersByTimeAsync(milliseconds);
  await Promise.resolve();
};

it.each(["zh-CN", "en-US"])("shows private remote reminders and opens only their tokens in %s", async language => {
  const title = language === "zh-CN" ? "远程任务" : "Remote task";
  const events = ["completed", "failed", "approval", "question"].map((kind, i) => ({ kind, remoteId: "opaque-" + i }));
  await mountWindow({ running: 0 }, [], { mainSessionsOnly: true }, language);
  fixtureState.activity.remoteNotifications = events;
  await advance(1500);
  expect(document.querySelectorAll(".remote-row")).toHaveLength(4);
  expect(document.querySelectorAll(".remote-row[data-thread-id]")).toHaveLength(0);
  expect(document.querySelector(".session-list").textContent).not.toContain("opaque");
  expect(document.querySelector(".session-list .empty")).toBeNull();
  expect(document.querySelector(".completion-name").textContent).toBe(title);
  expect(document.querySelector(".completion-agent").textContent).toBe(language === "zh-CN" ? "远程设备" : "Remote device");
  expect(document.querySelector(".completion-open").getAttribute("aria-label")).not.toContain("Agent");
  const detail = document.querySelector(".status span");
  expect(detail.textContent).toBe(language === "zh-CN" ? "4 条远程提醒" : "4 remote alerts");
  expect(detail.dataset.compactSummary).toBe(detail.textContent);
  expect(fixtureState.activity).toMatchObject({ running: 0, waiting: 0 });
  expect(document.querySelector(".completed-entry strong").textContent).toBe(title);
  expect(document.querySelector(".session-list").textContent).toContain(language === "zh-CN" ? "收到提问" : "Question received");
  document.querySelector(".completion-open").click();
  await advance(300);
  expect(openedActions.at(-1)).toEqual({ type: "open", remoteId: "opaque-0" });
  document.querySelector(".remote-row .session").click();
  expect(openedActions.at(-1)).toEqual({ type: "open", remoteId: "opaque-3" });
  document.querySelector(".remote-row .remote-dismiss").click();
  expect(openedActions.at(-1)).toEqual({ type: "dismiss-remote", remoteId: "opaque-3" });
  document.querySelector(".completed-check").click();
  expect(openedActions.at(-1)).toEqual({ type: "read-completed", epoch: "hover-test", revisions: [], remoteIds: ["opaque-0"] });
  fixtureState.activity.revision++;
  fixtureState.activity.running = 2;
  await advance(1500);
  expect(detail.textContent).toBe(language === "zh-CN" ? "2 个任务运行中" : "2 running");
  expect(detail.dataset.compactSummary).toBe(detail.textContent);
  expect(document.querySelector(".completion-toast").hidden).toBe(true);
  expect(document.querySelectorAll(".remote-row")).toHaveLength(4);
  fixtureState.activity.waiting = 1;
  await advance(1500);
  expect(detail.textContent).toBe(language === "zh-CN" ? "2 个任务运行中 · 1 个待处理" : "2 running · 1 waiting");
  expect(detail.dataset.compactSummary).toBe(language === "zh-CN" ? "2 运行 · 1 待处理" : "2 running · 1 waiting");
  fixtureState.activity.remoteNotifications = [];
  await advance(1500);
  expect(document.querySelectorAll(".remote-row")).toHaveLength(0);
  expect(document.querySelector(".session-list .empty")).not.toBeNull();
});

it("honors disabled completion popups for remote events and does not replay on re-enable", async () => {
  const remoteNotifications = [{ kind: "completed", remoteId: "opaque" }];
  await mountWindow({ remoteNotifications }, [], { completionPopup: false });
  expect(document.querySelector(".completion-toast").hidden).toBe(true);
  expect(document.querySelector(".completed-entry .session")).not.toBeNull();
  fixtureState.settings.completionPopup = true;
  await advance(1500);
  expect(document.querySelector(".completion-toast").hidden).toBe(true);
});

it("shows the session title supplied by Host when the floating card opens", async () => {
  const session = {
    threadId: "preview-title",
    title: "从会话预览恢复的名称",
    project: "demo",
    harness: { id: "codex", name: "Codex" },
    state: "running",
    updatedAt: 1,
  };
  const companion = await mountWindow({ sessions: [session] });
  dispatch(companion, "pointerenter", { pointerType: "mouse" });
  await advance(220);

  expect(
    document.querySelector(".session .session-copy strong").textContent,
  ).toBe(session.title);
});

it("uses the last component of absolute path titles and keeps the original accessible", async () => {
  const titles = [String.raw`D:\Examples\Workspace\DEMO-001-春季特刊`, "/Users/demo/project/", String.raw`\\host\share\Design`, "Review drafts / visual QA"];
  await mountWindow({ sessions: titles.map((title, index) => ({
    title, threadId: String(index), project: "demo", harness: { id: "codex", name: "Codex" },
    state: "running", updatedAt: titles.length - index,
  })) });
  const buttons = [...document.querySelectorAll(".session")];
  expect(buttons.map((button) => button.querySelector("strong").textContent))
    .toEqual(["DEMO-001-春季特刊", "project", "Design", titles[3]]);
  buttons.forEach((button, index) => {
    expect(button.title).toContain(titles[index]);
    expect(button.getAttribute("aria-label")).toContain(titles[index]);
  });
});

it("keeps each parent's subagents in its own drawer across polling and opens the exact child", async () => {
  const parent = { threadId: "parent", title: "Parent task", project: "demo", state: "running", harness: { id: "codex", name: "Codex" } };
  const other = { ...parent, threadId: "other", title: "Other parent" };
  const children = Array.from({ length: 5 }, (_, index) => ({
    ...parent, parentThreadId: index === 4 ? other.threadId : parent.threadId,
    threadId: `child-${index}`, title: `/Users/demo/child-${index}`,
    state: index === 1 ? "waiting" : "running",
  }));
  const companion = await mountWindow({ sessions: [parent, other, ...children] });
  dispatch(companion, "pointerenter", { pointerType: "mouse" });
  await advance(120);
  const [hero, secondary] = document.querySelectorAll(".session-card");
  const rail = hero.querySelector(".subagents-rail");
  const drawer = hero.querySelector(".subagents-drawer");
  const otherRail = secondary.querySelector(".subagents-rail");
  expect(hero.dataset.tier).toBe("hero");
  expect(secondary.dataset.tier).toBe("secondary");
  expect(rail.getAttribute("aria-controls")).toBe(drawer.id);
  expect(rail.querySelectorAll(".mini-icons .harness-icon")).toHaveLength(4);
  expect(rail.querySelector(".subagents-state").textContent).toBe("1 waiting");
  expect(drawer.hasAttribute("inert")).toBe(true);
  rail.click();
  expect(drawer.dataset.open).toBe("true");
  expect(otherRail.getAttribute("aria-expanded")).toBe("false");
  const child = drawer.querySelector('[data-thread-id="child-1"]');
  expect(child.querySelector(".subagent-title").textContent).toBe("child-1");
  expect(child.title).toBe(children[1].title);
  dispatch(document, "keydown", { key: "Tab" });
  child.focus();
  fixtureState.activity.revision++;
  await advance(1500);
  expect(rail.getAttribute("aria-expanded")).toBe("true");
  expect(document.activeElement).toBe(child);
  child.click();
  expect(openedActions.at(-1)).toMatchObject({ type: "open", threadId: "child-1" });
  rail.click();
  expect(drawer.hasAttribute("inert")).toBe(true);
});

it("sorts urgent tasks ahead of running tasks and displays active orphans only as secondary rows", async () => {
  const task = (threadId, state, parentThreadId) => ({ threadId, state, parentThreadId, title: threadId, project: "demo" });
  const sessions = [task("running", "running"), task("waiting", "waiting"), task("failed", "failed"),
    task("missing-running", "running", "missing"), task("missing-done", "completed", "missing"), task("done", "completed")];
  await mountWindow({ sessions, notifications: [
    { threadId: "missing-done", kind: "completed", revision: 2 }, { threadId: "done", kind: "completed", revision: 3 },
  ] });
  const cards = [...document.querySelectorAll(".session-card")];
  expect(cards.map((card) => [card.dataset.threadId, card.dataset.tier])).toEqual([
    ["waiting", "hero"], ["failed", "secondary"], ["running", "secondary"], ["missing-running", "secondary"],
  ]);
  expect(cards.at(-1).querySelector(".session-copy small").textContent).toContain("Sub-session");
  expect(document.querySelector('[data-thread-id="missing-done"]')).toBeNull();
  const dock = document.querySelector(".completed-toggle");
  expect(dock.textContent).toContain("Completed · 1");
  expect(dock.getAttribute("aria-expanded")).toBe("false");
  dock.click();
  expect(dock.getAttribute("aria-expanded")).toBe("true");
  dock.click();
  expect(document.querySelector(".completed-drawer").hasAttribute("inert")).toBe(true);
  dock.click();
  document.querySelector('.completed-entry[data-thread-id="done"] .session').click();
  expect(openedActions.at(-1)).toMatchObject({ type: "open", threadId: "done", readThrough: { revision: 3 } });
});

it("shows completed rows immediately when no active parent remains", async () => {
  const finished = { threadId: "done", title: "Done", project: "demo", state: "completed" };
  await mountWindow({ running: 0, sessions: [finished], notifications: [{ threadId: "done", kind: "completed", revision: 3 }] });
  expect(document.querySelectorAll(".session-card")).toHaveLength(0);
  expect(document.querySelector(".completed-toggle").getAttribute("aria-expanded")).toBe("true");
  expect(document.querySelector(".completed-drawer").hasAttribute("inert")).toBe(false);
  expect(document.querySelector(".completed-entry .session").textContent).toContain(finished.title);
});

it("shows only active or unread parent families and marks opened threads independently", async () => {
  const parent = {
    threadId: "parent", title: "Finished parent", project: "demo", harness: { id: "codex", name: "Codex" },
    state: "completed", updatedAt: 6,
  };
  const child = {
    threadId: "child", parentThreadId: parent.threadId, title: "Finished child", project: "demo",
    harness: { id: "codex", name: "Codex" }, state: "completed", updatedAt: 5,
  };
  const readParent = { ...parent, threadId: "read-parent", title: "Already read" };
  const running = { ...parent, threadId: "running", title: "In progress", state: "running" };
  const waitingParent = { ...parent, threadId: "waiting-parent", title: "Needs attention" };
  const waitingChild = {
    ...child, threadId: "waiting-child", parentThreadId: waitingParent.threadId, state: "waiting",
  };
  const companion = await mountWindow({
    epoch: "hover-test",
    revision: 4,
    running: 1,
    waiting: 1,
    sessions: [parent, child, readParent, running, waitingParent, waitingChild],
    notifications: [
      { threadId: parent.threadId, key: "parent-alert", kind: "failed", revision: 1 },
      { threadId: child.threadId, key: "child-alert", kind: "completed", revision: 2 },
      { threadId: readParent.threadId, key: "read-alert", kind: "completed", revision: 3 },
    ],
  }, [[readParent.threadId, { epoch: "hover-test", revision: 3 }]]);

  dispatch(companion, "pointerenter", { pointerType: "mouse" });
  await advance(220);

  const cards = [...document.querySelectorAll(".session-card")];
  expect(cards.map((card) => card.querySelector(".session strong").textContent))
    .toEqual(["Needs attention", "In progress"]);
  const parentCard = document.querySelector('.completed-entry[data-thread-id="parent"]');
  document.querySelector(".completed-toggle").click();
  expect(parentCard.querySelector(".unread").textContent).toBe("2");

  parentCard.querySelector(".session").click();
  await advance(1500);
  expect(fixtureState.sessionRead).toEqual([
    [readParent.threadId, { epoch: "hover-test", revision: 3 }],
    [parent.threadId, { epoch: "hover-test", revision: 1 }],
  ]);
  expect(parentCard.querySelector(".unread").textContent).toBe("1");
  expect(parentCard.isConnected).toBe(true);

  parentCard.querySelector(".subagents-rail").click();
  parentCard.querySelector(".subagent-row").click();
  await advance(1500);
  expect(openedActions.slice(-2)).toMatchObject([
    { type: "open", threadId: parent.threadId, readThrough: { epoch: "hover-test", revision: 1 } },
    { type: "open", threadId: child.threadId, readThrough: { epoch: "hover-test", revision: 2 } },
  ]);
  expect(document.querySelectorAll(".session-card")).toHaveLength(2);
  expect(parentCard.isConnected).toBe(false);

  fixtureState.activity.notifications.push({
    threadId: parent.threadId, key: "later-parent-alert", kind: "failed", revision: 5,
  });
  fixtureState.activity.revision = 5;
  await advance(1500);
  expect(document.querySelectorAll(".session-card")).toHaveLength(2);
  expect(document.querySelector(".completed-entry .session strong").textContent).toBe("Finished parent");

  fixtureState.activity.sessions = [
    { ...running, state: "completed" },
    { ...waitingParent, state: "completed" },
    { ...waitingChild, state: "completed" },
  ];
  fixtureState.activity.notifications = [];
  fixtureState.activity.running = 0;
  fixtureState.activity.waiting = 0;
  fixtureState.activity.revision = 6;
  await advance(1500);
  expect(document.querySelectorAll(".session-card")).toHaveLength(0);
  expect(document.querySelector(".empty").hidden).toBe(false);
});

it("shows an independent completion toast without expanding the task panel", async () => {
  const parent = {
    threadId: "completion-parent", title: "Finish the pet preview", project: "extensions",
    harness: { id: "codex", name: "Codex" }, state: "running", updatedAt: 4,
  };
  const child = {
    threadId: "completion-child", parentThreadId: parent.threadId, title: "Capture the preview",
    project: "extensions", harness: { id: "codex", name: "Codex" }, state: "running", updatedAt: 3,
  };
  await mountWindow({ sessions: [parent, child] });
  const panel = document.querySelector(".session-panel");
  expect(panel.hidden).toBe(true);

  fixtureState.activity = {
    ...fixtureState.activity,
    revision: 5,
    running: 0,
    sessions: [parent, { ...child, state: "completed", updatedAt: 5 }],
    notifications: [{ threadId: child.threadId, key: "completion", kind: "completed", revision: 5 }],
  };
  await advance(1500);

  const toast = document.querySelector(".completion-toast");
  expect(panel.hidden).toBe(true);
  expect(toast.hidden).toBe(false);
  expect(toast.querySelectorAll(".completion-toast-card")).toHaveLength(1);
  expect(toast.querySelector(".completion-toast-card").dataset.threadId).toBe(child.threadId);
  expect(toast.querySelector(".completion-name").textContent).toBe(child.title);
  expect(toast.querySelector(".completion-agent").textContent).toBe("Codex");
  await advance(4800);
  expect(toast.querySelector(".completion-toast-card").classList.contains("is-exiting")).toBe(true);
  await advance(501);
  expect(toast.hidden).toBe(true);
});

it("honors the completion popup preference and lets the user open or dismiss the toast", async () => {
  const session = {
    threadId: "completion-interaction", title: "Complete this task", project: "extensions",
    harness: { id: "codex", name: "Codex" }, state: "running", updatedAt: 4,
  };
  await mountWindow({ sessions: [session] }, [], { completionPopup: false });
  const panel = document.querySelector(".session-panel");
  dispatch(document.querySelector(".pet-button"), "contextmenu");
  expect(document.querySelector(".completion-popup").checked).toBe(false);

  document.querySelector(".completion-popup").checked = true;
  dispatch(document.querySelector(".completion-popup"), "change", { target: document.querySelector(".completion-popup") });
  await Promise.resolve();
  expect(openedActions.at(-1)).toMatchObject({ type: "configure", values: { completionPopup: true } });

  document.querySelector(".back").click();
  document.querySelector(".pet-button").click();
  fixtureState.settings.completionPopup = true;
  fixtureState.activity = {
    ...fixtureState.activity,
    revision: 5,
    running: 0,
    sessions: [{ ...session, state: "completed", updatedAt: 5 }],
    notifications: [{ threadId: session.threadId, key: "completion", kind: "completed", revision: 5 }],
  };
  await advance(1500);
  expect(panel.hidden).toBe(true);
  const toast = document.querySelector(".completion-toast");
  expect(toast.hidden).toBe(false);
  expect(toast.querySelectorAll(".completion-toast-card")).toHaveLength(1);
  document.querySelector(".completion-open").click();
  await Promise.resolve();
  expect(openedActions.at(-1)).toMatchObject({ type: "open", threadId: session.threadId });
  await advance(501);
  expect(toast.hidden).toBe(true);

  fixtureState.activity.revision = 6;
  fixtureState.activity.notifications.push({
    threadId: session.threadId, key: "completion-again", kind: "completed", revision: 6,
  });
  await advance(1500);
  expect(toast.hidden).toBe(false);
  document.querySelector(".completion-dismiss").click();
  await advance(481);
  expect(toast.hidden).toBe(true);
});

it("rotates front completion cards by click and wheel and promotes the next after opening", async () => {
  const first = {
    threadId: "stack-completion-first", title: "First finished task", project: "extensions",
    harness: { id: "codex", name: "Codex" }, state: "running", updatedAt: 4,
  };
  const second = {
    threadId: "stack-completion-second", title: "Second finished task", project: "extensions",
    harness: { id: "codex", name: "Codex" }, state: "running", updatedAt: 3,
  };
  await mountWindow({ sessions: [first, second] });
  fixtureState.activity = {
    ...fixtureState.activity,
    revision: 6,
    running: 0,
    sessions: [
      { ...first, state: "completed", updatedAt: 5 },
      { ...second, state: "completed", updatedAt: 6 },
    ],
    notifications: [
      { threadId: first.threadId, key: "first-completion", kind: "completed", revision: 5 },
      { threadId: second.threadId, key: "second-completion", kind: "completed", revision: 6 },
    ],
  };
  await advance(1500);

  const cards = [...document.querySelectorAll(".completion-toast-card")];
  expect(cards).toHaveLength(2);
  expect(cards.map((card) => card.dataset.threadId))
    .toEqual([second.threadId, first.threadId]);
  expect(cards.map((card) => card.dataset.depth)).toEqual(["0", "1"]);
  const pager = document.querySelector(".completion-page");
  expect(pager.textContent).toBe("1/2");
  expect(cards[1].inert).toBe(true);
  cards[1].querySelector(".completion-open").click();
  expect(openedActions).toHaveLength(0);
  pager.click();
  expect(pager.textContent).toBe("2/2");
  expect(cards.map((card) => card.dataset.depth)).toEqual(["1", "0"]);
  dispatch(pager, "wheel", { deltaY: -120 });
  expect(pager.textContent).toBe("1/2");
  cards[0].querySelector(".completion-open").click();
  await Promise.resolve();
  expect(openedActions.at(-1)).toMatchObject({ type: "open", threadId: second.threadId });
  await advance(171);
  expect(document.querySelectorAll(".completion-toast-card")).toHaveLength(1);
  expect(cards[1].dataset.depth).toBe("0");
  expect(cards[1].inert).toBe(false);
  expect(pager.hidden).toBe(true);
});

it("limits overlapping completion notifications to the newest three cards", async () => {
  const sessions = Array.from({ length: 4 }, (_, index) => ({
    threadId: `stack-limit-${index + 1}`,
    title: `Completed task ${index + 1}`,
    project: "extensions",
    harness: { id: "codex", name: "Codex" },
    state: "completed",
    updatedAt: index + 5,
  }));
  await mountWindow({ sessions });
  fixtureState.activity = {
    ...fixtureState.activity,
    revision: 8,
    running: 0,
    sessions,
    notifications: sessions.map((session, index) => ({
      threadId: session.threadId,
      key: `stack-completion-${index + 1}`,
      kind: "completed",
      revision: index + 5,
    })),
  };
  await advance(1500);

  const cards = [...document.querySelectorAll(".completion-toast-card")];
  expect(cards).toHaveLength(3);
  expect(cards.map((card) => card.dataset.threadId))
    .toEqual(["stack-limit-4", "stack-limit-3", "stack-limit-2"]);
  expect(cards.map((card) => card.dataset.depth)).toEqual(["0", "1", "2"]);
});

it("keeps the completion toast hidden when its popup preference is disabled", async () => {
  const session = {
    threadId: "completion-disabled", title: "Quiet completion", project: "extensions",
    harness: { id: "codex", name: "Codex" }, state: "running", updatedAt: 4,
  };
  await mountWindow({ sessions: [session] }, [], { completionPopup: false });
  fixtureState.activity = {
    ...fixtureState.activity,
    revision: 5,
    running: 0,
    sessions: [{ ...session, state: "completed", updatedAt: 5 }],
    notifications: [{ threadId: session.threadId, key: "completion", kind: "completed", revision: 5 }],
  };
  await advance(1500);

  expect(document.querySelector(".session-panel").hidden).toBe(true);
  expect(document.querySelector(".completion-toast").hidden).toBe(true);
});

it("collapses on pointer exit despite mouse-origin focus and handles re-entry", async () => {
  const companion = await mountWindow();
  const panel = document.querySelector(".session-panel");
  const preferenceControl = document.createElement("button");
  document.querySelector(".session-list").append(preferenceControl);
  dispatch(companion, "pointerenter", { pointerType: "mouse" });
  await advance(220);
  expect(panel.hidden).toBe(false);

  preferenceControl.focus();
  expect(document.activeElement).toBe(preferenceControl);
  dispatch(companion, "pointerleave");
  await advance(199);
  expect(panel.dataset.motion).not.toBe("closing");
  await advance(1);
  expect(panel.dataset.motion).toBe("closing");
  expect(panel.hidden).toBe(false);
  await advance(171);
  expect(panel.hidden).toBe(true);

  dispatch(companion, "pointerenter", { pointerType: "mouse" });
  await advance(120);
  expect(panel.dataset.motion).toBe("opening");
  dispatch(companion, "pointerleave");
  await advance(250);
  expect(panel.dataset.motion).toBe("closing");
  dispatch(companion, "pointerenter", { pointerType: "mouse" });
  expect(panel.dataset.motion).toBe("restoring");
  await advance(400);
  expect(panel.dataset.motion).toBe("open");
  expect(panel.hidden).toBe(false);
});

it("keeps the panel open across its contents and while pinned by clicking the pet", async () => {
  const companion = await mountWindow();
  const panel = document.querySelector(".session-panel");
  const pet = document.querySelector(".pet-button");
  dispatch(companion, "pointerenter", { pointerType: "mouse" });
  await advance(220);
  dispatch(document.body, "pointermove", { pointerType: "mouse" });
  await advance(180);
  expect(panel.dataset.motion).not.toBe("closing");
  dispatch(document.querySelector(".session-list"), "pointermove", { pointerType: "mouse" });
  await advance(371);
  expect(panel.hidden).toBe(false);

  pet.click();
  dispatch(companion, "pointerleave");
  await advance(350);
  expect(panel.hidden).toBe(false);

  pet.click();
  dispatch(companion, "pointerleave");
  await advance(281);
  expect(panel.hidden).toBe(true);
});

it("removes the floating toolbar and opens preferences from the pet context menu", async () => {
  await mountWindow();
  const panel = document.querySelector(".session-panel");
  expect(document.querySelector(".task-controls")).toBeNull();
  expect(document.querySelector(".preferences-toggle")).toBeNull();
  expect(document.querySelector(".pin")).toBeNull();
  expect(document.querySelector(".open-host")).toBeNull();
  expect(document.querySelector(".ack")).toBeNull();

  dispatch(document.querySelector(".pet-button"), "contextmenu");
  expect(panel.hidden).toBe(false);
  expect(document.querySelector(".window-preferences").hidden).toBe(false);
  document.querySelector(".back").click();
  expect(document.querySelector(".window-preferences").hidden).toBe(true);
});

it("supports keyboard focus and Escape without an automatic reopen", async () => {
  const companion = await mountWindow();
  const panel = document.querySelector(".session-panel");
  document.querySelector(".pet-button").focus();
  dispatch(document, "keydown", { key: "Tab" });
  expect(panel.hidden).toBe(false);

  dispatch(document, "keydown", { key: "Escape" });
  expect(panel.dataset.motion).toBe("closing");
  expect(panel.hidden).toBe(false);
  await advance(350);
  expect(panel.hidden).toBe(true);

  dispatch(document, "keydown", { key: "Tab" });
  expect(panel.hidden).toBe(false);
  companion.dispatchEvent(new dom.window.Event("focusout"));
  document.querySelector(".pet-button").blur();
  await Promise.resolve();
  await advance(371);
  expect(panel.hidden).toBe(true);
});

it("resumes a completion countdown with its remaining time after hover", async () => {
  const session = {
    threadId: "toast-position", title: "Position the completion toast", project: "extensions",
    harness: { id: "codex", name: "Codex" }, state: "running", updatedAt: 4,
  };
  await mountWindow({ sessions: [session] });
  const toast = document.querySelector(".completion-toast");
  const stage = document.querySelector(".pet-stage");
  expect(toast.parentElement).toBe(stage);
  expect(toast.previousElementSibling).toBe(document.querySelector(".pet-button"));
  expect(stage.dataset.completion).toBe("true");
  fixtureState.activity = {
    ...fixtureState.activity,
    revision: 5,
    sessions: [{ ...session, state: "completed", updatedAt: 5 }],
    notifications: [{ threadId: session.threadId, key: "completed", kind: "completed", revision: 5 }],
  };
  await advance(1500);

  const card = toast.querySelector(".completion-toast-card");
  expect(card.dataset.counting).toBe("true");
  await advance(1800);
  dispatch(toast, "pointerenter", { pointerType: "mouse" });
  expect(card.dataset.counting).toBe("false");
  await advance(5200);
  expect(toast.hidden).toBe(false);
  expect(card.classList.contains("is-exiting")).toBe(false);
  dispatch(toast, "pointerleave");
  expect(card.dataset.counting).toBe("true");
  await advance(2900);
  expect(card.classList.contains("is-exiting")).toBe(false);
  await advance(100);
  expect(card.classList.contains("is-exiting")).toBe(true);
  await advance(170);
  expect(toast.hidden).toBe(true);
});

it("uses the window language for the status bubble, including its compact and accessible labels", async () => {
  await mountWindow({ running: 2, waiting: 0 }, [], {}, "en-US");
  const bubble = document.querySelector(".status");
  expect(bubble.getAttribute("aria-label")).toBe("Companion status");
  expect(bubble.querySelector("strong").textContent).toBe("Working on it");
  expect(bubble.querySelector("span").dataset.compactSummary).toBe("2 running");
  fixtureState.activity.waiting = 1;
  await advance(1500);
  expect(bubble.querySelector("span").textContent).toBe("2 running · 1 waiting");
  expect(bubble.querySelector("span").dataset.compactSummary).toBe("2 running · 1 waiting");
});

it("shows a passive Chinese working bubble with a live running count", async () => {
  const session = {
    threadId: "working-bubble", title: "Active preview task", project: "extensions",
    harness: { id: "codex", name: "Codex" }, state: "running", updatedAt: 4,
  };
  await mountWindow({ running: 2, waiting: 1, sessions: [session] }, [], {}, "zh-CN");

  const status = document.querySelector(".status");
  expect(status.tagName).toBe("DIV");
  expect(status.getAttribute("role")).toBe("status");
  expect(status.getAttribute("aria-live")).toBe("polite");
  expect(status.dataset.state).toBe("waiting");
  expect(status.querySelector("strong").textContent).toBe("需要你来看看");
  expect(status.dataset.running).toBe("false");
  expect(status.querySelector("span").textContent).toBe("2 个任务运行中 · 1 个待处理");

  dispatch(document.querySelector(".companion"), "pointerenter", { pointerType: "mouse" });
  dispatch(status, "pointerenter", { pointerType: "mouse" });
  await advance(260);
  expect(document.querySelector(".session-panel").hidden).toBe(true);
  status.click();
  await advance(50);
  expect(document.querySelector(".session-panel").hidden).toBe(true);
  expect(openedActions).toEqual([]);

  fixtureState.activity.running = 1;
  await advance(1500);
  expect(status.querySelector("span").textContent).toBe("1 个任务运行中 · 1 个待处理");
  fixtureState.activity.waiting = 0;
  await advance(1500);
  expect(status.dataset.state).toBe("working");
  expect(status.querySelector("strong").textContent).toBe("正在努力");
  expect(status.dataset.running).toBe("true");
  expect(status.querySelector("span").textContent).toBe("1 个任务运行中");
});

it("expands from the count in main-session mode and retires a toast when a late tree identifies a child", async () => {
  const child = { threadId: "child", state: "running", title: "Worker" };
  const root = { threadId: "root", state: "running", title: "Design" };
  await mountWindow({ sessions: [root, child] }, [], { mainSessionsOnly: true });
  dispatch(document.querySelector(".status"), "pointerenter", { pointerType: "mouse" });
  await advance(150);
  expect(document.querySelector(".session-panel").hidden).toBe(false);
  const control = document.querySelector(".main-sessions-only");
  expect(control.checked).toBe(true);
  fixtureState.activity = {
    ...fixtureState.activity, revision: 5, sessions: [root, { ...child, state: "completed" }],
    notifications: [{ threadId: "child", key: "child-done", revision: 5, kind: "completed" }],
  };
  await advance(1500);
  expect(document.querySelector(".completion-toast").hidden).toBe(false);
  fixtureState.activity.sessions[1].parentThreadId = "root";
  fixtureState.activity.notifications = [];
  await advance(1500);
  expect(document.querySelector(".completion-toast").hidden).toBe(true);
  expect(document.querySelector(".completed-dock").hidden).toBe(true);
  expect(document.querySelector(".subagents-rail").hidden).toBe(true);
  expect(document.querySelector(".subagent-row")).toBeNull();
  control.click();
  await advance(50);
  expect(openedActions.at(-1)).toMatchObject({ type: "configure", values: { mainSessionsOnly: false } });
});

it("keeps a main-session completion accessible if the shell refuses to open it", async () => {
  const root = { threadId: "root", state: "running", title: "Design" };
  await mountWindow({ sessions: [root] }, [], { mainSessionsOnly: true });
  fixtureState.activity = {
    ...fixtureState.activity, revision: 5, running: 0, sessions: [{ ...root, state: "completed" }],
    notifications: [{ threadId: "root", key: "done", revision: 5, kind: "completed" }],
  };
  await advance(1500);
  fetchMock.mockResolvedValueOnce(new Response(null, { status: 500 }));
  document.querySelector(".completion-open").click();
  await advance(250);
  expect(document.querySelector(".completion-toast").hidden).toBe(false);
  expect(document.querySelector(".completed-entry .session").title).toBe("Design");
  expect(fixtureState.sessionRead).toEqual([]);
});

it("does not replace stable titles on polls but accepts late title changes at the same revision", async () => {
  await mountWindow({ sessions: [{ threadId: "task", state: "running", title: "Sketch" }] }, [], { mainSessionsOnly: true });
  const title = document.querySelector(".session-copy strong");
  const text = title.firstChild;
  await advance(1500);
  expect(title.firstChild === text).toBe(true);
  fixtureState.activity.sessions[0].title = "Artwork";
  await advance(1500);
  expect(title.textContent).toBe("Artwork");
});

it("only counts down the front completion and gives the next card its own lifetime", async () => {
  const sessions = Array.from({ length: 2 }, (_, index) => ({
    threadId: `below-pet-${index + 1}`, title: `Completed task ${index + 1}`, project: "extensions",
    harness: { id: "codex", name: "Codex" }, state: "running", updatedAt: index + 4,
  }));
  await mountWindow({ sessions });
  const toast = document.querySelector(".completion-toast");

  fixtureState.activity = {
    ...fixtureState.activity,
    revision: 6,
    running: 0,
    sessions: sessions.map((session) => ({ ...session, state: "completed", updatedAt: 6 })),
    notifications: sessions.map((session, index) => ({
      threadId: session.threadId, key: `below-pet-${index + 1}`, kind: "completed", revision: 5 + index,
    })),
  };
  await advance(1500);

  const cards = [...toast.querySelectorAll(".completion-toast-card")];
  expect(cards.map((card) => card.dataset.counting)).toEqual(["true", "false"]);
  await advance(4970);
  expect(cards[0].isConnected).toBe(false);
  expect(cards[1].dataset.depth).toBe("0");
  expect(cards[1].dataset.counting).toBe("true");
  await advance(4700);
  expect(cards[1].classList.contains("is-exiting")).toBe(false);
  await advance(270);
  expect(toast.hidden).toBe(true);
});

it("collapses after the native window loses focus and clears timers on pagehide", async () => {
  const companion = await mountWindow();
  const panel = document.querySelector(".session-panel");
  dispatch(companion, "pointerenter", { pointerType: "mouse" });
  await advance(220);
  expect(panel.hidden).toBe(false);

  dom.window.dispatchEvent(new dom.window.Event("blur"));
  await advance(371);
  expect(panel.hidden).toBe(true);

  dispatch(companion, "pointerenter", { pointerType: "mouse" });
  dom.window.dispatchEvent(new dom.window.Event("pagehide"));
  await advance(500);
  expect(panel.hidden).toBe(true);
});

it("uses Desktop read state for completed cards without suppressing the completion toast and keeps empty project copy clean", async () => {
  const session = { threadId: "desktop-read", title: "Desktop read task", project: "", harness: { id: "codex", name: "Codex" }, state: "running", updatedAt: 1 };
  const companion = await mountWindow({ sessions: [session] });
  dispatch(companion, "pointerenter", { pointerType: "mouse" });
  await advance(220);
  const card = document.querySelector('.session-card[data-thread-id="desktop-read"]');
  expect(card.querySelector(".session-copy small").textContent).toBe("Codex");
  expect(card.querySelector(".session").getAttribute("aria-label")).not.toContain(" ·  · ");

  fixtureState.activity = {
    ...fixtureState.activity,
    revision: 5,
    running: 0,
    sessions: [{ ...session, state: "completed", updatedAt: 5 }],
    notifications: [{ threadId: session.threadId, key: "desktop-read-completion", kind: "completed", revision: 5 }],
  };
  fixtureState.desktopUnread = [[session.threadId, false]];
  await advance(1500);
  expect(document.querySelector('.completed-entry[data-thread-id="desktop-read"]')).toBeNull();
  expect(document.querySelector('.completion-toast-card[data-thread-id="desktop-read"]')).not.toBeNull();
});

it("does not keep delaying collapse while the pointer moves outside the companion", async () => {
  const companion = await mountWindow();
  const panel = document.querySelector(".session-panel");
  dispatch(companion, "pointerenter", { pointerType: "mouse" });
  await advance(220);
  expect(panel.hidden).toBe(false);
  dispatch(companion, "pointerleave");
  for (let elapsed = 0; elapsed < 400; elapsed += 50) {
    dispatch(document.body, "pointermove", { pointerType: "mouse" });
    await advance(50);
  }
  expect(panel.hidden).toBe(true);
});

for (const expand of [false,true]) it("freezes the completed group at click, ignores repeated clicks and keeps later entries, expanded="+expand, async()=>{
 const row=(threadId,state="completed")=>({threadId,state,title:"",project:"demo",updatedAt:1});
 const event=(threadId,revision)=>({threadId,kind:"completed",key:"e"+revision,revision});
 await mountWindow({sessions:[row("other","running"),row("a"),row("b")],notifications:[event("a",1),event("b",2)]});
 const check=document.querySelector(".completed-check"),toggle=document.querySelector(".completed-toggle");
 expect(check.tagName).toBe("BUTTON");expect(toggle.contains(check)).toBe(false);
 if(expand)toggle.click();
 expect(toggle.getAttribute("aria-expanded")).toBe(String(expand));
 let release;const held=new Promise(resolve=>{release=resolve});
 fetchMock.mockImplementationOnce(async(resource,options)=>{
  expect(resource).toBe("action");const request=JSON.parse(options.body);openedActions.push(request);
  await held;
  fixtureState.activity.notifications=fixtureState.activity.notifications.filter(n=>!request.revisions.includes(n.revision));
  return new Response(null,{status:204});
 });
 check.click();check.click();
 expect(openedActions).toEqual([{type:"read-completed",epoch:"hover-test",revisions:[1,2]}]);
 fixtureState.activity.sessions.push(row("later"));fixtureState.activity.notifications.push(event("later",5));fixtureState.activity.revision=5;
 release();await advance(30);
 expect(toggle.textContent).toContain("Completed · 1");expect(toggle.getAttribute("aria-expanded")).toBe(String(expand));
 expect(document.querySelector(".completed-entry").dataset.threadId).toBe("later");
 expect(document.querySelector(".session-card").dataset.threadId).toBe("other");
});

it("renames the card and its live toast in place even with an unchanged activity revision",async()=>{
 const session={threadId:"late",state:"running",title:"Untitled session",project:"demo",updatedAt:1};
 await mountWindow({sessions:[session]});
 const name=()=>document.querySelector(".session-copy strong")?.textContent;
 const original=name();expect(original).toMatch(/^Task /);
 session.state="completed";fixtureState.activity.running=0;fixtureState.activity.revision=5;
 fixtureState.activity.notifications=[{kind:"completed",key:"one",threadId:"late",revision:5}];
 await advance(1501);
 const toast=document.querySelector(".completion-name");expect(toast.textContent).toBe(original);
 for(const title of ["New title","Renamed"]){session.title=title;await advance(1500);expect(name()).toBe(title);expect(toast.textContent).toBe(title);expect(document.querySelectorAll(".completion-name")).toHaveLength(1)}
 document.querySelector(".completed-entry .session").click();await advance(10);expect(openedActions[0].threadId).toBe("late");
});
