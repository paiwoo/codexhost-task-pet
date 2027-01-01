import { createSprite, petState } from "../shared/sprite.mjs";
import { translate } from "./strings.mjs";
import { createHarnessIcons } from "./harness-icons.mjs";
import { createSizeSlider } from "../shared/size-slider.mjs";
import { groupSessionFamilies } from "../shared/session-families.mjs";
import { displayLabels } from "../shared/session-labels.mjs";
import { completionRevisions, parseSessionReadMarkers, sessionReadThrough, floatingSessionTiers } from "../shared/session-visibility.mjs";
import { createCompletionEvents } from "../shared/result-events.mjs";

const root = document.querySelector("#pet");
const clickThroughSupported = window.codexhostWindow?.clickThroughSupported !== false;
document.documentElement.dataset.clickThrough = String(clickThroughSupported);
const locale = navigator.language;
const message = (key, values) => translate(locale, key, values);
document.documentElement.lang = locale;
root.innerHTML = `<div class="companion">
  <section class="session-panel" id="overview" aria-label="Task cards" hidden>
    <div class="tasks-view">
      <div class="session-list" aria-label="Recent sessions">
        <div class="completed-dock" hidden>
          <div class="completed-head">
            <button class="completed-check" type="button"><span aria-hidden="true">✓</span></button>
            <button class="completed-toggle" type="button" aria-expanded="false" aria-controls="completed-tasks"><span class="completed-label"></span><span class="mini-icons" aria-hidden="true"></span><span class="disclosure" aria-hidden="true">▾</span></button>
          </div>
          <div class="inline-drawer completed-drawer" id="completed-tasks" inert><div class="drawer-content completed-list"></div></div>
        </div>
      </div>
      <button class="scroll-hint" data-direction="top" type="button" hidden></button>
      <button class="scroll-hint" data-direction="bottom" type="button" hidden></button>
    </div>
    <div class="window-preferences" id="window-preferences" hidden><p class="preference-intro" data-label="preferencesHint"></p><div class="preference-fields"><label class="size-setting"><span data-label="size"></span><output class="size-value"></output><input class="size" type="range" min="120" max="260" step="4"></label><label><span><strong data-label="hover"></strong><small data-label="hoverHint"></small></span><input class="hover-expand" type="checkbox" role="switch"></label><label><span><strong data-label="mainSessionsOnly"></strong><small data-label="mainSessionsHint"></small></span><input class="main-sessions-only" type="checkbox" role="switch"></label><label><span><strong data-label="completionPopup"></strong><small data-label="completionPopupHint"></small></span><input class="completion-popup" type="checkbox" role="switch"></label><label><span><strong data-label="bubble"></strong><small data-label="bubbleHint"></small></span><input class="show-status" type="checkbox" role="switch"></label><label><span><strong data-label="lock"></strong><small data-label="lockHint"></small></span><input class="lock-position" type="checkbox" role="switch"></label></div><button class="back secondary" data-label="back"></button><button class="hide quiet" data-label="hide"></button></div>
    <p class="feedback" role="status" hidden></p>
  </section>
  <div class="pet-stage">
    <div class="status" role="status" aria-live="polite"><strong></strong><span></span><button class="status-toggle" type="button" aria-controls="overview" aria-expanded="false" hidden></button></div>
    <button class="pet-button" aria-controls="overview" aria-expanded="false"><canvas aria-hidden="true"></canvas></button>
    <aside class="completion-toast" aria-label="Completed tasks" hidden><div class="completion-toast-stack" aria-live="polite"></div><button class="completion-page" type="button" hidden></button></aside>
  </div>
</div>
<template id="completion-toast-template"><article class="completion-toast-card"><div class="completion-progress" aria-hidden="true"></div><button class="completion-open" type="button"><span class="completion-avatar" aria-hidden="true"><span class="harness-icon"></span><span class="completion-mark"><svg viewBox="0 0 16 16" fill="none"><path d="m4 8 2.5 2.5L12 5" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></span></span><span class="completion-copy"><strong class="completion-name"></strong><small class="completion-context"><span data-label="stateCompleted"></span><span class="completion-agent"></span></small></span></button><button class="completion-dismiss" type="button" aria-label="Dismiss">×</button></article></template>`;
const query = (selector) => root.querySelector(selector);
for (const node of root.querySelectorAll("[data-label]"))
  node.textContent = message(node.dataset.label);
query(".session-list").setAttribute("aria-label", message("sessions"));
query(".hide").title = message("hideHint");
query(".status").setAttribute("aria-label", message("statusBubble"));
const statusToggle = query(".status-toggle");
statusToggle.setAttribute("aria-label", message("sessions"));
for (const node of query("#completion-toast-template").content.querySelectorAll("[data-label]"))
  node.textContent = message(node.dataset.label);
query("#completion-toast-template").content
  .querySelector(".completion-dismiss").setAttribute("aria-label", message("dismissCompletion"));
query(".size").setAttribute("aria-label", message("size"));
query(".session-list").title = message("more");
query(".hide").setAttribute("aria-label", message("hide"));
const controller = new AbortController();
const signal = controller.signal;
const renderHarnessIcon = createHarnessIcons(signal, message("unknownAgent"));
const on = (selector, type, listener) =>
  query(selector).addEventListener(type, listener, { signal });
