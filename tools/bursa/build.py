"""Merge recovered sections into the pinned Bursa Overture build. Run from repo root."""

from collections import Counter
import json
from pathlib import Path
import subprocess

import numpy as np
import shapely as sh
from budget import allocate, MAX_DRAWN
from grouping import grouped_row

BASE = "94331d434a0a5775cc80c91a9082a4e25c17b0b5"
CITY = Path("places/tr/bursa")
CACHE = Path(".cache")


def original(name):
    return subprocess.check_output(["git", "show", f"{BASE}:{CITY.as_posix()}/{name}"])


def polygon(xy):
    return sh.Polygon(np.asarray(xy).reshape(-1, 2) / 2)


def overlaps(a, b):
    """Only compare intersecting bbox pairs. Ignore shared edges."""
    i, j = sh.STRtree(b).query(a, predicate="intersects")
    area = sh.area(sh.intersection(a[i], b[j]))
    ok = area > 0.01
    return i[ok], j[ok], area[ok]


def winners(mesh, shapes, candidates):
    area = sh.area(shapes)
    i, j, amount = overlaps(shapes, shapes)
    stop = amount > np.minimum(1.0, 0.015 * np.minimum(area[i], area[j]))
    neighbors = [[] for _ in shapes]
    for u, v in zip(i[stop], j[stop]):
        neighbors[u].append(v)

    def quality(k):
        r = mesh[k]
        return (not r[6], abs(1 - r[7]) > 0.35, -area[k], r[0])

    blocked = np.zeros(len(shapes), dtype=bool)
    for k in sorted(candidates, key=quality):
        if not blocked[k]:
            blocked[neighbors[k]] = True
            yield k


def trim_curbs(a, indices, roads, mesh):
    """Clip shallow incursions only. Snapping must not add any new ground."""
    trimmed = set()
    ii, jj = sh.STRtree(roads).query(a[indices], predicate="intersects")
    parts = a[indices].copy()
    # Each row can touch multiple roads. Subtract one per pass.
    while ii.size:
        _, first = np.unique(ii, return_index=True)
        keys = ii[first]
        parts[keys] = sh.difference(parts[keys], sh.buffer(roads[jj[first]], 0.36))
        ii, jj = np.delete(ii, first), np.delete(jj, first)
    parts = sh.set_precision(sh.simplify(parts, 0.22), 0.5)
    ratio = sh.area(parts) / sh.area(a[indices])
    ok = (
        (ratio >= 0.78)
        & (ratio < 1)
        & (sh.area(parts) >= 16)
        & (sh.get_type_id(parts) == 3)
        & (sh.get_num_interior_rings(parts) == 0)
        & (sh.hausdorff_distance(parts, a[indices]) <= 2.5)
    )
    # Round-off by the kerb may cut into another parcel. Reject any expansion.
    ok &= sh.covered_by(parts, a[indices])
    ok[sh.STRtree(roads).query(parts, predicate="intersects")[0]] = False
    for k, p in zip(indices[ok], sh.orient_polygons(parts[ok])):
        a[k] = p
        mesh[k][-1] = (
            np.rint(np.asarray(p.exterior.coords)[:-1] * 2).astype(int).ravel().tolist()
        )
        trimmed.add(k)
    return trimmed


def part(row, group, mapped=None, fixed=False):
    key, h, rise, kind, turn, wall, roof, _, ring = row
    top = round(2 * (h + rise))
    if mapped:
        key = mapped[0]
        ring = mapped[2:]
        if fixed:
            top = mapped[1]
    pitch = max(0, min(top - 4, round(2 * rise)))
    if not pitch:
        kind = turn = 0
    return [top, 0, kind, pitch, turn, 0, wall, roof, group, key, *ring]


def clear_blocks(blocks, base, roads, wet):
    """A grouped footprint can span a street even if its houses did not."""
    ok = sh.is_valid(blocks)
    crossing, _ = sh.STRtree(roads).query(blocks, predicate="intersects")
    ok[crossing] = False
    for occupied in (base, wet):
        indices = np.flatnonzero(ok)
        i, _, _ = overlaps(blocks[indices], occupied)
        ok[indices[i]] = False
    # If two proxy rows overlap, prefer the larger one. Skip self-pairs.
    indices = np.flatnonzero(ok)
    candidates = blocks[indices]
    i, j, _ = overlaps(candidates, candidates)
    neighbors = [[] for _ in candidates]
    for x, y in zip(i, j):
        if x != y:
            neighbors[x].append(y)
    for n in np.argsort(-sh.area(candidates), kind="stable"):
        if ok[indices[n]]:
            ok[indices[neighbors[n]]] = False
    return np.flatnonzero(ok)


