import { readFile, writeFile } from "node:fs/promises";
import encode, { init } from "@jsquash/webp/encode.js";

const wasm = await readFile(new URL("../../node_modules/@jsquash/webp/codec/enc/webp_enc.wasm", import.meta.url));
await init(await WebAssembly.compile(wasm));
for (const version of [1, 2]) {
  const height = version === 1 ? 1872 : 2288;
  const pixels = new Uint8ClampedArray(1536 * height * 4);
  const bytes = await encode({ data: pixels, width: 1536, height }, { lossless: 1 });
  await writeFile(new URL(`atlas-v${version}.webp`, import.meta.url), Buffer.from(bytes));
}
