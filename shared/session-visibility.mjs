const MAX_READ_MARKERS = 256;

export function parseSessionReadMarkers(value) {
  const markers = new Map();
  if (!Array.isArray(value)) return markers;
  for (const entry of value.slice(-MAX_READ_MARKERS)) {
    if (!Array.isArray(entry) || entry.length !== 2) continue;
    const [threadId, marker] = entry;
    if (
      typeof threadId !== "string" ||
      !threadId ||
      threadId.length > 1024 ||
      !marker ||
      typeof marker.epoch !== "string" ||
      !Number.isSafeInteger(marker.revision) ||
      marker.revision < 0
    ) continue;
    markers.delete(threadId);
    markers.set(threadId, { epoch: marker.epoch, revision: marker.revision });
  }
  return markers;
}

export function sessionFamilyActivity(family, activity, readMarkers, desktopUnread = new Map()) {
  const threadIds = new Set([family.session.threadId, ...family.agents.map((agent) => agent.threadId)]);
  const unread = (activity.notifications ?? []).filter((notification) => {
    if (!threadIds.has(notification.threadId)) return false;
    if (desktopUnread?.has(notification.threadId)) return desktopUnread.get(notification.threadId) === true;
    const marker = readMarkers.get(notification.threadId);
    return !marker || marker.epoch !== activity.epoch || notification.revision > marker.revision;
  });
  const sessions = [family.session, ...family.agents];
  return {
    ...family,
    unread,
    active: sessions.some((session) => session.state === "running" || session.state === "waiting"),
  };
}

export function sessionReadThrough(activity, threadId) {
  return {
    epoch: activity.epoch,
    revision: Math.max(
      0,
      ...(activity.notifications ?? [])
        .filter((notification) => notification.threadId === threadId)
        .map((notification) => notification.revision),
    ),
  };
}

export function visibleSessionFamilies(families, activity, readMarkers, desktopUnread = new Map()) {
  return families
    .map((family) => sessionFamilyActivity(family, activity, readMarkers, desktopUnread))
    .filter(({ active, unread }) => active || unread.length > 0);
}

const taskPriority = { waiting: 0, failed: 0, running: 1 };

export function floatingSessionTiers(families, activity, readMarkers, desktopUnread = new Map(), mainOnly = false) {
  const threadIds = new Set((activity.sessions ?? []).map(({ threadId }) => threadId));
  const active = [];
  const completed = [];
  for (const family of families) {
    const { session, unread } = sessionFamilyActivity(family, activity, readMarkers, desktopUnread);
    // Group first, then hide finished helpers so an active grandchild stays with its root.
    const agents = mainOnly ? family.agents.filter((agent) =>
      agent.state === "waiting" || agent.state === "running" ||
      unread.some((item) => item.threadId === agent.threadId && item.kind !== "completed")) : family.agents;
    const orphan = Boolean(session.parentThreadId && !threadIds.has(session.parentThreadId));
    const needsInput = mainOnly && (session.state === "waiting" || agents.some((agent) => agent.state === "waiting"));
    const failed = mainOnly && unread.some((item) => item.kind === "failed");
    if (orphan && session.state !== "running" && session.state !== "waiting" && !needsInput && !failed) continue;
    // Keep a finished parent accessible as long as its collaborators are still working.
    const parentState = mainOnly && session.state === "failed" && !failed ? "idle" : session.state;
    const state = needsInput ? "waiting" : failed ? "failed"
      : Object.hasOwn(taskPriority, parentState) ? parentState
      : agents.some((agent) => agent.state === "waiting") ? "waiting"
        : agents.some((agent) => agent.state === "running") ? "running" : parentState;
    if (Object.hasOwn(taskPriority, state)) active.push({ session, agents, unread, state, orphan });
    else if (unread.length) completed.push({ session, agents, unread, state, orphan, tier: "completed" });
  }
  active.sort((left, right) => taskPriority[left.state] - taskPriority[right.state]);
  const hero = active.find((family) => !family.orphan);
  return {
    active: active.map((family) => ({ ...family, tier: family === hero ? "hero" : "secondary" })),
    completed,
  };
}

// Only events in the rendered completed families, never the whole activity watermark.
export function completionRevisions(completed) {
  return [...new Set(completed.flatMap(family => family.unread
    .filter(n => n.kind === "completed" && Number.isSafeInteger(n.revision) && n.revision > 0)
    .map(n => n.revision)))];
}
