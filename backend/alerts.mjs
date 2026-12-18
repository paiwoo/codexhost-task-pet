import { confirmed, identity } from "../shared/roots.mjs";
export function readyTree(sources, now = Date.now()) {
  const all = [...sources];
  return (
    all.length > 0 && all.every((c) => c.treeComplete === true && (c.at === undefined || now - c.at < 90000))
  );
}
export function createAlerts() {
  let epoch;
  const decisions = new Map();
  return (activity, settings, sources) => {
    if (epoch !== activity.epoch) {
      epoch = activity.epoch;
      decisions.clear();
    }
    const clients = [...sources];
    const ready = readyTree(clients);
    const sessions = new Map(activity.sessions.map((s) => [s.threadId, s]));
    const children = new Set(clients.flatMap((c) => Object.keys(c.parents)));
    for (const s of activity.sessions) if (s.parentThreadId) children.add(s.threadId);
    const used = new Set();
    const notifications = activity.notifications.filter((n) => {
      const key = identity(n);
      if (used.has(key)) return false;
      used.add(key);
      const allowed =
        !settings.statusOnly &&
        (!settings.strictRoots ||
          confirmed(n.threadId, settings.rootLinks, ready, children, sessions.get(n.threadId)));
      // Mode changes, reloads and late tree data must not replay a previously suppressed event.
      if (!allowed) decisions.set(key, null);
      else if (!decisions.has(key)) decisions.set(key, n.revision);
      if (decisions.size > 4096) decisions.delete(decisions.keys().next().value);
      return allowed && decisions.get(key) === n.revision;
    });
    return { ...activity, notifications };
  };
}
