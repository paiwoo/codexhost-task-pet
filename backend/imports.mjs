import { createHash, randomUUID } from "node:crypto";
import { readPetArchive } from "./archive.mjs";
const limit = 16 * 1024 * 1024,
  chunk = 384 * 1024;
export function createImports(library) {
  let pending;
  return async (method, p = {}) => {
    if (method === "beginImport") {
      if (!Number.isSafeInteger(p.size) || p.size <= 0 || p.size > limit) throw Error("ZIP: 16 MiB maximum");
      pending = { id: randomUUID(), size: p.size, parts: [], length: 0 };
      return pending.id;
    }
    const x = pending;
    if (!x || x.id !== p.id) throw Error("Select the ZIP again");
    if (method === "cancelImport") {
      pending = null;
      return true;
    }
    if (method === "appendImport" && !x.preview) {
      if (x.length !== p.offset || typeof p.data !== "string" || p.data.length > (chunk * 4) / 3)
        throw Error("Invalid part");
      const bytes = Buffer.from(p.data, "base64");
      if (!bytes.length || bytes.toString("base64") !== p.data || x.length + bytes.length > x.size)
        throw Error("Invalid size");
      x.parts.push(bytes);
      x.length += bytes.length;
      return x.length;
    }
    if (method === "previewImport" && !x.preview && x.length === x.size) {
      const zip = Buffer.concat(x.parts),
        parsed = await readPetArchive(zip);
      const m = parsed.manifest;
      const key = "local:" + createHash("sha256").update(zip).digest("hex");
      const label = (v) => (typeof v === "string" ? v.slice(0, 128) : "");
      x.pet = {
        key,
        name: label(m.displayName) || label(m.id) || "Local pet",
        author: label(m.author),
        market: "Local",
        sourceUrl: "",
      };
      x.preview = parsed.image;
      return {
        name: x.pet.name,
        author: x.pet.author,
        license: label(m.license),
        bytes: x.preview.length,
        mime: parsed.mime,
      };
    }
    if (
      method === "importImage" &&
      x.preview &&
      Number.isSafeInteger(p.offset) &&
      p.offset >= 0 &&
      p.offset < x.preview.length
    )
      return x.preview.subarray(p.offset, p.offset + chunk).toString("base64");
    if (method === "confirmImport" && x.preview) {
      const result = await library.install(x.pet, Buffer.concat(x.parts));
      pending = null;
      return result.key;
    }
    throw Error("Preview the local ZIP before importing");
  };
}
