import { createHash } from "node:crypto";
import { deflateRawSync, crc32 } from "node:zlib";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const manifest = JSON.parse(await readFile(path.join(root, "manifest.json"), "utf8"));
const output = path.resolve(
  process.argv[2] ?? path.join(root, "dist", manifest.id + "-" + manifest.version + ".zip"),
);
const entries = [];
const add = async (name) => entries.push({ name, bytes: await readFile(path.join(root, name)) });
async function collect(relative) {
  for (const entry of await readdir(path.join(root, relative), { withFileTypes: true })) {
    const name = path.posix.join(relative, entry.name);
    if (
      [
        "backend/markets.mjs",
        "backend/market-previews.mjs",
        "backend/gallery.mjs",
        "backend/network.mjs",
        "shared/maid.mjs",
      ].includes(name) ||
      name.startsWith("page/market-") ||
      name.startsWith("page/preview-")
    )
      continue;
    if (entry.isSymbolicLink()) throw new Error(`Refusing symlink: ${name}`);
    if (entry.isDirectory()) await collect(name);
    else if (entry.isFile()) await add(name);
  }
}
for (const directory of ["assets", "backend", "desktop", "page", "shared", "web", "window", "vendor"])
  if (directory !== "assets") await collect(directory);
for (const asset of ["assets/icon.png", "assets/codexhost-otter-3d.png", "assets/codexhost-otter.svg"])
  await add(asset);
for (const name of [
  "manifest.json",
  "README.md",
  "CHANGELOG.md",
  "CONTRIBUTING.md",
  "LICENSE",
  "COPYING.txt",
  "THIRD-PARTY-NOTICES.md",
  ...(manifest.screenshots ?? []),
]) {
  if (
    typeof name !== "string" ||
    name.includes("\\") ||
    name.split("/").includes("..") ||
    path.isAbsolute(name)
  )
    throw new Error("Invalid package path");
  await add(name);
}
entries.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
if (new Set(entries.map((entry) => entry.name)).size !== entries.length)
  throw new Error("Duplicate package entry");
for (const name of [
  manifest.page.entry,
  manifest.page.style,
  manifest.web.entry,
  manifest.backend.entry,
  manifest.desktop?.script,
  manifest.icon,
  "vendor/png-wasm.mjs",
  "vendor/webp-wasm.mjs",
])
  if (!entries.some((entry) => entry.name === name)) throw new Error(`Missing package entry: ${name}`);
if (entries.reduce((total, entry) => total + entry.bytes.length, 0) > 64 * 1024 * 1024)
  throw new Error("Extension source exceeds the 64 MiB package limit");

const locals = [];
const centrals = [];
let offset = 0;
for (const entry of entries) {
  const name = Buffer.from(entry.name);
  const compressed = deflateRawSync(entry.bytes, { level: 9 });
  const local = Buffer.alloc(30);
  const central = Buffer.alloc(46);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(0x800, 6);
  local.writeUInt16LE(8, 8);
  local.writeUInt16LE(0x21, 12);
  local.writeUInt32LE(crc32(entry.bytes), 14);
  local.writeUInt32LE(compressed.length, 18);
  local.writeUInt32LE(entry.bytes.length, 22);
  local.writeUInt16LE(name.length, 26);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(0x800, 8);
  central.writeUInt16LE(8, 10);
  central.writeUInt16LE(0x21, 14);
  central.writeUInt32LE(crc32(entry.bytes), 16);
  central.writeUInt32LE(compressed.length, 20);
  central.writeUInt32LE(entry.bytes.length, 24);
  central.writeUInt16LE(name.length, 28);
  central.writeUInt32LE(offset, 42);
  locals.push(local, name, compressed);
  centrals.push(central, name);
  offset += local.length + name.length + compressed.length;
}
const directory = Buffer.concat(centrals);
const end = Buffer.alloc(22);
end.writeUInt32LE(0x06054b50, 0);
end.writeUInt16LE(entries.length, 8);
end.writeUInt16LE(entries.length, 10);
end.writeUInt32LE(directory.length, 12);
end.writeUInt32LE(offset, 16);
const bytes = Buffer.concat([...locals, directory, end]);
if (bytes.length > 64 * 1024 * 1024) throw new Error("ZIP exceeds the 64 MiB package limit");
await mkdir(path.dirname(output), { recursive: true });
await writeFile(output, bytes);
const checksum = createHash("sha256").update(bytes).digest("hex");
await writeFile(`${output}.sha256`, `${checksum}  ${path.basename(output)}\n`);
console.log(
  JSON.stringify({
    output,
    version: manifest.version,
    files: entries.length,
    bytes: bytes.length,
    sha256: checksum,
  }),
);
