import { groupSessionFamilies } from "../shared/session-families.mjs";
import { parseSessionReadMarkers } from "../shared/session-visibility.mjs";

// A Web client may reconnect after reporting a child. Remember only the exact
// successful events still in this Host snapshot, never an inferred thread type.
export function createMainSessionView() {
  let suppressed = new Set();
  let seen;
  return {
    acknowledge({ epoch, revision }) {
      if (seen?.epoch !== epoch || seen.revision < revision) seen = { epoch, revision };
    },
    project(activity, sync, sessionRead) {
      const { epoch, sessions } = activity;
      const markers = parseSessionReadMarkers(sessionRead);
      const children = new Set(sessions.filter((s) => s.parentThreadId).map((s) => s.threadId));
      const keepSuppressed = new Set();
      const notifications = activity.notifications.filter((item) => {
        if (item.kind !== "completed" && item.kind !== "failed") return true;
        const { threadId, revision } = item;
        if (item.kind === "completed") {
          const key = JSON.stringify([epoch, threadId, item.key, revision]);
          if (suppressed.has(key) || children.has(threadId) || Object.hasOwn(sync.parents, threadId)) {
            keepSuppressed.add(key);
            return false;
          }
          if (seen?.epoch === epoch && revision <= seen.revision) return false;
        }
        const marker = markers.get(threadId);
        if (marker?.epoch === epoch && revision <= marker.revision) return false;
        return sync.unread[threadId] !== false;
      });
      suppressed = keepSuppressed;

      // The Host limits session details to 32 but counts all running tasks.
      // Collapse only known families, preserving any excess beyond the list.
      let running = activity.running;
      let waiting = activity.waiting;
      for (const { session, agents } of groupSessionFamilies(sessions)) {
        const members = [session, ...agents];
        const busy = members.filter((s) => s.state === "running").length;
        const blocked = members.filter((s) => s.state === "waiting").length;
        running -= busy - Number(busy > 0 && !blocked);
        waiting -= Math.max(0, blocked - 1);
      }
      return { ...activity, running: Math.max(0, running), waiting: Math.max(0, waiting), notifications };
    },
  };
}
