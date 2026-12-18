"""Clean and register generated otter artwork for the built-in renderer.

The custom sheet has three columns and six rows. The first nine cells contain
the existing action poses. The final nine cells form one working loop.
Requires Pillow and NumPy, as does assemble-maid.py.
"""

import argparse
import hashlib
import json
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter


def clean_frame(image):
    pixels = np.array(image.convert("RGBA"))
    # Generated alpha has faint background speckles and a nearly opaque core.
    # Normalize that matte before resizing and retain its antialiased edge.
    alpha = np.clip((pixels[:, :, 3].astype(float) - 32) * 255 / 221, 0, 255)
    mask = Image.fromarray((alpha > 0).astype(np.uint8)).copy()
    center = (image.width // 2, image.height // 2)
    if not mask.getpixel(center):
        raise ValueError("The otter's torso must occupy the center of its cell")
    ImageDraw.floodfill(mask, center, 2)
    remaining = np.asarray(mask) == 1
    # Keep intentional detached tears. Discard small speckles and fragments
    # from a neighboring cell at the source sheet's boundaries.
    while np.any(remaining):
        y, x = np.argwhere(remaining)[0]
        ImageDraw.floodfill(mask, (int(x), int(y)), 3)
        component = np.asarray(mask) == 3
        at_edge = (component[0].any() or component[-1].any()
                   or component[:, 0].any() or component[:, -1].any())
        if component.sum() < 24 or at_edge:
            alpha[component] = 0
        mask_array = np.array(mask)
        mask_array[component] = 0
        mask = Image.fromarray(mask_array).copy()
        remaining = mask_array == 1

    foreground = alpha > 0
    core = np.asarray(Image.fromarray(foreground.astype(np.uint8) * 255)
                      .filter(ImageFilter.MinFilter(5))) > 0
    colors = pixels[:, :, :3].astype(float)
    # Extend clean interior colors into the narrow silhouette boundary to
    # remove the generated blue/cyan fringe without expanding the silhouette.
    known = core.copy()
    for _ in range(4):
        count = np.zeros(alpha.shape)
        total = np.zeros(colors.shape)
        for dy, dx in [(0, 1), (0, -1), (1, 0), (-1, 0),
                       (1, 1), (-1, -1), (1, -1), (-1, 1)]:
            neighbors = np.roll(known, (dy, dx), (0, 1))
            if dy > 0:
                neighbors[:dy] = False
            elif dy < 0:
                neighbors[dy:] = False
            if dx > 0:
                neighbors[:, :dx] = False
            elif dx < 0:
                neighbors[:, dx:] = False
            count += neighbors
            total += np.roll(colors, (dy, dx), (0, 1)) * neighbors[:, :, None]
        take = foreground & ~known & (count > 0)
        colors[take] = total[take] / count[take, None]
        known[take] = True
    pixels[:, :, :3] = np.clip(colors, 0, 255).astype(np.uint8)
    pixels[:, :, 3] = np.round(alpha).astype(np.uint8)
    pixels[pixels[:, :, 3] == 0, :3] = 0
    return Image.fromarray(pixels)


def read_grid(path):
    with Image.open(path) as image:
        if image.width != image.height or image.width % 3:
            raise ValueError(f"Expected a square 3 by 3 generation at {path}")
        size = image.width // 3
        frames = [clean_frame(image.crop((x * size, y * size,
                                         (x + 1) * size, (y + 1) * size)))
                  for y in range(3) for x in range(3)]
    return frames


def feet_anchor(frame):
    alpha = np.asarray(frame)[:, :, 3]
    y, x = np.indices(alpha.shape)
    feet = (alpha > 200) & (y > frame.height * .78) & (x < frame.width * .76)
    return float(x[feet].mean())


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--poses", type=Path, required=True)
    parser.add_argument("--work", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--qa", type=Path, required=True)
    args = parser.parse_args()
    poses = read_grid(args.poses)
    work = read_grid(args.work)
    cell = poses[0].width
    padding = 12
    pose_scale = (cell - padding * 2) / cell
    reference = poses[4]
    ref_bounds = reference.getbbox()
    ref_anchor = feet_anchor(reference)
    work_height = float(np.median([frame.getbbox()[3] - frame.getbbox()[1]
                                  for frame in work]))
    work_scale = pose_scale * (ref_bounds[3] - ref_bounds[1]) / work_height
    registered = []
    for index, frame in enumerate(poses + work):
        scale = pose_scale if index < 9 else work_scale
        resized = frame.resize((round(frame.width * scale), round(frame.height * scale)),
                               Image.Resampling.LANCZOS)
        position = (padding, padding) if index < 9 else (
            round(padding + ref_anchor * pose_scale - feet_anchor(frame) * scale),
            round(padding + ref_bounds[3] * pose_scale - frame.getbbox()[3] * scale),
        )
        result = Image.new("RGBA", (cell, cell))
        result.alpha_composite(resized, position)
        pixels = np.array(result)
        pixels[pixels[:, :, 3] < 4] = 0
        result = Image.fromarray(pixels)
        bounds = result.getbbox()
        if not bounds or min(bounds[:2]) < 8 or max(bounds[2:]) > cell - 8:
            raise ValueError(f"Frame {index} exceeds its safe cell bounds: {bounds}")
        registered.append(result)

    sheet = Image.new("RGBA", (cell * 3, cell * 6))
    for index, frame in enumerate(registered):
        sheet.paste(frame, ((index % 3) * cell, (index // 3) * cell))
    args.output.parent.mkdir(parents=True, exist_ok=True)
    sheet.save(args.output, optimize=True)
    args.qa.mkdir(parents=True, exist_ok=True)
    contact = Image.new("RGB", (3 * 208 * 2, 6 * 228), "#eaf0f1")
    for surface, color in enumerate(["#f4f5f7", "#111c2a"]):
        for index, frame in enumerate(registered):
            left = surface * 624 + index % 3 * 208
            top = index // 3 * 228
            ImageDraw.Draw(contact).rectangle((left, top, left + 207, top + 227), fill=color)
            thumbnail = frame.resize((192, 192), Image.Resampling.LANCZOS)
            contact.paste(thumbnail, (left + 8, top + 24), thumbnail)
            label = f"{'pose' if index < 9 else 'work'} {index % 9 + 1}"
            ImageDraw.Draw(contact).text((left + 8, top + 6), label, fill="#8194a9")
    contact.save(args.qa / "contact-sheet.png")
    report = {
        "cell": cell,
        "sheet": list(sheet.size),
        "workScale": work_scale,
        "frames": [list(frame.getbbox()) for frame in registered],
        "sources": {str(path): hashlib.sha256(path.read_bytes()).hexdigest()
                    for path in [args.poses, args.work]},
        "sha256": hashlib.sha256(args.output.read_bytes()).hexdigest(),
        "bytes": args.output.stat().st_size,
    }
    (args.qa / "assembly.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(json.dumps(report))


if __name__ == "__main__":
    main()
