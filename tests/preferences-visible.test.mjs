import { JSDOM } from "jsdom";
import { afterEach, expect, it, vi } from "vitest";
import { mount } from "../page/index.mjs";

const cleanup = [];
afterEach(() => {
  for (const dispose of cleanup.splice(0).reverse()) dispose();
  vi.unstubAllGlobals();
});

const mountPage = (locale, windows = true) => {
  const dom = new JSDOM("<main></main>", { url: "https://example.test/" });
  cleanup.push(() => dom.window.close());
  vi.stubGlobal("AbortController", dom.window.AbortController);
  vi.stubGlobal("sessionStorage", dom.window.sessionStorage);
  const signalController = new AbortController();
  const localeListeners = new Set();
  const snapshot = {
    selected: null,
    activity: { epoch: "test", revision: 0, running: 0, waiting: 0, notifications: [] },
    settings: { size: 192 },
    capabilities: { windows },
    pets: [],
    windowError: "",
  };
  const invoke = vi.fn(async (method, params) => {
    if (method === "status") return structuredClone(snapshot);
    if (method === "search") return { hasMore: false, pets: [] };
    if (method === "configure") {
      Object.assign(snapshot.settings, params);
      return structuredClone(snapshot.settings);
    }
    throw new Error(`Unexpected backend method: ${method}`);
  });
  const root = dom.window.document.querySelector("main");
  const dispose = mount(root, {
    locale,
    hostTarget: "web",
    signal: signalController.signal,
    backend: { invoke },
    onLocaleChange: (listener) => {
      localeListeners.add(listener);
      return () => localeListeners.delete(listener);
    },
  });
  cleanup.push(dispose);
  return { dom, root, invoke, localeListeners, dispose, snapshot };
};

it("passes a completion-only acknowledgement to the floating window from the standalone Web shell", async () => {
  const { root, invoke, snapshot } = mountPage("zh-CN");
  snapshot.settings.mainSessionsOnly = true;
  snapshot.activity.revision = 4;
  snapshot.activity.notifications = [
    { threadId: "done", kind: "completed", revision: 1 },
    { threadId: "need", kind: "approval", revision: 4 },
  ];
  invoke.mockImplementation(async (method, params) => {
    if (method === "search") return { pets: [], hasMore: false };
    if (method === "acknowledge" && params.completedOnly) {
      snapshot.activity.notifications = snapshot.activity.notifications.slice(1);
      return null;
    }
    return structuredClone(snapshot);
  });
  await vi.waitFor(() => expect(root.querySelector(".counts").textContent).toContain("2 条通知"));
  root.querySelector(".ack").click();
  await vi.waitFor(() => expect(root.querySelector(".counts").textContent).toContain("1 条通知"));
  expect(root.querySelector(".ack").disabled).toBe(true);
});

it.each([true, false])("acknowledges remote reminders separately from local Web markers (main=%s)", async main => {
  const { root, invoke, snapshot, dom } = mountPage("zh-CN");
  snapshot.settings.mainSessionsOnly = main;
  snapshot.activity.remoteNotifications = [{ remoteId: "a", kind: "completed" }, { remoteId: "b", kind: "question" }];
  invoke.mockImplementation(async (method, params) => {
    if (method === "acknowledge") {
      snapshot.activity.remoteNotifications = snapshot.activity.remoteNotifications.filter(item => !params.remoteIds.includes(item.remoteId));
      return null;
    }
    return structuredClone(snapshot);
  });
  await vi.waitFor(() => expect(root.querySelector(".counts").textContent).toContain("2 条通知"));
  root.querySelector(".ack").click();
  await vi.waitFor(() => expect(root.querySelector(".counts").textContent).toContain(main ? "1 条通知" : "0 条通知"));
  expect(invoke).toHaveBeenCalledWith("acknowledge", main ?
    { remoteOnly: true, remoteIds: ["a"], completedOnly: true } : { remoteOnly: true, remoteIds: ["a", "b"] });
  expect(dom.window.sessionStorage.length).toBe(0);
});

it("distinguishes status and rendering failures and clears stale warnings on recovery", async () => {
  vi.useFakeTimers();
  try {
    const { root, invoke, localeListeners } = mountPage("zh-CN");
    const warning = root.querySelector(".status-error");
    invoke.mockRejectedValueOnce(new Error("offline"));
    await vi.advanceTimersByTimeAsync(0);
    expect(warning.textContent).toContain("重新启用");
    expect(warning.textContent).not.toContain("版本");
    for (const change of localeListeners) change("en-US");
    expect(warning.textContent).toContain("re-enable");
    invoke.mockResolvedValueOnce({});
    await vi.advanceTimersByTimeAsync(2500);
    expect(warning.textContent).toContain("display");
    await vi.advanceTimersByTimeAsync(2500);
    expect(warning.hidden).toBe(true);
    expect(root.querySelector(".size-value").textContent).toBe("192px");
  } finally {
    vi.useRealTimers();
  }
});

