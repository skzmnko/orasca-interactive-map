#!/usr/bin/env python3
"""
Check data/*.json before publishing.

    python tools/check_data.py

Errors (exit code 1) are things that stop a location from working:
broken JSON, missing name/type/coords, coordinates outside 0..100, a type
that has no icon or no map layer (the location would silently not appear).

Warnings do not stop anything: duplicate names, several locations on the
same point.

Only the Python standard library is needed.
"""
import json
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
