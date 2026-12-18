import { createHash } from "node:crypto";
import { groupSessionFamilies } from "../shared/session-families.mjs";
import {
  floatingSessionTiers,
  parseSessionReadMarkers,
  completionRevisions,
} from "../shared/session-visibility.mjs";

// Native completion keys are [threadId, turnId]. A different turn always gets a fresh key.
// For opaque providers stay within the original activity epoch and revision.
function receipt(epoch, n) {
  let stable = false;
  try {
    const pair = JSON.parse(n.key);
    stable =
      Array.isArray(pair) &&
      pair.length === 2 &&
      pair[0] === n.threadId &&
      typeof pair[1] === "string" &&
      !!pair[1];
  } catch {
    /* opaque key */
  }
  return createHash("sha256")
    .update(JSON.stringify(stable ? [n.threadId, n.key] : [epoch, n.threadId, n.key, n.revision]))
    .digest("base64url");
}
const markers = (value) =>
  new Set(
    Array.isArray(value) ? value.slice(-256).filter((x) => typeof x === "string" && x.length === 43) : [],
  );
export function hideReadCompletions(activity, saved) {
  const known = markers(saved);
  if (!known.size) return activity;
  return {
    ...activity,
    notifications: activity.notifications.filter(
      (n) => n.kind !== "completed" || !known.has(receipt(activity.epoch, n)),
    ),
  };
}

export function markCompleted(state, input, saved, raw = state.activity) {
  const { activity, settings, sessionRead, desktopUnread } = state;
  if (
    !activity.epoch ||
    input.epoch !== activity.epoch ||
    !Array.isArray(input.revisions) ||
    !input.revisions.length ||
    input.revisions.length > 256 ||
    !input.revisions.every((r) => Number.isSafeInteger(r) && r > 0 && r <= activity.revision)
  )
    throw Error("Invalid completion snapshot");
  const { completed } = floatingSessionTiers(
    groupSessionFamilies(activity.sessions),
    activity,
    parseSessionReadMarkers(sessionRead),
    new Map(desktopUnread),
    settings.mainSessionsOnly === true,
  );
  const allowed = new Set(completionRevisions(completed));
  const wanted = new Set(input.revisions);
  const known = markers(saved);
  // Keep receipts still present in the unfiltered Host window when pruning old entries.
  const live = new Set(
    raw.notifications.filter((n) => n.kind === "completed").map((n) => receipt(raw.epoch, n)),
  );
  const add = new Set();
  for (const n of activity.notifications) {
    if (n.kind !== "completed") continue;
    const key = receipt(activity.epoch, n);

    if (allowed.has(n.revision) && wanted.has(n.revision)) add.add(key);
  }
  if (!add.size) return null;
  return [...[...known].filter((k) => !live.has(k)), ...[...known].filter((k) => live.has(k)), ...add].slice(
    -256,
  );
}
