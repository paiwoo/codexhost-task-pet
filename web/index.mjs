import { preferredTitle } from "../shared/session-labels.mjs";
import { createSprite, petState, spriteBlob } from "../shared/sprite.mjs";
import { projectThreadTreeSnapshot } from "../shared/desktop-sync.mjs";

export function activate(api) {
  const hasTabIcon = Boolean(api?.tabIcon);
  const hasTree = typeof api?.threads?.watchTree === "function";
  const hasSession =
    typeof api?.session?.getActive === "function" || typeof api?.session?.onChange === "function";
  if (!hasTabIcon && !hasTree && !hasSession) return;

  let stopped = false,
    timer,
    syncTimer,
    identity,
    avatar,
    updating,
    treeUnsubscribe,
    sessionUnsubscribe;
  const clientId = `web-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  const harnessNames = new Map();
  let treeComplete = false;
  let parents = {};
  let delegations = {};
  let nodes = {};
  let activeSession = null;
  // The Web API exposes the list's displayTitle as session.title. Preserve quick
  // switches across the 100 ms debounce without treating a title as a read.
  const pendingTitles = new Map();
  const rememberSession = (session) => {
    activeSession = session ?? null;
    if (!session || session.isBlank || session.isRemote !== false) return;
    const { id } = session;
    if (typeof id !== "string" || !id || id.length > 1024) return;
    const title = preferredTitle(session);
    if (!title || title === id || title === session.cwd || title.length > 2048) return;
    pendingTitles.delete(id);
    pendingTitles.set(id, title);
    if (pendingTitles.size > 32) pendingTitles.delete(pendingTitles.keys().next().value);
  };
  let lastTreeAt = 0;
  let lastSyncFingerprint = "";

  const dispose = (subscription) => {
    try {
      if (typeof subscription === "function") subscription();
      else subscription?.unsubscribe?.();
    } catch {
      // Subscriptions may already be closed.
    }
  };
  const visibleActiveThreadId = () => {
    if (typeof document !== "undefined" && document.hidden) return "";
    if (!activeSession || activeSession.isBlank === true) return "";
    return typeof activeSession.id === "string" ? activeSession.id : "";
  };
  const isFocused = () =>
    typeof document !== "undefined" &&
    !document.hidden &&
    (typeof document.hasFocus !== "function" || document.hasFocus());

  const scheduleWebSync = () => {
    if (stopped || !api?.backend?.invoke || (!hasTree && !hasSession)) return;
    clearTimeout(syncTimer);
    syncTimer = setTimeout(() => {
      syncTimer = undefined;
      if (stopped) return;
      const activeThreadId = visibleActiveThreadId();
      const titles = [...pendingTitles];
      const payload = {
        ...(titles.length ? { displayTitles: titles } : {}),
        clientId,
        treeComplete,
        parents,
        ...(Object.keys(delegations).length ? { delegations } : {}),
        nodes,
        ...(activeThreadId ? { activeThreadId } : {}),
        ...(isFocused() ? { focused: true } : {}),
      };
      let fingerprint;
      try {
        fingerprint = JSON.stringify(payload);
      } catch {
        return;
      }
      if (!titles.length && fingerprint === lastSyncFingerprint && Date.now() - lastTreeAt < 30000) return;
      lastTreeAt = Date.now();
      Promise.resolve()
        .then(() => api.backend.invoke("syncWeb", payload))
        .then(() => {
          if (!stopped) {
            lastSyncFingerprint = fingerprint;
            for (const [id,title] of titles) if (pendingTitles.get(id) === title) pendingTitles.delete(id);
          }
        })
        .catch(() => {});
    }, 100);
  };

  if (hasTree) {
    try {
      treeUnsubscribe = api.threads.watchTree((snapshot) => {
        try {
          if (stopped) return;
          if (!snapshot || typeof snapshot !== "object") {
            treeComplete = false;
            scheduleWebSync();
            return;
          }
          const projected = projectThreadTreeSnapshot(snapshot, {
            harnessNames,
            describeHarness: (id) => api.harnesses?.describe?.(id),
          });
          treeComplete =
            snapshot?.truncated === false &&
            !!snapshot.parents &&
            typeof snapshot.parents === "object" &&
            !Array.isArray(snapshot.parents) &&
            Object.keys(snapshot.parents).length <= 512 &&
            Object.keys(snapshot.parents).length === Object.keys(projected.parents).length;
          parents = projected.parents;
          delegations = projected.delegations;
          nodes = projected.nodes;
          scheduleWebSync();
        } catch {
          // Ignore malformed tree notifications.
        }
      });
    } catch {
      // Optional API may be temporarily unavailable.
    }
  }
  if (hasSession) {
    try {
      rememberSession(api.session?.getActive?.());
    } catch {
      activeSession = null;
    }
    try {
      if (typeof api.session?.onChange === "function") {
        sessionUnsubscribe = api.session.onChange((session) => {
          if (stopped) return;
          rememberSession(session);
          scheduleWebSync();
        });
      }
    } catch {
      // Optional session listener may be unavailable.
    }
    scheduleWebSync();
  }

  let seen;
  try {
    seen = JSON.parse(sessionStorage.getItem("cx-pet-focus-notifications") ?? "null");
  } catch {
    seen = null;
  }
  seen ??= { epoch: "", revision: 0 };
  let lastRows = "";
  const syncRowTitles = async (ids) => {
    if (!Array.isArray(ids) || typeof document === "undefined" || document.hidden) return;
    const pairs = sidebarTitles(document, ids);
    const key = JSON.stringify(pairs);
    if (key === lastRows) return;
    if (pairs.length) await api.backend.invoke("sidebarTitles", pairs);
    lastRows = key;
  };
  const update = () => {
    if (treeComplete && Date.now() - lastTreeAt > 30000) scheduleWebSync();
    if (!hasTabIcon) return Promise.resolve();
    return (updating ??= (async () => {
      try {
        const state = await api.backend.invoke("status");
        if (stopped) return;
        void syncRowTitles(state.titleIds).catch(() => {});
        const readThrough = state.settings.mainSessionsOnly ? undefined : seen;
        const { unread } = petState(state.activity, readThrough);
        if (
          state.settings.statusOnly ||
          !state.settings.faviconNotifications ||
          !state.selected ||
          !unread.length ||
          document.hidden
        ) {
          api.tabIcon.set(null);
        } else {
          const pet = state.selected;
          if (identity !== pet.digest) {
            const blob = await spriteBlob(api, pet, api.signal);
            const url = URL.createObjectURL(blob);
            try {
              const next = await createSprite(
                document.createElement("canvas"),
                url,
                api.signal,
                pet.renderer,
              );
              if (stopped) {
                next.dispose();
                return;
              }
              avatar = next.avatar();
              next.dispose();
              identity = pet.digest;
            } finally {
              URL.revokeObjectURL(url);
            }
          }
          if (
            !stopped &&
            !document.hidden &&
            petState(state.activity, state.settings.mainSessionsOnly ? undefined : seen).unread.length
          )
            api.tabIcon.set(avatar);
        }
      } catch {
        if (!stopped) api.tabIcon.set(null);
      }
    })().finally(() => {
      updating = undefined;
      if (!stopped) {
        clearTimeout(timer);
        timer = setTimeout(update, 2500);
      }
    }));
  };
  const acknowledged = (event) => {
    if (!event.detail || typeof event.detail.epoch !== "string" || !Number.isInteger(event.detail.revision))
      return;
    seen = event.detail;
    try {
      sessionStorage.setItem("cx-pet-focus-notifications", JSON.stringify(seen));
    } catch {}
    if (hasTabIcon) api.tabIcon.set(null);
  };
  const visible = () => {
    scheduleWebSync();
    if (!hasTabIcon) return;
    clearTimeout(timer);
    if (!document.hidden) void update();
    else api.tabIcon.set(null);
  };
  const focusChanged = () => scheduleWebSync();
  if (typeof document !== "undefined") {
    if (hasTabIcon) document.addEventListener("cx-pet-focus-ack", acknowledged);
    document.addEventListener("visibilitychange", visible);
  }
  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("focus", focusChanged);
    window.addEventListener("blur", focusChanged);
  }
  if (hasTabIcon) void update();

  const cleanup = () => {
    if (stopped) return;
    stopped = true;
    clearTimeout(timer);
    clearTimeout(syncTimer);
    dispose(treeUnsubscribe);
    dispose(sessionUnsubscribe);
    treeUnsubscribe = sessionUnsubscribe = undefined;
    if (typeof document !== "undefined") {
      if (hasTabIcon) document.removeEventListener("cx-pet-focus-ack", acknowledged);
      document.removeEventListener("visibilitychange", visible);
    }
    if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
      window.removeEventListener("focus", focusChanged);
      window.removeEventListener("blur", focusChanged);
    }
    if (hasTabIcon) api.tabIcon.set(null);
    if (api?.backend?.invoke && (hasTree || hasSession)) {
      try {
        const result = api.backend.invoke("syncWeb", { clientId, disconnect: true });
        if (result && typeof result.catch === "function") result.catch(() => {});
      } catch {
        // Disconnect notification is best effort during teardown.
      }
    }
  };
  if (api.signal?.aborted) cleanup();
  else api.signal?.addEventListener?.("abort", cleanup, { once: true });
  return cleanup;
}

// Only match individual local activity IDs. Never use a whole row's text or a message preview.
export function sidebarTitles(doc, ids) {
  const sidebar = doc.querySelector?.('[data-cx-region="sidebar"]');
  if (!sidebar || !ids.length) return [];
  const wanted = new Set(ids.slice(0,32).filter(id => typeof id === "string" && /^[a-zA-Z0-9_-]+$/.test(id)));
  const found = new Map();
  for (const row of sidebar.querySelectorAll("[data-row-key][data-thread-depth]")) {
    const key = row.getAttribute("data-row-key");
    const id = key.slice(key.lastIndexOf(":") + 1);
    if (!wanted.has(id) || !(key === "session:"+id || key === "recent:"+id || /^linked:[^:]+:[^:]+$/.test(key))) continue;
    const field = row.querySelector("[data-session-title]");
    if (!field || field.closest("[data-row-key]") !== row || field.closest("[hidden], [aria-hidden=true]")) continue;
    const title = preferredTitle({title: field.textContent});
    if (!title || title === id || title.length > 2048) continue;
    found.set(id,found.has(id) && found.get(id)!==title ? null : title);
  }
  return [...found].filter(([,title])=>title);
}
