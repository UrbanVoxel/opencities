"""Allocate the available rows between individual houses and Overture blocks."""

import numpy as np
import shapely as sh
from scipy.sparse import csr_matrix
from scipy.sparse.csgraph import breadth_first_order, maximum_flow

from grouping import clusters, terrain

# Reproduce the original compact selection before filling the individual limit.
COMPACT_ROWS = 44150
MAX_DRAWN = 44200


def choose(houses, blocks, house_edge, block_edge, budget):
    """A conflicting pair can supply at most one row. Solve a weighted
    bipartite independent set by minimum cut for each trial cost per row.
    A higher cost can only reduce the number selected. Resolve a tied last
    batch by stable score order, never by inserting a conflicting row.
    """
    weights = np.rint(np.concatenate((houses, blocks)) * 10000).astype(np.int64)
    n, size = len(houses), len(weights)
    if budget <= 0 or not size:
        return np.array([], int), np.array([], int)
    source, sink = size, size + 1
    u = np.r_[np.full(n, source), np.arange(n, size), house_edge]
    v = np.r_[np.arange(n), np.full(size - n, sink), n + block_edge]
    capacities = np.r_[weights, np.full(len(house_edge), 2**30)]
    if weights.max() >= 2**30:
        raise ValueError("Priority exceeds the graph's edge capacity")

    def select(price):
        capacities[:size] = np.maximum(weights - price, 0)
        graph = csr_matrix((capacities, (u, v)), shape=(size + 2, size + 2))
        graph.eliminate_zeros()
        residual = graph - maximum_flow(graph, source, sink).flow
        residual.eliminate_zeros()
        reached = np.zeros(size + 2, bool)
        reached[breadth_first_order(residual, source, return_predecessors=False)] = True
        return np.flatnonzero(np.r_[reached[:n], ~reached[n:size]] & (weights > price))

    lo, hi = 0, int(weights.max())
    result = select(lo)
    if len(result) > budget:
        while hi - lo > 1:
            p = (lo + hi) // 2
            pick = select(p)
            if len(pick) >= budget:
                lo, result = p, pick
            else:
                hi = p
        if len(result) > budget:
            result = result[np.argsort(-weights[result], kind="stable")[:budget]]
    return np.sort(result[result < n]), np.sort(result[result >= n] - n)


def focus(scene, place, road_facts):
    stops = {stop["id"] for stop in place["landmarks"]}
    points = {
        m["id"]: sh.Point(np.array(m["near"]) / 10)
        for m in scene["models"]
        if m["id"] in stops
    }
    for row in scene["parts"]:
        if row[9] in stops and row[9] not in points:
            points[row[9]] = sh.Polygon(np.array(row[10:]).reshape(-1, 2) / 2).centroid
    if set(points) != stops:
        raise ValueError("Missing tour stop")
    name = road_facts["names"].index("Fatih Sultan Mehmet Bulvarı")
    street = sh.multilinestrings(
        [
            sh.LineString(np.array(row[1:]).reshape(-1, 2) / 2)
            for row, code in zip(
                scene["roads"], road_facts["roads"]["name"], strict=True
            )
            if code == name
        ]
    )
    if street.is_empty:
        raise ValueError("Missing FSM Boulevard")
    return {
        "tour": (sh.MultiPoint(list(points.values())), 500),
        "FSM": (street, 250),
        "Prestij Park": (sh.Point(-4215, 475), 350),
    }


