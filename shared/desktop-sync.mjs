import { preferredTitle } from "./session-labels.mjs";
const LIMITS = { parents: 512, delegations: 512, nodes: 256, unread: 512 };
const MAX_ID = 1024;
const MAX_TEXT = 2048;
const STATUSES = new Set(["running", "waiting", "idle", "unknown", "completed", "failed"]);

const cleanString = (value, max = MAX_TEXT) =>
  typeof value === "string" && value.length > 0 && value.length <= max ? value : "";
const record = (value) => (value && typeof value === "object" && !Array.isArray(value) ? value : {});
const cleanTimestamp = (value) => {
  const raw =
    value && typeof value === "object" && !Array.isArray(value) ? value.createdAtMs : value;
  return Number.isSafeInteger(raw) && raw >= 0 ? raw : undefined;
};
const isActiveStatus = (status) => status === "running" || status === "waiting";

export function sanitizeDesktopSync(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { parents: {}, nodes: {}, unread: {} };
  }
  if (input.disconnect === true) {
    return { disconnect: true, parents: {}, nodes: {}, unread: {} };
  }

  const parents = {};
  for (const [threadId, parentId] of Object.entries(record(input.parents)).slice(
    0,
    LIMITS.parents,
  )) {
    const id = cleanString(threadId, MAX_ID);
    const parent = cleanString(parentId, MAX_ID);
    if (id && parent && id !== parent) parents[id] = parent;
  }
  const delegations = {};
  for (const [threadId, value] of Object.entries(record(input.delegations)).slice(
    0,
    LIMITS.delegations,
  )) {
    const id = cleanString(threadId, MAX_ID);
    const createdAtMs = cleanTimestamp(value);
    if (id && createdAtMs !== undefined) delegations[id] = createdAtMs;
  }
  const nodes = {};
  for (const [threadId, value] of Object.entries(record(input.nodes)).slice(0, LIMITS.nodes)) {
    const id = cleanString(threadId, MAX_ID);
    if (!id || !value || typeof value !== "object" || Array.isArray(value)) continue;
    const status = STATUSES.has(value.status) ? value.status : "unknown";
    const node = {
      harnessId: cleanString(value.harnessId, 128),
      status,
      archived: value.archived === true,
    };
    const title = cleanString(preferredTitle(value));
    const harnessName = cleanString(value.harnessName, 256);
    if (title) node.title = title;
    if (harnessName) node.harnessName = harnessName;
    if (Number.isFinite(value.updatedAtMs) && value.updatedAtMs >= 0) {
      node.updatedAtMs = value.updatedAtMs;
    }
    nodes[id] = node;
  }
  const unread = {};
  for (const [threadId, value] of Object.entries(record(input.unread)).slice(0, LIMITS.unread)) {
    const id = cleanString(threadId, MAX_ID);
    if (id && typeof value === "boolean") unread[id] = value;
  }
  const activeThreadId = cleanString(input.activeThreadId, MAX_ID);
  return {
    parents,
    ...(Object.keys(delegations).length ? { delegations } : {}),
    nodes,
    unread,
    ...(activeThreadId ? { activeThreadId } : {}),
    ...(input.canNavigate === true ? { canNavigate: true } : {}),
    ...(input.focused === true ? { focused: true } : {}),
  };
}

export function projectThreadTreeSnapshot(snapshot, { harnessNames = new Map(), describeHarness } = {}) {
  const incomingParents = record(snapshot?.parents);
  const incomingNodes = record(snapshot?.nodes);
  const incomingDelegations = record(snapshot?.delegations);
  const selected = new Set();
  const active = Object.entries(incomingNodes)
    .filter(([, node]) => node && node.archived !== true && isActiveStatus(node.status))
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
    if (selected.size >= LIMITS.nodes) break;
    selected.add(id);
  }
  const ranked = [...selected]
    .sort((a, b) => {
      const an = incomingNodes[a] || {};
      const bn = incomingNodes[b] || {};
      return (
        (isActiveStatus(bn.status) ? 1 : 0) - (isActiveStatus(an.status) ? 1 : 0) ||
        (bn.updatedAtMs || 0) - (an.updatedAtMs || 0)
      );
    })
    .slice(0, LIMITS.nodes);
  const keep = new Set(ranked);
  const nodes = {};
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
    const title = preferredTitle(node);
    if (title) clean.title = title.slice(0, MAX_TEXT);
    if (Number.isFinite(node.updatedAtMs) && node.updatedAtMs >= 0) {
      clean.updatedAtMs = node.updatedAtMs;
    }
    if (harnessId && !harnessNames.has(harnessId) && typeof describeHarness === "function") {
      try {
        const described = describeHarness(harnessId);
        if (described?.name) harnessNames.set(harnessId, String(described.name).slice(0, 256));
      } catch {
        // Harness names are optional.
      }
    }
    if (harnessNames.has(harnessId)) clean.harnessName = harnessNames.get(harnessId);
    nodes[id] = clean;
  }
  const parents = {};
  const parentEntries = Object.entries(incomingParents);
  for (const preferKeep of [true, false]) {
    for (const [id, parent] of parentEntries) {
      if (Object.keys(parents).length >= LIMITS.parents) break;
      if (Object.hasOwn(parents, id)) continue;
      if (typeof parent !== "string" || !parent || id === parent) continue;
      if (incomingNodes[id]?.archived === true) continue;
      if (preferKeep && !keep.has(id)) continue;
      parents[id] = parent;
    }
  }
  const delegations = {};
  for (const [id, value] of Object.entries(incomingDelegations)) {
    if (Object.keys(delegations).length >= LIMITS.delegations) break;
    if (!Object.hasOwn(parents, id)) continue;
    const createdAtMs = cleanTimestamp(value);
    if (createdAtMs !== undefined) delegations[id] = createdAtMs;
  }
  return { parents, delegations, nodes };
}

