import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

export const DEFAULT_PET_KEY = "builtin:codexhost-otter";
export const isBuiltinPetKey = (key) => typeof key === "string" && key.startsWith("builtin:");

const definitions = [
  {
    file: "codexhost-otter-3d.png",
    metadata: {
      key: DEFAULT_PET_KEY,
      id: "codexhost-otter",
      name: "CodexHost Otter",
      author: "CodexHost contributors",
      sourceUrl: "https://github.com/BytePioneer-AI/codex-host",
      license: "LGPL-3.0-only",
      renderer: "otter",
      mime: "image/png",
    },
  },
];

export async function loadBuiltinPets() {
  return Promise.all(definitions.map(async ({ file, metadata }) => {
    const image = await readFile(new URL(`../assets/${file}`, import.meta.url));
    return {
      image,
      pet: {
        ...metadata,
        market: "CodexHost",
        builtin: true,
        bytes: image.length,
        digest: createHash("sha256").update(image).digest("hex"),
        manifest: { id: metadata.id, displayName: metadata.name },
        licenses: [],
      },
    };
  }));
}