it("renders preferences immediately below the companion with no header toggle", async () => {
  const { dom, root, invoke } = mountPage("en-US");
  const preferences = root.querySelector(".preferences");

  expect(root.querySelector(".hero button")).toBeNull();
  expect(root.querySelector(".preferences-button")).toBeNull();
  expect(preferences.hidden).toBe(false);
  expect(dom.window.getComputedStyle(preferences).display).not.toBe("none");
  expect(root.querySelector(".current").nextElementSibling).toBe(preferences);
  const collection = root.querySelector(".collection");
  expect(preferences.nextElementSibling).toBe(collection);
  expect(collection.firstElementChild).toBe(root.querySelector(".library-section"));
  expect(collection.lastElementChild).toBe(root.querySelector(".local-pets"));
  await vi.waitFor(() => expect(root.querySelector(".library-count").textContent).toMatch(/^Imported \d+ \/ 64$/));
  expect([...preferences.querySelectorAll("input")].map((input) => input.className)).toEqual([
    "status-only",
    "strict-roots",
    "desktop-visible",
    "favicon-visible",
    "hover-expand",
    "main-sessions-only",
    "show-status",
    "lock-position",
    "size",
  ]);
  expect(root.querySelector(".preferences h2").textContent).toBe("Display and alerts");
  await vi.waitFor(() => expect(root.querySelector(".size-value").textContent).toBe("192px"));
  expect(preferences.hidden).toBe(false);

  const favicon = preferences.querySelector(".favicon-visible");
  expect(favicon.checked).toBe(true);
  favicon.click();
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith("configure", { faviconNotifications: false }));
  expect(favicon.checked).toBe(false);
  const mainOnly = preferences.querySelector(".main-sessions-only");
  expect(mainOnly.checked).toBe(false);
  mainOnly.click();
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith("configure", { mainSessionsOnly: true }));
  expect(mainOnly.checked).toBe(true);
  expect(preferences.hidden).toBe(false);
});

it("preserves locale changes and unavailable-native feedback in the visible panel", async () => {
  const { root, localeListeners, dispose } = mountPage("zh-CN", false);
  const heading = root.querySelector(".preferences h2");
  expect(heading.textContent).toBe("显示与提醒");
  await vi.waitFor(() => expect(root.querySelector(".desktop-visible").disabled).toBe(true));
  expect(root.querySelector(".native-unavailable").hidden).toBe(false);

  for (const listener of localeListeners) listener("en-US");
  expect(heading.textContent).toBe("Display and alerts");
  expect(root.querySelector(".preferences").hidden).toBe(false);
  expect(root.querySelector(".desktop-visible").disabled).toBe(true);
  expect(root.querySelector(".native-unavailable").hidden).toBe(false);

  dispose();
  expect(localeListeners.size).toBe(0);
  expect(root.childElementCount).toBe(0);
});

it("has no market; confirms roots and bookmarks locally, status mode suppresses favicon", async () => {
  const { root, dom, snapshot, invoke } = mountPage("zh-CN");
  await vi.waitFor(() => expect(root.querySelector(".size-value").textContent).toBe("192px"));
  expect(root.querySelector(".market-section")).toBeNull();
  expect(root.querySelectorAll("a")).toHaveLength(0);
  root.querySelector(".strict-roots").click();
  await vi.waitFor(() => expect(root.querySelector(".root-options").hidden).toBe(false));
  expect(root.querySelector(".root-warning").textContent).toContain("列表提醒已暂停");
  const input = root.querySelector("textarea");
  input.value = "thread://00000000-0000-4000-8000-000000000001?hostId=local";
  input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  root.querySelector(".save-roots").click();
  await vi.waitFor(() => expect(snapshot.settings.rootLinks).toBe(input.value));
  root.querySelector(".status-only").click();
  await vi.waitFor(() => expect(root.querySelector(".favicon-visible").disabled).toBe(true));
  root.querySelector(".source-form input").value = "https://example.invalid/demo";
  root.querySelector(".source-form").requestSubmit();
  await vi.waitFor(() =>
    expect(root.querySelector(".source-list a")?.href).toBe("https://example.invalid/demo"),
  );
  root.querySelector(".source-list button").click();
  await vi.waitFor(() => expect(root.querySelector(".source-list a")).toBeNull());
  expect(invoke.mock.calls.every(([k]) => ["status", "configure"].includes(k))).toBe(true);
});

it("local zip preview is explicit and cancel never installs", async () => {
  const { root, dom, invoke } = mountPage("en");
  await vi.waitFor(() => expect(root.querySelector(".size-value").textContent).toBe("192px"));
  const real = invoke.getMockImplementation();
  invoke.mockImplementation(async (k, p) => {
    if (k === "beginImport") return "job";
    if (k === "appendImport") return 3;
    if (k === "previewImport") return { bytes: 3, name: "Atlas", mime: "image/png" };
    if (k === "importImage") return "YWJj";
    if (k === "cancelImport" || k === "confirmImport") return true;
    return real(k, p);
  });
  vi.stubGlobal(
    "Image",
    class {
      naturalWidth = 1536;
      naturalHeight = 1872;
      async decode() {}
    },
  );
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.stubGlobal("cancelAnimationFrame", () => {});
  dom.window.HTMLCanvasElement.prototype.getContext = () => ({
    drawImage() {},
    clearRect() {},
    getImageData() {
      return { data: new Uint8Array(4) };
    },
  });
  const input = root.querySelector(".pet-file");
  Object.defineProperty(input, "files", { value: [new Blob(["abc"])] });
  for (const action of ["cancel", "confirm"]) {
    input.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
    await vi.waitFor(() => expect(root.querySelector(".pet-preview").hidden).toBe(false));
    expect(invoke.mock.calls.some(([k]) => k === "confirmImport")).toBe(false);
    root.querySelector("." + action + "-import").click();
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith(action + "Import", { id: "job" }));
  }
});
