import { JSDOM } from "jsdom";
import { afterEach, expect, it, vi } from "vitest";
import { mount } from "../page/index.mjs";

let dom;
const cleanup = [];
afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
  dom?.window.close();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
const setup = () => {
  vi.useFakeTimers();
  dom = new JSDOM('<main id="pet"></main>', { url: "http://127.0.0.1:4000/token/" });
  vi.stubGlobal("window", dom.window);
  vi.stubGlobal("document", dom.window.document);
  vi.stubGlobal("navigator", dom.window.navigator);
  vi.stubGlobal("AbortController", dom.window.AbortController);
  vi.stubGlobal("sessionStorage", dom.window.sessionStorage);
  return dom.window.document.querySelector("main");
};
const activity = {
  epoch: "ui", revision: 0, running: 0, waiting: 0, sessions: [], notifications: [],
};
const initial = () => ({
  selected: null, pets: [], job: null, windowError: "", activity,
  settings: { size: 192 }, capabilities: { windows: true },
  sizeState: { size: 192, committedSize: 192, revision: 0, committedRevision: 0 },
});
const move = (root, size, event = "input") => {
  const input = root.querySelector(".size");
  input.value = String(size);
  input.dispatchEvent(new dom.window.Event(event));
};

it("management slider previews the backend, protects drafts and saves once on release", async () => {
  const root = setup();
  const host = new AbortController();
  let state = initial();
  let resolveCommit;
  const invoke = vi.fn(async (method, input) => {
    if (method === "status") return structuredClone(state);
    if (method === "search") return { pets: [], hasMore: false };
    if (method === "previewSize") {
      state.sizeState = {
        ...state.sizeState,
        size: input.size ?? state.sizeState.committedSize,
        revision: state.sizeState.revision + 1,
      };
      return state.sizeState;
    }
    if (method === "configure") return new Promise((resolve) => {
      resolveCommit = () => {
        state = {
          ...state,
          sizeState: { size: input.size, committedSize: input.size, revision: 5, committedRevision: 1 },
        };
        resolve(state);
      };
    });
  });
  cleanup.push(mount(root, { locale: "en", signal: host.signal, backend: { invoke } }));
  await vi.advanceTimersByTimeAsync(0);
  for (const size of [204, 224, 244]) move(root, size);
  expect(root.querySelector(".size-value").textContent).toBe("244px");
  await vi.advanceTimersByTimeAsync(40);
  expect(invoke.mock.calls.filter(([method]) => method === "previewSize")).toHaveLength(1);
  expect(invoke.mock.calls.find(([method]) => method === "previewSize")[1].size).toBe(244);
  state = initial();
  await vi.advanceTimersByTimeAsync(2500);
  expect(root.querySelector(".size").value).toBe("244");
  expect(root.querySelector(".size-value").textContent).toBe("244px");
  move(root, 244, "change");
  await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(2500);
  expect(root.querySelector(".size").value).toBe("244");
  expect(invoke.mock.calls.filter(([method]) => method === "configure")).toHaveLength(1);
  resolveCommit();
  await vi.advanceTimersByTimeAsync(0);
  state = initial();
  await vi.advanceTimersByTimeAsync(2500);
  expect(root.querySelector(".size").value).toBe("244");
  expect(root.querySelector(".size-value").textContent).toBe("244px");
});

it("floating slider renders live size, consumes push, reconnects and disposes its stream", async () => {
  const root = setup();
  const observers = [];
  vi.stubGlobal("ResizeObserver", class {
    observe = vi.fn();
    disconnect = vi.fn();
    constructor() { observers.push(this); }
  });
  let stream;
  vi.stubGlobal("EventSource", class {
    close = vi.fn();
    constructor(url) { this.url = url; stream = this; }
  });
  let state = initial();
  const writes = [];
  const previews = [];
  const fetchMock = vi.fn(async (resource, options) => {
    if (resource === "state") return Response.json(state);
    const input = JSON.parse(options.body);
    if (input.type === "preview-size") {
      previews.push(input);
      state.sizeState = {
        ...state.sizeState,
        size: input.size ?? state.sizeState.committedSize,
        revision: state.sizeState.revision + 1,
      };
    } else {
      writes.push(input.values.size);
      state.sizeState = {
        size: input.values.size, committedSize: input.values.size,
        revision: state.sizeState.revision + 1, committedRevision: 1,
      };
    }
    return Response.json(state.sizeState);
  });
  vi.stubGlobal("fetch", fetchMock);
  vi.resetModules();
  await import("../window/index.mjs");
  cleanup.push(() => dom.window.dispatchEvent(new dom.window.Event("pagehide")));
  await vi.advanceTimersByTimeAsync(0);
  expect(stream.url).toBe("events");
  stream.onmessage({ data: JSON.stringify({
    type: "size", size: 208, committedSize: 192, revision: 1, committedRevision: 0,
  }) });
  expect(root.style.getPropertyValue("--pet-size")).toBe("208px");
  move(root, 224);
  move(root, 248);
  expect(root.style.getPropertyValue("--pet-size")).toBe("248px");
  await vi.advanceTimersByTimeAsync(40);
  expect(previews).toHaveLength(1);
  expect(writes).toHaveLength(0);
  state = initial();
  stream.onopen();
  await vi.advanceTimersByTimeAsync(1500);
  expect(root.style.getPropertyValue("--pet-size")).toBe("248px");
  move(root, 248, "change");
  await vi.advanceTimersByTimeAsync(0);
  expect(writes).toEqual([248]);
  stream.onmessage({ data: JSON.stringify({
    type: "size", size: 192, committedSize: 192, revision: 0, committedRevision: 0,
  }) });
  expect(root.style.getPropertyValue("--pet-size")).toBe("248px");
  dom.window.dispatchEvent(new dom.window.Event("pagehide"));
  expect(stream.close).toHaveBeenCalledTimes(1);
  expect(observers[0].disconnect).toHaveBeenCalledTimes(1);
  const calls = fetchMock.mock.calls.length;
  await vi.advanceTimersByTimeAsync(20000);
  expect(fetchMock).toHaveBeenCalledTimes(calls);
});
