import { randomUUID } from "node:crypto";

// Peers report events, not current task/read state. Keep these separate from
// activity, including its revision, session tree, unread flags and receipts.
const MAX_PENDING = 32;
const LIFETIME_MS = 5 * 60_000;
const enabled = (settings) => !settings.statusOnly && !settings.strictRoots &&
  (settings.desktopVisible !== false || settings.faviconNotifications !== false);

export function createRemoteNotifications() {
  const seen = new Set();
  const pending = new Map();
  function prune(settings) {
    if (!enabled(settings)) pending.clear();
    const now = Date.now();
    for (const [id, item] of pending) if (item.expires <= now) pending.delete(id);
  }
  return {
    receive(event, settings) {
      const { sourceHostId, key, kind, threadId, roomId } = event ?? {};
      // The Host validates each encoded destination against the authorized Peer.
      // Never accept a route, title or other metadata from a window action.
      if (typeof sourceHostId !== "string" || !/^remote-peer:[\w-]{1,64}$/u.test(sourceHostId) ||
          typeof key !== "string" || !/^[0-9a-f]{32}$/u.test(key) ||
          !["completed", "failed", "approval", "question"].includes(kind) ||
          typeof threadId !== "string" || !/^web-remote:[\w-]{1,1013}$/u.test(threadId) ||
          (roomId !== undefined && (typeof roomId !== "string" || !/^remote:[\w-]{8,512}$/u.test(roomId))))
        return false;
      const identity = JSON.stringify([sourceHostId, key]);
      if (seen.has(identity)) return false;
      seen.add(identity);
      if (seen.size > 4096) seen.delete(seen.values().next().value);
      prune(settings);
      if (!enabled(settings)) return false;
      const route = roomId ? "/?room=" + encodeURIComponent(roomId) : "/?session=" + encodeURIComponent(threadId);
      pending.set(randomUUID(), { kind, route, expires: Date.now() + LIFETIME_MS });
      if (pending.size > MAX_PENDING) pending.delete(pending.keys().next().value);
      return true;
    },
    list(settings) {
      prune(settings);
      return Array.from(pending, ([remoteId, { kind }]) => ({ remoteId, kind }));
    },
    dismiss(ids, completedOnly = false) {
      if (!Array.isArray(ids) || ids.length > MAX_PENDING) return;
      for (const id of ids) if (!completedOnly || pending.get(id)?.kind === "completed") pending.delete(id);
    },
    async open(id, settings, windows) {
      prune(settings);
      const item = pending.get(id);
      if (!item || !windows?.showHost) throw Error("Remote notification unavailable");
      // The toast and the drawer can be clicked before the next state poll.
      if (!item.opening) {
        item.opening = windows.showHost(item.route);
      }
      try {
        await item.opening;
        pending.delete(id);
      } finally {
        delete item.opening;
      }
    },
    clear() {
      pending.clear();
      seen.clear();
    },
  };
}
