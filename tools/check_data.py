#!/usr/bin/env python3
"""
Check data/*.json before publishing.

    python tools/check_data.py

Errors (exit code 1) are things that stop a location from working:
broken JSON, missing name/type/coords, coordinates outside 0..100, a type
that has no icon or no map layer (the location would silently not appear).

Warnings do not stop anything: duplicate names, several locations on the
same point, and speed hints that no longer match the code (a data file that
is not preloaded in index.html, a module missing from <link rel="modulepreload">).

Only the Python standard library is needed.
"""
import json
import os
import re
import sys
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
errors, warnings = [], []


def js_object_keys(source, name):
    """Keys of `export const <name> = { key: ..., }` in a JS file."""
    match = re.search(r"export const " + name + r"\s*=\s*\{(.*?)\n\};", source, re.S)
    return set(re.findall(r"^\s*(\w+)\s*:", match.group(1), re.M)) if match else set()


def load_known_types():
    constants = (ROOT / "js/core/constants.js").read_text(encoding="utf-8")
    layers = (ROOT / "js/services/layer-service.js").read_text(encoding="utf-8")
    icons = js_object_keys(constants, "iconUrls")
    icon_files = dict(re.findall(r'^\s*(\w+)\s*:\s*"([^"]+)"', 
                                 re.search(r"export const iconUrls\s*=\s*\{(.*?)\n\};", constants, re.S).group(1), re.M))
    layer_block = re.search(r"const layerTypes\s*=\s*\[(.*?)\]", layers, re.S)
    layer_types = set(re.findall(r"'(\w+)'", layer_block.group(1))) if layer_block else set()
    return icons, icon_files, layer_types


def check_loading_lists(warn, fail, data_files):
    """data-service.js, index.html preload hints and data/ must agree."""
    service = (ROOT / "js/services/data-service.js").read_text(encoding="utf-8")
    html = (ROOT / "index.html").read_text(encoding="utf-8")
    loaded = set(re.findall(r"'data/([\w.-]+\.json)'", service))
    on_disk = {p.name for p in data_files}

    for name in sorted(loaded - on_disk):
        fail(f"js/services/data-service.js загружает data/{name}, но такого файла нет")
    for name in sorted(on_disk - loaded):
        warn(f"data/{name} не загружается сайтом (нет в списке js/services/data-service.js)")

    preloaded = set(re.findall(r'rel="preload" href="data/([\w.-]+\.json)"', html))
    for name in sorted(loaded - preloaded):
        warn(f"data/{name} не предзагружается: добавьте <link rel=\"preload\" ... as=\"fetch\"> в index.html")
    for name in sorted(preloaded - loaded):
        warn(f"index.html предзагружает data/{name}, а сайт его не использует")

    # every module reachable from js/main.js should be modulepreload-ed
    seen, queue = [], ["js/main.js"]
    while queue:
        current = queue.pop(0)
        if current in seen:
            continue
        seen.append(current)
        source = (ROOT / current).read_text(encoding="utf-8")
        for rel in re.findall(r"^\s*import\s+(?:[^'\"]*?from\s+)?'(\.[^']+)'", source, re.M):
            queue.append(os.path.normpath(os.path.join(os.path.dirname(current), rel)).replace(os.sep, "/"))
    hinted = set(re.findall(r'rel="modulepreload" href="([^"]+)"', html))
    for module in seen:
        if module not in hinted:
            warn(f"{module} нет в <link rel=\"modulepreload\"> в index.html (сайт будет загружаться медленнее)")
    for module in sorted(hinted - set(seen)):
        warn(f"index.html предзагружает {module}, а main.js его не использует")

    check_tiles(warn, html)


