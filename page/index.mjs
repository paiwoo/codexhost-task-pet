import { mountLocal } from "./local.mjs";
import { createSprite, petState, spriteBlob } from "../shared/sprite.mjs";
import { translate } from "./strings.mjs";
import { createSizeSlider } from "../shared/size-slider.mjs";

export function mount(root, api) {
  const doc = root.ownerDocument;
  const controller = new AbortController();
  const signal = controller.signal;
  let locale = api.locale;
  const message = (key) => translate(locale, key);
  root.innerHTML = `<section class="pet-app">
    <header class="hero"><div><p class="eyebrow">CODEXHOST / TASK PET</p><h1 data-label="title"></h1><p class="intro" data-label="subtitle"></p></div></header>
    <div class="notice" role="status" hidden></div>
    <div class="notice status-error" role="status" data-error="true" hidden></div>
    <section class="current panel"><div class="current-copy"><p class="eyebrow" data-label="current"></p><h2 class="current-name"></h2><p class="current-meta"></p><div class="activity"><span class="state-chip"></span><span class="counts"></span></div><div class="current-actions"><button class="ack secondary" data-label="acknowledge"></button><button class="clear quiet" data-label="clear"></button></div></div><div class="current-preview"><div class="orbit"></div><canvas hidden></canvas><span class="empty-art" aria-hidden="true">✧</span></div></section>
    <section class="preferences panel"><div class="section-head"><h2 data-label="preferencesTitle"></h2></div><label class="setting"><span data-label="statusOnly"></span><input type="checkbox" class="status-only"></label><label class="setting"><span data-label="strict"></span><input type="checkbox" class="strict-roots"></label><div class="root-options" hidden><label><span data-label="roots"></span><textarea rows="3" maxlength="8192" placeholder="thread://…?hostId=local"></textarea></label><p class="root-warning"></p><button class="save-roots" data-label="saveRoots"></button></div><label class="setting"><span><strong data-label="desktop"></strong><small data-label="desktopHint"></small></span><input class="desktop-visible" type="checkbox"></label><p class="native-unavailable" data-label="noNative" hidden></p><label class="setting"><span><strong data-label="favicon"></strong><small data-label="faviconHint"></small></span><input class="favicon-visible" type="checkbox"></label><label class="setting"><span><strong data-label="hover"></strong><small data-label="hoverHint"></small></span><input class="hover-expand" type="checkbox"></label><label class="setting"><span><strong data-label="mainSessionsOnly"></strong><small data-label="mainSessionsHint"></small></span><input class="main-sessions-only" type="checkbox" role="switch"></label><label class="setting"><span><strong data-label="bubble"></strong></span><input class="show-status" type="checkbox"></label><label class="setting"><span><strong data-label="lock"></strong><small data-label="lockHint"></small></span><input class="lock-position" type="checkbox"></label><label class="setting size-setting"><strong data-label="size"></strong><input class="size" type="range" min="120" max="260" step="4"><output class="size-value"></output></label><p class="window-error" role="status" hidden></p></section>
    <div class="collection"><section class="library-section"><div class="section-head"><div><p class="eyebrow" data-label="library"></p><h2 data-label="libraryTitle"></h2></div><span class="library-count"></span></div><div class="library-grid"></div></section>
    <section class="panel local-pets"><h2 data-label="localTitle"></h2><p data-label="localHelp"></p><input class="pet-file" type="file" accept=".zip" aria-label="ZIP"><div class="pet-preview" hidden><canvas width="192" height="208"></canvas><p></p><button class="confirm-import" data-label="addLocal"></button><button class="cancel-import secondary" data-label="cancel"></button></div>
    <h3 data-label="bookmarks"></h3><p data-label="sourceHelp"></p><form class="source-form"><input type="url" required placeholder="https://…" maxlength="500" aria-label="HTTPS"><button data-label="addSource"></button></form><div class="source-list"></div></section></div>

  </section>`;
  const query = (selector) => root.querySelector(selector);
  const on = (selector, event, listener) => query(selector).addEventListener(event, listener, { signal });
  const element = (tag, className, text) => {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  };
  const call = async (method, params) => {
    signal.throwIfAborted();
    const result = await api.backend.invoke(method, params);
    signal.throwIfAborted();
    return result;
  };
  const show = (text, error = false) => {
    if (signal.aborted) return;
    const node = query(".notice");
    node.textContent = text;
    node.hidden = !text;
    node.dataset.error = String(error);
  };
  const run = (operation) =>
    void Promise.resolve()
      .then(operation)
      .catch((error) => {
        if (!signal.aborted) show(error?.message || message("unavailable"), true);
      });
  const sizeSlider = createSizeSlider({
    input: query(".size"),
    output: query(".size-value"),
    signal,
    preview: (input) => api.backend.invoke("previewSize", input),
    commit: async (size, sizeRequest) => {
      const result = await api.backend.invoke("configure", { size, sizeRequest });
      return result.sizeState;
    },
    onError: (error) => show(error?.message || message("unavailable"), true),
  });
  let snapshot;
  let seen = { epoch: "", revision: 0 };
  try {
    seen = JSON.parse(sessionStorage.getItem("cx-pet-focus-notifications") ?? "null") ?? seen;
  } catch {
    seen = { epoch: "", revision: 0 };
  }
  let sprite,
    spriteUrl,
    spriteIdentity = "",
    spriteGeneration = 0;
  let petHovered = false;
  const petName = (pet) =>
    pet?.renderer === "otter" ? message("otterName") : (pet?.name ?? message("noPet"));
  const updateSpriteState = () => {
    if (!sprite) return;
    sprite.setState(
      petState(snapshot?.activity, snapshot?.settings.mainSessionsOnly ? undefined : seen).status,
      {
        running: snapshot?.activity?.running ?? 0,
        hover: petHovered,
      },
    );
  };
  const hoverPet = (value) => {
    petHovered = value;
    updateSpriteState();
  };
  on(".current-preview canvas", "pointerenter", (event) => {
    if (event.pointerType === "mouse") hoverPet(true);
  });
  on(".current-preview canvas", "pointerleave", () => hoverPet(false));
  on(".current-preview canvas", "pointercancel", () => hoverPet(false));
  doc.defaultView?.addEventListener("blur", () => hoverPet(false), { signal });
  let poll,
    libraryFingerprint = "";
  let libraryEvents = new AbortController();
  const previewCache = new Map();
  const previewQueue = [];
  let previewWorkers = 0;
  const labels = () => {
    for (const node of root.querySelectorAll("[data-label]")) node.textContent = message(node.dataset.label);
  };
  const loadPreview = async (image, pet) => {
    try {
      const cacheKey = pet.digest;
      let data = previewCache.get(cacheKey);
      if (!data) {
        const blob = await spriteBlob(api, pet, signal);
        const url = URL.createObjectURL(blob);
        try {
          const renderer = await createSprite(doc.createElement("canvas"), url, signal, pet.renderer);
          data = renderer.thumbnail();
          renderer.dispose();
        } finally {
          URL.revokeObjectURL(url);
        }
        if (data) previewCache.set(cacheKey, data);
        if (previewCache.size > 80) previewCache.delete(previewCache.keys().next().value);
      }
      if (data && !signal.aborted && image.isConnected) image.src = data;
    } catch {
      return;
    }
  };
  const enqueuePreview = (image, pet) => {
    previewQueue.push({ image, pet });
    if (previewWorkers >= 3) return;
    previewWorkers++;
    void (async () => {
      try {
        while (!signal.aborted && previewQueue.length) {
          const next = previewQueue.shift();
          if (next.image.isConnected) await loadPreview(next.image, next.pet);
        }
      } finally {
        previewWorkers--;
      }
    })();
  };
  const attribution = (pet, events) => {
    const details = element("details", "attribution");
    details.append(
      element("summary", "", message("attribution")),
      element("p", "", `${message("creator")}: ${pet.author || message("unknown")}`),
    );
    details.append(element("p", "", pet.license || message("noLicense")));
    if (typeof pet.sourceUrl === "string" && pet.sourceUrl.startsWith("https://")) {
      const link = element("a", "", `${message("source")} ↗`);
      link.href = pet.sourceUrl;
      link.target = "_blank";
      link.rel = "noreferrer";
      details.append(link);
    }
    if (pet.digest)
      details.addEventListener(
        "toggle",
        () => {
          if (!details.open || details.dataset.loaded) return;
          details.dataset.loaded = "true";
          run(async () => {
            const info = await call("details", { key: pet.key });
            for (const license of info.licenses)
              details.append(element("pre", "", `${license.name}\n${license.text}`));
          });
        },
        { signal: events },
      );
    return details;
  };
  const renderLibrary = () => {
    libraryEvents.abort();
    libraryEvents = new AbortController();
    const list = query(".library-grid");
    list.replaceChildren();
    query(".library-count").textContent = `${message("importedCount")} ${snapshot.pets.filter((pet) => !pet.builtin).length} / 64`;
    if (!snapshot.pets.length) {
      list.append(element("p", "empty", message("noLibrary")));
      return;
    }
    for (const pet of snapshot.pets) {
      const active = pet.key === snapshot.selected?.key;
      const card = element("article", `pet-card${active ? " selected" : ""}`);
      const image = element("img");
      image.alt = petName(pet);
      const art = element("div", "card-art");
      art.append(image);
      card.append(
        art,
        element("h3", "", petName(pet)),
        element("small", "", pet.author || message("unknown")),
      );
      const actions = element("div", "card-actions");
      const use = element("button", active ? "secondary" : "", message(active ? "selected" : "use"));
      use.disabled = active;
      use.addEventListener(
        "click",
        () =>
          run(async () => {
            await call("configure", { selectedKey: pet.key });
            await refreshStatus();
          }),
        { signal: libraryEvents.signal },
      );
      const remove = element("button", "quiet", message("remove"));
      remove.hidden = pet.builtin === true;
      remove.addEventListener(
        "click",
        () =>
          run(async () => {
            await call("remove", { key: pet.key });
            show(message("removed"));
            await refreshStatus();
          }),
        { signal: libraryEvents.signal },
      );
      actions.append(use, remove);
      if (pet.builtin) actions.append(element("small", "", message("builtin")));
      card.append(actions, attribution(pet, libraryEvents.signal));
      list.append(card);
      enqueuePreview(image, pet);
    }
  };
  const loadCurrent = async (pet) => {
    const generation = ++spriteGeneration;
    sprite?.dispose();
    sprite = undefined;
    if (spriteUrl) URL.revokeObjectURL(spriteUrl);
    spriteUrl = undefined;
    query("canvas").hidden = true;
    query(".empty-art").hidden = Boolean(pet);
    if (!pet) return;
    try {
      const blob = await spriteBlob(api, pet, signal);
      if (signal.aborted || generation !== spriteGeneration) return;
      const url = URL.createObjectURL(blob);
      const next = await createSprite(query("canvas"), url, signal, pet.renderer);
      if (signal.aborted || generation !== spriteGeneration) {
        next.dispose();
        URL.revokeObjectURL(url);
        return;
      }
      sprite = next;
      spriteUrl = url;
      query("canvas").hidden = false;
      updateSpriteState();
    } catch (error) {
      if (!signal.aborted) {
        spriteIdentity = "";
        show(error.message, true);
      }
    }
  };
  const renderStatus = () => {
    const pet = snapshot.selected;
    const mainOnly = snapshot.settings.mainSessionsOnly === true;
    const { status, unread } = petState(snapshot.activity, mainOnly ? undefined : seen);
    query(".current-name").textContent = petName(pet);
    query(".current-meta").textContent = pet
      ? [pet.author || message("unknown"), pet.market].filter(Boolean).join(" · ")
      : message("noPetDetail");
    query(".state-chip").textContent = message(status);
    query(".state-chip").dataset.state = status;
    query(".counts").textContent =
      `${snapshot.activity.running} ${message("running")} · ${snapshot.activity.waiting} ${message("awaiting")} · ${unread.length} ${message("unread")}`;
    query(".ack").textContent = message(mainOnly ? "acknowledgeCompleted" : "acknowledge");
    query(".ack").disabled = mainOnly ? !unread.some((item) => item.kind === "completed") : !unread.length;
    query(".clear").disabled = !pet || pet.renderer === "otter";
    if ((pet?.digest ?? "") !== spriteIdentity) {
      spriteIdentity = pet?.digest ?? "";
      void loadCurrent(pet);
    }
    updateSpriteState();
    query(".desktop-visible").checked = snapshot.settings.desktopVisible !== false;
    query(".desktop-visible").disabled = !snapshot.capabilities.windows;
    query(".native-unavailable").hidden = snapshot.capabilities.windows;
    query(".favicon-visible").checked = snapshot.settings.faviconNotifications !== false;
    query(".hover-expand").checked = snapshot.settings.hoverExpand !== false;
    query(".main-sessions-only").checked = mainOnly;
    query(".show-status").checked = snapshot.settings.showStatus !== false;
    query(".lock-position").checked = snapshot.settings.lockPosition === true;
    const size = snapshot.settings.size ?? 192;
    sizeSlider.accept(
      snapshot.sizeState ?? {
        size,
        committedSize: size,
        revision: 0,
        committedRevision: 0,
      },
    );
    query(".window-error").textContent = snapshot.windowError;
    query(".window-error").hidden = !snapshot.windowError;
    const fingerprint = JSON.stringify([
      snapshot.pets.map((value) => [value.key, value.digest]),
      pet?.key,
      locale,
    ]);
    if (fingerprint !== libraryFingerprint) {
      libraryFingerprint = fingerprint;
      renderLibrary();
    }
    local.render(snapshot);
  };
  const warning = query(".status-error");
  const statusWarning = (key) => {
    if (signal.aborted) return;
    if (key) warning.dataset.label = key;
    else delete warning.dataset.label;
    warning.textContent = key ? message(key) : "";
    warning.hidden = !key;
  };
  async function refreshStatus() {
    const previous = snapshot;
    let received = false;
    try {
      const next = await call("status");
      received = true;
      snapshot = next;
      renderStatus();
      if (!warning.hidden) statusWarning();
    } catch {
      snapshot = previous;
      statusWarning(received ? "displayError" : "unavailable");
    }
  }
  const pollStatus = async () => {
    await refreshStatus();
    if (!signal.aborted) poll = setTimeout(pollStatus, 2500);
  };
  const local = mountLocal({ root, query, on, call, run, show, message, refreshStatus, signal });
  on(".clear", "click", () =>
    run(async () => {
      await call("configure", { selectedKey: "" });
      await refreshStatus();
    }),
  );
  on(".ack", "click", () =>
    run(async () => {
      const displayed = { epoch: snapshot.activity.epoch, revision: snapshot.activity.revision };
      const completedOnly = snapshot.settings.mainSessionsOnly === true;
      const { unread } = petState(snapshot.activity, completedOnly ? undefined : seen);
      const visible = unread.filter((item) => !completedOnly || item.kind === "completed");
      const remoteIds = visible.filter((item) => item.remoteId).map((item) => item.remoteId);
      const local = visible.length > remoteIds.length && (completedOnly || api.hostTarget === "desktop");
      if (local || remoteIds.length) {
        await call("acknowledge", {
          ...(local ? displayed : { remoteOnly: true }),
          ...(completedOnly ? { completedOnly: true } : {}),
          ...(remoteIds.length ? { remoteIds } : {}),
        });
      }
      if (completedOnly || visible.length === remoteIds.length) {
        await refreshStatus();
        return;
      }
      seen = displayed;
      try {
        sessionStorage.setItem("cx-pet-focus-notifications", JSON.stringify(seen));
      } catch {
        seen = { ...seen };
      }
      doc.dispatchEvent(new CustomEvent("cx-pet-focus-ack", { detail: seen }));
      show(message("read"));
      if (remoteIds.length) await refreshStatus();
      else renderStatus();
    }),
  );
  for (const [selector, key] of [
    [".strict-roots", "strictRoots"],
    [".status-only", "statusOnly"],
    [".desktop-visible", "desktopVisible"],
    [".favicon-visible", "faviconNotifications"],
    [".hover-expand", "hoverExpand"],
    [".main-sessions-only", "mainSessionsOnly"],
    [".show-status", "showStatus"],
    [".lock-position", "lockPosition"],
  ])
    on(selector, "change", (event) =>
      run(async () => {
        await call("configure", { [key]: event.target.checked });
        await refreshStatus();
      }),
    );
  const stopLocale = api.onLocaleChange?.((next) => {
    locale = next;
    labels();
    libraryFingerprint = "";
    if (snapshot) renderStatus();
  });
  const dispose = () => {
    if (signal.aborted) return;
    sizeSlider.dispose();
    controller.abort();
    libraryEvents.abort();
    clearTimeout(poll);
    spriteGeneration++;
    sprite?.dispose();
    if (spriteUrl) URL.revokeObjectURL(spriteUrl);
    stopLocale?.();
    root.replaceChildren();
  };
  api.signal.addEventListener("abort", dispose, { once: true });
  labels();
  run(pollStatus);
  return () => {
    api.signal.removeEventListener("abort", dispose);
    dispose();
  };
}
