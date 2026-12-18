(function (define) {
  "use strict";

  define({
    activate(api) {
      if (!api?.backend?.invoke) return () => {};
      const canNavigate = typeof api.navigate?.openThread === "function";
      let stopped = false;
      let treeUnsubscribe;
      let rowsUnsubscribe;
      let unreadUnsubscribe;
      let syncTimer;
      let unreadTimer;
      let openPollTimer;
      let openPolling = false;
      let lastOpenId = 0;
      let lastTreeAt = 0;
      let lastFingerprint = "";
      let treeComplete = false;
      let parents = {};
      let delegations = {};
      let nodes = {};
      let unread = {};
      let localIds = [];
      let localRows = new Map();
      let nextTitlesAt = 0;
      let lastTitles = "";
      const sendRowTitles = (ids) => {
        const pairs = [];
        for (const id of ids.slice(0,32)) {
          const row = localRows.get(id);
          if (!row?.isConnected?.() || !row.isLocal || row.threadId !== id) continue;
          const title = row.element?.querySelector?.("[data-thread-title-trigger] [data-thread-title]")?.textContent?.trim();
          if (title && title.length <= 2048 && title !== id) pairs.push([id,title]);
        }
        const key = JSON.stringify(pairs);
        if (key === lastTitles) return;
        if (!pairs.length) { lastTitles = key; return; }
        Promise.resolve(api.backend.invoke("sidebarTitles",pairs)).then(()=>{lastTitles=key}).catch(()=>{});
      };
      let trackedIds = [];
      const harnessNames = new Map();
      const isFocused = () =>
        typeof document !== "undefined" &&
        document.visibilityState !== "hidden" &&
        typeof document.hasFocus === "function" &&
        document.hasFocus();
      const dispose = (subscription) => {
        try {
          if (typeof subscription === "function") subscription();
          else subscription?.unsubscribe?.();
        } catch {
          /* Host subscriptions can already be closed. */
        }
      };
      const invoke = (method, value) => {
        try {
          const result = api.backend.invoke(method, value);
          if (result && typeof result.catch === "function") result.catch(() => {});
          return result;
        } catch {
          return undefined;
        }
      };
      const scheduleSync = () => {
        if (stopped) return;
        clearTimeout(syncTimer);
        syncTimer = setTimeout(() => {
          syncTimer = undefined;
          if (stopped) return;
          const payload = {
            treeComplete,
            parents,
            ...(Object.keys(delegations).length ? { delegations } : {}),
            nodes,
            unread,
            ...(canNavigate ? { canNavigate: true } : {}),
            ...(isFocused() ? { focused: true } : {}),
          };
          let fingerprint;
          try {
            fingerprint = JSON.stringify(payload);
          } catch {
            return;
          }
          if (fingerprint === lastFingerprint && Date.now() - lastTreeAt < 30000) return;
          lastTreeAt = Date.now();
          try {
            const result = api.backend.invoke("syncDesktop", payload);
            if (result && typeof result.then === "function") {
              result
                .then(() => {
                  if (!stopped) lastFingerprint = fingerprint;
                })
                .catch(() => {});
            } else lastFingerprint = fingerprint;
          } catch {
            /* Retry after the next Desktop change. */
          }
        }, 100);
      };
      const scheduleOpenPoll = () => {
        if (stopped || !canNavigate) return;
        clearTimeout(openPollTimer);
        openPollTimer = setTimeout(() => {
          openPollTimer = undefined;
          if (stopped || openPolling) return;
          if (treeComplete && Date.now() - lastTreeAt > 30000) scheduleSync();
          openPolling = true;
          Promise.resolve()
            .then(() => {
              const requestTitles = localRows.size > 0 && Date.now() >= nextTitlesAt;
              if (requestTitles) nextTitlesAt = Date.now() + 2400;
              return api.backend.invoke("pollOpen", { afterId: lastOpenId, ...(requestTitles ? {requestTitles} : {}) });
            })
            .then(async (request) => {
              if (!stopped && Array.isArray(request?.titleIds)) sendRowTitles(request.titleIds);
              if (
                stopped ||
                !request ||
                typeof request !== "object" ||
                !Number.isSafeInteger(request.id) ||
                request.id <= lastOpenId ||
                typeof request.threadId !== "string" ||
                !request.threadId
              )
                return;
              lastOpenId = request.id;
              let ok = false;
              try {
                await api.navigate.openThread(request.threadId);
                ok = true;
              } catch {
                /* Fall back to Host window navigation when Desktop fails. */
              }
              if (!stopped) invoke("ackOpen", { id: request.id, ok });
            })
            .catch(() => {})
            .finally(() => {
              openPolling = false;
              if (!stopped) scheduleOpenPoll();
            });
        }, 600);
      };
      const scheduleUnread = () => {
        if (stopped) return;
        clearTimeout(unreadTimer);
        unreadTimer = setTimeout(() => {
          unreadTimer = undefined;
          if (stopped) return;
          dispose(unreadUnsubscribe);
          unreadUnsubscribe = undefined;
          unread = {};
          if (!trackedIds.length || typeof api.threads?.watchUnread !== "function") {
            scheduleSync();
            return;
          }
          try {
            unreadUnsubscribe = api.threads.watchUnread(trackedIds, (snapshot) => {
              try {
                if (stopped) return;
                const next = {};
                for (const [id, value] of Object.entries(snapshot || {}))
                  if (trackedIds.includes(id) && typeof value === "boolean") next[id] = value;
                unread = next;
                scheduleSync();
              } catch {
                /* Ignore malformed host notifications. */
              }
            });
          } catch {
            scheduleSync();
          }
        }, 120);
      };
      const updateTracked = () => {
        const activity = Object.entries(nodes)
          .filter(([, node]) => !node.archived)
          .sort(
            ([, a], [, b]) =>
              (b.status === "running" || b.status === "waiting" ? 1 : 0) -
                (a.status === "running" || a.status === "waiting" ? 1 : 0) ||
              (b.updatedAtMs || 0) - (a.updatedAtMs || 0),
          )
          .map(([id]) => id);
        const next = [...new Set([...activity, ...localIds])].slice(0, 256);
        if (next.join("\0") === trackedIds.join("\0")) return;
        trackedIds = next;
        scheduleUnread();
      };
      const handleTree = (snapshot) => {
        try {
          if (stopped) return;
          if (!snapshot || typeof snapshot !== "object") {
            treeComplete = false;
            scheduleSync();
            return;
          }
          const incomingParents =
            snapshot.parents && typeof snapshot.parents === "object" ? snapshot.parents : {};
          const incomingDelegations =
            snapshot.delegations && typeof snapshot.delegations === "object" ? snapshot.delegations : {};
          const incomingNodes = snapshot.nodes && typeof snapshot.nodes === "object" ? snapshot.nodes : {};
          const selected = new Set();
          const active = Object.entries(incomingNodes)
            .filter(
              ([, node]) =>
                node && node.archived !== true && (node.status === "running" || node.status === "waiting"),
            )
            .map(([id]) => id);
          for (const id of active) {
            selected.add(id);
            let parent = incomingParents[id];
            const seen = new Set([id]);
            while (typeof parent === "string" && !seen.has(parent) && incomingNodes[parent]) {
              seen.add(parent);
              selected.add(parent);
              parent = incomingParents[parent];
            }
          }
          const recent = Object.entries(incomingNodes)
            .filter(([, node]) => node && node.archived !== true)
            .sort(([, a], [, b]) => (b.updatedAtMs || 0) - (a.updatedAtMs || 0));
          for (const [id] of recent) {
            if (selected.size >= 256) break;
            selected.add(id);
          }
          const ranked = [...selected]
            .sort((a, b) => {
              const an = incomingNodes[a] || {};
              const bn = incomingNodes[b] || {};
              return (
                (bn.status === "running" || bn.status === "waiting" ? 1 : 0) -
                  (an.status === "running" || an.status === "waiting" ? 1 : 0) ||
                (bn.updatedAtMs || 0) - (an.updatedAtMs || 0)
              );
            })
            .slice(0, 256);
          const keep = new Set(ranked);
          const nextNodes = {};
          for (const id of ranked) {
            const node = incomingNodes[id];
            if (!node || typeof node !== "object") continue;
            const harnessId = typeof node.harnessId === "string" ? node.harnessId : "";
            const clean = {
              harnessId,
              status: ["running", "waiting", "idle", "unknown"].includes(node.status)
                ? node.status
                : "unknown",
              archived: node.archived === true,
            };
            if (typeof node.title === "string") clean.title = node.title.slice(0, 2048);
            if (Number.isFinite(node.updatedAtMs)) clean.updatedAtMs = node.updatedAtMs;
            if (harnessId && !harnessNames.has(harnessId)) {
              try {
                const described = api.harnesses?.describe?.(harnessId);
                if (described && typeof described.then === "function") {
                  described
                    .then((value) => {
                      try {
                        if (value?.name) {
                          const resolvedName = String(value.name).slice(0, 256);
                          harnessNames.set(harnessId, resolvedName);
                          for (const entry of Object.values(nodes))
                            if (entry && entry.harnessId === harnessId) entry.harnessName = resolvedName;
                          if (!stopped) scheduleSync();
                        }
                      } catch {
                        /* Ignore optional harness metadata failures. */
                      }
                    })
                    .catch(() => {});
                } else if (described?.name) harnessNames.set(harnessId, String(described.name).slice(0, 256));
              } catch {
                /* Harness names are optional. */
              }
            }
            if (harnessNames.has(harnessId)) clean.harnessName = harnessNames.get(harnessId);
            nextNodes[id] = clean;
          }
          const nextParents = {};
          const parentEntries = Object.entries(incomingParents);
          for (const preferKeep of [true, false]) {
            for (const [id, parent] of parentEntries) {
              if (Object.keys(nextParents).length >= 512) break;
              if (Object.hasOwn(nextParents, id)) continue;
              if (typeof parent !== "string" || !parent || id === parent) continue;
              if (incomingNodes[id]?.archived === true) continue;
              if (preferKeep && !keep.has(id)) continue;
              nextParents[id] = parent;
            }
          }
          const nextDelegations = {};
          for (const [id, entry] of Object.entries(incomingDelegations)) {
            if (Object.keys(nextDelegations).length >= 512) break;
            if (!Object.hasOwn(nextParents, id)) continue;
            const createdAtMs = entry && typeof entry === "object" ? entry.createdAtMs : entry;
            if (Number.isSafeInteger(createdAtMs) && createdAtMs >= 0) nextDelegations[id] = createdAtMs;
          }
          treeComplete =
            snapshot?.truncated === false &&
            !!snapshot.parents &&
            typeof snapshot.parents === "object" &&
            !Array.isArray(snapshot.parents) &&
            Object.keys(snapshot.parents).length <= 512 &&
            Object.keys(snapshot.parents).length === Object.keys(nextParents).length;
          parents = nextParents;
          delegations = nextDelegations;
          nodes = nextNodes;
          updateTracked();
          scheduleSync();
        } catch {
          /* Never leak errors into the host's extension circuit breaker. */
        }
      };
      const handleFocusChange = () => {
        if (!stopped && canNavigate) scheduleSync();
      };
      if (canNavigate && typeof window !== "undefined" && typeof window.addEventListener === "function") {
        window.addEventListener("focus", handleFocusChange);
        window.addEventListener("blur", handleFocusChange);
      }
      if (canNavigate) {
        scheduleSync();
        scheduleOpenPoll();
      }
      try {
        if (typeof api.threads?.watchTree === "function") treeUnsubscribe = api.threads.watchTree(handleTree);
      } catch {
        /* Optional API may be temporarily unavailable. */
      }
      try {
        if (typeof api.sidebar?.observeRows === "function") {
          rowsUnsubscribe = api.sidebar.observeRows((rows) => {
            try {
              if (stopped) return;
              localRows = new Map((Array.isArray(rows) ? rows : []).filter(row => row?.isLocal && row.threadId && !row.draftId)
                .map(row => [row.threadId, row]));
              nextTitlesAt = 0;
              localIds = [
                ...new Set(
                  (Array.isArray(rows) ? rows : [])
                    .filter(
                      (row) => row?.isLocal === true && typeof row.threadId === "string" && row.threadId,
                    )
                    .map((row) => row.threadId),
                ),
              ].slice(0, 256);
              updateTracked();
            } catch {
              /* Ignore malformed sidebar updates. */
            }
          });
        }
      } catch {
        /* Optional API may be temporarily unavailable. */
      }
      try {
        if (api.signal?.aborted) cleanup();
        else
          api.signal?.addEventListener?.(
            "abort",
            () => {
              try {
                cleanup();
              } catch {
                /* Abort cleanup is best effort. */
              }
            },
            { once: true },
          );
      } catch {
        /* Signal support is optional. */
      }
      function cleanup() {
        if (stopped) return;
        stopped = true;
        clearTimeout(syncTimer);
        clearTimeout(unreadTimer);
        clearTimeout(openPollTimer);
        if (
          canNavigate &&
          typeof window !== "undefined" &&
          typeof window.removeEventListener === "function"
        ) {
          window.removeEventListener("focus", handleFocusChange);
          window.removeEventListener("blur", handleFocusChange);
        }
        dispose(treeUnsubscribe);
        localRows.clear();
        dispose(rowsUnsubscribe);
        dispose(unreadUnsubscribe);
        treeUnsubscribe = rowsUnsubscribe = unreadUnsubscribe = undefined;
        invoke("syncDesktop", { disconnect: true });
      }
      return cleanup;
    },
  });
})(define);
