import { JSDOM } from "jsdom";
import { afterEach, expect, it, vi } from "vitest";
import { createSizeSlider } from "../shared/size-slider.mjs";

let dom;
afterEach(() => {
  vi.useRealTimers();
  dom?.window.close();
});

it("coalesces dragging, protects drafts from polling and commits once on release", async () => {
  vi.useFakeTimers();
  dom = new JSDOM('<input type="range" min="120" max="260"><output></output>');
  const input = dom.window.document.querySelector("input");
  const output = dom.window.document.querySelector("output");
  const controller = new dom.window.AbortController();
  const previews = [];
  const commits = [];
  let resolveCommit;
  const slider = createSizeSlider({
    input, output, signal: controller.signal,
    preview: async (request) => {
      previews.push(request);
      return {
        size: request.size ?? 192, committedSize: 192,
        revision: previews.length, committedRevision: 0,
      };
    },
    commit: (size, request) => new Promise((resolve) => {
      commits.push({ size, request });
      resolveCommit = () => resolve({
        size, committedSize: size, revision: 10, committedRevision: 1,
      });
    }),
  });
  slider.accept({ size: 192, committedSize: 192, revision: 0, committedRevision: 0 });
  for (const size of [196, 208, 224]) {
    input.value = String(size);
    input.dispatchEvent(new dom.window.Event("input"));
  }
  slider.accept({ size: 192, committedSize: 192, revision: 0, committedRevision: 0 });
  expect(input.value).toBe("224");
  expect(output.textContent).toBe("224px");
  await vi.advanceTimersByTimeAsync(40);
  expect(previews).toHaveLength(1);
  expect(previews[0].size).toBe(224);
  slider.accept({ size: 196, committedSize: 192, revision: 1, committedRevision: 0 });
  expect(input.value).toBe("224");
  input.dispatchEvent(new dom.window.Event("change"));
  await vi.advanceTimersByTimeAsync(0);
  expect(commits).toHaveLength(1);
  expect(commits[0].size).toBe(224);
  resolveCommit();
  await vi.advanceTimersByTimeAsync(0);
  expect(input.value).toBe("224");
  expect(commits).toHaveLength(1);
  controller.abort();
});

it("bounds in-flight previews, preserves a newer draft across a save and cancels failed saves", async () => {
  vi.useFakeTimers();
  dom = new JSDOM('<input type="range" min="120" max="260"><output></output>');
  const input = dom.window.document.querySelector("input");
  const output = dom.window.document.querySelector("output");
  const controller = new dom.window.AbortController();
  let finishPreview;
  let finishCommit;
  let revision = 0;
  let committedSize = 192;
  const current = (size) => ({
    size, committedSize, revision: ++revision,
    committedRevision: committedSize === 192 ? 0 : 1,
  });
  const preview = vi.fn((request) => request.size === null
    ? Promise.resolve(current(committedSize))
    : new Promise((resolve) => { finishPreview = () => resolve(current(request.size)); }));
  const commit = vi.fn((size) => new Promise((resolve) => {
    finishCommit = () => {
      committedSize = size;
      resolve(current(size));
    };
  }));
  const onError = vi.fn();
  const slider = createSizeSlider({
    input, output, signal: controller.signal, preview, commit, onError,
  });
  slider.accept(current(192));
  const move = (size, event = "input") => {
    input.value = String(size);
    input.dispatchEvent(new dom.window.Event(event));
  };
  move(208);
  await vi.advanceTimersByTimeAsync(40);
  for (const size of [216, 224, 232]) {
    move(size);
    await vi.advanceTimersByTimeAsync(40);
  }
  expect(preview).toHaveBeenCalledTimes(1);
  finishPreview();
  await vi.advanceTimersByTimeAsync(0);
  expect(preview).toHaveBeenCalledTimes(2);
  expect(preview.mock.calls[1][0].size).toBe(232);
  move(232, "change");
  finishPreview();
  await vi.advanceTimersByTimeAsync(0);
  expect(commit).toHaveBeenCalledTimes(1);
  move(248);
  finishCommit();
  await vi.advanceTimersByTimeAsync(0);
  expect(input.value).toBe("248");
  expect(output.textContent).toBe("248px");
  commit.mockRejectedValueOnce(new Error("save unavailable"));
  move(248, "change");
  await vi.advanceTimersByTimeAsync(0);
  expect(onError).toHaveBeenCalledTimes(1);
  expect(preview).toHaveBeenLastCalledWith(expect.objectContaining({ size: null }));
  expect(input.value).toBe("232");
  slider.dispose();
  controller.abort();
  expect(vi.getTimerCount()).toBe(0);
});

it("keeps a released save behind a preview alive during disposal without retaining timers", async () => {
  vi.useFakeTimers();
  dom = new JSDOM('<input type="range" min="120" max="260"><output></output>');
  const input = dom.window.document.querySelector("input");
  const controller = new dom.window.AbortController();
  const state = { size: 192, committedSize: 192, revision: 0, committedRevision: 0 };
  const preview = vi.fn((request) => request.size === null
    ? Promise.resolve({ ...state, size: 240, committedSize: 240, revision: 2, committedRevision: 1 })
    : new Promise(() => {}));
  const commit = vi.fn(async (size) => ({
    ...state, size, committedSize: size, revision: 1, committedRevision: 1,
  }));
  const slider = createSizeSlider({
    input, output: dom.window.document.querySelector("output"),
    signal: controller.signal, preview, commit,
  });
  slider.accept(state);
  input.value = "240";
  input.dispatchEvent(new dom.window.Event("input"));
  await vi.advanceTimersByTimeAsync(40);
  input.dispatchEvent(new dom.window.Event("change"));
  controller.abort();
  await vi.advanceTimersByTimeAsync(0);
  expect(commit).toHaveBeenCalledTimes(1);
  expect(commit).toHaveBeenCalledWith(240, expect.objectContaining({ sequence: 2 }));
  expect(preview).toHaveBeenLastCalledWith(expect.objectContaining({
    size: null, sequence: 3, committedRevision: 1,
  }));
  expect(vi.getTimerCount()).toBe(0);
});

it("cancels preview timers on abort and sends a transient clear", async () => {
  vi.useFakeTimers();
  dom = new JSDOM('<input type="range" min="120" max="260"><output></output>');
  const input = dom.window.document.querySelector("input");
  const controller = new dom.window.AbortController();
  const preview = vi.fn(async (request) => ({
    size: request.size ?? 192, committedSize: 192, revision: 1, committedRevision: 0,
  }));
  createSizeSlider({
    input, output: dom.window.document.querySelector("output"),
    signal: controller.signal, preview, commit: vi.fn(),
  });
  input.value = "236";
  input.dispatchEvent(new dom.window.Event("input"));
  controller.abort();
  await Promise.resolve();
  expect(preview).toHaveBeenCalledWith(expect.objectContaining({ size: null }));
  await vi.advanceTimersByTimeAsync(20000);
  expect(preview).toHaveBeenCalledTimes(1);
});
