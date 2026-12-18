export function groupSessionFamilies(sessions) {
  const byId = new Map(sessions.map((session) => [session.threadId, session]));
  const order = new Map(sessions.map((session, index) => [session.threadId, index]));
  const roots = new Map();
  const families = new Map();

  for (const session of sessions) {
    const path = [];
    const positions = new Map();
    let current = session;
    let root;

    while (true) {
      const existingRoot = roots.get(current.threadId);
      if (existingRoot) {
        root = existingRoot;
        break;
      }
      const cycleStart = positions.get(current.threadId);
      if (cycleStart !== undefined) {
        root = path.slice(cycleStart).sort(
          (left, right) => order.get(left.threadId) - order.get(right.threadId),
        )[0];
        break;
      }
      positions.set(current.threadId, path.length);
      path.push(current);
      const parentId = current.parentThreadId;
      const parent = parentId ? byId.get(parentId) : undefined;
      if (!parent) {
        root = current;
        break;
      }
      current = parent;
    }

    for (const item of path) roots.set(item.threadId, root);
    let family = families.get(root.threadId);
    if (!family) {
      family = { session: root, agents: [] };
      families.set(root.threadId, family);
    }
    if (session.threadId !== root.threadId) family.agents.push(session);
  }

  for (const family of families.values()) {
    if (!family.agents.some((agent) => Number.isFinite(agent.delegatedAtMs))) continue;
    family.agents.sort((left, right) => {
      const leftHas = Number.isFinite(left.delegatedAtMs);
      const rightHas = Number.isFinite(right.delegatedAtMs);
      if (leftHas && rightHas && left.delegatedAtMs !== right.delegatedAtMs) {
        return left.delegatedAtMs - right.delegatedAtMs;
      }
      if (leftHas !== rightHas) return leftHas ? -1 : 1;
      return order.get(left.threadId) - order.get(right.threadId);
    });
  }

  return sessions.filter((session) => families.get(session.threadId)?.session === session)
    .map((session) => families.get(session.threadId));
}
