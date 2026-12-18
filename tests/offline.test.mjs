import { expect, it, vi } from "vitest";
import { mkdtemp, readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createLibrary } from "../backend/library.mjs";
import { createImports } from "../backend/imports.mjs";
import { createAlerts } from "../backend/alerts.mjs";
import { activate } from "../backend/index.mjs";
import { makeZip, pngAtlas } from "./fixtures/archive.mjs";
const dir = () => mkdtemp(path.join(tmpdir(), "local-pet-"));
const id = "00000000-0000-4000-8000-000000000001",
  child = id.slice(0, -1) + "2",
  grand = id.slice(0, -1) + "3";
const prefs = {
  strictRoots: true,
  rootLinks: [id, child, grand].map((x) => "thread://" + x + "?hostId=local").join(" "),
};
const tree = [{ treeComplete: true, parents: { [child]: id, [grand]: child } }];
for (const kind of ["completed", "failed", "approval", "question"])
  it("strict and status-only " + kind, () => {
    const events = [id, child, grand, "unknown", id].map((threadId, i) => ({
      threadId,
      key: "x",
      kind,
      revision: i + 1,
    }));
    const snap = { sessions: [], notifications: events, epoch: "a", running: 3, waiting: 1 };
    const filter = createAlerts();
    expect(filter(snap, prefs, tree).notifications).toEqual([events[0]]);
    expect(filter({ ...snap, notifications: [events[4]] }, prefs, tree).notifications).toHaveLength(0);
    expect(createAlerts()(snap, prefs, []).notifications).toHaveLength(0);
    expect(createAlerts()(snap, prefs, [{ ...tree[0], treeComplete: false }]).notifications).toHaveLength(0);
    expect(
      createAlerts()({ ...snap, sessions: [{ threadId: id, source: { subAgent: {} } }] }, prefs, tree)
        .notifications,
    ).toHaveLength(0);
    const status = createAlerts()(snap, { statusOnly: true }, tree);
    expect(status.notifications).toHaveLength(0);
    expect(status.running).toBe(3);
  });
for (const version of [1, 2])
  it("offline preview, cancel, confirm and restart v" + version, async () => {
    const folder = await dir(),
      library = await createLibrary(folder),
      op = createImports(library);
    expect(library.list()).toHaveLength(1);
    const img = pngAtlas(version);
    const zip = makeZip([
      {
        name: "pet.json",
        data: JSON.stringify({ displayName: "Demo", spritesheetPath: "atlas.png", license: "Demo only" }),
      },
      { name: "atlas.png", data: img },
      { name: "LICENSE", data: "test terms" },
    ]);
    for (const cancel of [true, false]) {
      const id = await op("beginImport", { size: zip.length });
      await expect(op("confirmImport", { id })).rejects.toThrow();
      let offset = 0;
      while (offset < zip.length)
        offset = await op("appendImport", {
          id,
          offset,
          data: zip.subarray(offset, offset + 1024).toString("base64"),
        });
      const info = await op("previewImport", { id });
      expect(info.bytes).toBe(img.length);
      expect(Buffer.from(await op("importImage", { id, offset: 0 }), "base64")).toEqual(img);
      expect(await readdir(path.join(folder, "pets"))).toEqual([]);
      if (cancel) await op("cancelImport", { id });
      else {
        const key = await op("confirmImport", { id });
        const reload = await createLibrary(folder);
        expect(reload.get(key).name).toBe("Demo");
        expect(reload.get(key).licenses[0].text).toBe("test terms");
        expect(reload.list()).toHaveLength(2);
      }
    }
  });
it("invalid import does not write", async () => {
  const folder = await dir(),
    op = createImports(await createLibrary(folder));
  await expect(op("beginImport", { size: 17 * 1024 * 1024 })).rejects.toThrow();
  const id = await op("beginImport", { size: 3 });
  await op("appendImport", { id, offset: 0, data: "YWJj" });
  await expect(op("previewImport", { id })).rejects.toThrow();
  expect(await readdir(path.join(folder, "pets"))).toEqual([]);
});
it("no external calls, bookmarks only, fallback without rewriting old selection", async () => {
  const net = vi.spyOn(globalThis, "fetch").mockRejectedValue(Error("no network"));
  const handlers = {};
  let settings = { selectedKey: "builtin:codexhost-otter-maid", desktopVisible: false, sessionRead: [] };
  let stop;
  try {
    stop = await activate({
      extensionId: "pet-companion-focus",
      extensionDir: path.resolve("."),
      dataDir: await dir(),
      readSettings: async () => settings,
      writeSettings: async (s) => (settings = s),
      handle: (k, v) => (handlers[k] = v),
      activity: {
        read: async () => ({
          epoch: "x",
          sessions: [],
          running: 0,
          waiting: 0,
          revision: 0,
          notifications: [],
        }),
      },
    });
    for (const k of ["search", "markets", "install", "preview"]) expect(handlers[k]).toBeUndefined();
    expect(handlers.status().selected.renderer).toBe("otter");
    expect(settings.selectedKey).toContain("maid");
    await handlers.configure({
      sources: ["https://example.invalid/pets"],
      strictRoots: true,
      statusOnly: true,
      rootLinks: prefs.rootLinks,
    });
    expect(settings.sources).toHaveLength(1);
    for (const bad of [
      "http://example.invalid",
      "file:///x",
      "https://user@example.invalid",
      "https://example.invalid/?x=1",
    ])
      await expect(handlers.configure({ sources: [bad] })).rejects.toThrow();
    expect(net).not.toHaveBeenCalled();
  } finally {
    await stop?.();
    net.mockRestore();
  }
});
it("stale tree stays silent and recovery never replays it", () => {
  const project = createAlerts(),
    s = {
      epoch: "a",
      sessions: [],
      notifications: [{ threadId: id, key: "t", kind: "failed", revision: 1 }],
    };
  expect(project(s, prefs, [{ ...tree[0], at: Date.now() - 91000 }]).notifications).toHaveLength(0);
  expect(project(s, prefs, tree).notifications).toHaveLength(0);
  expect(
    project({ ...s, notifications: [{ ...s.notifications[0], key: "u", revision: 2 }] }, prefs, tree)
      .notifications,
  ).toHaveLength(1);
});