export function combineClientSyncs(entries) {
  const parents = {};
  const delegations = {};
  const nodes = {};
  const unread = {};
  const activeThreadIds = [];
  const ordered = [...(entries ?? [])].filter((item) => item && !item.disconnect);
  // Process Web sources first so Desktop's native unread and hierarchy take precedence on ties.
  ordered.sort((left, right) => (left.source === "desktop" ? 1 : 0) - (right.source === "desktop" ? 1 : 0));

  for (const entry of ordered) {
    for (const [id, parent] of Object.entries(record(entry.parents))) {
      if (Object.keys(parents).length >= LIMITS.parents && !Object.hasOwn(parents, id)) continue;
      parents[id] = parent;
    }
    for (const [id, createdAtMs] of Object.entries(record(entry.delegations))) {
      if (Object.keys(delegations).length >= LIMITS.delegations && !Object.hasOwn(delegations, id)) {
        continue;
      }
      if (!Object.hasOwn(delegations, id) || createdAtMs < delegations[id]) {
        delegations[id] = createdAtMs;
      }
    }
    for (const [id, incoming] of Object.entries(record(entry.nodes))) {
      const existing = nodes[id];
      if (!existing) {
        if (Object.keys(nodes).length >= LIMITS.nodes) continue;
        nodes[id] = { ...incoming };
        continue;
      }
      const incomingUpdated = incoming.updatedAtMs ?? 0;
      const existingUpdated = existing.updatedAtMs ?? 0;
      // A cached running flag must not outrank a newer idle state. Unknown
      // supplies metadata only and must not advance a known state's timestamp.
      const preferIncoming = (incoming.status === "unknown") !== (existing.status === "unknown")
        ? existing.status === "unknown"
        : incomingUpdated >= existingUpdated;
      const primary = preferIncoming ? incoming : existing;
      const fallback = preferIncoming ? existing : incoming;
      nodes[id] = {
        ...primary,
        harnessId: primary.harnessId || fallback.harnessId,
        ...(primary.title || fallback.title ? { title: (fallback.updatedAtMs ?? 0) > (primary.updatedAtMs ?? 0)
          ? fallback.title || primary.title : primary.title || fallback.title } : {}),
        ...(primary.harnessName || fallback.harnessName
          ? { harnessName: primary.harnessName || fallback.harnessName }
          : {}),
      };
    }
    for (const [id, value] of Object.entries(record(entry.unread))) {
      if (typeof value !== "boolean") continue;
      if (Object.keys(unread).length >= LIMITS.unread && !Object.hasOwn(unread, id)) continue;
      unread[id] = value;
    }
    if (entry.activeThreadId && !activeThreadIds.includes(entry.activeThreadId)) {
      activeThreadIds.push(entry.activeThreadId);
    }
  }

  return {
    parents,
    ...(Object.keys(delegations).length ? { delegations } : {}),
    nodes,
    unread,
    ...(activeThreadIds.length ? { activeThreadIds } : {}),
  };
}

const asSession = (threadId, node, parentThreadId, delegatedAtMs) => {
  const harnessId = node.harnessId || "codex";
  return {
    threadId,
    ...(parentThreadId ? { parentThreadId } : {}),
    ...(delegatedAtMs !== undefined ? { delegatedAtMs } : {}),
    title: node.title || "",
    project: "",
    harness: {
      id: harnessId,
      name: node.harnessName || (harnessId === "codex" ? "Codex" : harnessId),
    },
    state:
      node.status === "running" || node.status === "waiting"
        ? node.status
        : node.status === "unknown"
          ? "idle"
          : node.status,
    updatedAt: Math.floor((node.updatedAtMs ?? 0) / 1000),
  };
};

