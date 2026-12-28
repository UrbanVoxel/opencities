import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { Box3, Matrix4, MeshBasicMaterial, PerspectiveCamera, Vector3 } from "three";
import { geometry, tileSelector } from "../src/lib/bursa.ts";

const read = path => readFileSync(new URL("../public/share/bursa/" + path, import.meta.url));
const catalog = JSON.parse(read("index.json"));
test("Bursa's complete 1 km grid fits its common relief and preserves the source paths", () => {
  const { grid, west, north, width, height, tiles } = catalog;
  assert.equal(tiles.length, 435);
  assert.equal(new Set(tiles.map(t => [t.x,t.z].join())).size, tiles.length);
  assert.equal(new Set(tiles.map(t => t.path)).size, tiles.length);
  const heights = read("terrain.bin");
  assert.equal(heights.length, 2 * (grid * width + 1) * (grid * height + 1));
  for (const tile of tiles) {
    assert.ok(tile.x > west && tile.x < west + width * 1000 && tile.z > north && tile.z < north + height * 1000);
    assert.equal(Math.abs(tile.x % 1000), 500);
    assert.equal(Math.abs(tile.z % 1000), 500);
    assert.match(tile.path, /^(edges\/models|Models|roads\/models)\/[0-9]+\.glb$/);
    assert.equal(Buffer.from(tile.sha, "base64").length, 32);
    assert.ok(tile.min.length === 3 && tile.max.length === 3 && tile.min.every((n, j) => n <= tile.max[j]));
    if (tile.aim) assert.ok(tile.aim.length === 2 && tile.aim.every(n => Math.abs(n) < 500));
    const [dx, dz] = tile.aim ?? [0, 0];
    const x = Math.floor((tile.x + dx - west) * grid / 1000), z = Math.floor((tile.z + dz - north) * grid / 1000);
    for (const row of [z, z + 1]) for (const col of [x, x + 1]) {
      assert.notEqual(heights.readInt16LE(2 * (row * (width * grid + 1) + col)), -32768, tile.path);
    }
  }
});

function viewAt(focus, distance, angle) {
  const camera = new PerspectiveCamera(38, 1448 / 939, distance / 60, 60000);
  camera.setViewOffset(1448, 939, 0, -93.9, 1448, 939);
  camera.position.copy(focus).addScaledVector(new Vector3(
    Math.sin(angle) * Math.cos(.56), Math.sin(.56), Math.cos(angle) * Math.cos(.56),
  ), distance);
  camera.lookAt(focus);
  camera.updateMatrixWorld();
  return new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
}

test("Bursa prioritizes visible detail, keeps nearby loaded tiles and releases them at overview scale", () => {
  const { tiles } = catalog, select = tileSelector(tiles, 145e6);
  const focus = new Vector3(7676, 160, 3138); // Ulu Cami, model coordinates
  const clip = viewAt(focus, 330, -18 * Math.PI / 180 + .02314);
  const { nearest, wanted } = select(focus, 330, clip, new Map());
  assert.equal(nearest + 1, 38);
  assert.ok(wanted.has(nearest) && wanted.has(38));
  const behind = tiles.findIndex(t => t.x === 7500 && t.z === 4500);
  assert.ok(behind >= 0 && !wanted.has(behind));
  const active = new Map([[behind, true]]);
  assert.ok(select(focus, 330, clip, active).wanted.has(behind));
  assert.equal(select(focus, 36500, clip, active).wanted.size, 0);
});

test("each Bursa tile remains reachable within the compact and desktop budgets", () => {
  const { tiles } = catalog;
  for (const budget of [65e6, 145e6]) {
    const select = tileSelector(tiles, budget);
    let active = new Map();
    for (const [i, tile] of tiles.entries()) {
      const [dx, dz] = tile.aim ?? [0, 0];
      const focus = new Vector3(tile.x + dx, (tile.min[1] + tile.max[1]) / 2, tile.z + dz);
      const { nearest, wanted } = select(focus, 550, viewAt(focus, 550, -.36), active);
      assert.equal(nearest, i);
      assert.equal(wanted.values().next().value, i);
      assert.ok(wanted.size <= 13);
      assert.ok([...wanted].reduce((n, j) => n + tiles[j].bytes, 0) <= budget);
      active = new Map([...wanted].map(j => [j, true]));
    }
  }
});

test("Bursa mirror matches the pinned archive and decodes every original triangle", {
  skip: !existsSync(new URL("../public/share/bursa/tiles/version.txt", import.meta.url)),
}, () => {
  const material = new MeshBasicMaterial();
  let total = 0;
  for (const [i, tile] of catalog.tiles.entries()) {
    const data = read("tiles/" + (i+1) + ".glb");
    assert.equal(data.length, tile.bytes);
    assert.equal(createHash("sha256").update(data).digest("base64"), tile.sha);
    const group = geometry(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength), material);
    const boundsInIndex = new Box3(new Vector3(...tile.min), new Vector3(...tile.max));
    for (const mesh of group.children) {
      const g = mesh.geometry;
      assert.equal(g.attributes.position.count, g.attributes.color.count);
      const bounds = g.boundingBox.clone();
      assert.ok(boundsInIndex.containsBox(bounds), tile.path);
      g.computeBoundingBox();
      assert.ok(bounds.min.distanceTo(g.boundingBox.min) < .001 && bounds.max.distanceTo(g.boundingBox.max) < .001, tile.path);
      total += g.index.count / 3;
      g.dispose();
    }
  }
  material.dispose();
  assert.equal(total, 93403558);
});
