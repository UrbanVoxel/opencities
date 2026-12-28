"""Run with python -B -m unittest discover -s tools/bursa."""

import json
import unittest

import numpy as np
import shapely as sh

from build import CITY, CACHE, original, part, polygon, trim_curbs, winners
from extract import pigment, roof_type, walls


class ConverterTest(unittest.TestCase):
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
        self.assertGreater(len(parts), 70000)
        self.assertEqual(len({p[9] for p in parts}), len(parts))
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
