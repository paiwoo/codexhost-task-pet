import { JSDOM } from "jsdom";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { sidebarTitles } from "../web/index.mjs";
import { expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { activate } from "../backend/index.mjs";
import { activate as activateWeb } from "../web/index.mjs";

it("uses public display titles across rapid switches and renames, without consuming alerts", async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "pet-title-"));
  const handlers = {};
  let url;
  const writeSettings = vi.fn();
  const ids = ["one", "two", "three", "four"];
  const activity = {
    epoch: "fake",
    revision: 4,
    running: 1,
    waiting: 0,
    sessions: ids.map((threadId, i) => ({
      threadId,
      title: i === 3 ? "Stored" : i === 2 ? "未命名会话" : "",
      state: i ? "completed" : "running",
      project: "Demo",
      updatedAt: 100,
    })),
    notifications: ids
      .slice(1)
      .map((threadId, i) => ({ threadId, kind: "completed", key: threadId, revision: i + 1 })),
  };
  const stop = await activate({
    dataDir,
    extensionDir: path.resolve("."),
    extensionId: "pet-companion-focus",
    activity: { read: async () => activity },
    handle: (k, v) => (handlers[k] = v),
    readSettings: async () => ({ mainSessionsOnly: true }),
    writeSettings,
    windows: {
      available: true,
      open: async (w) => {
        url = w.url;
      },
      close: async () => {},
    },
  });
  let close;
  try {
    await vi.waitFor(() => expect(url).toBeTruthy());
    const before = handlers.status().activity.notifications;
    expect(handlers.pollOpen({ requestTitles: true }).titleIds).toEqual(["one", "two", "three"]);
    handlers.sidebarTitles([
      ["two", "未打开的左栏标题"],
      ["four", "错误标题"],
      ["ghost", "禁止添加"],
    ]);
    expect(handlers.status().activity.sessions.map((s) => s.title)).toEqual([
      "",
      "未打开的左栏标题",
      "未命名会话",
      "Stored",
    ]);
    expect(handlers.status().activity.notifications).toEqual(before);
    let change;
    const session = (id, title) => ({
      id,
      title,
      isRemote: false,
      isBlank: false,
      cwd: "/tmp/Demo",
      running: false,
    });
    const sent = [];
    close = activateWeb({
      session: {
        getActive: () => session("one", "片尾校对"),
        onChange: (fn) => {
          change = fn;
        },
      },
      backend: {
        invoke: (k, v) => {
          sent.push(v);
          return handlers[k](v);
        },
      },
    });
    change(session("two", "字幕检查"));
    change(session("three", "音轨复核"));
    change(session("four", "Old"));
    change(null);
    const windowState = async () => (await (await fetch(new URL("state", url))).json()).activity;
    await vi.waitFor(async () =>
      expect((await windowState()).sessions.map((s) => s.title)).toEqual([
        "片尾校对",
        "字幕检查",
        "音轨复核",
        "Stored",
      ]),
    );
    change(session("three", "更新音轨"));
    await vi.waitFor(() => expect(handlers.status().activity.sessions[2].title).toBe("更新音轨"));
    change(session("one", "片尾校对"));
    await vi.waitFor(() => expect(sent.at(-1).activeThreadId).toBe("one"));
    const result = await windowState();
    expect(result.sessions.map((s) => s.title)).toEqual(["片尾校对", "字幕检查", "更新音轨", "Stored"]);
    expect(result.notifications).toEqual(activity.notifications);
    expect(writeSettings).not.toHaveBeenCalled();
    expect(activity.sessions[0].title).toBe("");
    expect(JSON.stringify(sent)).not.toContain("/tmp/Demo");
    await handlers.syncWeb({
      clientId: "x",
      nodes: { two: { status: "idle", title: "正式标题", updatedAtMs: 101000 } },
    });
    expect(handlers.status().activity.sessions[1].title).toBe("正式标题");
  } finally {
    close?.();
    await stop();
    await rm(dataDir, { recursive: true, force: true });
  }
});

it("does not forward blank, remote, unknown-source or placeholder names or message bodies", async () => {
  vi.useFakeTimers();
  let change;
  const invoke = vi.fn();
  const close = activateWeb({
    session: {
      getActive: () => null,
      onChange: (fn) => {
        change = fn;
      },
    },
    backend: { invoke },
  });
  try {
    for (const record of [
      { isRemote: true },
      { isBlank: true },
      { isRemote: undefined },
      { title: "Untitled session" },
      { title: "one" },
    ])
      change({ id: "one", isRemote: false, title: "secret", ...record });
    change({ id: "two", isRemote: false, title: "Public", preview: "secret" });
    await vi.advanceTimersByTimeAsync(120);
    const payload = invoke.mock.calls[0][1];
    expect(payload.displayTitles).toEqual([["two", "Public"]]);
    expect(JSON.stringify(payload)).not.toContain("secret");
  } finally {
    close();
    vi.useRealTimers();
  }
});

