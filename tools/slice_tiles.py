#!/usr/bin/env python3
"""
Slice a large map image into a Leaflet tile pyramid.

Output layout (what js/services/map-service.js expects):

    images/tiles/{z}/{x}/{y}.webp     x = column, y = row counted from the top
    images/tiles/tiles.json           map size, tile size, zoom range, version

The map reads tiles.json at start-up, so after re-slicing there is nothing
to edit in the code. Only MAP_WIDTH_MILES in js/core/constants.js (used by
the scale bar) may need a manual change if the map covers a new distance.

Version: tiles.json holds a short hash of all tile files. The map adds it to
every tile address (.../5/3/7.webp?v=1a2b3c4d), which is what makes it safe
for the host to cache tiles "forever" (see _headers): new tiles get a new
address, so nobody keeps seeing the old ones.

index.html: the tiles of the first view are preloaded there. The block between
<!-- tiles-preload:start --> and <!-- tiles-preload:end --> is rewritten by this
script, do not edit it by hand.

Usage:
    pip install -r tools/requirements.txt
    python tools/slice_tiles.py my-map.png --clean
    python tools/slice_tiles.py my-map.png --dry-run      # only print the plan
    python tools/slice_tiles.py --stamp                   # tiles were changed by hand: new version

Zoom levels: the highest level (maxZoom) is the image at 100 %, every lower
level is half the size of the previous one. maxZoom is chosen automatically
so that level 0 fits into a single tile (12288 px with 512 px tiles -> 5).
Edge tiles are padded to the full tile size (transparent by default).
"""
import argparse
import hashlib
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


def tiles_version(out_dir):
    """Short hash of the names and contents of all tile files."""
    digest = hashlib.sha1()
    for path in sorted(out_dir.glob("[0-9]*/*/*")):
        if path.is_file():
            digest.update(path.relative_to(out_dir).as_posix().encode("utf-8") + b"\0")
            digest.update(path.read_bytes())
    return digest.hexdigest()[:8]


def first_view_tiles(width, height, tile_size, max_zoom, version, fmt, first_zoom=2):
    """Addresses of the tiles that the first view shows (the map starts at zoom
    2, centred): the column in the middle and the rows around the middle."""
    zoom = min(first_zoom, max_zoom)
    w, h = level_size(width, height, zoom, max_zoom)
    cols, rows = math.ceil(w / tile_size), math.ceil(h / tile_size)
    col = min(cols - 1, int((w / 2) // tile_size))
    middle = min(rows - 1, int((h / 2) // tile_size))
    wanted = [r for r in (middle - 1, middle, middle + 1) if 0 <= r < rows]
    suffix = f"?v={version}" if version else ""
    return [f"images/tiles/{zoom}/{col}/{row}.{fmt}{suffix}" for row in wanted]


PRELOAD_BLOCK = re.compile(
    r"(?P<indent>[ \t]*)<!-- tiles-preload:start[^>]*-->\n(?P<body>.*?)(?P=indent)<!-- tiles-preload:end -->",
    re.S)


def update_index_html(index_path, urls):
    """Rewrite the preload block of index.html. Returns True if it was found."""
    if not index_path.is_file():
        return False
    html = index_path.read_text(encoding="utf-8")
    match = PRELOAD_BLOCK.search(html)
    if not match:
        return False
    indent = match.group("indent")
    lines = "".join(f'{indent}<link rel="preload" href="{url}" as="image">\n' for url in urls)
    block = (f"{indent}<!-- tiles-preload:start (written by tools/slice_tiles.py, do not edit) -->\n"
             f"{lines}{indent}<!-- tiles-preload:end -->")
    new_html = html[:match.start()] + block + html[match.end():]
    if new_html != html:
        index_path.write_text(new_html, encoding="utf-8", newline="")
    return True


def write_config(out_dir, config):
    (out_dir / "tiles.json").write_text(json.dumps(config, indent=2) + "\n", encoding="utf-8")


def human(num_bytes):
    return f"{num_bytes / 1024 / 1024:.1f} MB"


def main():
    parser = argparse.ArgumentParser(
        description="Slice a map image into a Leaflet WebP tile pyramid.")
    parser.add_argument("source", type=Path, nargs="?",
                        help="source image (png, jpg, tif, ...); not needed with --stamp")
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
    parser.add_argument("--index", type=Path, default=Path("index.html"),
                        help="index.html whose tile preload block is updated (default: index.html)")
    parser.add_argument("--stamp", action="store_true",
                        help="do not slice: compute a new version for the tiles already in --out "
                             "(use it after changing tiles by hand)")
    parser.add_argument("--dry-run", action="store_true",
                        help="print the plan and exit without writing anything")
    args = parser.parse_args()

    if args.stamp:
        stamp(args)
        return
    if args.source is None:
        parser.error("the source image is required (or use --stamp)")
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

    version = tiles_version(args.out)
    config = {
        "width": width,
        "height": height,
        "tileSize": ts,
        "minZoom": 0,
        "maxZoom": max_zoom,
        "format": "webp",
        "version": version,
    }
    write_config(args.out, config)

    print(f"\nDone: {total} tiles, {human(written_bytes)} in {time.time() - started:.0f}s -> {args.out}")
    report_index(args, config)


def report_index(args, config):
    urls = first_view_tiles(config["width"], config["height"], config["tileSize"],
                            config["maxZoom"], config["version"], config["format"])
    if update_index_html(args.index, urls):
        print(f"Version {config['version']}; the tile preload in {args.index} is updated.")
    else:
        print(f"Version {config['version']}. {args.index} has no <!-- tiles-preload:start --> block "
              "(or was not found), add these lines to its <head> yourself:")
        for url in urls:
            print(f'    <link rel="preload" href="{url}" as="image">')


def stamp(args):
    config_path = args.out / "tiles.json"
    if not config_path.is_file():
        sys.exit(f"{config_path} not found: slice a map first")
    config = json.loads(config_path.read_text(encoding="utf-8"))
    config["version"] = tiles_version(args.out)
    write_config(args.out, config)
    print(f"{config_path}: version {config['version']}")
    report_index(args, config)


if __name__ == "__main__":
    main()
