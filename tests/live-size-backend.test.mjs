import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { activate } from "../backend/index.mjs";
import { createSizePreview } from "../backend/size-preview.mjs";

const cleanup = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const close of cleanup.splice(0).reverse()) await close();
});
const request = (sequence, size, committedRevision = 0, id = "slider-one") => ({
  id,
  sequence,
  size,
  committedRevision,
});
const fixture = async () => {
  const parent = path.resolve(tmpdir());
  const directory = await mkdtemp(path.join(parent, "pet-live-size-"));
  cleanup.push(async () => {
    expect(path.dirname(path.resolve(directory))).toBe(parent);
    expect(path.basename(directory)).toMatch(/^pet-live-size-/u);
    await rm(directory, { recursive: true, force: true });
  });
  const handlers = new Map();
  let settings = { size: 192 };
  let url;
  const writeSettings = vi.fn(async (next) => {
    settings = next;
    return next;
  });
  cleanup.push(await activate({
    extensionDir: path.resolve("."),
    dataDir: directory,
    readSettings: async () => settings,
    writeSettings,
    activity: {
      read: async () => ({
        epoch: "size", revision: 0, running: 0, waiting: 0,
        sessions: [], notifications: [],
      }),
    },
    windows: {
      available: true,
      open: async (options) => { url = options.url; },
      close: async () => {},
    },
    handle: (name, handler) => handlers.set(name, handler),
  }));
  await expect.poll(() => url).toBeTruthy();
  const state = async () => (await fetch(new URL("state", url))).json();
  return { handlers, writeSettings, state, url, settings: () => settings };
};

it("pushes floating-window size without writes and persists the release only once", async () => {
  const fixtureState = await fixture();
  const { handlers, writeSettings, state, url } = fixtureState;
  const abort = new AbortController();
  cleanup.push(() => abort.abort());
  const stream = await fetch(new URL("events", url), { signal: abort.signal });
  expect(stream.headers.get("content-type")).toContain("text/event-stream");
  const reader = stream.body.getReader();
  await reader.read();
  const nextEvent = reader.read();
  await handlers.get("previewSize")(request(1, 232));
  expect(new TextDecoder().decode((await nextEvent).value)).toContain('"size":232');
  expect((await state()).settings.size).toBe(232);
  expect(writeSettings).not.toHaveBeenCalled();
  await new Promise((resolve) => setTimeout(resolve, 1600));
  expect((await state()).settings.size).toBe(232);
  const sizeRequest = request(2, 248);
  await handlers.get("configure")({ size: 248, sizeRequest });
  await handlers.get("configure")({ size: 248, sizeRequest });
  expect(writeSettings).toHaveBeenCalledTimes(1);
  expect(fixtureState.settings().size).toBe(248);
  await handlers.get("previewSize")(request(1, 120));
  await handlers.get("previewSize")(request(1, 124, 0, "other-slider"));
  await handlers.get("configure")({
    size: 120,
    sizeRequest: request(2, 120, 0, "other-slider"),
  });
  expect((await state()).settings.size).toBe(248);
  expect(writeSettings).toHaveBeenCalledTimes(1);
  await handlers.get("previewSize")(request(3, 216, 1));
  expect((await state()).settings.size).toBe(216);
  await handlers.get("previewSize")(request(4, null, 1));
  expect((await state()).settings.size).toBe(248);
  abort.abort();
});

it("validates previews and preserves loopback origin, token, body and asset boundaries", async () => {
  const { handlers, url, writeSettings } = await fixture();
  for (const size of [119, 261, 120.5, "200", undefined])
    await expect(handlers.get("previewSize")(request(1, size))).rejects.toThrow(/size/iu);
  for (const size of [120, 260])
    expect((await handlers.get("previewSize")(request(size, size))).size).toBe(size);
  expect(writeSettings).not.toHaveBeenCalled();
  expect((await fetch(new URL("events", url), {
    headers: { origin: "https://outside.invalid" },
  })).status).toBe(403);
  expect((await fetch(new URL("/wrong/events", url))).status).toBe(404);
  expect((await fetch(new URL("backend/size-preview.mjs", url))).status).toBe(404);
  expect((await fetch(new URL("shared/size-slider.mjs", url))).status).toBe(200);
  expect((await fetch(new URL("action", url), {
    method: "POST",
    headers: { "content-type": "application/json", origin: "https://outside.invalid" },
    body: JSON.stringify({ type: "preview-size", ...request(300, 200) }),
  })).status).toBe(403);
  expect((await fetch(new URL("action", url), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ oversized: " ".repeat(5000) }),
  })).status).toBe(413);
  const result = await fetch(new URL("action", url), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ type: "preview-size", ...request(301, 208) }),
  });
  expect(await result.json()).toMatchObject({ size: 208, committedSize: 192 });
});

it("expires and disposes previews and rejects delayed sequence or revision requests", async () => {
  vi.useFakeTimers();
  const publish = vi.fn();
  let committedSize = 192;
  const preview = createSizePreview({ readSize: () => committedSize, publish, expiry: 500 });
  preview.preview(request(1, 232));
  await vi.advanceTimersByTimeAsync(500);
  expect(preview.state().size).toBe(192);
  preview.preview(request(3, 240));
  preview.preview(request(2, 120));
  expect(preview.state().size).toBe(240);
  preview.claim(request(4, 248));
  committedSize = 248;
  preview.committed();
  preview.preview(request(3, 120));
  preview.preview(request(1, 120, 0, "other"));
  expect(preview.state().size).toBe(248);
  preview.preview(request(5, 200, 1));
  preview.dispose();
  expect(preview.state().size).toBe(248);
  expect(vi.getTimerCount()).toBe(0);
  const count = publish.mock.calls.length;
  await vi.advanceTimersByTimeAsync(1000);
  expect(publish).toHaveBeenCalledTimes(count);
});

it("clears a stale preview when saved settings change outside the slider", () => {
  vi.useFakeTimers();
  let committedSize = 192;
  const publish = vi.fn();
  const preview = createSizePreview({ readSize: () => committedSize, publish });
  preview.preview(request(1, 240));
  committedSize = 156;
  preview.refreshed();
  expect(preview.state()).toMatchObject({
    size: 156, committedSize: 156, committedRevision: 1,
  });
  expect(publish).toHaveBeenLastCalledWith(expect.objectContaining({ size: 156 }));
  expect(vi.getTimerCount()).toBe(0);
  preview.dispose();
});
