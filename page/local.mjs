import { createSprite } from "../shared/sprite.mjs";
export function mountLocal({ query, on, call, run, show, message, refreshStatus, signal }) {
  const area = query(".root-options textarea"),
    file = query(".pet-file"),
    box = query(".pet-preview"),
    confirm = query(".confirm-import");
  let draft = false,
    sources = [],
    sourceKey,
    preview,
    id;
  const clear = () => {
    preview?.dispose();
    preview = null;
    box.hidden = true;
    file.value = "";
    id = null;
  };
  signal.addEventListener("abort", clear, { once: true });
  on(".root-options textarea", "input", () => (draft = true));
  on(".save-roots", "click", () =>
    run(async () => {
      const rootLinks = area.value.trim();
      await call("configure", { rootLinks });
      draft = area.value.trim() !== rootLinks;
      await refreshStatus();
      show(message("saved"));
    }),
  );
  async function saveSources(list) {
    await call("configure", { sources: list });
    await refreshStatus();
  }
  on(".source-form", "submit", (e) => {
    e.preventDefault();
    const field = e.currentTarget.querySelector("input");
    run(async () => {
      await saveSources([...sources, field.value.trim()]);
      field.value = "";
    });
  });
  on(".pet-file", "change", () =>
    run(async () => {
      const zip = file.files?.[0];
      if (!zip) return;
      file.disabled = true;
      confirm.disabled = true;
      box.hidden = true;
      preview?.dispose();
      preview = null;
      if (id) {
        const old = id;
        id = null;
        await call("cancelImport", { id: old }).catch(() => {});
      }
      try {
        if (!zip.size || zip.size > 16 * 1024 * 1024) throw Error();
        id = await call("beginImport", { size: zip.size });
        for (let offset = 0; offset < zip.size;) {
          const bytes = new Uint8Array(await zip.slice(offset, offset + 384 * 1024).arrayBuffer());
          let binary = "";
          for (let i = 0; i < bytes.length; i += 8192)
            binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
          const end = await call("appendImport", { id, offset, data: btoa(binary) });
          if (end !== offset + bytes.length) throw Error();
          offset = end;
        }
        const info = await call("previewImport", { id });
        const parts = [];
        for (let offset = 0; offset < info.bytes;) {
          const binary = atob(await call("importImage", { id, offset }));
          if (!binary.length) throw Error();
          parts.push(Uint8Array.from(binary, (c) => c.charCodeAt(0)));
          offset += binary.length;
        }
        const url = URL.createObjectURL(new Blob(parts, { type: info.mime }));
        try {
          preview = await createSprite(box.querySelector("canvas"), url, signal, "atlas");
          preview.setState("idle");
        } finally {
          URL.revokeObjectURL(url);
        }
        box.querySelector("p").textContent = [info.name, info.author, info.license || message("noLicense")]
          .filter(Boolean)
          .join(" · ");
        box.hidden = false;
        confirm.disabled = false;
        show("");
      } catch {
        const token = id;
        clear();
        if (token && !signal.aborted) await call("cancelImport", { id: token }).catch(() => {});
        show(message("badZip"), true);
      } finally {
        file.disabled = false;
      }
    }),
  );
  on(".cancel-import", "click", () =>
    run(async () => {
      const token = id;
      clear();
      await call("cancelImport", { id: token });
    }),
  );
  on(".confirm-import", "click", () =>
    run(async () => {
      if (!preview || !id || confirm.disabled) return;
      file.disabled = confirm.disabled = query(".cancel-import").disabled = true;
      try {
        await call("confirmImport", { id });
        clear();
        await refreshStatus();
        show(message("addedLocal"));
      } finally {
        file.disabled = confirm.disabled = query(".cancel-import").disabled = false;
      }
    }),
  );
  return {
    render({ settings: s, treeReady }) {
      query(".status-only").checked = !!s.statusOnly;
      query(".strict-roots").checked = !!s.strictRoots;
      query(".root-options").hidden = !s.strictRoots;
      query(".root-warning").textContent = treeReady ? "" : message("missingTree");
      if (!draft && area.value !== (s.rootLinks || "")) area.value = s.rootLinks || "";
      const icon = query(".favicon-visible");
      icon.disabled = !!s.statusOnly;
      if (s.statusOnly) icon.checked = false;
      sources = (Array.isArray(s.sources) ? s.sources : []).filter((v) => {
        try {
          const u = new URL(v);
          return u.protocol === "https:" && !u.username && !u.password && !u.search && !u.hash;
        } catch {
          return false;
        }
      });
      const key = JSON.stringify([sources, message("remove")]);
      if (key === sourceKey) return;
      sourceKey = key;
      const list = query(".source-list");
      list.replaceChildren();
      for (const href of sources) {
        const link = list.ownerDocument.createElement("a"),
          remove = list.ownerDocument.createElement("button");
        link.href = href;
        link.textContent = href;
        link.target = "_blank";
        link.rel = "noreferrer noopener";
        remove.type = "button";
        remove.textContent = message("remove");
        remove.onclick = () => run(() => saveSources(sources.filter((s) => s !== href)));
        list.append(link, remove);
      }
    },
  };
}
