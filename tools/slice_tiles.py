#!/usr/bin/env python3
"""
Slice a large map image into a Leaflet tile pyramid.

Output layout (what js/services/map-service.js expects):

    images/tiles/{z}/{x}/{y}.webp     x = column, y = row counted from the top
    images/tiles/tiles.json           map size, tile size and zoom range

The map reads tiles.json at start-up, so after re-slicing there is nothing
to edit in the code. Only MAP_WIDTH_MILES in js/core/constants.js (used by
the scale bar) may need a manual change if the map covers a new distance.

Usage:
    pip install -r tools/requirements.txt
    python tools/slice_tiles.py my-map.png --clean
    python tools/slice_tiles.py my-map.png --dry-run      # only print the plan

Zoom levels: the highest level (maxZoom) is the image at 100 %, every lower
level is half the size of the previous one. maxZoom is chosen automatically
so that level 0 fits into a single tile (12288 px with 512 px tiles -> 5).
Edge tiles are padded to the full tile size (transparent by default).
"""
import argparse
import json
import math
import re
import shutil
import sys
import time
from pathlib import Path

try:
    from PIL import Image
except ImportError:
    sys.exit("Pillow is required: pip install -r tools/requirements.txt")

Image.MAX_IMAGE_PIXELS = None  # the source map is intentionally huge


def level_size(width, height, zoom, max_zoom):
    """Pixel size of the image at the given zoom level."""
    divisor = 2 ** (max_zoom - zoom)
    return math.ceil(width / divisor), math.ceil(height / divisor)


def auto_max_zoom(width, height, tile_size):
    """Smallest maxZoom for which level 0 fits into one tile."""
    zoom = 0
    while max(level_size(width, height, 0, zoom)) > tile_size:
        zoom += 1
    return zoom


def parse_color(value):
    if value is None:
        return None
    match = re.fullmatch(r"#?([0-9a-fA-F]{6})", value)
    if not match:
        sys.exit(f"--background must look like #1a1a1a, got: {value}")
    hex_value = match.group(1)
    return tuple(int(hex_value[i:i + 2], 16) for i in (0, 2, 4))


def normalize_mode(image):
    has_alpha = image.mode in ("RGBA", "LA", "PA") or (
        image.mode == "P" and "transparency" in image.info
    )
    return image.convert("RGBA" if has_alpha else "RGB")


def cut_tile(image, col, row, tile_size, background):
    left, top = col * tile_size, row * tile_size
    tile = image.crop((left, top, min(left + tile_size, image.width),
                       min(top + tile_size, image.height)))
    if tile.size == (tile_size, tile_size):
        return tile
    if background is None:
        canvas = Image.new("RGBA", (tile_size, tile_size), (0, 0, 0, 0))
    else:
        canvas = Image.new("RGB", (tile_size, tile_size), background)
    canvas.paste(tile, (0, 0))
    return canvas


def existing_pyramid(out_dir):
    if not out_dir.exists():
        return []
    found = [p for p in out_dir.iterdir() if p.is_dir() and p.name.isdigit()]
    if (out_dir / "tiles.json").exists():
        found.append(out_dir / "tiles.json")
    return found


def human(num_bytes):
    return f"{num_bytes / 1024 / 1024:.1f} MB"


def main():
    parser = argparse.ArgumentParser(
        description="Slice a map image into a Leaflet WebP tile pyramid.")
    parser.add_argument("source", type=Path, help="source image (png, jpg, tif, ...)")
    parser.add_argument("--out", type=Path, default=Path("images/tiles"),
                        help="output folder (default: images/tiles)")
    parser.add_argument("--tile-size", type=int, default=512,
                        help="tile size in px (default: 512)")
    parser.add_argument("--quality", type=int, default=82,
                        help="WebP quality 1-100 (default: 82)")
    parser.add_argument("--lossless", action="store_true",
                        help="lossless WebP (much larger files)")
    parser.add_argument("--effort", type=int, default=4, choices=range(0, 7),
                        metavar="0-6", help="WebP encoder effort, 6 = smallest/slowest (default: 4)")
    parser.add_argument("--max-zoom", type=int, default=None,
                        help="override the automatic maximum zoom level")
    parser.add_argument("--background", default=None, metavar="#RRGGBB",
                        help="fill colour for edge padding (default: transparent)")
    parser.add_argument("--clean", action="store_true",
                        help="delete the old tile pyramid (z folders and tiles.json) in --out first")
    parser.add_argument("--dry-run", action="store_true",
                        help="print the plan and exit without writing anything")
    args = parser.parse_args()

    if not args.source.is_file():
        sys.exit(f"Source file not found: {args.source}")
    if not 1 <= args.quality <= 100:
        sys.exit("--quality must be between 1 and 100")
    background = parse_color(args.background)

    with Image.open(args.source) as probe:
        width, height = probe.size
    ts = args.tile_size
    max_zoom = args.max_zoom if args.max_zoom is not None else auto_max_zoom(width, height, ts)

    print(f"Source : {args.source} ({width} x {height} px, "
          f"{args.source.stat().st_size / 1024 / 1024:.1f} MB)")
    print(f"Tiles  : {ts} px, zoom 0..{max_zoom}, WebP "
          f"{'lossless' if args.lossless else 'quality ' + str(args.quality)}")
    total = 0
    for z in range(max_zoom, -1, -1):
        w, h = level_size(width, height, z, max_zoom)
        cols, rows = math.ceil(w / ts), math.ceil(h / ts)
        total += cols * rows
        print(f"  z{z}: {w} x {h} px -> {cols} x {rows} = {cols * rows} tiles")
    print(f"Total  : {total} tiles")

    if args.dry_run:
        return

    stale = existing_pyramid(args.out)
    if stale and not args.clean:
        sys.exit(f"\n{args.out} already contains a tile pyramid. Re-run with --clean "
                 "to replace it (old tiles of a different size must not be mixed in).")
    for item in stale:
        shutil.rmtree(item) if item.is_dir() else item.unlink()
    args.out.mkdir(parents=True, exist_ok=True)

    started = time.time()
    print("\nLoading source image ...")
    image = normalize_mode(Image.open(args.source))
    image.load()

    written_bytes = 0
    for z in range(max_zoom, -1, -1):
        level_started = time.time()
        w, h = level_size(width, height, z, max_zoom)
        if image.size != (w, h):
            image = image.resize((w, h), Image.LANCZOS)
        cols, rows = math.ceil(w / ts), math.ceil(h / ts)
        for col in range(cols):
            col_dir = args.out / str(z) / str(col)
            col_dir.mkdir(parents=True, exist_ok=True)
            for row in range(rows):
                path = col_dir / f"{row}.webp"
                tile = cut_tile(image, col, row, ts, background)
                tile.save(path, "WEBP", quality=args.quality,
                          lossless=args.lossless, method=args.effort)
                written_bytes += path.stat().st_size
        print(f"  z{z}: {cols * rows} tiles in {time.time() - level_started:.1f}s")

    (args.out / "tiles.json").write_text(json.dumps({
        "width": width,
        "height": height,
        "tileSize": ts,
        "minZoom": 0,
        "maxZoom": max_zoom,
        "format": "webp",
    }, indent=2) + "\n", encoding="utf-8")

    print(f"\nDone: {total} tiles, {human(written_bytes)} in {time.time() - started:.0f}s -> {args.out}")


if __name__ == "__main__":
    main()