let sprite, identity, snapshot, refreshing, refreshQueued = false, poll, hoverTimer, leaveTimer, feedbackTimer, dragStart;
const completionDuration = 4800;
const exitDuration = 170;
const toast = query(".completion-toast");
const toastStack = query(".completion-toast-stack");
const toastPage = query(".completion-page");
const completionToasts = new Map();
let frontToast, countingToast, completionTimer, lastToastWheel;
let toastHovered = false;
let panelEntryTimer, panelExitTimer, scrollFrame;
const panel = query(".session-panel");
const tasksView = query(".tasks-view");
panel.dataset.motion = "closed";
let sessionReadMarkers = new Map();
let desktopUnread = new Map();
const completionEvents = createCompletionEvents();
const sessionList = query(".session-list");
const completedDock = query(".completed-dock");
const completedCheck = query(".completed-check");
completedCheck.title = message("readAll");
completedCheck.setAttribute("aria-label", completedCheck.title);
let batchPending = false;
let batch = null;
let labels = new Map();
const nameOf = (session) => labels.get(session.threadId) || session.title || message("untitled");
const completedToggle = query(".completed-toggle");
const completedDrawer = query(".completed-drawer");
const completedList = query(".completed-list");
const rows = new Map();
const remoteRows = new Map();
const childRows = new Map();
let nextDrawerId = 0;
let dockManuallyOpen;
let hasActiveTasks = false;
const completionHighlights = new Map();
let stopped = false,
  expanded = false,
  pinned = false,
  suppressed = false,
  pointerInside = false,
  petHovered = false,
  keyboardFocus = false,
  keyboardNavigation = false;
