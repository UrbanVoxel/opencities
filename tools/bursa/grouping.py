"""Join neighboring low houses on the half-metre grid, without bridging streets."""

import numpy as np
import shapely as sh


def terrain(polys, hills):
    """Sample the same two triangles per grid cell as groundOf(x, -north)."""
    n = hills["across"]
    xy = sh.get_coordinates(sh.centroid(polys)) * [1, -1]
    xy = np.clip((xy / hills["half"] + 1) * ((n - 1) / 2), 0, n - 1.001)
    col, row = xy.astype(int).T
    x, y = (xy - xy.astype(int)).T
    grid = np.cumsum(hills["steps"]) / 10
    a, b, c, d = [grid[row * n + col + k] for k in (0, 1, n, n + 1)]
    return np.where(
        x + y <= 1,
        a + (b - a) * x + (c - a) * y,
        d + (c - d) * (1 - x) + (b - d) * (1 - y),
    )


def clashes(index, hulls, members=None):
    i, j = index.query(hulls, predicate="intersects")
    if members is not None:
        other = (members[i, 0] != j) & (members[i, 1] != j)
        i, j = i[other], j[other]
    return i[sh.area(sh.intersection(hulls[i], index.geometries[j])) > 0.01]


def clusters(polys, heights, tiles, ground, barriers, curbs):
    """Return compact, non-overlapping groups and the remaining singletons."""
    members = [[k] for k in range(len(polys))]
    area = sh.area(polys)
    low = high = heights
    bottom = top = ground
    tree = sh.STRtree(barriers)
    streets = sh.STRtree(curbs)
    for _ in range(7):
        size = np.array(list(map(len, members)))
        index = sh.STRtree(polys)
        i, j = index.query(polys, predicate="dwithin", distance=10)
        valid = (
            (i < j)
            & (tiles[i] == tiles[j])
            & (size[i] + size[j] <= 8)
            & (np.maximum(high[i], high[j]) - np.minimum(low[i], low[j]) <= 5)
            & (np.maximum(top[i], top[j]) - np.minimum(bottom[i], bottom[j]) <= 5)
        )
        i, j = i[valid], j[valid]
        if not len(i):
            break
        hulls = sh.convex_hull(
            sh.geometrycollections(np.stack((polys[i], polys[j]), axis=1))
        )
        bounds = sh.bounds(hulls)
        fill = (area[i] + area[j]) / sh.area(hulls)
        valid = (fill >= 0.50) & (np.max(bounds[:, 2:] - bounds[:, :2], axis=1) <= 65)
        viable = np.flatnonzero(valid)
        valid[viable[clashes(tree, hulls[viable])]] = False
        viable = np.flatnonzero(valid)
        valid[
            viable[
                clashes(index, hulls[viable], np.stack((i[viable], j[viable]), axis=1))
            ]
        ] = False
        # Houses may already overhang a kerb. Never extend that overhang
        # when filling a gap, even if the road center stays clear.
        viable = np.flatnonzero(valid)
        a, b = streets.query(hulls[viable], predicate="intersects")
        if len(a):
            k = viable[a]
            gap = sh.difference(sh.difference(hulls[k], polys[i[k]]), polys[j[k]])
            valid[k[sh.area(sh.intersection(gap, curbs[b])) > 0.01]] = False
        i, j, hulls, fill = i[valid], j[valid], hulls[valid], fill[valid]
        if not len(i):
            break
        # Prefer hard-to-pair houses, then tighter fits. Pairs accepted
        # simultaneously must also clear each other's newly filled gaps.
        degree = np.bincount(np.r_[i, j], minlength=len(polys))
        rank = np.lexsort(
            (
                j,
                i,
                -fill,
                np.minimum(degree[i], degree[j]),
                (size[i] > 1).astype(int) + (size[j] > 1),
            )
        )
        crossed = [[] for _ in i]
        x, y = sh.STRtree(hulls).query(hulls, predicate="intersects")
        ok = (x < y) & (i[x] != i[y]) & (j[x] != j[y]) & (i[x] != j[y]) & (j[x] != i[y])
        x, y = x[ok], y[ok]
        cross = sh.area(sh.intersection(hulls[x], hulls[y])) > 0.01
        for a, b in zip(x[cross], y[cross]):
            crossed[a].append(b)
            crossed[b].append(a)
        busy = np.zeros(len(polys), bool)
        blocked = np.zeros(len(i), bool)
        take = []
        for k in rank:
            a, b = i[k], j[k]
            if busy[a] or busy[b] or blocked[k]:
                continue
            take.append(k)
            busy[a] = busy[b] = True
            blocked[crossed[k]] = True
        a, b = i[take], j[take]
        for u, v in zip(a, b):
            members[u].extend(members[v])
        keep = np.ones(len(polys), bool)
        keep[b] = False
        polys = polys.copy()
        polys[a] = hulls[take]
        area[a] += area[b]

        def merge(values, op):
            result = values.copy()
            result[a] = op(values[a], values[b])
            return result[keep]

        low, high = merge(low, np.minimum), merge(high, np.maximum)
        bottom, top = merge(bottom, np.minimum), merge(top, np.maximum)
        tiles, area, polys = tiles[keep], area[keep], polys[keep]
        members = [members[u] for u in np.flatnonzero(keep)]
    return [(p, m) for p, m in zip(polys, members) if len(m) > 1], [
        m[0] for m in members if len(m) == 1
    ]


def grouped_row(mesh, ids, hull):
    """One colored flat section per block. Primitive 9 is reserved for groups."""
    rows = [mesh[k] for k in ids]
    representative = sorted(rows, key=lambda r: (r[1], r[0]))[len(rows) // 2]
    key = min(r[0] for r in rows)
    if any(r[0][4] not in "01" or r[0][:4] != key[:4] or r[3] for r in rows):
        raise ValueError("Groups must be flat houses from one source tile")
    ring = (
        np.rint(np.asarray(sh.orient_polygons(hull).exterior.coords)[:-1] * 2)
        .astype(int)
        .ravel()
        .tolist()
    )
    return [key[:4] + "9" + f"{min(ids):08d}", *representative[1:8], ring]
