import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { readPetArchive } from "./archive.mjs";
import { isBuiltinPetKey, loadBuiltinPets } from "./builtin.mjs";

const hash = (value) => createHash("sha256").update(value).digest("hex");
const MAX_PETS = 64;
const MAX_RECORD_BYTES = 256 * 1024;

export async function createLibrary(dataDir) {
  const builtins = new Map((await loadBuiltinPets()).map((entry) => [entry.pet.key, entry]));
  const directory = path.join(dataDir, "pets");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const pets = new Map();
  const filename = (key, suffix) => path.join(directory, `${hash(key)}.${suffix}`);
  const spritePath = (pet) => path.join(directory, `${pet.digest}.sprite`);
  const read = async (file, limit) => {
    const info = await lstat(file);
    if (!info.isFile() || info.isSymbolicLink() || info.size > limit)
      throw new Error("Invalid local pet file");
    return readFile(file);
  };
  const atomic = async (file, bytes) => {
    const temporary = path.join(directory, `${randomUUID()}.tmp`);
    try {
      await writeFile(temporary, bytes, { mode: 0o600 });
      await rename(temporary, file);
    } finally {
      await rm(temporary, { force: true });
    }
  };
  const records = (await readdir(directory, { withFileTypes: true }))
    .filter((entry) => entry.isFile() && /^[a-f0-9]{64}\.json$/u.test(entry.name))
    .slice(0, 256);
  for (const entry of records) {
    if (pets.size >= MAX_PETS) break;
    try {
      const pet = JSON.parse(
        (await read(path.join(directory, entry.name), MAX_RECORD_BYTES)).toString("utf8"),
      );
      if (
        typeof pet.key !== "string" ||
        isBuiltinPetKey(pet.key) ||
        typeof pet.name !== "string" ||
        !/^[a-f0-9]{64}$/u.test(pet.digest) ||
        filename(pet.key, "json") !== path.join(directory, entry.name)
      )
        continue;
      const bytes = await read(spritePath(pet), 8 * 1024 * 1024);
      if (hash(bytes) !== pet.digest) continue;
      pets.set(pet.key, { ...pet, builtin: false, renderer: "atlas" });
    } catch {
      continue;
    }
  }
  return {
    list: () => [...builtins.values()].map((entry) => entry.pet).concat([...pets.values()]),
    get: (key) => builtins.get(key)?.pet ?? pets.get(key),
    async install(pet, zip) {
      if (isBuiltinPetKey(pet.key)) throw new Error("The built-in pet cannot be replaced");
      if (!pets.has(pet.key) && pets.size >= MAX_PETS)
        throw new Error("Your library is full (64 pets). Remove a pet before downloading another.");
      const parsed = await readPetArchive(zip);
      const previous = pets.get(pet.key);
      const record = {
        ...pet,
        builtin: false,
        renderer: "atlas",
        name:
          typeof parsed.manifest.displayName === "string"
            ? parsed.manifest.displayName.slice(0, 128)
            : pet.name,
        version: parsed.version,
        mime: parsed.mime,
        bytes: parsed.image.length,
        digest: hash(parsed.image),
        manifest: parsed.manifest,
        licenses: parsed.licenses,
        license:
          pet.license ||
          (typeof parsed.manifest.license === "string"
            ? parsed.manifest.license.slice(0, 1024)
            : ""),
        installedAt: new Date().toISOString(),
      };
      const serialized = JSON.stringify(record);
      if (Buffer.byteLength(serialized) > MAX_RECORD_BYTES)
        throw new Error("Pet record exceeds the 256 KiB storage limit");
      await atomic(spritePath(record), parsed.image);
      await atomic(filename(pet.key, "json"), serialized);
      pets.set(pet.key, record);
      if (
        previous &&
        previous.digest !== record.digest &&
        ![...pets.values()].some((entry) => entry.digest === previous.digest)
      )
        await rm(spritePath(previous), { force: true }).catch(() => undefined);
      return record;
    },
    async sprite(key) {
      if (builtins.has(key)) return builtins.get(key).image;
      if (!pets.has(key)) throw new Error("Pet is not installed");
      return read(spritePath(pets.get(key)), 8 * 1024 * 1024);
    },
    async remove(key) {
      if (isBuiltinPetKey(key)) throw new Error("The built-in pet cannot be removed");
      if (!pets.has(key)) return;
      const pet = pets.get(key);
      await rm(filename(key, "json"), { force: true });
      pets.delete(key);
      if (![...pets.values()].some((entry) => entry.digest === pet.digest))
        await rm(spritePath(pet), { force: true }).catch(() => undefined);
    },
  };
}
