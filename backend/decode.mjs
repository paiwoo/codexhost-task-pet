import decodePng, { init as initPng } from "../vendor/png.mjs";
import decodeWebp, { init as initWebp } from "../vendor/webp.mjs";
import pngWasm from "../vendor/png-wasm.mjs";
import webpWasm from "../vendor/webp-wasm.mjs";

let pngReady;
let webpReady;

export async function validateImage(bytes, info) {
  try {
    let image;
    if (info.mime === "image/png") {
      await (pngReady ??= initPng(Buffer.from(pngWasm, "base64")));
      image = await decodePng(bytes);
    } else {
      await (webpReady ??= WebAssembly.compile(Buffer.from(webpWasm, "base64"))
        .then((module) => initWebp(module)));
      image = await decodeWebp(bytes);
    }
    if (
      !image ||
      image.width !== info.width ||
      image.height !== info.height ||
      image.data?.length !== info.width * info.height * 4
    )
      throw new Error("Unexpected decoded dimensions");
  } catch {
    throw new Error("Invalid pet package: sprite image could not be decoded");
  }
}
