import { JSDOM } from "jsdom";
import { afterEach, expect, it, vi } from "vitest";
import { createHarnessIcons } from "../window/harness-icons.mjs";

let dom;
afterEach(() => {
  dom?.window.close();
  vi.unstubAllGlobals();
});

it("retries transient requests even when the node already contains its fallback", async () => {
  dom = new JSDOM("<span id='icon'></span>");
  vi.stubGlobal("document", dom.window.document);
  let available = false;
  vi.stubGlobal("fetch", async () => available
    ? Response.json({ id: "custom-agent", iconStyle: { vector: { viewBox: "0 0 24 24", color: "currentColor", paths: [{ d: "M1 1h22v22H1z" }] } } })
    : new Response("Try again", { status: 503 }));
  const node = document.querySelector("#icon");
  const controller = new dom.window.AbortController();
  const render = createHarnessIcons(controller.signal, "Agent");
  const identity = { id: "custom-agent", name: "Custom Agent" };
  render(node, identity);
  await vi.waitFor(() => expect(node.dataset.iconState).not.toBe("loading"));
  expect(node.querySelector("rect")).not.toBeNull();
  available = true;
  render(node, identity);
  await vi.waitFor(() => expect(node.querySelector("path").getAttribute("d")).toBe("M1 1h22v22H1z"));
  expect(node.getAttribute("aria-label")).toBe("Custom Agent");
  controller.abort();
});