def allocate(
    scene, place, sites, road_facts, mesh, chosen, shapes, blocks, i, j, barriers, curbs
):
    fixed = (
        scene["joinedFrom"]
        + len(scene["parts"])
        + len(scene["models"])
        + len(scene["stadiums"])
        + len(sites["sites"])
    )
    budget = COMPACT_ROWS - fixed
    polys = shapes[chosen]
    area = sh.area(polys)
    block_area = sh.area(blocks)
    centers = sh.centroid(polys)
    high = np.array([round(2 * (mesh[u][1] + mesh[u][2])) / 2 for u in chosen])
    pitched = np.array([mesh[u][3] != 0 for u in chosen])
    # Give prominence to taller buildings and distinctive roofs while still
    # keeping smaller houses along the tour and around the western centers.
    score = np.sqrt(area / 100) * np.clip((high / 7) ** 0.4, 0.7, 2.25)
    keep = high >= 15
    attention = np.zeros(len(polys))
    counts = {}
    for name, (feature, radius) in focus(scene, place, road_facts).items():
        d = sh.distance(centers, feature)
        keep |= d <= radius
        attention = np.maximum(attention, np.exp(-d / (1.6 * radius)))
        counts[name] = int((d <= radius).sum())
    # A fixed roof bonus keeps even a small pitched house competitive.
    score = score * (1 + 1.4 * attention) + 1.05 * pitched
    # One strong representative in each occupied 150 m cell prevents
    # large, low-rise districts disappearing in favor of city-center towers.
    xy = np.floor(sh.get_coordinates(centers) / 150).astype(int)
    cell = xy[:, 0] * 1000 + xy[:, 1]
    order = np.argsort(-score, kind="stable")
    first = np.unique(cell[order], return_index=True)[1]
    keep[order[first]] = True
    if keep.sum() > budget:
        raise ValueError("The protected areas alone exceed the building budget")
    score[keep] += 100
    # Small proxy footprints are less useful than a house with its actual
    # materials. One large block can fill a whole street for just one row.
    proxy = 1.40 * (0.57 * np.sqrt(block_area / 100) + 0.05 * block_area / 100)
    selected, retained = choose(score, proxy, j, i, budget)
    if not np.all(np.isin(np.flatnonzero(keep), selected)):
        raise ValueError("Protected building was lost")
    if (np.isin(i, retained) & np.isin(j, selected)).any():
        raise ValueError("Block and building occupy the same ground")
    # Every surviving pitch gets an individual roof. Group the remaining
    # low houses first, then spend the last slots on isolated footprints.
    seed = len(selected)
    selected = np.union1d(selected, np.flatnonzero(pitched))
    pending = np.setdiff1d(np.arange(len(polys)), selected)
    free = MAX_DRAWN - place["counts"]["drawn"] - len(selected)
    if free < 0:
        raise ValueError("Insufficient space for every pitched roof")
    groups, single = clusters(
        polys[pending],
        high[pending],
        np.array([mesh[chosen[k]][0][:4] for k in pending]),
        terrain(polys[pending], scene["hills"]),
        np.r_[barriers, polys[selected]],
        curbs,
    )
    grouped = [(p, [chosen[pending[k]] for k in members]) for p, members in groups]
    spare = pending[single]
    allowed = np.ones(len(blocks), bool)
    allowed[i[np.isin(j, selected)]] = False
    hulls = np.array([p for p, _ in grouped], dtype=object)
    x, y = sh.STRtree(blocks).query(hulls, predicate="intersects")
    allowed[y[sh.area(sh.intersection(hulls[x], blocks[y])) > 0.01]] = False
    covered = np.zeros(len(polys), bool)
    covered[j[allowed[i]]] = True
    extra = spare[
        np.argsort(-(score[spare] + 100 * (~covered[spare])), kind="stable")[:free]
    ]
    selected = np.sort(np.r_[selected, extra])
    allowed[i[np.isin(j, extra)]] = False
    retained = np.flatnonzero(allowed)
    if len(extra) != free:
        raise ValueError("Not enough isolated houses to fill the budget")
    stats = dict(
        individual_limit=MAX_DRAWN,
        added_individuals=len(selected) - seed,
        grouped_houses=sum(len(m) for _, m in grouped),
        model_blocks=len(grouped),
        block_m2=round(sh.area(hulls).sum()),
        fixed_rows=fixed,
        focus=counts,
        cells_150m=len(first),
        available=len(chosen),
        tall_retained=int((high[selected] >= 15).sum()),
        tall_available=int((high >= 15).sum()),
        pitched_available=int(pitched.sum()),
        pitched_retained=int(pitched[selected].sum()),
        proxy_m2=round(block_area[retained].sum()),
    )
    return [chosen[k] for k in selected], retained, grouped, stats