def check_tiles(warn, html):
    """tiles.json version and the tile preload block in index.html."""
    config_path = ROOT / "images/tiles/tiles.json"
    if not config_path.exists():
        return
    try:
        version = json.loads(config_path.read_text(encoding="utf-8")).get("version")
    except json.JSONDecodeError:
        warn("images/tiles/tiles.json: некорректный JSON")
        return
    fix = "выполните python tools/slice_tiles.py --stamp"
    if not version:
        warn(f"в images/tiles/tiles.json нет version: тайлы кэшируются на год без версии, {fix}")
        return

    block = re.search(r"<!-- tiles-preload:start.*?-->(.*?)<!-- tiles-preload:end -->", html, re.S)
    if not block:
        warn("в index.html нет блока <!-- tiles-preload:start --> ... <!-- tiles-preload:end -->")
        return
    for url in re.findall(r'href="([^"]+)"', block.group(1)):
        path, _, query = url.partition("?")
        if not (ROOT / path).exists():
            warn(f"предзагружаемого тайла {path} нет, {fix}")
        elif query != f"v={version}":
            warn(f"предзагрузка {url} не совпадает с версией {version} из tiles.json, {fix}")


def main():
    icons, icon_files, layer_types = load_known_types()
    files = sorted((ROOT / "data").glob("*.json"))
    if not files:
        sys.exit("data/*.json not found (run from the project folder)")

    locations = []
    for path in files:
        try:
            items = json.loads(path.read_text(encoding="utf-8"))
        except json.JSONDecodeError as exc:
            errors.append(f"{path.name}: некорректный JSON ({exc})")
            continue
        if not isinstance(items, list):
            errors.append(f"{path.name}: ожидался список [...]")
            continue
        for index, item in enumerate(items, 1):
            locations.append((path.name, index, item))

    names = defaultdict(list)
    points = defaultdict(list)
    types_seen = defaultdict(int)
    type_problems = defaultdict(list)   # (type, message) -> location names

    for filename, index, item in locations:
        label = f"{filename} #{index} «{item.get('name', '?')}»"
        for field in ("name", "type", "coords"):
            if not item.get(field):
                errors.append(f"{label}: нет поля '{field}'")
        kind = item.get("type")
        if kind:
            types_seen[kind] += 1
            if kind not in icons:
                type_problems[(kind, "нет иконки (iconUrls в js/core/constants.js)")].append(item.get("name"))
            elif not (ROOT / icon_files[kind]).exists():
                type_problems[(kind, f"файл иконки {icon_files[kind]} не найден")].append(item.get("name"))
            if kind not in layer_types:
                type_problems[(kind, "нет слоя (layerTypes в js/services/layer-service.js), "
                                     "локации не появятся на карте")].append(item.get("name"))
        coords = item.get("coords")
        if isinstance(coords, list) and len(coords) == 2 and all(isinstance(c, (int, float)) for c in coords):
            if not (0 <= coords[0] <= 100 and 0 <= coords[1] <= 100):
                errors.append(f"{label}: coords {coords} вне диапазона 0..100")
            points[tuple(coords)].append(item.get("name"))
        elif coords:
            errors.append(f"{label}: coords должны быть двумя числами [x, y]")
        if item.get("name"):
            names[item["name"]].append(filename)

    for (kind, message), who in type_problems.items():
        errors.append(f"тип '{kind}' ({len(who)} лок.): {message}")

    for name, where in names.items():
        if len(where) > 1:
            warnings.append(f"имя «{name}» встречается {len(where)} раза ({', '.join(where)})")
    for point, who in points.items():
        if len(who) > 1:
            warnings.append(f"одна точка {list(point)}: {', '.join(map(str, who))}")

    check_loading_lists(warnings.append, errors.append, files)

    print(f"Локаций: {len(locations)} в {len(files)} файлах")
    print("По типам: " + ", ".join(f"{k} {v}" for k, v in sorted(types_seen.items(), key=lambda kv: -kv[1])))
    for message in warnings:
        print("  ! " + message)
    for message in errors:
        print("  ОШИБКА: " + message)
    print(f"\nОшибок: {len(errors)}, предупреждений: {len(warnings)}")
    sys.exit(1 if errors else 0)


if __name__ == "__main__":
    main()
