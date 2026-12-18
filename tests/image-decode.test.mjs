import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { readPetArchive } from "../backend/archive.mjs";
import { makeZip } from "./fixtures/archive.mjs";

const archive = (sprite, version) => makeZip([
  { name: "pet.json", data: JSON.stringify({ spritesheetPath: "notice.webp", spriteVersionNumber: version }) },
  { name: "notice.webp", data: sprite },
  { name: "LICENSE", data: "Test fixture" },
]);

it.each([1, 2])("fully decodes WebP atlas version %i before accepting it", async (version) => {
  const bytes = await readFile(new URL(`fixtures/atlas-v${version}.webp`, import.meta.url));
  expect(await readPetArchive(archive(bytes, version))).toMatchObject({ mime: "image/webp", version });
  await expect(readPetArchive(archive(bytes.subarray(0, 40), version))).rejects.toThrow(/decode/iu);
});