def main():
    scene, place, facts, sites = [
        json.loads(original(f + ".json")) for f in ("scene", "place", "facts", "sites")
    ]
    old = scene["buildings"]
    cutoff = scene["joinedFrom"]
    assert (
        not scene.get("gone")
        and place["center"] == [40.191, 29.044]
        and scene["reach"] == 6200
    )
    with (CACHE / "mesh.jsonl").open() as f:
        mesh = [json.loads(line) for line in f]
    if len(mesh) != 100382:
        raise ValueError(
            "Incomplete extraction. Check the archive, dependency versions and extraction log."
        )
    if len({m[0] for m in mesh}) != len(mesh):
        raise ValueError("Ambiguous mesh ID")
    a = np.array([polygon(m[-1]) for m in mesh])
    area = sh.area(a)
    report = {"candidates": len(mesh)}
    locked = set(place["private"]) | {stop["id"] for stop in place["landmarks"]}
    keep = [polygon(b[2:]) for b in old[:cutoff]]
    keep.extend(polygon(p[10:]) for p in scene["parts"])
    keep.extend(polygon(s[1:]) for s in scene["stadiums"])
    keep.extend(polygon(coords) for _, coords in sites["sites"])
    for m in scene["models"]:
        points = np.asarray(m["corners"]).reshape(-1, 3).cumsum(axis=0)[:, ::2] / 10
        keep.append(sh.MultiPoint(points).convex_hull)
    base = sh.make_valid(keep)
    i, j, v = overlaps(a, base)
    other = sh.area(base)[j]
    iou = v / (area[i] + other - v)
    # Reuse a real map identity only for an unambiguous one-to-one match.
    # Leave the footprint, recorded heights and hand-drawn sections in place.
    hit = v > np.minimum(1.0, 0.02 * np.minimum(area[i], other))
    used = np.bincount(i[hit], minlength=len(a))
    matched = {}
    for n in np.argsort(-iou):
        if iou[n] < 0.55:
            break
        u, t = int(i[n]), int(j[n])
        if t < cutoff and old[t][0] not in locked and t not in matched and used[u] == 1:
            matched[t] = u
    report.update(
        matched=len(matched), mapped_conflicts=int(sum(used > 0)) - len(matched)
    )
    eligible = np.flatnonzero(used == 0)
    wet = sh.make_valid([polygon(w) for w in scene["water"]])
    i, j, v = overlaps(a[eligible], wet)
    dry = np.ones(len(a), dtype=bool)
    dry[eligible[i[v > 0.5]]] = False
    report["water"] = int(sum(~dry))
    eligible = eligible[dry[eligible]]
    # Widths in the scene are metres. Permit minor kerb overhangs, never
    # a center line under a new building. Test before clipping any tiles.
    roads = np.array(
        [sh.LineString(np.array(r[1:]).reshape(-1, 2) / 2) for r in scene["roads"]]
    )
    widths = np.asarray([r[0] for r in scene["roads"]])
    road = sh.buffer(roads, widths / 2, quad_segs=3)
    i, j, v = overlaps(a[eligible], road)
    unsafe = np.zeros(len(a), dtype=bool)
    unsafe[eligible[i[(v > np.minimum(area[eligible[i]] * 0.05, 6))]]] = True
    cross, _ = sh.STRtree(roads).query(a[eligible], predicate="intersects")
    unsafe[eligible[cross]] = True
    trimmed = trim_curbs(a, np.flatnonzero(unsafe), road, mesh)
    unsafe[list(trimmed)] = False
    area = sh.area(a)
    report["roads"] = int(sum(unsafe))
    eligible = eligible[~unsafe[eligible]]
    chosen = sorted(winners(mesh, a, eligible))
    report.update(duplicates=len(eligible) - len(chosen))
    blocks = np.array([polygon(b[2:]) for b in old[cutoff:]])
    clear = clear_blocks(blocks, base, roads, wet)
    i, j, _ = overlaps(blocks[clear], a[chosen])
    chosen, retained, groups, stats = allocate(
        scene,
        place,
        sites,
        json.loads(original("road-facts.json")),
        mesh,
        chosen,
        a,
        blocks[clear],
        i,
        j,
        np.r_[base, wet, sh.buffer(roads, 0.02)],
        road,
    )
    retained = set(clear[list(retained)])
    report.update(stats, trimmed=len(trimmed.intersection(chosen)), added=len(chosen))
    removed = {k + cutoff for k in range(len(blocks)) if k not in retained}
    scene["gone"] = sorted(removed | set(matched))
    scene["buildings"] = [b for k, b in enumerate(old[:cutoff]) if k not in matched]
    # The renderer compares original, pre-removal facade numbers to joinedFrom.
    for k in range(cutoff, len(old)):
        if k not in removed:
            scene["buildings"].append([f"o{k:05d}", *old[k][1:]])
    new = []
    fixed = 0
    for k, u in sorted(matched.items()):
        known = "height" in facts.get(old[k][0], {})
        fixed += int(known)
        new.append(part(mesh[u], 200000 + len(new), old[k], known))
    for u in chosen:
        new.append(part(mesh[u], 200000 + len(new)))
    assert not set(p[8] for p in scene["parts"]).intersection(p[8] for p in new)
    scene["parts"].extend(new)
    report.update(
        kept_heights=fixed,
        converted=len(new),
        roof_types=dict(Counter(p[2] for p in new)),
        roof_colors=sum(bool(p[7]) for p in new),
        wall_colors=len({p[6] for p in new}),
        distinct_roof_colors=len({p[7] for p in new if p[7]}),
        fallback=len(blocks) - len(removed),
        removed_blocks=len(removed),
        removed_m2=round(
            sh.area(sh.make_valid(blocks))[sorted(k - cutoff for k in removed)].sum()
        ),
        added_m2=round(area[chosen].sum()),
    )
    members = {}
    for hull, ids in groups:
        row = grouped_row(mesh, ids, hull)
        members[row[0]] = [mesh[k][0] for k in ids]
        scene["parts"].append(part(row, 200000 + len(new) + len(members) - 1))
    if len(members) != len(groups):
        raise ValueError("Duplicate grouped model ID")
    (CACHE / "groups.json").write_text(json.dumps(members))
    trees = np.frombuffer(original("trees.bin"), dtype="<i2").reshape(-1, 3)
    i, _ = sh.STRtree(
        np.r_[a[chosen], np.array([p for p, _ in groups], dtype=object)]
    ).query(sh.points(trees[:, :2] / 2), predicate="intersects")
    alive = np.ones(len(trees), dtype=bool)
    alive[i] = False
    counts = place["counts"]
    counts.update(
        trees=int(alive.sum()),
        mappedTrees=int(alive[: counts["mappedTrees"]].sum()),
        blocks=report["fallback"] + len(groups),
        sections=len(scene["parts"]),
    )
    counts["drawn"] += len(chosen)
    counts["guessed"] += len(chosen)
    report["drawn_with_blocks"] = counts["drawn"] + counts["blocks"]
    report["all_rows"] = sum(
        len(scene[key]) for key in ("buildings", "parts", "models", "stadiums")
    ) + len(sites["sites"])
    if counts["drawn"] != MAX_DRAWN:
        raise ValueError("City exceeds its building budget")
    # The original number of individual houses across all grouped blocks no
    # longer applies. The scene has no per-block record of that number.
    del counts["joined"]
    report["individuals"] = counts["drawn"]
    report["blocks"] = counts["blocks"]
    report["trees_removed"] = len(trees) - counts["trees"]
    sample = {}
    for name, xy in [
        ("FSM", (-5710, 2872)),
        ("Odunluk", (-4215, 475)),
        ("center", (1600, -730)),
    ]:
        dist = sh.distance(a[chosen], sh.Point(xy))
        near = [chosen[k] for k in np.argsort(dist)[:100]]
        sample[name] = [
            mesh[k][:7]
            for k in sorted(near, key=lambda k: (not mesh[k][3], -mesh[k][1]))[:3]
        ]
    report["examples"] = sample
    print(json.dumps(report, indent=2))
    (CACHE / "results.json").write_text(json.dumps(report, indent=2))
    place["sources"].append(
        dict(
            name="UrbanVoxel",
            license="CC-BY-4.0",
            url="https://github.com/UrbanVoxel/opencities/tree/1764920c7b2f7f207fdeeaaafd5efc84ebd3de14",
            used="Building outlines, model heights, roof shapes and vertex colors",
        )
    )
    text = original("place.json").decode()
    for key in ("counts", "sources"):
        start = text.index(f'"{key}": ') + len(key) + 4
        _, end = json.JSONDecoder().raw_decode(text, start)
        text = (
            text[:start]
            + json.dumps(place[key], indent=2, ensure_ascii=False).replace("\n", "\n  ")
            + text[end:]
        )
    assert json.loads(text) == place
    output = {
        "place.json": text.encode(),
        "trees.bin": trees[alive].tobytes(),
        "scene.json": json.dumps(
            scene, ensure_ascii=False, separators=(",", ":")
        ).encode(),
    }
    for name, data in output.items():
        old_data = (CITY / name).read_bytes()
        if name.endswith(".json"):
            old_data = old_data.replace(b"\r\n", b"\n")
        known = (
            "57d81a43c1e47b74c352852f349a5f8f17b1cf57",
            "676e605d22dfed23b97f4b488f38207b7eed3cba",
        )
        if old_data not in (data, original(name)) and not any(
            old_data
            == subprocess.check_output(
                ["git", "show", f"{commit}:{CITY.as_posix()}/{name}"]
            )
            for commit in known
        ):
            raise ValueError(
                f"{name} has changed since the pinned build. Review it before replacing it."
            )
    for name, data in output.items():
        (CITY / name).write_bytes(data)


if __name__ == "__main__":
    main()
