const GRID_SIZE = 3;
const POSE_COUNT = GRID_SIZE * GRID_SIZE;
const WORK_FRAME_MS = 140;

function prepareArtwork(document, image) {
  const width = image.naturalWidth;
  const height = image.naturalHeight;
  if (!width || width % GRID_SIZE || (height !== width && height !== width * 2))
    throw new Error("Invalid otter action sheet");

  const sheet = document.createElement("canvas");
  sheet.width = width;
  sheet.height = height;
  const context = sheet.getContext("2d", { willReadFrequently: true });
  context.drawImage(image, 0, 0);
  const pixels = context.getImageData(0, 0, width, height);
  const data = pixels.data;
  for (let offset = 0; offset < data.length; offset += 4) {
    const red = data[offset];
    const green = data[offset + 1];
    const blue = data[offset + 2];
    if (red > 135 && blue > 135 && green < 145 && Math.abs(red - blue) < 120)
      data[offset + 3] = 0;
  }
  context.putImageData(pixels, 0, 0);
  return {
    sheet,
    cellWidth: width / GRID_SIZE,
    cellHeight: width / GRID_SIZE,
    animatedWork: height === width * 2,
  };
}

function idlePose(elapsed, hover) {
  if (hover) return 3;
  const cycle = elapsed % 12_000;
  if ((cycle >= 2_900 && cycle < 3_060) || (cycle >= 7_400 && cycle < 7_560)) return 8;
  if (cycle >= 5_200 && cycle < 6_400) return 1;
  if (cycle >= 7_900 && cycle < 9_000) return 2;
  if (cycle >= 10_200 && cycle < 11_000) return 3;
  return 0;
}

export function createOtter(canvas, image, signal) {
  const { sheet, cellWidth, cellHeight, animatedWork } = prepareArtwork(canvas.ownerDocument, image);
  canvas.width = 384;
  canvas.height = 416;
  const context = canvas.getContext("2d");
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  const reduced = globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  let status = "idle";
  let running = 0;
  let hover = false;
  let started = performance.now();
  let last = -Infinity;
  let request;
  let stopped = false;
  const drawPose = (painter, pose, x, y, width, height) => {
    painter.drawImage(
      sheet,
      (pose % GRID_SIZE) * cellWidth,
      Math.floor(pose / GRID_SIZE) * cellHeight,
      cellWidth,
      cellHeight,
      x,
      y,
      width,
      height,
    );
  };
  const frameAt = (time) => {
    const elapsed = Math.max(0, time - started);
    const phase = elapsed / 1000;
    const activeStatus = running > 0 ? "working" : status;
    let pose = 0;
    let lift = 0;
    let tilt = 0;
    let stretch = 1;

    if (activeStatus === "working") {
      pose = 4;
      if (animatedWork && !reduced) {
        const tick = Math.floor(elapsed / WORK_FRAME_MS);
        const frame = tick % POSE_COUNT;
        const cycle = Math.floor(tick / POSE_COUNT);
        // The closed-eye frame appears once every three tapping loops.
        const workFrame = frame === 5 && cycle % 3 !== 1 ? 4 : frame;
        pose = POSE_COUNT + workFrame;
      }
      lift = reduced ? 0 : 2 * Math.sin(phase * 4);
      tilt = reduced ? 0 : 0.014 * Math.sin(phase * 3.2);
    } else if (activeStatus === "waiting") {
      pose = !reduced && elapsed % 5_200 >= 4_000 ? 2 : 5;
      lift = reduced ? 0 : 1.2 * Math.sin(phase * 2.4);
      tilt = reduced ? 0 : -0.045 + 0.012 * Math.sin(phase * 1.3);
    } else if (activeStatus === "success" && elapsed < 3_600) {
      pose = elapsed < 2_500 ? 6 : 8;
      lift = reduced || elapsed >= 2_500 ? 0 : 16 * Math.abs(Math.sin(phase * 4.5));
      stretch = reduced || elapsed >= 2_500 ? 1 : 1 - 0.022 * Math.cos(phase * 9);
    } else if (activeStatus === "error" && elapsed < 4_400) {
      pose = elapsed < 3_200 ? 7 : 8;
      tilt = reduced || elapsed >= 3_200 ? 0 : 0.035 * Math.sin(phase * 14);
      lift = reduced || elapsed >= 3_200 ? 0 : 1.5 * Math.sin(phase * 10);
    } else if (activeStatus === "idle" || activeStatus === "success" || activeStatus === "error") {
      const idleElapsed = activeStatus === "idle" ? elapsed : elapsed - (activeStatus === "success" ? 3_600 : 4_400);
      pose = idlePose(reduced ? 0 : idleElapsed, hover);
      lift = reduced ? 0 : 2 * Math.sin(phase * 1.5);
      stretch = reduced ? 1 : 1 + 0.006 * Math.sin(phase * 1.5);
    }

    return { pose, lift, tilt, stretch };
  };
  const paint = (time, force = false) => {
    if (stopped || signal?.aborted || canvas.ownerDocument.hidden || (!force && time - last < 80)) return;
    last = time;
    const { pose, lift, tilt, stretch } = frameAt(time);
    context.clearRect(0, 0, 384, 416);
    context.save();
    context.translate(192, 400 - lift);
    context.rotate(tilt);
    context.scale(2 - stretch, stretch);
    context.shadowColor = "rgba(7, 20, 38, 0.34)";
    context.shadowBlur = 12;
    context.shadowOffsetY = 5;
    drawPose(context, pose, -190, -380, 380, 380);
    context.restore();
  };
  const draw = (time) => {
    if (stopped || signal?.aborted) return;
    paint(time);
    request = requestAnimationFrame(draw);
  };
  const dispose = () => {
    if (stopped) return;
    stopped = true;
    cancelAnimationFrame(request);
    context.clearRect(0, 0, 384, 416);
  };
  const still = (avatar) => {
    const frame = canvas.ownerDocument.createElement("canvas");
    frame.width = avatar ? 64 : 192;
    frame.height = avatar ? 64 : 208;
    const painter = frame.getContext("2d");
    if (avatar) {
      painter.fillStyle = "#f4f5f7";
      painter.beginPath();
      painter.arc(32, 32, 31, 0, Math.PI * 2);
      painter.fill();
      drawPose(painter, 0, 2, 2, 60, 60);
      painter.fillStyle = "#f47364";
      painter.beginPath();
      painter.arc(54, 10, 9, 0, Math.PI * 2);
      painter.fill();
      painter.strokeStyle = "#fff";
      painter.lineWidth = 3;
      painter.stroke();
    } else {
      drawPose(painter, 0, 8, 10, 176, 176);
    }
    return frame.toDataURL("image/png");
  };
  paint(started, true);
  request = requestAnimationFrame(draw);
  if (signal?.aborted) dispose();
  else signal?.addEventListener("abort", dispose, { once: true });
  return {
    setState(value, options = {}) {
      const nextStatus = ["working", "waiting", "success", "error"].includes(value) ? value : "idle";
      const nextRunning = Number.isFinite(options.running) ? Math.max(0, options.running) : 0;
      const nextHover = Boolean(options.hover);
      const activeStatus = running > 0 ? "working" : status;
      const nextActiveStatus = nextRunning > 0 ? "working" : nextStatus;
      if (nextActiveStatus !== activeStatus) {
        started = performance.now();
      }
      status = nextStatus;
      running = nextRunning;
      hover = nextHover;
      paint(performance.now(), true);
    },
    thumbnail: () => still(false),
    avatar: () => still(true),
    dispose() {
      signal?.removeEventListener("abort", dispose);
      dispose();
    },
  };
}
