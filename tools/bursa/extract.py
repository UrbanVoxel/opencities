"""Read UrbanVoxel Bursa GLBs. Units are metres east, elevation, north."""

import argparse
from collections import Counter
from concurrent.futures import ProcessPoolExecutor
import hashlib
import json
from pathlib import Path
import struct

import numpy as np
import shapely as sh

# Same road alignment as the original model viewer (Bursa center 40.191, 29.044).
KX = 111320 * np.cos(np.radians(40.191))
FIT = np.array([[0.99863411, 0.02312569], [-0.02311821, 1.00237558]])
FIT *= [KX / (111320 * np.cos(np.radians(40.2))), -1]
OFFSET = [(28.97249188 - 29.044) * KX + 0.73, (40.21375736 - 40.191) * 111320 + 3.04]
EXTENT = 6200 * 1.05 * 0.985
SRGB = np.rint(
    255
    * np.where(
        np.arange(256) / 255 <= 0.0031308,
        np.arange(256) / 255 * 12.92,
        1.055 * (np.arange(256) / 255) ** (1 / 2.4) - 0.055,
    )
).astype(int)


def primitives(data):
    magic, version, length, size, chunk = struct.unpack_from("<4sIII4s", data)
    if (magic, version, length, chunk) != (b"glTF", 2, len(data), b"JSON"):
        raise ValueError("Expected a GLB 2.0 tile")
    g = json.loads(data[20 : 20 + size])
    (node,) = g["nodes"]
    if {"rotation", "scale", "matrix"}.intersection(node):
        raise ValueError("Only the translation-only Bursa archive is supported")

    def array(i, width):
        a = g["accessors"][i]
        v = g["bufferViews"][a["bufferView"]]
        dtype = np.dtype(
            {5126: "<f4", 5123: "<u2", 5125: "<u4", 5121: "u1"}[a["componentType"]]
        )
        start = 28 + size + v.get("byteOffset", 0) + a.get("byteOffset", 0)
        return np.ndarray(
            (a["count"], width),
            dtype,
            buffer=data,
            offset=start,
            strides=(v.get("byteStride", dtype.itemsize * width), dtype.itemsize),
        )

    for prim in g["meshes"][node["mesh"]]["primitives"]:
        attrs = prim["attributes"]
        vertices = array(attrs["POSITION"], 3) + np.array(node["translation"])
        vertices[:, ::2] = vertices[:, ::2] @ FIT + OFFSET
        yield (
            vertices,
            array(prim["indices"], 1).reshape(-1, 3),
            array(attrs["COLOR_0"], 4)[:, :3],
        )


def pigment(rgb, weights):
    # Keep a real vertex color, using surface area for the vote.
    totals = Counter()
    for c, w in zip(rgb, weights):
        totals[tuple(c)] += w
    primary = totals.most_common(1)[0][0]
    return "#%02x%02x%02x" % tuple(SRGB[list(primary)])


def walls(v, f, colors):
    y = v[f, 1]
    spans = np.ptp(y, axis=1)
    edges = np.flatnonzero(
        (spans >= 2.35)
        & (spans < 180)
        & ((abs(y - y.max(axis=1)[:, None]) < 0.006).sum(axis=1) == 2)
    )
    if not edges.size:
        return
    i = y[edges].argmin(axis=1)
    bot, a, b = (v[f[edges, (i + j) % 3]] for j in range(3))
    keep = (
        np.minimum(
            np.max(abs(a[:, ::2] - bot[:, ::2]), axis=1),
            np.max(abs(b[:, ::2] - bot[:, ::2]), axis=1),
        )
        < 0.006
    )
    lengths = np.linalg.norm(a[:, ::2] - b[:, ::2], axis=1)
    keep &= lengths > 0.04
    lines = np.round(np.stack([a[keep, ::2], b[keep, ::2]], axis=1), 2)
    if len(lines) < 3:
        return

    def key(a, b):
        return tuple(sorted((tuple(a), tuple(b))))

    # An edge can be shared by two terraced houses. Distinguish their eaves.
    by_edge = {}
    for line, face, top, length in zip(lines, edges[keep], a[keep, 1], lengths[keep]):
        by_edge.setdefault(key(*line), []).append((face, top, spans[face], length))
    # Polygonizing unique segments prevents cancellation on common walls.
    for poly in sh.get_parts(sh.polygonize(sh.linestrings(list(by_edge)))):
        if not 16 <= poly.area <= 12000 or len(poly.interiors):
            continue
        if (
            max(map(abs, poly.bounds)) > EXTENT
            or 4 * np.pi * poly.area < 0.085 * poly.length**2
        ):
            continue
        path = np.asarray(poly.exterior.coords)
        choices = [by_edge[key(a, b)] for a, b in zip(path, path[1:])]
        solo = [e[0] for e in choices if len(e) == 1]
        if not solo:
            continue
        level = np.median([e[1] for e in solo])
        sides = [min(group, key=lambda e: abs(e[1] - level)) for group in choices]
        faces, tops, heights, widths = map(np.array, zip(*sides))
        if np.ptp(tops) > 0.16 or np.ptp(heights) > 4:
            continue
        ring = sh.set_precision(poly.simplify(0.28), 0.5)
        if (
            ring.is_empty
            or ring.geom_type != "Polygon"
            or len(ring.interiors)
            or not ring.is_valid
            or abs(ring.area / poly.area - 1) > 0.15
        ):
            continue
        ring = sh.orient_polygons(ring)
        coords = np.rint(np.asarray(ring.exterior.coords)[:-1] * 2).astype(int)
        yield (
            poly,
            level,
            np.median(heights),
            pigment(colors[f[faces, 0]], widths * heights),
            coords.ravel().tolist(),
            min(e[0] for e in solo),
        )


