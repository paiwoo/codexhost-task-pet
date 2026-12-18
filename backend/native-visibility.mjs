import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

export const fingerprint = (id) => createHash("sha256").update(id).digest("hex");
// Optional per-installation evidence. No private Host store, prompts or nicknames.
export async function localPresentation(dir) {
  const load = async (name) => readFile(join(dir, name)).catch(() => null);
  const bytes = await load("local-codex-icon.png");
  const icon =
    bytes && bytes.length <= 131072 && bytes.subarray(0, 8).toString("hex") === "89504e470d0a1a0a"
      ? "data:image/png;base64," + bytes.toString("base64")
      : null;
  const file = await load("native-visibility-v1.json");
  const config = file ? JSON.parse(file.toString("utf8")) : null;
  return { icon, filter: nativeVisibility(config) };
}
export function nativeVisibility(config) {
  const excluded = new Set(config?.children ?? []);
  const known = new Set(config?.ordinary ?? []);
  const visibleRows = new Set();
  function remember(ids) {
    for (const id of ids) {
      if (typeof id !== "string" || !id || id.length > 1024) continue;
      visibleRows.add(id);
      if (visibleRows.size > 512) visibleRows.delete(visibleRows.values().next().value);
    }
  }
  function project(activity) {
    const hidden = new Set();
    for (const s of activity.sessions) {
      const id = s.threadId;
      const native = s.source?.subAgent || s.source?.subagent || s.isSubagent || s.isSubAgent;
      if (native) excluded.add(fingerprint(id));
      if (
        native ||
        excluded.has(fingerprint(id)) ||
        (config?.requireEvidence &&
          s.harness?.id === "codex" &&
          !known.has(fingerprint(id)) &&
          !visibleRows.has(id))
      )
        hidden.add(id);
    }
    // Exclude unidentifiable notifications beyond the Host's 32-row window in evidence mode.
    const sessions = activity.sessions.filter((s) => !hidden.has(s.threadId));
    const shown = new Set(sessions.map((s) => s.threadId));
    const count = (state) => sessions.filter((s) => s.state === state).length;
    const removed = (state) =>
      activity.sessions.filter((s) => hidden.has(s.threadId) && s.state === state).length;
    return {
      ...activity,
      sessions,
      notifications: activity.notifications.filter(
        (n) =>
          !hidden.has(n.threadId) &&
          (typeof n.threadId !== "string" || !excluded.has(fingerprint(n.threadId))) &&
          (!config?.requireEvidence || shown.has(n.threadId)),
      ),
      running: config?.requireEvidence
        ? count("running")
        : Math.max(0, activity.running - removed("running")),
      waiting: config?.requireEvidence
        ? count("waiting")
        : Math.max(0, activity.waiting - removed("waiting")),
    };
  }
  return { project, remember };
}
