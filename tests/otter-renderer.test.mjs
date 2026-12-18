import { afterEach, expect, it, vi } from "vitest";
import { createOtter } from "../shared/otter.mjs";

const cleanup = [];
afterEach(() => {
  for (const dispose of cleanup.splice(0).reverse()) dispose();
  vi.unstubAllGlobals();
});

function fixture(reduced = false, animatedWork = false) {
  let now = 0;
  let nextRequest = 0;
  const requests = new Map();
  const contexts = [];
  vi.stubGlobal("performance", { now: () => now });
  vi.stubGlobal("matchMedia", () => ({ matches: reduced }));
  vi.stubGlobal("requestAnimationFrame", (callback) => {
    requests.set(++nextRequest, callback);
    return nextRequest;
  });
  vi.stubGlobal("cancelAnimationFrame", (id) => requests.delete(id));

  const document = {
    hidden: false,
    createElement() {
      const context = {
        arc: vi.fn(),
        beginPath: vi.fn(),
        clearRect: vi.fn(),
        drawImage: vi.fn(),
        fill: vi.fn(),
        putImageData: vi.fn(),
        restore: vi.fn(),
        rotate: vi.fn(),
        save: vi.fn(),
        scale: vi.fn(),
        stroke: vi.fn(),
        translate: vi.fn(),
        getImageData: vi.fn((_x, _y, width, height) => {
          const data = new Uint8ClampedArray(width * height * 4);
          for (let offset = 0; offset < data.length; offset += 4) {
            data[offset] = 240;
            data[offset + 1] = 20;
            data[offset + 2] = 244;
            data[offset + 3] = 255;
          }
          return { data };
        }),
      };
      contexts.push(context);
      return {
        height: 0,
        ownerDocument: document,
        getContext: () => context,
        toDataURL: () => "data:image/png;base64,test",
        width: 0,
      };
    },
  };
  const canvas = document.createElement("canvas");
  const controller = new AbortController();
  const renderer = createOtter(
    canvas,
    { naturalWidth: 30, naturalHeight: animatedWork ? 60 : 30 },
    controller.signal,
  );
  cleanup.push(() => renderer.dispose());

  return {
    canvas,
    contexts,
    controller,
    frame() {
      const [, x, y] = contexts[0].drawImage.mock.lastCall;
      return Math.round(y / 10) * 3 + Math.round(x / 10);
    },
    advance(milliseconds) {
      now += milliseconds;
      const callbacks = [...requests.values()];
      requests.clear();
      callbacks.forEach((callback) => callback(now));
    },
    renderer,
    requests,
  };
}

it("keys the magenta sheet and cycles through calm idle gestures and hover waving", () => {
  const state = fixture();
  expect(state.canvas).toMatchObject({ width: 384, height: 416 });
  expect(state.contexts[1].putImageData.mock.calls[0][0].data[3]).toBe(0);
  expect(state.frame()).toBe(0);

  state.advance(2_900);
  expect(state.frame()).toBe(8);
  state.advance(160);
  expect(state.frame()).toBe(0);
  state.advance(2_140);
  expect(state.frame()).toBe(1);
  state.advance(1_200);
  expect(state.frame()).toBe(0);
  state.advance(1_500);
  expect(state.frame()).toBe(2);
  state.renderer.setState("idle", { hover: true });
  expect(state.frame()).toBe(3);
});

it("maps work, wait, celebrate and crying states to their generated poses", () => {
  const state = fixture();
  state.renderer.setState("working", { running: 1 });
  expect(state.frame()).toBe(4);
  state.advance(1_000);
  expect(state.frame()).toBe(4);

  state.renderer.setState("waiting");
  expect(state.frame()).toBe(5);
  state.advance(4_100);
  expect(state.frame()).toBe(2);

  state.renderer.setState("success");
  expect(state.frame()).toBe(6);
  state.advance(2_600);
  expect(state.frame()).toBe(8);
  state.advance(1_100);
  expect(state.frame()).toBe(0);

  state.renderer.setState("error");
  expect(state.frame()).toBe(7);
  state.advance(3_300);
  expect(state.frame()).toBe(8);
  state.advance(1_200);
  expect(state.frame()).toBe(0);
});

it("holds reduced-motion poses and stops scheduling after abort", () => {
  const state = fixture(true);
  state.renderer.setState("waiting");
  expect(state.frame()).toBe(5);
  state.advance(5_000);
  expect(state.frame()).toBe(5);

  const drawCount = state.contexts[0].drawImage.mock.calls.length;
  state.controller.abort();
  expect(state.requests.size).toBe(0);
  state.advance(1_000);
  expect(state.contexts[0].drawImage).toHaveBeenCalledTimes(drawCount);
});

it("plays continuous work frames across refreshes and blinks every third loop", () => {
  const state = fixture(false, true);
  state.renderer.setState("working", { running: 1 });
  expect(state.frame()).toBe(9);
  state.advance(140);
  expect(state.frame()).toBe(10);
  state.advance(140);
  state.renderer.setState("working", { running: 2 });
  expect(state.frame()).toBe(11);

  state.advance(420);
  expect(state.frame()).toBe(13);
  state.advance(1_260);
  expect(state.frame()).toBe(14);
  state.advance(1_260);
  expect(state.frame()).toBe(13);
  state.advance(560);
  expect(state.frame()).toBe(9);
});

it("restarts the visible state when the running count changes its priority", () => {
  const state = fixture(false, true);
  state.renderer.setState("waiting");
  state.advance(4_100);
  expect(state.frame()).toBe(2);
  state.renderer.setState("waiting", { running: 1 });
  expect(state.frame()).toBe(9);
  state.advance(1_000);
  state.renderer.setState("waiting", { running: 0 });
  expect(state.frame()).toBe(5);
  state.advance(4_100);
  expect(state.frame()).toBe(2);
});

it("uses the static working pose when reduced motion is requested on an extended sheet", () => {
  const state = fixture(true, true);
  state.renderer.setState("working", { running: 1 });
  expect(state.frame()).toBe(4);
  state.advance(5_000);
  expect(state.frame()).toBe(4);
  expect(state.contexts[0].rotate).toHaveBeenLastCalledWith(0);
  expect(state.contexts[0].translate).toHaveBeenLastCalledWith(192, 400);
});

it("rejects artwork without three columns of square action or animation cells", () => {
  const document = { createElement: vi.fn() };
  const canvas = { ownerDocument: document };
  expect(() => createOtter(canvas, { naturalWidth: 40, naturalHeight: 30 })).toThrow(
    "Invalid otter action sheet",
  );
});