const fixture = () =>
  new JSDOM('<aside data-cx-region="sidebar"></aside><main data-cx-region="conversation"></main>');
function insert(doc, key, title, root = doc.querySelector("aside")) {
  const row = doc.createElement("div");
  row.dataset.rowKey = key;
  row.dataset.threadDepth = "0";
  row.innerHTML = "<span>time</span><span data-session-title><span></span></span><button>more</button>";
  row.querySelector("[data-session-title] span").textContent = title;
  root.append(row);
  return row;
}
it("picks only the exact sidebar title, ignoring unrelated, ambiguous, remote and conversation rows", () => {
  const dom = fixture();
  const d = dom.window.document;
  insert(d, "session:a", "字幕");
  insert(d, "recent:b", "剪辑");
  insert(d, "linked:g:c", "校验");
  insert(d, "session:z", "不相关");
  insert(d, "session:web-remote:a", "远端");
  insert(d, "recent:b", "冲突");
  insert(d, "session:d", "正文", d.querySelector("main"));
  insert(d, "session:e", "隐藏").hidden = true;
  expect(sidebarTitles(d, ["a", "b", "c", "d", "e"])).toEqual([
    ["a", "字幕"],
    ["c", "校验"],
  ]);
  dom.window.close();
});
it("recovers two never-opened web rows, follows rename, and does not synthesize a session change", async () => {
  const dom = fixture();
  vi.useFakeTimers();
  vi.stubGlobal("document", dom.window.document);
  Object.defineProperty(document, "hidden", { value: false });
  const a = insert(document, "session:a", "初版");
  insert(document, "recent:b", "复核");
  const send = vi.fn(async (method) =>
    method === "status"
      ? {
          titleIds: ["a", "b"],
          activity: { epoch: "demo", revision: 2, notifications: [] },
          settings: { statusOnly: true },
        }
      : null,
  );
  const stop = activateWeb({
    backend: { invoke: send },
    tabIcon: { set() {} },
    session: { getActive: () => null },
  });
  try {
    await vi.advanceTimersByTimeAsync(200);
    expect(send).toHaveBeenCalledWith("sidebarTitles", [
      ["a", "初版"],
      ["b", "复核"],
    ]);
    a.querySelector("[data-session-title] span").textContent = "新标题";
    await vi.advanceTimersByTimeAsync(5100);
    expect(send.mock.calls.filter((c) => c[0] === "sidebarTitles").map((c) => c[1][0][1])).toEqual([
      "初版",
      "新标题",
    ]);
    expect(send.mock.calls.some((c) => c[1]?.activeThreadId)).toBe(false);
  } finally {
    stop();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    dom.window.close();
  }
});
it("uses the desktop local row hook without opening a session or reading surrounding text", async () => {
  const script = await readFile("desktop/index.js", "utf8");
  vi.useFakeTimers();
  const dom = fixture();
  let desktop;
  runInNewContext(script, { define: (v) => (desktop = v), Date, setTimeout, clearTimeout });
  const d = dom.window.document;
  const element = d.createElement("div");
  element.innerHTML = "<span data-thread-title-trigger>ignore<span data-thread-title>图文排版</span></span>";
  d.body.append(element);
  const row = { element, threadId: "x", isLocal: true, isConnected: () => element.isConnected };
  const invoke = vi.fn(async (k, v) =>
    k === "pollOpen" && v.requestTitles ? { titleIds: ["x", "remote", "draft"] } : null,
  );
  const openThread = vi.fn();
  const close = desktop.activate({
    backend: { invoke },
    navigate: { openThread },
    sidebar: {
      observeRows: (fn) =>
        fn([
          row,
          { ...row, isLocal: false, threadId: "remote" },
          { ...row, draftId: "1", threadId: "draft" },
        ]),
    },
  });
  try {
    await vi.advanceTimersByTimeAsync(800);
    expect(invoke).toHaveBeenCalledWith("sidebarTitles", [["x", "图文排版"]]);
    element.querySelector("[data-thread-title]").textContent = "已改名";
    await vi.advanceTimersByTimeAsync(2600);
    expect(invoke).toHaveBeenCalledWith("sidebarTitles", [["x", "已改名"]]);
    expect(openThread).not.toHaveBeenCalled();
  } finally {
    close();
    dom.window.close();
    vi.useRealTimers();
  }
});
