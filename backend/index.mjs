import { writeFileSync } from "node:fs";
import { join } from "node:path";
import {localPresentation} from "./native-visibility.mjs";
import { preferredTitle } from "../shared/session-labels.mjs";
import { hideReadCompletions, markCompleted } from "./completed-read.mjs";
import { createAlerts, readyTree } from "./alerts.mjs";
import { createRemoteNotifications } from "./remote-notifications.mjs";
import { createImports } from "./imports.mjs";
import { roots } from "../shared/roots.mjs";
import { createLibrary } from "./library.mjs";
import { createWindowServer } from "./window-server.mjs";
import { createSizePreview } from "./size-preview.mjs";
import { DEFAULT_PET_KEY, isBuiltinPetKey } from "./builtin.mjs";
import { parseSessionReadMarkers, sessionReadThrough } from "../shared/session-visibility.mjs";
import { createMainSessionView } from "./main-sessions.mjs";
import {
  combineClientSyncs,
  mergeActivityWithDesktop,
  sanitizeDesktopSync,
} from "../shared/desktop-sync.mjs";

const WINDOW_RETRY_MS = 30_000;
const EMPTY_ACTIVITY = {
  epoch: "",
  revision: 0,
  running: 0,
  waiting: 0,
  sessions: [],
  notifications: [],
};
const basePreferences = {
  selectedKey: DEFAULT_PET_KEY,
  strictRoots: false,
  statusOnly: false,
  rootLinks: "",
  sources: [],
  desktopVisible: true,
  faviconNotifications: true,
  hoverExpand: true,
  completionPopup: true,
  showStatus: true,
  lockPosition: false,
  size: 192,
};