const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)") ?? { matches: false, addEventListener() {} };
const updateSpriteState = () => {
  if (!sprite) return;
  sprite.setState(petState(snapshot?.activity).status, {
    running: snapshot?.activity?.running ?? 0,
    hover: petHovered,
  });
};
const hoverPet = (value) => {
  if (petHovered === value) return;
  petHovered = value;
  updateSpriteState();
};
on(".pet-button", "pointerenter", (event) => {
  if (event.pointerType === "mouse") hoverPet(true);
});
on(".pet-button", "pointerleave", () => hoverPet(false));
on(".pet-button", "pointercancel", () => hoverPet(false));
const cancelCollapse = () => {
  clearTimeout(leaveTimer);
  leaveTimer = undefined;
};
const updateHitRegions = () => {
  if (document.documentElement.dataset.clickThrough === "false") return;
  const regions = [];
  const include = (node) => {
    const rect = node.getBoundingClientRect();
    const x = Math.max(0, rect.left);
    const y = Math.max(0, rect.top);
    const width = Math.min(window.innerWidth, rect.right) - x;
    const height = Math.min(window.innerHeight, rect.bottom) - y;
    if (width > 0 && height > 0) regions.push({ x, y, width, height });
  };
  include(query(".pet-button"));
  if (!statusToggle.hidden) include(statusToggle);
  if (frontToast) include(toast);
  // Keep the list's region during its exit so re-entry can reverse the transition.
  if (!panel.hidden) {
    include(tasksView.hidden ? query(".window-preferences") : sessionList);
    include(query(".feedback"));
  }
  void window.codexhostWindow?.setHitRegions(regions).then((supported) => {
    if (!supported) document.documentElement.dataset.clickThrough = "false";
  }).catch(() => undefined);
};
const scrollHints = [...tasksView.querySelectorAll(".scroll-hint")];
const updateList = () => {
  if (tasksView.hidden || panel.hidden) return;
  const { scrollTop, scrollHeight, clientHeight } = sessionList;
  const end = scrollTop + clientHeight;
  const fadeTop = scrollTop > 1;
  const fadeBottom = scrollHeight - end > 1;
  sessionList.dataset.fadeTop = String(fadeTop);
  sessionList.dataset.fadeBottom = String(fadeBottom);
  let above = 0;
  let below = 0;
  let visibleIndex = 0;
  for (const card of sessionList.children) {
    if (card.hidden || !card.matches(".session-card, .completed-dock")) continue;
    const start = card.offsetTop;
    const finish = start + card.offsetHeight;
    if (start < scrollTop + 1 && fadeTop) above++;
    if (finish > end - 1 && fadeBottom) below++;
    if (panel.dataset.motion === "closed") {
      const visible = finish > scrollTop && start < end;
      card.style.setProperty("--ripple-delay", `${visible ? 26 * visibleIndex++ : 0}ms`);
    }
  }
  for (const [index, hint] of scrollHints.entries()) {
    const count = index === 0 ? above : below;
    hint.hidden = !(index === 0 ? fadeTop : fadeBottom);
    const label = message(index === 0 ? "scrollAbove" : "scrollBelow", { count: Math.max(1, count) });
    if (hint.textContent !== label) hint.textContent = label;
  }
  return Math.max(0, visibleIndex - 1) * 26;
};
const layoutChanged = () => {
  if (!panel.hidden) {
    const pet = query(".pet-button").getBoundingClientRect();
    const stage = query(".pet-stage").getBoundingClientRect();
    const height = panel.offsetHeight;
    const center = pet.top + pet.height / 2;
    const centeredLift = stage.bottom - center - height / 2;
    const maximumLift = 2 * stage.bottom - window.innerHeight - height;
    const margin = `${Math.max(0, Math.min(centeredLift, maximumLift))}px`;
    if (panel.style.marginBottom !== margin) panel.style.marginBottom = margin;
  }
  updateList();
  updateHitRegions();
};
const resize = new ResizeObserver(layoutChanged);
for (const node of [query(".companion"), panel, sessionList, toast, completedDrawer, statusToggle]) resize.observe(node);
const setNarrowLayout = () => {
  document.documentElement.dataset.narrow = String(window.innerWidth < 556);
};
setNarrowLayout();
window.addEventListener("resize", () => {
  setNarrowLayout();
  layoutChanged();
}, { signal });
on(".session-list", "scroll", () => {
  if (scrollFrame !== undefined) return;
  scrollFrame = window.requestAnimationFrame(() => {
    scrollFrame = undefined;
    updateList();
  });
});
for (const [index, hint] of scrollHints.entries()) {
  hint.addEventListener("click", () => {
    sessionList.scrollBy({ top: (index === 0 ? -1 : 1) * Math.max(70, sessionList.clientHeight * 0.36), behavior: reducedMotion.matches ? "instant" : "smooth" });
  }, { signal });
}
const sessionDisplayTitle = (title) => {
  if (!/^(?:[a-z]:[\\/]|\\\\|\/)/i.test(title)) return title;
  return title.split(/[\\/]/).filter(Boolean).at(-1) || title;
};
const toastOrder = () => [...completionToasts.values()].reverse().filter((item) => !item.exiting);
const stopCountdown = () => {
  if (!countingToast) return;
  clearTimeout(completionTimer);
  countingToast.remaining = Math.max(0, countingToast.deadline - Date.now());
  countingToast.card.dataset.counting = "false";
  countingToast = undefined;
};
const syncCountdown = () => {
  const next = !toastHovered && !(keyboardNavigation && toast.contains(document.activeElement)) && !frontToast?.exiting
    ? frontToast : undefined;
  if (countingToast === next) return;
  stopCountdown();
  if (!next) return;
  countingToast = next;
  next.deadline = Date.now() + next.remaining;
  next.card.dataset.counting = "true";
  completionTimer = setTimeout(() => dismissCompletionToast(next), next.remaining);
};
const updateCompletionToastDepths = () => {
  const order = toastOrder();
  const selected = order.indexOf(frontToast);
  for (const [index, item] of order.entries()) {
    const depth = selected < 0 ? index + 1 : (index - selected + order.length) % order.length;
    item.card.dataset.depth = String(depth);
    item.card.inert = depth !== 0;
    item.card.setAttribute("aria-hidden", String(depth !== 0));
    for (const control of item.card.querySelectorAll("button")) control.tabIndex = depth === 0 ? 0 : -1;
  }
  toast.hidden = completionToasts.size === 0;
  if (toast.hidden) toastHovered = false;
  toast.setAttribute("aria-label", message("completedTaskCount", { count: order.length }));
  toastPage.hidden = selected < 0 || order.length < 2;
  toastPage.disabled = false;
  if (!toastPage.hidden) {
    toastPage.textContent = `${selected + 1}/${order.length}`;
    toastPage.setAttribute("aria-label", message("nextCompletion", { page: selected + 1, count: order.length }));
  }
  syncCountdown();
  updateHitRegions();
};
const removeCompletionToast = (item) => {
  clearTimeout(item.exitTimer);
  completionToasts.delete(item.key);
  item.card.remove();
};
const dismissCompletionToast = (item) => {
  if (item !== frontToast || item.exiting) return;
  const order = toastOrder();
  const next = order[(order.indexOf(item) + 1) % order.length];
  const restoreFocus = item.card.contains(document.activeElement);
  item.exiting = true;
  toastPage.disabled = true;
  syncCountdown();
  const finish = () => {
    removeCompletionToast(item);
    if (frontToast === item) frontToast = next !== item && completionToasts.has(next.key) ? next : toastOrder()[0];
    updateCompletionToastDepths();
    if (restoreFocus && document.activeElement === document.body)
      (frontToast?.card.querySelector(".completion-open") ?? query(".pet-button")).focus({ preventScroll: true });
  };
  item.card.classList.remove("is-entering");
  item.card.classList.add("is-exiting");
  item.card.inert = true;
  if (reducedMotion.matches) finish();
  else item.exitTimer = setTimeout(finish, exitDuration);
};
const rotateCompletionToast = (direction) => {
  const order = toastOrder();
  const selected = order.indexOf(frontToast);
  if (order.length < 2 || selected < 0) return;
  const restoreFocus = frontToast.card.contains(document.activeElement);
  frontToast = order[(selected + direction + order.length) % order.length];
  updateCompletionToastDepths();
  if (restoreFocus) frontToast.card.querySelector(".completion-open").focus({ preventScroll: true });
};
const completionKey = (epoch, item) => item.remoteId ?? JSON.stringify([epoch, item.threadId, item.key, item.revision]);
const updateToastTitle = (card, session) => {
  const sessionName = nameOf(session);
  const agentName = session.harness?.name || message("unknownAgent");
  card.querySelector(".completion-name").textContent = sessionDisplayTitle(sessionName);
  card.querySelector(".completion-agent").textContent = agentName;
  const open = card.querySelector(".completion-open");
  open.title = sessionName;
  open.setAttribute("aria-label", `${message("taskComplete")} · ${sessionName} · ${agentName}`);
};
const addCompletionToast = (session, result) => {
  const key = completionKey(result.epoch, result);
  if (completionToasts.has(key)) return;
  if (completionToasts.size >= 3) removeCompletionToast(completionToasts.values().next().value);
  const card = query("#completion-toast-template").content.firstElementChild.cloneNode(true);
  if (result.remoteId) card.dataset.remoteId = result.remoteId;
  else card.dataset.threadId = session.threadId;
  card.dataset.counting = "false";
  card.style.setProperty("--completion-duration", `${completionDuration}ms`);
  updateToastTitle(card, session);
  renderHarnessIcon(card.querySelector(".harness-icon"), session.harness);
  const item = { key, card, remaining: completionDuration };
  completionToasts.set(key, item);
  toastStack.prepend(card);
  return item;
};
on(".completion-toast", "pointerenter", (event) => {
  if (event.pointerType !== "mouse") return;
  toastHovered = true;
  syncCountdown();
});
const leaveToast = () => {
  toastHovered = false;
  syncCountdown();
};
on(".completion-toast", "pointerleave", leaveToast);
on(".completion-toast", "pointercancel", leaveToast);
on(".completion-toast", "focusin", syncCountdown);
on(".completion-toast", "focusout", () => queueMicrotask(() => { if (!stopped) syncCountdown(); }));
on(".completion-page", "click", (event) => rotateCompletionToast(event.shiftKey ? -1 : 1));
const wheelToast = (event) => {
  if (toastOrder().length < 2 || !event.deltaY) return;
  event.preventDefault();
  if (lastToastWheel !== undefined && Date.now() - lastToastWheel < 240) return;
  lastToastWheel = Date.now();
  rotateCompletionToast(Math.sign(event.deltaY));
};
toast.addEventListener("wheel", wheelToast, { signal, passive: false });
on(".completion-toast-stack", "animationend", (event) => {
  if (event.animationName === "completion-toast-arrive") event.target.classList.remove("is-entering");
});
const finishPanelExit = () => {
  clearTimeout(panelExitTimer);
  panelExitTimer = undefined;
  panel.hidden = true;
  panel.inert = true;
  panel.dataset.motion = "closed";
  updateHitRegions();
};
const expand = (value) => {
  if (expanded === value) return;
  expanded = value;
  query(".pet-button").setAttribute("aria-expanded", String(value));
  statusToggle.setAttribute("aria-expanded", String(value));
  root.dataset.expanded = String(value);
  if (value) {
    const reversing = panel.dataset.motion === "closing";
    clearTimeout(panelExitTimer);
    panelExitTimer = undefined;
    panel.hidden = false;
    panel.inert = false;
    const delay = updateList() ?? 0;
    if (reducedMotion.matches) panel.dataset.motion = "open";
    else {
      // Commit the collapsed style before transitioning to each card's arc position.
      void panel.offsetWidth;
      panel.dataset.motion = reversing ? "restoring" : "opening";
      panelEntryTimer = setTimeout(() => { panel.dataset.motion = "open"; }, 280 + delay);
    }
    layoutChanged();
  } else {
    clearTimeout(panelEntryTimer);
    panel.dataset.motion = "closing";
    if (reducedMotion.matches) finishPanelExit();
    else panelExitTimer = setTimeout(finishPanelExit, exitDuration);
  }
};
reducedMotion.addEventListener?.("change", ({ matches }) => {
  if (matches && panel.dataset.motion === "closing") finishPanelExit();
}, { signal });
const resumeHover = () => {
  cancelCollapse();
  if (suppressed || snapshot?.settings.hoverExpand === false) return;
  clearTimeout(hoverTimer);
  if (panel.dataset.motion === "closing") expand(true);
  else if (!expanded) {
    hoverTimer = setTimeout(() => {
      if (pointerInside && !suppressed && snapshot?.settings.hoverExpand !== false) expand(true);
    }, 120);
  }
};
const toggle = () => {
  if (expanded && pinned) {
    close();
    return;
  }
  suppressed = false;
  clearTimeout(hoverTimer);
  cancelCollapse();
  pinned = true;
  expand(true);
};
const scheduleCollapse = () => {
  clearTimeout(hoverTimer);
  if (stopped || leaveTimer) return;
  leaveTimer = setTimeout(() => {
    leaveTimer = undefined;
    if (!pinned && !pointerInside && !keyboardFocus) expand(false);
  }, 200);
};
const close = () => {
  const restoreFocus = keyboardNavigation || panel.contains(document.activeElement);
  clearTimeout(hoverTimer);
  cancelCollapse();
  keyboardFocus = false;
  keyboardNavigation = false;
  suppressed = true;
  pinned = false;
  preferences(false);
  if (restoreFocus) query(".pet-button").focus({ preventScroll: true });
  expand(false);
};
on(".status-toggle", "click", toggle);
on(".status", "pointerenter", (event) => {
  if (statusToggle.hidden || event.pointerType !== "mouse") return;
  pointerInside = true;
  resumeHover();
});
on(".companion", "pointerenter", (event) => {
  if (event.pointerType !== "mouse") return;
  if (event.target.closest(".completion-toast") || (statusToggle.hidden && event.target.closest(".status"))) {
    clearTimeout(hoverTimer);
    hoverTimer = undefined;
    return;
  }
  pointerInside = true;
  resumeHover();
});
const pointerLeft = () => {
  pointerInside = false;
  hoverPet(false);
  suppressed = false;
  scheduleCollapse();
};
on(".companion", "pointerleave", pointerLeft);
on(".companion", "pointercancel", pointerLeft);
document.addEventListener("pointerout", (event) => {
  if (event.relatedTarget === null && event.pointerType === "mouse") pointerLeft();
}, { signal });
const pointerInput = (event) => {
  keyboardNavigation = false;
  keyboardFocus = false;
  const wasInside = pointerInside;
  const interactive = event.target.closest?.(".pet-button, .status-toggle, .session-list, .scroll-hint, .window-preferences, .feedback");
  pointerInside = Boolean(interactive);
  if (event.pointerType === "mouse")
    hoverPet(query(".pet-button").contains(event.target) && !dragStart?.dragged);
  syncCountdown();
  if (pointerInside) {
    cancelCollapse();
    if ((!wasInside || panel.dataset.motion === "closing") && event.pointerType === "mouse") resumeHover();
  } else scheduleCollapse();
};
document.addEventListener("pointerdown", pointerInput, { signal, capture: true });
document.addEventListener("pointermove", pointerInput, { signal, capture: true });
document.addEventListener("keydown", (event) => {
  if (event.key !== "Tab") return;
  keyboardNavigation = true;
  suppressed = false;
  if (query(".companion").contains(document.activeElement) && !toast.contains(document.activeElement)) {
    const enteringFromPet = !expanded && document.activeElement === query(".pet-button") && !event.shiftKey;
    keyboardFocus = true;
    clearTimeout(hoverTimer);
    cancelCollapse();
    expand(true);
    const firstTask = enteringFromPet && sessionList.querySelector(".session-card > .session, .completed-dock:not([hidden]) .completed-toggle");
    if (firstTask) {
      event.preventDefault();
      firstTask.focus();
    }
  }
}, { signal });
window.addEventListener("blur", () => {
  keyboardNavigation = false;
  keyboardFocus = false;
  pointerLeft();
  leaveToast();
}, { signal });
on(".companion", "focusin", (event) => {
  if (!suppressed && keyboardNavigation && !toast.contains(event.target)) {
    keyboardFocus = true;
    cancelCollapse();
    expand(true);
  }
});
on(".companion", "focusout", () => {
  queueMicrotask(() => {
    if (stopped) return;
    if (!query(".companion").contains(document.activeElement) || toast.contains(document.activeElement)) keyboardFocus = false;
    if (!pointerInside && !keyboardFocus) scheduleCollapse();
  });
});
const preferences = (visible) => {
  query(".window-preferences").hidden = !visible;
  query(".tasks-view").hidden = visible;
  layoutChanged();
};
on(".back", "click", () => {
  preferences(false);
  query(".pet-button").focus({ preventScroll: true });
});
on(".pet-button", "contextmenu", (event) => {
  event.preventDefault();
  suppressed = false;
  clearTimeout(hoverTimer);
  cancelCollapse();
  pinned = true;
  expand(true);
  preferences(true);
});
on(".pet-button", "pointerdown", (event) => {
  if (event.button !== 0) return;
  event.preventDefault();
  dragStart = { x: event.clientX, y: event.clientY, dragged: false };
  query(".pet-button").setPointerCapture(event.pointerId);
});
on(".pet-button", "pointermove", (event) => {
  if (!dragStart || dragStart.dragged || snapshot?.settings.lockPosition) return;
  if (Math.hypot(event.clientX - dragStart.x, event.clientY - dragStart.y) < 6) return;
  dragStart.dragged = true;
  hoverPet(false);
  suppressed = true;
  clearTimeout(hoverTimer);
  pinned = false;
  expand(false);
  if (query(".pet-button").hasPointerCapture(event.pointerId))
    query(".pet-button").releasePointerCapture(event.pointerId);
  void window.codexhostWindow?.startDragging().catch(() => undefined);
});
on(".pet-button", "pointerup", () => {
  if (dragStart && !dragStart.dragged) toggle();
  dragStart = undefined;
});
on(".pet-button", "pointercancel", () => {
  dragStart = undefined;
});
on(".pet-button", "click", (event) => {
  if (event.detail === 0) toggle();
});
document.addEventListener(
  "keydown",
  (event) => {
    if (event.key === "Escape" && expanded) {
      event.preventDefault();
      close();
    }
  },
  { signal },
);
const feedback = (key) => {
  clearTimeout(feedbackTimer);
  query(".feedback").textContent = message(key);
  query(".feedback").hidden = false;
  feedbackTimer = setTimeout(() => {
    query(".feedback").hidden = true;
  }, 3500);
};
const action = async (input) => {
  try {
    const response = await fetch("action", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(
        input.type === "open" && input.threadId && snapshot?.activity
          ? { ...input, readThrough: sessionReadThrough(snapshot.activity, input.threadId) }
          : input,
      ),
      signal,
    });
    if (!response.ok) throw new Error("Action failed");
    if (input.type === "open") feedback("opened");
    else if (input.type === "read-completed" && refreshing) await refreshing;
    await refresh();
    return true;
  } catch {
    if (!stopped) feedback("failed");
    return false;
  }
};
const configure = (values) => action({ type: "configure", values });
const sizeAction = async (input) => {
  const response = await fetch("action", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
    keepalive: input.type === "preview-size" && input.size === null,
  });
  if (!response.ok) throw new Error("Size update failed");
  return response.json();
};
const sizeSlider = createSizeSlider({
  input: query(".size"),
  output: query(".size-value"),
  signal,
  preview: (input) => sizeAction({ type: "preview-size", ...input }),
  commit: (size, sizeRequest) =>
    sizeAction({ type: "configure", values: { size }, sizeRequest }),
  render: (size) => {
    root.style.setProperty("--pet-size", `${size}px`);
    updateHitRegions();
  },
  onError: () => {
    if (!stopped) feedback("failed");
  },
});
const sizeEvents = typeof EventSource === "function" ? new EventSource("events") : null;
if (sizeEvents) {
  sizeEvents.onmessage = (event) => {
    try {
      const update = JSON.parse(event.data);
      if (update.type === "size") sizeSlider.accept(update);
      else if (update.type === "state") {
        if (refreshing) refreshQueued = true;
        else void refresh();
      }
    } catch {
      return;
    }
  };
  sizeEvents.onopen = () => void refresh();
}
on(".hide", "click", () => void action({ type: "hide" }));
on(".completion-toast", "click", async (event) => {
  const item = frontToast;
  if (!item || item.exiting || !item.card.contains(event.target)) return;
  if (event.target.closest(".completion-open")) {
    if (item.opening) return;
    item.opening = true;
    const { remoteId, threadId } = item.card.dataset;
    const opened = await action({ type: "open", remoteId, threadId });
    item.opening = false;
    if (!opened) return;
  } else if (!event.target.closest(".completion-dismiss")) return;
  else if (item.card.dataset.remoteId &&
    !await action({ type: "dismiss-remote", remoteId: item.card.dataset.remoteId })) return;
  dismissCompletionToast(item);
});
for (const [selector, key] of [
  [".hover-expand", "hoverExpand"],
  [".main-sessions-only", "mainSessionsOnly"],
  [".completion-popup", "completionPopup"],
  [".show-status", "showStatus"],
  [".lock-position", "lockPosition"],
])
  on(selector, "change", (event) => void configure({ [key]: event.target.checked }));

