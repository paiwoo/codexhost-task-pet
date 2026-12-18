// Only public metadata. The sidebar's first-prompt fallback is deliberately unavailable here.
const placeholder =
  /^(?:未命名(?:会话|对话|任务)?|新(?:建)?(?:会话|对话|任务)|untitled(?: session| thread| chat| task)?|new (?:session|thread|chat|task))$/iu;
const usable = (v) => (typeof v === "string" && !placeholder.test(v.trim()) ? v.trim() : "");
export function preferredTitle(session, node) {
  const stored = usable(session.title);
  const tree = usable(node?.title);
  const stamp = session.updatedAt ?? 0;
  const time = stamp > 1e12 ? stamp : stamp * 1000;
  return (
    (tree && (!stored || node.updatedAtMs > time) ? tree : stored) ||
    usable(session.taskName) ||
    usable(node?.taskName)
  );
}

// The token is independent of activity order, revision and display language.
function code(id) {
  let n = 2166136261;
  for (const ch of id) n = Math.imul(n ^ ch.codePointAt(0), 16777619);
  return (n >>> 0).toString(36).padStart(7, "0").slice(-5).toUpperCase();
}
export function displayLabels(sessions, fallback) {
  const labels = new Map();
  const occupied = new Set();
  const rows = [...sessions].sort((a, b) => (a.threadId < b.threadId ? -1 : a.threadId > b.threadId ? 1 : 0));
  const reserve = (row, text) => {
    const project = row.project || "";
    const id = row.threadId;
    const tag = code(id);
    const base = text || fallback(tag);
    let label = base;
    const taken = (name) => occupied.has(JSON.stringify([project, name]));
    if (text && taken(label)) label = tag + " · " + base;
    const unique = label;
    for (let i = 2; taken(label); i++) label = unique + "-" + i;
    occupied.add(JSON.stringify([project, label]));
    labels.set(id, label);
  };
  for (const row of rows) if (preferredTitle(row)) reserve(row, preferredTitle(row));
  for (const row of rows) if (!labels.has(row.threadId)) reserve(row, "");
  return labels;
}