export async function activate(ctx) {
  const defaults = { ...basePreferences, mainSessionsOnly: ctx.extensionId === "pet-companion-focus" };
  if (!ctx.activity) throw new Error("Update CodexHost to a version with extension activity services");
  const library = await createLibrary(ctx.dataDir);

  const {icon:localIcon,filter:visibility} = await localPresentation(ctx.dataDir);
  const alerts = createAlerts();
  const remote = createRemoteNotifications();
  let values = { ...defaults, ...(await ctx.readSettings()) };
  let activity = EMPTY_ACTIVITY;
  const syncSources = new Map();
  // Public display labels only. Never seed sessions, tree edges or read markers from them.
  const displayTitles = new Map();
  const rememberTitles = (pairs) => {
    if (!Array.isArray(pairs)) return;
    for (const pair of pairs.slice(-32)) {
      if (!Array.isArray(pair) || pair.length !== 2) continue;
      const [id, value] = pair;
      if (typeof id !== "string" || !id || id.length > 1024 || typeof value !== "string" || value.length > 2048) continue;
      const title = preferredTitle({ title: value });
      if (!title || title === id || title === displayTitles.get(id)) continue;
      displayTitles.delete(id);
      displayTitles.set(id, title);
      if (displayTitles.size > 256) displayTitles.delete(displayTitles.keys().next().value);
    }
  };

  let mutation = Promise.resolve();
  let windowError = "";
  let windowAttempt = 0;
  let refreshing;
  let timer;
  let nativeSeen = { epoch: "", revision: 0 };
  let windowServer;
  let sizePreview;
  let closed = false;
  let lastWindowStateKey = "";
  let openSeq = 0;
  let pendingOpen = null;
  const selected = () => library.get(values.selectedKey) ?? library.get(DEFAULT_PET_KEY);
  const describe = (pet) => {
    if (!pet) return null;
    const { manifest, licenses, downloadUrl, posterUrl, previewUrl, stripUrl, spritesheetUrl, ...publicPet } =
      pet;
    return publicPet;
  };
  const combinedSync = () => combineClientSyncs(syncSources.values());
  const mainSessions = createMainSessionView();
  const mergedActivity = (sync = combinedSync()) => {
    const merged = visibility.project(mergeActivityWithDesktop(activity, sync, {
      includeActiveParents: values.mainSessionsOnly,
    }));
    for (const row of merged.sessions) {
      const name = displayTitles.get(row.threadId);
      if (!name || row.isRemote || preferredTitle(row) || name === row.project) continue;
      row.title = name;
    }
    const filtered = hideReadCompletions(alerts(merged, values, syncSources.values()), values.completedRead);
    const local = values.mainSessionsOnly ? mainSessions.project(filtered, sync, values.sessionRead) : filtered;
    const remoteNotifications = remote.list(values);
    return remoteNotifications.length ? { ...local, remoteNotifications } : local;
  };
  const nativeActivity = () => {
    const merged = mergedActivity();
    return {
      ...merged,
      notifications: merged.notifications.filter(
        (item) => nativeSeen.epoch !== merged.epoch || item.revision > nativeSeen.revision,
      ),
    };
  };
  const windowState = () => {
    const sync = combinedSync();
    return {
      selected: describe(selected()),
      settings: { ...values, size: sizePreview?.state().size ?? values.size },
      sessionRead: [...parseSessionReadMarkers(values.sessionRead)],
      sizeState: sizePreview?.state(),
      activity: values.mainSessionsOnly ? mergedActivity(sync) : nativeActivity(),
      desktopUnread: Object.entries(sync.unread).filter(([, value]) => typeof value === "boolean"),
    };
  };
  const publishStateUpdate = () => {
    if (closed || !windowServer) return;
    const current = windowState();
    const key = JSON.stringify({
      selected: current.selected?.digest ?? "",
      settings: {
        statusOnly: current.settings.statusOnly,
        strictRoots: current.settings.strictRoots,
        desktopVisible: current.settings.desktopVisible,
        faviconNotifications: current.settings.faviconNotifications,
        hoverExpand: current.settings.hoverExpand,
        mainSessionsOnly: current.settings.mainSessionsOnly,
        completionPopup: current.settings.completionPopup,
        showStatus: current.settings.showStatus,
        lockPosition: current.settings.lockPosition,
        size: values.size,
      },
      sessionRead: current.sessionRead,
      activity: current.activity,
      desktopUnread: current.desktopUnread,
    });
    if (key === lastWindowStateKey) return;
    lastWindowStateKey = key;
    windowServer.publish({ type: "state" });
  };
  const settlePendingOpen = (ok) => {
    const current = pendingOpen;
    if (!current) return;
    pendingOpen = null;
    clearTimeout(current.timer);
    current.resolve(ok);
  };
  const shouldRouteOpenToDesktop = () => {
    const desktop = syncSources.get("desktop");
    if (!desktop?.canNavigate) return false;
    if (desktop.focused) return true;
    const hasFocusedWeb = [...syncSources.values()].some(
      (entry) => entry.source === "web" && entry.focused === true,
    );
    return !hasFocusedWeb;
  };
  const requestDesktopOpen = (threadId, timeoutMs = 1500) => {
    settlePendingOpen(false);
    return new Promise((resolve) => {
      const id = ++openSeq;
      const openTimer = setTimeout(() => {
        if (pendingOpen?.id !== id) return;
        pendingOpen = null;
        resolve(false);
      }, timeoutMs);
      openTimer.unref?.();
      pendingOpen = { id, threadId, expiresAt: Date.now() + 15_000, timer: openTimer, resolve };
    });
  };
  const markSessionRead = async (threadId, readThrough) => {
    if (
      !threadId ||
      !readThrough ||
      readThrough.epoch !== activity.epoch ||
      !Number.isSafeInteger(readThrough.revision) ||
      readThrough.revision < 0 ||
      readThrough.revision > activity.revision
    ) {
      return;
    }
    const existingLocal = parseSessionReadMarkers(values.sessionRead).get(threadId);
    if (existingLocal?.epoch === readThrough.epoch && existingLocal.revision >= readThrough.revision) {
      return;
    }
    await serialize(async () => {
      if (closed || activity.epoch !== readThrough.epoch) return;
      const current = await ctx.readSettings();
      const markers = parseSessionReadMarkers(current.sessionRead);
      const existing = markers.get(threadId);
      const nextRevision =
        existing?.epoch === readThrough.epoch
          ? Math.max(existing.revision, readThrough.revision)
          : readThrough.revision;
      if (existing?.epoch === readThrough.epoch && existing.revision >= nextRevision) return;
      markers.delete(threadId);
      markers.set(threadId, { epoch: readThrough.epoch, revision: nextRevision });
      values = await ctx.writeSettings({
        ...current,
        sessionRead: [...markers].slice(-256),
      });
    });
    publishStateUpdate();
  };
  const syncActiveWebReads = async (enteredThreadId) => {
    if (closed || !activity.epoch) return;
    const activeIds = values.mainSessionsOnly
      ? enteredThreadId
        ? [enteredThreadId]
        : []
      : (combinedSync().activeThreadIds ?? []);
    if (!activeIds.length) return;
    const merged = mergedActivity();
    for (const threadId of activeIds) {
      const session = merged.sessions.find((item) => item.threadId === threadId);
      if (session?.state === "waiting") continue;
      const readThrough = sessionReadThrough(activity, threadId);
      if (readThrough.revision > 0) await markSessionRead(threadId, readThrough);
    }
  };
  const titleIds = () => mergeActivityWithDesktop(activity, combinedSync(), {
    includeActiveParents: values.mainSessionsOnly,
  }).sessions.filter(row => !row.isRemote && (!preferredTitle(row) || row.harness?.id === "codex")).map(row => row.threadId);
  const snapshot = () => ({
    pets: library.list().map(describe),
    selected: describe(selected()),
    settings: { ...values, size: sizePreview?.state().size ?? values.size },
    sessionRead: [...parseSessionReadMarkers(values.sessionRead)],
    sizeState: sizePreview?.state(),
    activity: mergedActivity(),
    treeReady: readyTree(syncSources.values()),
    titleIds: titleIds(),

    windowError,
    capabilities: {
      activity: true,
      windows: ctx.windows?.available === true,
      clickThroughSupported: ctx.windows?.clickThroughSupported === true,
    },
  });
  const acknowledge = (input) => {
    if (input?.remoteOnly === true) {
      remote.dismiss(input.remoteIds, input.completedOnly === true || values.mainSessionsOnly);
      publishStateUpdate();
      return null;
    }
    if (
      !input ||
      input.epoch !== activity.epoch ||
      !Number.isSafeInteger(input.revision) ||
      input.revision < 0 ||
      input.revision > activity.revision
    )
      throw new Error("Notification state changed; refresh before acknowledging");
    const completedOnly = input.completedOnly === true || values.mainSessionsOnly;
    remote.dismiss(input.remoteIds, completedOnly);
    if (completedOnly) {
      mainSessions.acknowledge(input);
      publishStateUpdate();
      return null;
    }
    nativeSeen = {
      epoch: input.epoch,
      revision: Math.max(nativeSeen.epoch === input.epoch ? nativeSeen.revision : 0, input.revision),
    };
    publishStateUpdate();
    return null;
  };
  const serialize = (run) => {
    const result = mutation.then(run);
    mutation = result.catch(() => undefined);
    return result;
  };
  const configure = (change, sizeRequest) =>
    serialize(async () => {
      if (closed) throw new Error("Extension is closed");
      if (sizeRequest && !sizePreview.claim(sizeRequest, true)) return snapshot();
      const current = await ctx.readSettings();
      const next = { ...defaults, ...current };
      if (Object.hasOwn(change, "rootLinks")) {
        roots(change.rootLinks);
        next.rootLinks = change.rootLinks.trim();
      }
      if (Object.hasOwn(change, "sources")) {
        if (!Array.isArray(change.sources) || change.sources.length > 20) throw Error("Too many sources");
        next.sources = [
          ...new Set(
            change.sources.map((value) => {
              const u = new URL(value);
              if (
                u.protocol !== "https:" ||
                u.username ||
                u.password ||
                u.search ||
                u.hash ||
                u.href.length > 500
              )
                throw Error("Use a public HTTPS bookmark without credentials, query or fragment");
              return u.href;
            }),
          ),
        ];
      }
      if (Object.hasOwn(change, "selectedKey")) {
        if (change.selectedKey !== "" && !library.get(change.selectedKey))
          throw new Error("Pet is not installed");
        next.selectedKey = change.selectedKey || DEFAULT_PET_KEY;
      }
      for (const key of [
        "strictRoots",
        "statusOnly",
        "desktopVisible",
        "faviconNotifications",
        "hoverExpand",
        "mainSessionsOnly",
        "completionPopup",
        "showStatus",
        "lockPosition",
      ]) {
        if (Object.hasOwn(change, key)) {
          if (typeof change[key] !== "boolean") throw new Error("Invalid setting");
          next[key] = change[key];
        }
      }
      if (Object.hasOwn(change, "size")) {
        if (!Number.isInteger(change.size) || change.size < 120 || change.size > 260)
          throw new Error("Pet size must be between 120 and 260");
        next.size = change.size;
      }
      values = await ctx.writeSettings(next);
      if (Object.hasOwn(change, "size")) sizePreview.committed();
      publishStateUpdate();
      return snapshot();
    });
  sizePreview = createSizePreview({
    readSize: () => values.size,
    publish: (preview) => windowServer?.publish({ type: "size", ...preview }),
  });
  windowServer = await createWindowServer({
    extensionDir: ctx.extensionDir,
    state: () => {
      // The Desktop shell replaces an existing window on open(). Only retry
      // after the window stops requesting state, never on a healthy poll.
      const current = windowState();
      if (!closed && values.desktopVisible && current.selected) {
        windowAttempt = Date.now() + WINDOW_RETRY_MS;
        windowError = "";
      }
      return current;
    },
    sprite: async () =>
      selected() ? { mime: selected().mime, bytes: await library.sprite(selected().key) } : null,
    harness: async (id) => {
      if (!mergedActivity().sessions.some((session) => session.harness?.id === id)) return null;
      const presentation = await ctx.harnesses?.describe(id);
      if (id === "codex" && localIcon && !presentation?.iconStyle?.vector && !presentation?.icon?.startsWith("data:image/"))
        return { id, name: "Codex", icon:localIcon };
      return presentation ?? null;
    },
    action: async (input) => {
      if (input.type === "dismiss-remote") {
        remote.dismiss([input.remoteId]);
        publishStateUpdate();
      } else if (input.type === "open" && input.remoteId !== undefined) {
        await remote.open(input.remoteId, values, ctx.windows);
        publishStateUpdate();
      } else if (input.type === "read-completed") {
        await serialize(async () => {
          if (Array.isArray(input.remoteIds) && input.remoteIds.length && input.revisions?.length === 0) return;
          const current = await ctx.readSettings();
          if (closed) throw Error("Extension is closed");
          const completedRead = markCompleted(windowState(), input, current.completedRead, activity);
          if (!completedRead) return;
          const next = await ctx.writeSettings({ ...current, completedRead });
          if (!Array.isArray(next?.completedRead) || !completedRead.every(k => next.completedRead.includes(k)))
            throw Error("Could not save completion receipts");
          values = { ...defaults, ...next };
        });
        remote.dismiss(input.remoteIds, true);
        publishStateUpdate();
      } else if (input.type === "acknowledge") {
        acknowledge(input);
      } else if (input.type === "preview-size") {
        return serialize(() => sizePreview.preview(input));
      } else if (input.type === "configure") {
        if (
          !input.values ||
          typeof input.values !== "object" ||
          Array.isArray(input.values) ||
          Object.keys(input.values).some(
            (key) =>
              ![
                "size",
                "hoverExpand",
                "mainSessionsOnly",
                "completionPopup",
                "showStatus",
                "lockPosition",
              ].includes(key),
          )
        )
          throw new Error("Invalid window preferences");
        const result = await configure(input.values, input.sizeRequest);
        if (input.sizeRequest) return result.sizeState;
      } else if (input.type === "hide") {
        await configure({ desktopVisible: false });
        await ctx.windows?.close();
      } else if (input.type === "open") {
        if (
          input.threadId !== undefined &&
          !(mergedActivity().sessions ?? []).some((item) => item.threadId === input.threadId)
        )
          throw new Error("This session is no longer in the task summary");
        if (input.threadId !== undefined && ctx.windows?.openSession) {
          await ctx.windows.openSession(input.threadId);
        } else {
          let openedByDesktop = false;
          if (input.threadId !== undefined && shouldRouteOpenToDesktop()) {
            openedByDesktop = await requestDesktopOpen(input.threadId);
          }
          if (!openedByDesktop) {
            if (!ctx.windows?.showHost) throw new Error("Update CodexHost to open its main window");
            await ctx.windows.showHost(
              input.threadId === undefined ? "/" : `/?session=${encodeURIComponent(input.threadId)}`,
            );
          }
        }
        if (input.threadId !== undefined) await markSessionRead(input.threadId, input.readThrough);
      } else throw new Error("Unknown window action");
    },
  });
  const refresh = () =>
    (refreshing ??= (async () => {
      await serialize(async () => {
        const previousSize = values.size;
        values = { ...defaults, ...(await ctx.readSettings()) };
        if (values.size !== previousSize) sizePreview.refreshed();
      });
      activity = await ctx.activity.read();
      if (closed) return;
      await syncActiveWebReads();
      if (closed) return;
      publishStateUpdate();
      if (!values.desktopVisible || !selected()) {
        windowAttempt = 0;
        await ctx.windows?.close();
        windowError = "";
      } else if (ctx.windows?.available && Date.now() >= windowAttempt) {
        windowAttempt = Date.now() + WINDOW_RETRY_MS;
        try {
          await ctx.windows.open({
            url: windowServer.url,
            width: ctx.windows.clickThroughSupported === false ? 360 : 640,
            height: ctx.windows.clickThroughSupported === false ? 420 : 500,
          });
          windowError = "";
        } catch (error) {
          windowError = error instanceof Error ? error.message.slice(0, 240) : "Could not open native window";
        }
      }
    })().finally(() => {
      refreshing = undefined;
      if (!closed)
        timer = setTimeout(() => {
          void refresh().catch(() => undefined);
        }, 1500);
    }));

  ctx.handle("status", () => snapshot());
  ctx.handle("syncDesktop", (input) => {
    const clean = sanitizeDesktopSync(input);
    clean.at = Date.now();
    clean.treeComplete =
      input?.treeComplete === true &&
      !!input.parents &&
      typeof input.parents === "object" &&
      !Array.isArray(input.parents) &&
      Object.keys(clean.parents).length === Object.keys(input.parents ?? {}).length;
    if (clean.disconnect) {
      syncSources.delete("desktop");
      settlePendingOpen(false);
    } else {
      syncSources.set("desktop", { ...clean, source: "desktop" });
    }
    publishStateUpdate();
    return null;
  });
  ctx.handle("syncWeb", async (input) => {
    const rawId =
      input && typeof input === "object" && typeof input.clientId === "string"
        ? input.clientId.trim().slice(0, 128)
        : "default";
    const key = `web:${rawId || "default"}`;
    const previous = syncSources.get(key);
    const clean = sanitizeDesktopSync(input);
    clean.at = Date.now();
    clean.treeComplete =
      input?.treeComplete === true &&
      !!input.parents &&
      typeof input.parents === "object" &&
      !Array.isArray(input.parents) &&
      Object.keys(clean.parents).length === Object.keys(input.parents ?? {}).length;
    if (clean.disconnect) {
      syncSources.delete(key);
    } else {
      if (Array.isArray(input?.displayTitles)) visibility.remember(input.displayTitles.slice(-32).filter(pair=>Array.isArray(pair) && preferredTitle({title:pair[1]})).map(pair=>pair[0]));
      rememberTitles(input?.displayTitles);
      if (!syncSources.has(key)) {
        const webKeys = [...syncSources.keys()].filter((item) => item.startsWith("web:"));
        if (webKeys.length >= 16) syncSources.delete(webKeys[0]);
      }
      syncSources.set(key, { ...clean, source: "web" });
    }
    const entered = clean.focused && (!previous?.focused || previous.activeThreadId !== clean.activeThreadId);
    // The Host terminates the entire backend if an invocation takes 10 seconds.
    // Keep fast saves synchronous for callers. A slow save stays on the existing
    // mutation queue and publishes the read marker only after persistence.
    const saving = syncActiveWebReads(entered ? clean.activeThreadId : undefined);
    let deadline;
    try {
      await Promise.race([saving, new Promise((resolve) => { deadline = setTimeout(resolve, 750); })]);
    } finally {
      clearTimeout(deadline);
    }
    publishStateUpdate();
    return null;
  });
  // The existing Desktop poll can also request the local rows whose native names are missing.
  // Title-only updates never enter syncWeb (which can acknowledge an active Thread).

  ctx.handle("sidebarTitles", (pairs) => {
    const allowed = new Set(titleIds());
    if (Array.isArray(pairs)) {
      const matched=pairs.slice(0,32).filter(pair=>Array.isArray(pair) && allowed.has(pair[0]) && preferredTitle({title:pair[1]}));
      visibility.remember(matched.map(pair=>pair[0]));
      rememberTitles(matched);
    }
    publishStateUpdate();
    return null;
  });
  ctx.handle("pollOpen", ({ afterId = 0, requestTitles = false } = {}) => {
    if (requestTitles && (!pendingOpen || Date.now() >= pendingOpen.expiresAt || pendingOpen.id <= afterId))
      return { titleIds: titleIds() };
    if (!pendingOpen || Date.now() >= pendingOpen.expiresAt) return null;
    if (Number.isSafeInteger(afterId) && pendingOpen.id <= afterId) return null;
    return { id: pendingOpen.id, threadId: pendingOpen.threadId };
  });
  ctx.handle("ackOpen", ({ id, ok } = {}) => {
    if (pendingOpen && pendingOpen.id === id) settlePendingOpen(ok === true);
    return null;
  });
  ctx.handle("acknowledge", acknowledge);
  ctx.handle("details", ({ key } = {}) => {
    const pet = library.get(key);
    if (!pet) throw new Error("Pet is not installed");
    return { manifest: pet.manifest, licenses: pet.licenses };
  });
  ctx.handle("previewSize", (input) => serialize(() => sizePreview.preview(input)));
  ctx.handle("configure", async (change) => {
    if (!change || typeof change !== "object" || Array.isArray(change)) throw new Error("Invalid settings");
    const result = await configure(change, change.sizeRequest);
    if (change.desktopVisible === false) windowAttempt = 0;
    clearTimeout(timer);
    void refresh().catch(() => undefined);
    return result;
  });
  const imports = createImports(library);
  for (const method of [
    "beginImport",
    "appendImport",
    "previewImport",
    "importImage",
    "confirmImport",
    "cancelImport",
  ])
    ctx.handle(method, (p) => serialize(() => imports(method, p)));
  ctx.handle("sprite", async ({ key, digest, offset = 0 } = {}) => {
    if (typeof key !== "string" || !Number.isInteger(offset) || offset < 0 || offset > 8 * 1024 * 1024)
      throw new Error("Invalid sprite request");
    if (digest !== undefined && digest !== library.get(key)?.digest)
      throw new Error("The pet changed while loading; try again");
    const bytes = await library.sprite(key);
    return {
      data: bytes.subarray(offset, offset + 512 * 1024).toString("base64"),
      total: bytes.length,
    };
  });
  ctx.handle("remove", async ({ key } = {}) => {
    if (typeof key !== "string" || !library.get(key)) throw new Error("Pet is not installed");
    if (isBuiltinPetKey(key)) throw new Error("The built-in pet cannot be removed");
    if (values.selectedKey === key) await configure({ selectedKey: DEFAULT_PET_KEY });
    await serialize(() => library.remove(key));
    return snapshot();
  });
  // The Host discards backend stderr. Keep one local diagnostic, never the error
  // message, request URL, paths, or session data. Do not intercept the fatal exit.
  const recordCrash = (error, origin) => {
    try {
      const frames = String(error?.stack ?? "").split("\n").slice(1)
        .map(line => line.match(/(?:backend|shared)\/[a-z-]+\.mjs:\d+:\d+|node:[a-z_/-]+:\d+:\d+/u)?.[0])
        .filter(Boolean).slice(0, 5);
      const code = /^(?:E[A-Z_0-9]{2,40}|TypeError|RangeError|Error)$/u.test(error?.code ?? error?.name)
        ? (error.code ?? error.name) : "unknown";
      writeFileSync(join(ctx.dataDir, "last-crash.json"), JSON.stringify({ at: Date.now(), origin, code, frames }), { mode: 0o600 });
    } catch {
      // Diagnostics must not affect shutdown.
    }
  };
  process.on("uncaughtExceptionMonitor", recordCrash);
  let unsubscribe;
  try {
    unsubscribe = ctx.notifications?.subscribe?.((event) => {
      if (!closed && remote.receive(event, values)) publishStateUpdate();
    }, { includeRemote: true });
  } catch {
    // Older Hosts and denied subscriptions still have the original activity stream.
  }
  void refresh().catch(() => undefined);
  return async () => {
    process.off("uncaughtExceptionMonitor", recordCrash);
    closed = true;
    try { unsubscribe?.(); } catch { /* A disconnected Host may have already detached. */ }
    remote.clear();
    settlePendingOpen(false);

    clearTimeout(timer);
    sizePreview.dispose();
    await ctx.windows?.close();
    await windowServer.close();
  };
}
