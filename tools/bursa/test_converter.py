"""Run with python -B -m unittest discover -s tools/bursa."""

import json
import unittest

import numpy as np
import shapely as sh

from build import (
    CITY,
    CACHE,
    clear_blocks,
    original,
    part,
    polygon,
    trim_curbs,
    winners,
)
from extract import pigment, roof_type, walls
from budget import MAX_ROWS, choose, focus


class ConverterTest(unittest.TestCase):
    def test_blocks_cannot_hide_an_existing_building_or_cross_a_road(self):
        blocks = np.array(
            [
                sh.box(0, 0, 10, 10),
                sh.box(10, 0, 20, 10),
                sh.box(20, 0, 30, 10),
                sh.box(25, 5, 32, 12),
                sh.box(50, 0, 60, 10),
            ]
        )
        base = np.array([sh.box(1, 2, 3, 4)])
        roads = np.array([sh.LineString([(15, -5), (15, 15)])])
        wet = np.array([sh.box(52, 0, 53, 10)])
        self.assertEqual(list(clear_blocks(blocks, base, roads, wet)), [2])

    def test_budget_compares_a_block_to_all_its_houses(self):
        edges = np.array([0, 1]), np.array([0, 0])
        a, b = choose([7, 7], [10], *edges, 2)
        self.assertEqual((list(a), list(b)), ([0, 1], []))
        a, b = choose([7, 7], [10], *edges, 1)
        self.assertEqual((list(a), list(b)), ([], [0]))
        a, b = choose([2, 2, 2], [], np.array([], int), np.array([], int), 2)
        self.assertEqual((list(a), list(b)), ([0, 1], []))

    def test_total_includes_every_block_and_extra_section(self):
        place = json.loads((CITY / "place.json").read_bytes())
        scene = json.loads((CITY / "scene.json").read_bytes())
        sites = json.loads((CITY / "sites.json").read_bytes())
        total = sum(
            len(scene[k]) for k in ("buildings", "parts", "models", "stadiums")
        ) + len(sites["sites"])
        ids = (
            [b[0] for b in scene["buildings"]]
            + [p[9] for p in scene["parts"]]
            + [m["id"] for m in scene["models"]]
        )
        self.assertLessEqual(total, MAX_ROWS)
        self.assertLess(total, 44200)
        self.assertTrue(all(ids))
        self.assertEqual(
            len(set(ids)) + len(scene["stadiums"]),
            place["counts"]["drawn"] + place["counts"]["blocks"],
        )
        self.assertEqual(
            len([k for k in ids if k.startswith("o")]), place["counts"]["blocks"]
        )
        self.assertEqual(len(scene["parts"]), place["counts"]["sections"])
        self.assertTrue({p["id"] for p in place["landmarks"]}.issubset(ids))
        self.assertEqual(
            len((CITY / "trees.bin").read_bytes()), 6 * place["counts"]["trees"]
        )

    def test_color_vote_uses_area_and_converts_linear_rgb(self):
        self.assertEqual(
            pigment([[0, 0, 0], [128, 0, 255], [0, 0, 0]], [1, 3, 1]), "#bc00ff"
        )

    def test_wall_height_excludes_terrain(self):
        upper = np.array(
            [[0, 106, 0], [0, 106, 8], [10, 106, 8], [10, 106, 0]], dtype=float
        )
        v = np.concatenate([upper, upper - [0, 6, 0]])
        f = np.array([[i + 4, i, (i + 1) % 4] for i in range(4)])
        ring, level, height, paint, coords, _ = next(
            walls(v, f, np.full((8, 3), 255, dtype=int))
        )
        self.assertEqual((ring.area, level, height, paint), (80, 106, 6, "#ffffff"))
        self.assertEqual(polygon(coords).area, 80)

    def test_roof_normals(self):
        tri = np.array(
            [[[0, 6, 0], [10, 6, 0], [0, 8, 4]], [[0, 6, 8], [0, 8, 4], [10, 6, 8]]]
        )
        normals = np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0])
        self.assertEqual(roof_type(tri, np.ones(2), normals, 6), (3, 2, 0))
        self.assertEqual(roof_type(tri[:1], np.ones(1), normals[:1], 6)[0], 4)
        self.assertEqual(roof_type(tri, np.ones(2), normals, 8), (0, 0, 0))
        normals[1] = [20, 40, 0]
        self.assertEqual(roof_type(tri, np.ones(2), normals, 6)[0], 1)

    def test_mapped_building_retains_its_own_id_ring_and_known_height(self):
        m = ["m001000000020", 7, 1, 3, 0, "#ffffff", "#aaaaaa", 1, []]
        b = ["w123", 25, 0, 0, 10, 0, 10, 10, 0, 10]
        self.assertEqual(
            part(m, 201000, b, True),
            [25, 0, 3, 2, 0, 0, m[5], m[6], 201000, *b[:1], *b[2:]],
        )

    def test_touching_neighbors_survive_but_duplicate_does_not(self):
        a = np.array([sh.box(0, 0, 8, 8), sh.box(8, 0, 16, 8), sh.box(0, 0, 8, 8)])
        mesh = [
            [str(k), 0, 0, 0, 0, "", "red" if k < 2 else "", 1, []] for k in range(3)
        ]
        self.assertEqual(set(winners(mesh, a, range(3))), {0, 1})
        road = np.array([sh.box(-2, 7, 20, 11)])
        self.assertEqual(trim_curbs(a, np.arange(3), road, mesh), {0, 1, 2})
        self.assertFalse(sh.intersects(a, road[0]).any())
        self.assertTrue(polygon(mesh[0][-1]).equals(a[0]))

    @unittest.skipUnless(
        (CACHE / "mesh.jsonl").exists(), "requires the extracted archive"
    )
    def test_published_rows_against_mesh(self):
        with (CACHE / "mesh.jsonl").open() as src:
            mesh = {r[0]: r for r in map(json.loads, src)}
        base = json.loads(original("scene.json"))
        scene = json.loads((CITY / "scene.json").read_bytes())
        self.assertEqual(scene["models"], base["models"])
        self.assertEqual(scene["parts"][: len(base["parts"])], base["parts"])
        parts = scene["parts"][len(base["parts"]) :]
        self.assertGreater(len(parts), 30000)
        self.assertGreater(sum(bool(p[2]) for p in parts), 15000)
        self.assertEqual(len({p[9] for p in parts}), len(parts))
        native = [p for p in parts if p[9].startswith("m")]
        polys = np.array([polygon(p[10:]) for p in native])
        blocks = np.array(
            [polygon(b[2:]) for b in scene["buildings"] if b[0].startswith("o")]
        )
        roads = sh.STRtree(
            [
                sh.LineString(np.asarray(r[1:]).reshape(-1, 2) / 2)
                for r in scene["roads"]
            ]
        )
        self.assertEqual(
            roads.query(np.r_[blocks, polys], predicate="intersects").size, 0
        )
        stats = json.loads((CACHE / "results.json").read_bytes())
        self.assertEqual(sum(p[0] >= 30 for p in native), stats["tall_available"])
        centers = sh.centroid(polys)
        self.assertEqual(
            len(np.unique(np.floor(sh.get_coordinates(centers) / 150), axis=0)),
            stats["cells_150m"],
        )
        for label, (feature, radius) in focus(
            base,
            json.loads(original("place.json")),
            json.loads(original("road-facts.json")),
        ).items():
            self.assertEqual(
                int((sh.distance(centers, feature) <= radius).sum()),
                stats["focus"][label],
            )
        for p in parts:
            if not p[9].startswith("m"):
                continue
            r = mesh[p[9]]
            self.assertLessEqual(abs(p[0] / 2 - r[1] - r[2]), 0.251)
            self.assertLessEqual(abs(p[3] / 2 - r[2]), 0.251)
            self.assertEqual(p[6:8], r[5:7])
            self.assertEqual(p[2], r[3])
        ids = {b[0] for b in scene["buildings"]} | {p[9] for p in parts}
        self.assertTrue(
            all(b[0] in ids for b in base["buildings"][: base["joinedFrom"]])
        )
        self.assertNotIn(0, ids)