const stateLabel = (state) => message(`state${state[0].toUpperCase()}${state.slice(1)}`);
const setDrawer = (button, drawer, open) => {
  button.setAttribute("aria-expanded", String(open));
  drawer.dataset.open = String(open);
  drawer.toggleAttribute("inert", !open);
};
on(".completed-check", "click", async () => {
  if (batchPending || !batch) return;
  const clicked = batch;
  batchPending = true;
  completedCheck.setAttribute("aria-busy", "true");
  completedCheck.setAttribute("aria-disabled", "true");
  try {
    const ok = await action(clicked);
    if (!ok || stopped) return;
    const stillVisible = batch && ((batch.epoch === clicked.epoch && batch.revisions.some(r => clicked.revisions.includes(r))) ||
      batch.remoteIds?.some(id => clicked.remoteIds?.includes(id)));
    feedback(stillVisible ? "failed" : "readDone");
  } finally {
    batchPending = false;
    completedCheck.removeAttribute("aria-busy");
    completedCheck.setAttribute("aria-disabled", String(!batch));
  }
});
const updateDock = () => setDrawer(completedToggle, completedDrawer, dockManuallyOpen ?? !hasActiveTasks);
on(".completed-toggle", "click", () => {
  dockManuallyOpen = completedToggle.getAttribute("aria-expanded") !== "true";
  updateDock();
});
const fillMiniIcons = (stack, sessions) => {
  while (stack.children.length > sessions.length) stack.lastElementChild.remove();
  for (const [index, session] of sessions.entries()) {
    let icon = stack.children[index];
    if (!icon) {
      icon = document.createElement("span");
      icon.className = "harness-icon";
      stack.append(icon);
    }
    icon.dataset.state = session.state;
    renderHarnessIcon(icon, session.harness);
  }
};
const createSessionRow = (id) => {
  const row = document.createElement("article");
  row.className = "session-row";
  row.dataset.threadId = id;
  row.innerHTML = `<button class="session" type="button"><span class="session-avatar harness-icon"></span><span class="session-copy"><strong></strong><small></small></span><span class="session-project"></span><span class="session-end"><span class="session-state"></span><span class="unread"></span></span></button>
    <button class="subagents-rail" type="button" aria-expanded="false" hidden><span class="mini-icons" aria-hidden="true"></span><span class="subagents-label"></span><span class="subagents-state"></span><span class="disclosure" aria-hidden="true">›</span></button>
    <div class="inline-drawer subagents-drawer" inert><div class="drawer-content subagents-list"></div></div>`;
  const rail = row.querySelector(".subagents-rail");
  const drawer = row.querySelector(".subagents-drawer");
  drawer.id = `subagents-${++nextDrawerId}`;
  rail.setAttribute("aria-controls", drawer.id);
  rail.addEventListener("click", () => setDrawer(rail, drawer, rail.getAttribute("aria-expanded") !== "true"), { signal });
  row.querySelector(".session").addEventListener("click", () => void action({ type: "open", threadId: id }), { signal });
  resize.observe(drawer);
  return row;
};
const renderChildren = (row, agents) => {
  const rail = row.querySelector(".subagents-rail");
  const drawer = row.querySelector(".subagents-drawer");
  const list = drawer.firstElementChild;
  rail.hidden = drawer.hidden = !agents.length;
  if (!agents.length) return;
  const waiting = agents.filter((agent) => agent.state === "waiting").length;
  const failed = snapshot.settings.mainSessionsOnly && agents.filter((agent) => agent.state === "failed").length;
  const running = agents.filter((agent) => agent.state === "running").length;
  rail.querySelector(".subagents-label").textContent = message("subagents", { count: agents.length });
  const state = rail.querySelector(".subagents-state");
  state.dataset.state = waiting ? "waiting" : failed ? "failed" : "running";
  state.textContent = waiting ? message("subagentsWaiting", { count: waiting })
    : failed ? message("subagentsFailed", { count: failed })
    : running ? message("subagentsRunning", { count: running }) : "";
  state.hidden = !state.textContent;
  fillMiniIcons(rail.querySelector(".mini-icons"), agents.slice(0, 4));
  for (const [index, agent] of agents.entries()) {
    let button = childRows.get(agent.threadId);
    if (!button) {
      button = document.createElement("button");
      button.type = "button";
      button.className = "subagent-row";
      button.dataset.threadId = agent.threadId;
      button.innerHTML = `<span class="harness-icon"></span><span class="subagent-title"></span><span class="session-state"></span>`;
      button.addEventListener("click", () => void action({ type: "open", threadId: agent.threadId }), { signal });
      childRows.set(agent.threadId, button);
    }
    if (list.children[index] !== button) list.insertBefore(button, list.children[index] ?? null);
    const title = nameOf(agent);
    const status = stateLabel(agent.state);
    button.dataset.state = agent.state;
    button.title = title;
    button.setAttribute("aria-label", [title, agent.harness?.name || message("unknownAgent"), status].join(" · "));
    button.querySelector(".subagent-title").textContent = sessionDisplayTitle(title);
    button.querySelector(".session-state").textContent = status;
    renderHarnessIcon(button.querySelector(".harness-icon"), agent.harness);
  }
  while (list.children.length > agents.length) list.lastElementChild.remove();
};
// These rows are transient event cards. They have no Thread identity, task
// hierarchy, unread marker or local revision, even when grouped with completions.
const renderRemoteRows = (events, activeIndex, completedIndex) => {
  const ids = new Set(events.map((event) => event.remoteId));
  for (const [id, row] of remoteRows) {
    if (ids.has(id)) continue;
    row.remove();
    remoteRows.delete(id);
  }
  for (const { remoteId, kind } of [...events].reverse()) {
    const done = kind === "completed";
    let row = remoteRows.get(remoteId);
    if (!row) {
      row = document.createElement("article");
      row.className = "session-row remote-row " + (done ? "completed-entry" : "session-card");
      row.dataset.state = kind === "approval" || kind === "question" ? "waiting" : kind;
      row.innerHTML = '<button class="session" type="button"><span class="session-avatar harness-icon"></span><span class="session-copy"><strong></strong><small></small></span></button><button class="remote-dismiss" type="button">×</button>';
      const title = message("remoteTask");
      const label = kind === "approval" ? message("remoteApproval") : kind === "question" ? message("remoteQuestion") : stateLabel(kind);
      const open = row.querySelector(".session");
      open.querySelector("strong").textContent = title;
      open.querySelector("small").textContent = label;
      renderHarnessIcon(open.querySelector(".session-avatar"), { name: title });
      open.setAttribute("aria-label", [message("openSession"), title, label].join(" · "));
      open.addEventListener("click", () => void action({ type: "open", remoteId }));
      const dismiss = row.querySelector(".remote-dismiss");
      dismiss.setAttribute("aria-label", [message("dismissRemote"), label].join(" · "));
      dismiss.addEventListener("click", () => void action({ type: "dismiss-remote", remoteId }));
      remoteRows.set(remoteId, row);
    }
    const parent = done ? completedList : sessionList;
    const target = parent.children[done ? completedIndex++ : activeIndex++];
    if (target !== row) parent.insertBefore(row, target ?? null);
  }
};
let renderedSessions;
const renderSessions = (activity) => {
  // A tree update or read marker can change a card without advancing the Host revision.
  const key = JSON.stringify([activity, snapshot.sessionRead, snapshot.desktopUnread, snapshot.settings.mainSessionsOnly]);
  if (key === renderedSessions) return;
  const { active, completed } = floatingSessionTiers(
    groupSessionFamilies(activity.sessions ?? []), activity, sessionReadMarkers, desktopUnread,
    snapshot.settings.mainSessionsOnly === true,
  );
  labels = displayLabels(activity.sessions ?? [], code => message("taskCode", { code }));
  for (const {card} of completionToasts.values()) {
    const row = activity.sessions?.find(s => s.threadId === card.dataset.threadId);
    if (row) updateToastTitle(card, row);
  }
  const families = [...active, ...completed];
  const remote = activity.remoteNotifications ?? [];
  const remoteIds = remote.filter((event) => event.kind === "completed").map((event) => event.remoteId);
  const completedCount = completed.length + remoteIds.length;
  const focus = document.activeElement;
  const focusRow = focus?.closest(".session-row");
  const idSet = new Set(families.map(({ session }) => session.threadId));
  const childIds = new Set(families.flatMap(({ agents }) => agents.map(({ threadId }) => threadId)));
  for (const [id, row] of rows) {
    if (idSet.has(id)) continue;
    resize.unobserve?.(row.querySelector(".subagents-drawer"));
    row.remove();
    rows.delete(id);
  }
  for (const [id, button] of childRows) {
    if (childIds.has(id)) continue;
    button.remove();
    childRows.delete(id);
  }
  completionHighlights.clear();
  const busy = active.length > 0 || remote.length > remoteIds.length;
  if (hasActiveTasks !== busy) dockManuallyOpen = undefined;
  hasActiveTasks = busy;
  const revisions = completionRevisions(completed);
  batch = revisions.length || remoteIds.length
    ? { type: "read-completed", epoch: activity.epoch, revisions, ...(remoteIds.length ? { remoteIds } : {}) } : null;
  completedCheck.hidden = !batch;
  completedCheck.setAttribute("aria-disabled", String(batchPending || !batch));
  completedDock.hidden = !completedCount;
  if (!completedCount) setDrawer(completedToggle, completedDrawer, false);
  if (!batch && focus === completedCheck) {
    (completedCount ? completedToggle : sessionList.querySelector(".session-card > .session") ?? query(".pet-button")).focus({ preventScroll: true });
  }
  completedToggle.querySelector(".completed-label").textContent = message("completedDock", { count: completedCount });
  if (completedCount) {
    fillMiniIcons(completedToggle.querySelector(".mini-icons"), completed.slice(0, 3).map(({ session }) => session));
    updateDock();
  } else dockManuallyOpen = undefined;

  const empty = sessionList.querySelector(".empty");
  if (families.length || remote.length) empty?.remove();
  else if (!empty) {
    const placeholder = document.createElement("div");
    placeholder.className = "empty";
    placeholder.innerHTML = "<strong></strong><p></p>";
    placeholder.querySelector("strong").textContent = message("empty");
    placeholder.querySelector("p").textContent = message("emptyHint");
    sessionList.prepend(placeholder);
  }
  for (const [index, family] of families.entries()) {
    const { session, agents, unread, state, orphan, tier } = family;
    const id = session.threadId;
    let row = rows.get(id);
    if (!row) {
      row = createSessionRow(id);
      rows.set(id, row);
    }
    const isCompleted = tier === "completed";
    const parent = isCompleted ? completedList : sessionList;
    const target = parent.children[isCompleted ? index - active.length : index];
    if (target !== row) parent.insertBefore(row, target ?? null);
    row.classList.toggle("session-card", !isCompleted);
    row.classList.toggle("completed-entry", isCompleted);
    row.dataset.tier = tier;
    row.dataset.state = state;
    const button = row.querySelector(".session");
    const title = nameOf(session);
    const agentName = session.harness?.name || message("unknownAgent");
    const project = session.project || "";
    button.title = title;
    button.dataset.state = state;
    button.setAttribute("aria-label", [message("openSession"), title, agentName, project, stateLabel(state), orphan && message("childSession")].filter(Boolean).join(" · "));
    row.querySelector(".session-copy strong").textContent = sessionDisplayTitle(title);
    row.querySelector(".session-copy small").textContent = [orphan && message("childSession"), agentName, project].filter(Boolean).join(" · ");
    const projectLine = row.querySelector(".session-project");
    projectLine.classList.toggle("completed-project", isCompleted);
    projectLine.textContent = project || (isCompleted ? agentName : "");
    row.querySelector(".session-state").textContent = stateLabel(state);
    const badge = row.querySelector(".unread");
    badge.textContent = String(unread.length);
    badge.hidden = !unread.length;
    renderHarnessIcon(row.querySelector(".session-avatar"), session.harness);
    renderChildren(row, agents);
    const highlight = isCompleted && completedDrawer.hasAttribute("inert") ? completedDock : row;
    for (const member of [session, ...agents]) completionHighlights.set(member.threadId, highlight);
  }
  renderRemoteRows(remote, active.length, completed.length);
  if (focusRow && focus !== document.activeElement && !panel.hidden) {
    if (focus.isConnected && !focus.closest("[inert], [hidden]")) focus.focus({ preventScroll: true });
    else if (focusRow.isConnected && focusRow.querySelector(".subagents-rail")?.hidden === false && !focusRow.closest("[inert]"))
      focusRow.querySelector(".subagents-rail").focus({ preventScroll: true });
    else (sessionList.querySelector(".session-card > .session, .completed-dock:not([hidden]) .completed-toggle") ?? query(".pet-button")).focus({ preventScroll: true });
  }
  renderedSessions = key;
};
const presentCompletion = (results, activity) => {
  if (!results.length || snapshot?.settings.statusOnly || snapshot?.settings.completionPopup === false) return;
  let newest;
  for (const result of results) {
    const session = result.remoteId ? { title: message("remoteTask"), harness: { name: message("remoteSource") } }
      : (activity.sessions ?? []).find((item) => item.threadId === result.threadId);
    if (!session) continue;
    newest = addCompletionToast(session, result) ?? newest;
    const row = result.remoteId ? remoteRows.get(result.remoteId) : completionHighlights.get(session.threadId);
    if (expanded && !tasksView.hidden && row && !reducedMotion.matches) {
      row.classList.remove("completion-highlight");
      void row.offsetWidth;
      row.classList.add("completion-highlight");
    }
  }
  if (!newest) return;
  const restoreFocus = frontToast?.card.contains(document.activeElement);
  frontToast = newest;
  if (!reducedMotion.matches) newest.card.classList.add("is-entering");
  updateCompletionToastDepths();
  if (restoreFocus) newest.card.querySelector(".completion-open").focus({ preventScroll: true });
};
on(".session-list", "animationend", (event) => {
  if (event.animationName === "session-completion-highlight")
    event.target.classList.remove("completion-highlight");
});
const refresh = () =>
  (refreshing ??= (async () => {
    try {
      const response = await fetch("state", { signal });
      if (!response.ok) throw new Error("Window state unavailable");
      const state = await response.json();
      if (stopped) return;
      sessionReadMarkers = parseSessionReadMarkers(state.sessionRead);
      desktopUnread = new Map(Array.isArray(state.desktopUnread)
        ? state.desktopUnread.filter((entry) => Array.isArray(entry) && entry.length === 2 && typeof entry[0] === "string" && typeof entry[1] === "boolean")
        : []);
      const pet = state.selected;
      const completed = completionEvents.read(state.activity);
      const remoteCompletions = (state.activity.remoteNotifications ?? []).filter((item) => item.kind === "completed");
      const previous = new Set(snapshot?.activity.remoteNotifications?.map((item) => item.remoteId));
      completed.push(...remoteCompletions.filter((item) => !previous.has(item.remoteId)));
      snapshot = state;
      if (pet && identity !== pet.digest) {
        sprite?.dispose();
        sprite = undefined;
        const next = await createSprite(
          query("canvas"),
          `sprite?v=${encodeURIComponent(pet.digest)}`,
          signal,
          pet.renderer,
        );
        if (stopped) {
          next.dispose();
          return;
        }
        sprite = next;
        identity = pet.digest;
      }
      if (stopped) return;
      const { status } = petState(state.activity);
      updateSpriteState();
      const size = state.settings.size ?? 192;
      sizeSlider.accept(
        state.sizeState ?? {
          size,
          committedSize: size,
          revision: 0,
          committedRevision: 0,
        },
      );
      root.dataset.locked = String(state.settings.lockPosition === true);
      query(".pet-button").setAttribute(
        "aria-label",
        message(state.settings.lockPosition ? "lockedPet" : "pet"),
      );
      const isWorking = status === "working";
      const statusTitle = message(status);
      const { running, waiting } = state.activity;
      const remoteCount = state.activity.remoteNotifications?.length ?? 0;
      const remoteOnly = remoteCount > 0 && running === 0 && waiting === 0;
      const statusSummary = remoteOnly
        ? message(remoteCount === 1 ? "remoteAlert" : "remoteAlerts", { count: remoteCount })
        : message(isWorking ? "runningCount" : "summary", { running, waiting });
      if (query(".status strong").textContent !== statusTitle)
        query(".status strong").textContent = statusTitle;
      const statusDetail = query(".status span");
      if (statusDetail.textContent !== statusSummary) statusDetail.textContent = statusSummary;
      statusDetail.dataset.compactSummary = isWorking || remoteOnly ? statusSummary : message("compactSummary", { running, waiting });
      query(".status").dataset.remote = String(remoteOnly);
      query(".status").dataset.state = status;
      query(".status").dataset.running = String(isWorking);
      query(".status").hidden = state.settings.showStatus === false;
      statusToggle.hidden = !state.settings.mainSessionsOnly || state.settings.showStatus === false;
      const completionEnabled = !state.settings.statusOnly && state.settings.completionPopup !== false;
      query(".pet-stage").dataset.completion = String(completionEnabled);
      if (completionToasts.size) {
        // A late tree or a read in another view can retire an already visible toast.
        const visible = new Set(completionEnabled ? state.activity.notifications
          .filter((item) => item.kind === "completed")
          .map((item) => completionKey(state.activity.epoch, item)) : []);
        if (completionEnabled) for (const item of remoteCompletions) visible.add(item.remoteId);
        const stale = [...completionToasts.values()].filter((item) => !visible.has(item.key));
        if (stale.length) {
          stopCountdown();
          for (const item of stale) removeCompletionToast(item);
          if (!completionToasts.has(frontToast?.key)) frontToast = toastOrder()[0];
          updateCompletionToastDepths();
        }
      }
      query(".hover-expand").checked = state.settings.hoverExpand !== false;
      query(".main-sessions-only").checked = state.settings.mainSessionsOnly === true;
      query(".completion-popup").checked = completionEnabled;query(".completion-popup").disabled=!!state.settings.statusOnly;
      query(".show-status").checked = state.settings.showStatus !== false;
      query(".lock-position").checked = state.settings.lockPosition === true;
      renderSessions(state.activity);
      presentCompletion(completed, state.activity);
      document.title = `${pet?.name ?? "Task Pet"} · ${message(status)}`;
      layoutChanged();
    } catch {
      if (!stopped) query(".status strong").textContent = message("reconnecting");
    }
  })().finally(() => {
    refreshing = undefined;
    if (refreshQueued && !stopped) {
      refreshQueued = false;
      void refresh();
    }
  }));
const tick = async () => {
  await refresh();
  if (!stopped) poll = setTimeout(tick, 1500);
};
window.addEventListener(
  "pagehide",
  () => {
    stopped = true;
    sizeEvents?.close();
    sizeSlider.dispose();
    controller.abort();
    clearTimeout(poll);
    clearTimeout(hoverTimer);
    cancelCollapse();
    clearTimeout(feedbackTimer);
    clearTimeout(panelEntryTimer);
    clearTimeout(panelExitTimer);
    stopCountdown();
    for (const item of completionToasts.values()) clearTimeout(item.exitTimer);
    if (scrollFrame !== undefined) window.cancelAnimationFrame(scrollFrame);
    completionToasts.clear();
    sprite?.dispose();
    resize.disconnect();
  },
  { once: true },
);
updateHitRegions();
void tick();
