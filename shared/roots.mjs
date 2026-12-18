// Explicit user attestations, never inferred from absence in a child list.
export function roots(value = "") {
  if (typeof value !== "string" || value.length > 8192) throw Error("Invalid local thread list");
  const ids = new Set();
  for (const line of value.split(/\s+/).filter(Boolean)) {
    const id = /^thread:\/\/([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\?hostId=local$/i.exec(line)?.[1];
    if (!id || ids.size >= 100) throw Error("Use local thread links only (max 100)");
    ids.add(id.toLowerCase());
  }
  return ids;
}
export function confirmed(id, links, ready, children, session) {
  if (
    !ready ||
    children.has(id) ||
    session?.parentThreadId ||
    session?.source?.subAgent ||
    session?.source?.subagent ||
    session?.isSubagent ||
    session?.isRemote
  )
    return false;
  try {
    return roots(links).has(id);
  } catch {
    return false;
  }
}
export function identity(e) {
  return JSON.stringify([e.threadId, ["completed", "failed"].includes(e.kind) ? "terminal" : "input", e.key]);
}
