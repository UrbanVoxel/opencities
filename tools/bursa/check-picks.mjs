// Exercise the same square packing and pick geometry that the Bursa viewer uses.
// Run from the repository root with Node 24.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Ray, ShapeUtils, Vector3 } from "three";
import { cut, listed } from "../../packages/opencities/src/engine/squares.ts";
import { groundOf } from "../../packages/opencities/src/engine/hills.ts";
import { pick, solidsOf } from "../../packages/opencities/src/engine/pick.ts";
import { lookOf } from "../../packages/opencities/src/engine/styles.ts";
import { tilesOf } from "../../packages/opencities/src/engine/house-roofs.ts";
import { addSites } from "../../packages/opencities/src/builder/sites.mjs";

const folder = "places/tr/bursa";
const read = (name) => JSON.parse(readFileSync(`${folder}/${name}.json`, "utf8"));
const place = read("place"), scene = read("scene"), ground = groundOf(scene.hills);
const expected = new Set([
  ...scene.buildings.map((row) => row[0]),
  ...scene.parts.map((row) => row[9]),
  ...scene.models.map((m) => m.id),
]);
assert.ok(!expected.has(0));
addSites(folder, place, scene, groundOf);
const { base, rows } = cut(scene, place.center, tilesOf(lookOf(place)));
const checked = new Set();
let local = 0;
const missed = [];
for (const data of [base, ...Array.from(rows.values(), listed)]) {
  const solids = solidsOf(data, ground), walk = new Set(solidsOf(data, ground, true).map((s) => s.id));
  for (const s of solids) {
    assert.ok(walk.has(s.id), s.id);
    checked.add(s.id);
    if (!/^[mo]/.test(s.id)) continue;
    assert.ok(s.model, s.id);
    // An interior point of a triangle also works for concave outlines.
    const hit = ShapeUtils.triangulateShape(s.ring.slice(), []).some((triangle) => {
      const [a, b, c] = triangle.map((i) => s.ring[i]);
      const point = a.clone().add(b).add(c).divideScalar(3);
      const ray = new Ray(new Vector3(point.x, s.high + 50, -point.y), new Vector3(0, -1, 0));
      return pick(ray, solids)?.id === s.id;
    });
    if (!hit) missed.push(s.id);
    local++;
  }
}
for (const id of expected) assert.ok(checked.has(id), id);
assert.deepEqual(missed, []);
assert.equal(local, [...expected].filter((id) => /^[mo]/.test(id)).length);
console.log(`${expected.size} building IDs in the pick and walk geometry, ${local} local ray hits, ${rows.size} map squares.`);