export function mergeActivityWithDesktop(activity, desktopState, { includeActiveParents = false } = {}) {
  const source = activity && typeof activity === "object" ? activity : {};
  const desktop = desktopState && typeof desktopState === "object" ? desktopState : {};
  const parents = record(desktop.parents);
  const delegations = record(desktop.delegations);
  const nodes = record(desktop.nodes);
  const sessions = (Array.isArray(source.sessions) ? source.sessions : []).map((session) => {
    const node = nodes[session.threadId];
    const delegatedAtMs = cleanTimestamp(delegations[session.threadId]);
    const title = preferredTitle(session,node);
    return {
      ...session,
      ...(!session.parentThreadId &&
      parents[session.threadId] &&
      parents[session.threadId] !== session.threadId
        ? { parentThreadId: parents[session.threadId] }
        : {}),
      ...(session.delegatedAtMs === undefined && delegatedAtMs !== undefined
        ? { delegatedAtMs }
        : {}),
      ...(title ? { title } : {}),
    };
  });
  const existing = new Map(sessions.map((session) => [session.threadId, session]));
  // Host totals include running sessions outside its 32-row summary. Only
  // fill gaps for native Codex, without expiring long-running Host sessions.
  const listedRunning = sessions.filter((session) => session.state === "running").length;
  const hostRunning = Number.isSafeInteger(source.running) && source.running >= 0
    ? source.running : undefined;
  let available = (hostRunning ?? Infinity) - listedRunning;
  const notifications = Array.isArray(source.notifications) ? source.notifications : [];
  const terminal = new Set(notifications
    .filter((item) => item?.kind === "completed" || item?.kind === "failed")
    .map((item) => item.threadId));
  const activeIds = Object.entries(nodes)
    .filter(([, node]) => !node.archived && isActiveStatus(node.status))
    .sort(([, a], [, b]) => (b.updatedAtMs ?? 0) - (a.updatedAtMs ?? 0))
    .map(([id]) => id);
  const seeds = activeIds.filter((id) => {
    if (existing.has(id)) return false;
    const node = nodes[id];
    if (node.status !== "running" || (node.harnessId && node.harnessId !== "codex")) return true;
    if (available <= 0 || terminal.has(id)) return false;
    available--;
    return true;
  });
  const active = new Set(seeds);
  const included = new Set(seeds);
  // A child may already be in the Host summary while its idle parent is only in the tree.
  if (includeActiveParents) {
    for (const session of sessions) {
      if (isActiveStatus(session.state) || session.state === "failed") seeds.push(session.threadId);
    }
  }
  for (const id of seeds) {
    let parent = parents[id];
    const seen = new Set([id]);
    while (parent && !seen.has(parent) && nodes[parent] && (!includeActiveParents || !nodes[parent].archived)) {
      seen.add(parent);
      included.add(parent);
      parent = parents[parent];
    }
  }
  const added = [];
  for (const id of included) {
    if (existing.has(id) || !nodes[id]) continue;
    // A filtered node may still be needed as an ancestor for grouping.
    const node = !active.has(id) && isActiveStatus(nodes[id].status)
      ? { ...nodes[id], status: "idle" } : nodes[id];
    const parent = parents[id];
    added.push(
      asSession(
        id,
        node,
        parent && parent !== id ? parent : undefined,
        cleanTimestamp(delegations[id]),
      ),
    );
  }
  const initial = sessions.slice(0, 32);
  const output = [...initial, ...added];
  const deduped = [...new Map(output.map((session) => [session.threadId, session])).values()];
  const activityActive = sessions.filter((session) => isActiveStatus(session.state));
  const seededRunning = added.filter((session) => session.state === "running").length;
  const seededWaiting = added.filter((session) => session.state === "waiting").length;
  const prioritized = [
    ...activityActive,
    ...added.filter((session) => isActiveStatus(session.state)),
    ...added.filter((session) => !isActiveStatus(session.state)),
    ...deduped.filter((session) => !activityActive.includes(session) && !added.includes(session)),
  ];
  const limited = [...new Map(prioritized.map((session) => [session.threadId, session])).values()].slice(
    0,
    32,
  );
  return {
    ...source,
    sessions: limited.length ? limited : deduped.slice(0, 32),
    running: Math.max(hostRunning ?? 0, listedRunning + seededRunning),
    waiting: Math.max(0, Number.isFinite(source.waiting) ? source.waiting : 0) + seededWaiting,
    notifications,
  };
}

export function extractDesktopReadIds(desktopState) {
  return Object.entries(record(desktopState?.unread))
    .filter(([, unread]) => unread === false)
    .map(([threadId]) => threadId);
}
