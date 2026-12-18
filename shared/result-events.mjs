// Playback has its own cursor. Reading a notification and playing a reaction
// are independent: acknowledgements must never restart or cancel a reaction.
export function createResultEvents() {
  let epoch;
  let revision = 0;
  return {
    read(activity) {
      if (
        typeof activity?.epoch !== "string" || !activity.epoch ||
        !Number.isSafeInteger(activity.revision) || activity.revision < 0
      ) return null;
      if (activity.epoch !== epoch) {
        // Includes the first real snapshot. Existing unread notifications are
        // history, not newly completed tasks. Empty startup state is ignored.
        epoch = activity.epoch;
        revision = activity.revision;
        return null;
      }
      if (activity.revision <= revision) return null;
      const previous = revision;
      revision = activity.revision;
      let result = null;
      for (const item of activity.notifications ?? []) {
        if (
          !["completed", "failed"].includes(item.kind) ||
          typeof item.threadId !== "string" || typeof item.key !== "string" ||
          !Number.isSafeInteger(item.revision) ||
          item.revision <= previous || item.revision > revision
        ) continue;
        result = mergeResults(result, { ...item, epoch });
      }
      return result;
    },
  };
}

export function createCompletionEvents() {
  let epoch;
  let revision = 0;
  return {
    read(activity) {
      if (
        typeof activity?.epoch !== "string" || !activity.epoch ||
        !Number.isSafeInteger(activity.revision) || activity.revision < 0
      ) return [];
      if (activity.epoch !== epoch) {
        epoch = activity.epoch;
        revision = activity.revision;
        return [];
      }
      if (activity.revision <= revision) return [];
      const previous = revision;
      revision = activity.revision;
      return (activity.notifications ?? [])
        .filter((item) =>
          item.kind === "completed" &&
          typeof item.threadId === "string" &&
          typeof item.key === "string" &&
          Number.isSafeInteger(item.revision) &&
          item.revision > previous &&
          item.revision <= revision,
        )
        .map((item) => ({ ...item, epoch }))
        .sort((left, right) => left.revision - right.revision);
    },
  };
}

// Host notifications are not sorted. Collapse a poll (or results received
// while the image is loading) to its newest failure, otherwise newest success.
export function mergeResults(current, incoming) {
  if (!current || current.epoch !== incoming.epoch) return incoming;
  if (current.kind !== incoming.kind)
    return incoming.kind === "failed" ? incoming : current;
  return incoming.revision > current.revision ? incoming : current;
}
