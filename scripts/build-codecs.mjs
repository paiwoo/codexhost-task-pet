import { build } from "esbuild";
import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const vendor = path.join(root, "vendor");
await mkdir(vendor, { recursive: true });
for (const codec of ["png", "webp"]) {
  const source = path.join(root, "node_modules", "@jsquash", codec);
  await build({
    entryPoints: [path.join(source, "decode.js")],
    outfile: path.join(vendor, `${codec}.mjs`),
    bundle: true,
    platform: "node",
    format: "esm",
    minify: true,
    legalComments: "inline",
  });
  await copyFile(path.join(source, "LICENSE"), path.join(vendor, `${codec}.LICENSE.txt`));
  await copyFile(path.join(source, "codec", "LICENSE.codec.md"), path.join(vendor, `${codec}.codec.LICENSE.txt`));
  const wasm = await readFile(path.join(source, "codec", ...(codec === "png" ? ["pkg", "squoosh_png_bg.wasm"] : ["dec", "webp_dec.wasm"])));
  await writeFile(path.join(vendor, `${codec}-wasm.mjs`), `export default ${JSON.stringify(wasm.toString("base64"))};\n`);
  for (const previous of [`${codec}.wasm`, `${codec}.LICENSE`, `${codec}.codec.LICENSE`])
    await rm(path.join(vendor, previous), { force: true });
}
console.log("Bundled portable PNG and WebP decoders with licenses.");