def roof_faces(v, f, colors):
    # Projected area rejects windows, walls and tiny roof fittings.
    da, db = v[f[:, 1]] - v[f[:, 0]], v[f[:, 2]] - v[f[:, 0]]
    norm = np.cross(da, db)
    area = 0.5 * abs(norm[:, 1])
    keep = (area > 0.08) & (abs(norm[:, 1]) > 0.30 * np.linalg.norm(norm, axis=1))
    tri = v[f[keep]]
    return tri, area[keep], colors[f[keep, 0]], norm[keep]


def roof_type(tri, area, norm, eave):
    """Reduce dominant planes to native flat, hipped, gable, or single slope."""
    peak = tri[:, :, 1].max(axis=1)
    order = peak.argsort()
    high = peak[order[np.searchsorted(area[order].cumsum(), 0.96 * area.sum())]]
    rise = min(24.0, max(0.0, high - eave))
    grad = norm[:, ::2] / norm[:, 1, None]
    sloped = np.linalg.norm(grad, axis=1) > 0.065
    if rise < 0.35 or area[sloped].sum() < area.sum() * 0.25:
        return 0, 0.0, 0
    g, w = grad[sloped], area[sloped]
    axis = g[np.argmax(w)]
    axis = axis / np.linalg.norm(axis)
    directions = (g @ axis) / np.linalg.norm(g, axis=1)
    if w[directions > 0.96].sum() > 0.93 * w.sum():
        return 4, rise, round(np.degrees(np.arctan2(*axis))) % 360
    if w[abs(directions) > 0.96].sum() > 0.92 * w.sum():
        edges = tri[sloped][:, :, ::2].reshape(-1, 2)
        across = np.ptp(edges @ axis) > np.ptp(edges @ [-axis[1], axis[0]])
        return 3, rise, int(across)
    return 1, rise, 0


def tile(job):
    path, digest = job
    data = path.read_bytes()
    if hashlib.sha256(data).hexdigest() != digest:
        raise ValueError("Checksum mismatch for " + path.name)
    items = list(primitives(data))
    if all(
        np.any((v[:, ::2].min(axis=0) > EXTENT) | (v[:, ::2].max(axis=0) < -EXTENT))
        for v, _, _ in items
    ):
        return []
    houses = [(k, *row) for k, mesh in enumerate(items) for row in walls(*mesh)]
    if not houses:
        return []
    tri, area, rgb, normals = (
        np.concatenate(q) for q in zip(*(roof_faces(*m) for m in items))
    )
    centers = tri.mean(axis=1)
    tree = sh.STRtree(sh.points(centers[:, ::2]))
    ii, jj = tree.query([r[1] for r in houses], predicate="covers")
    starts = np.searchsorted(ii, np.arange(len(houses) + 1))
    result = []
    occurrences = Counter()
    for ix, (primitive, poly, level, height, wall, coords, first) in enumerate(houses):
        js = jj[starts[ix] : starts[ix + 1]]
        # Include tiles with slightly projecting eaves. Ignore upper floors of
        # other buildings, roads below them and near-vertical facade details.
        yt = tri[js, :, 1]
        js = js[
            (yt.min(axis=1) >= level - 0.75)
            & (yt.min(axis=1) < level + 6)
            & (yt.max(axis=1) < level + 25)
        ]
        coverage = area[js].sum() / poly.area
        roof = ""
        kind, rise, turn = 0, 0.0, 0
        if 0.38 <= coverage <= 2.1:
            kind, rise, turn = roof_type(tri[js], area[js], normals[js], level)
            roof = pigment(rgb[js], area[js])
        # A stable, source-local identity, unique within this version of the archive.
        # An individual triangle can bound two adjacent polygonized rings.
        stem = f"m{int(path.stem):03d}{primitive}{first:07d}"
        key = stem + str(occurrences[stem])
        occurrences[stem] += 1
        result.append(
            [
                key,
                round(float(height), 3),
                round(float(rise), 3),
                kind,
                turn,
                wall,
                roof,
                round(float(coverage), 3),
                coords,
            ]
        )
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--workers", type=int, default=5)
    args = parser.parse_args()
    root = args.archive.resolve()
    jobs = []
    manifest = (root / "SHA256SUMS").read_text()
    if (
        hashlib.sha256(manifest.encode()).hexdigest()
        != "7f1326f7f4559749488e87eac269835975363f97f2c39c2f5972efce18a31c5b"
    ):
        raise ValueError("Expected the UrbanVoxel archive at 1764920c")
    for line in manifest.splitlines():
        digest, rel = line.split("  ", 1)
        if rel.endswith(".glb"):
            path = (root / rel).resolve()
            if not path.is_relative_to(root):
                raise ValueError("Bad manifest path")
            jobs.append((path, digest))
    if len(jobs) != 435 or {int(p.stem) for p, _ in jobs} != set(range(1, 436)):
        raise ValueError("Expected all 435 Bursa tiles")
    count = Counter()
    with ProcessPoolExecutor(args.workers) as pool, args.output.open("w") as out:
        for i, rows in enumerate(pool.map(tile, jobs), 1):
            for row in rows:
                count[row[3] if row[6] else "unknown"] += 1
                out.write(json.dumps(row, separators=(",", ":")) + "\n")
            if i % 50 == 0 or i == 435:
                print(i, count, flush=True)
