import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { createHash } from "node:crypto";
import { BufferGeometry, Float32BufferAttribute, Group, Mesh, Raycaster, Box3, Matrix4, MeshBasicMaterial, PerspectiveCamera, Vector3 } from "three";
import { contacts } from "../../packages/opencities/src/engine/mesh-contact.ts";
import { bursa, geometry, landmark, tileSelector } from "../../packages/opencities/src/engine/bursa.ts";

const read = path => readFileSync(new URL("../public/share/bursa/" + path, import.meta.url));
const catalog = JSON.parse(read("index.json"));
test("Bursa's complete 1 km grid fits its common relief and preserves the source paths", () => {
  const { grid, west, north, width, height, tiles } = catalog;
  assert.equal(tiles.length, 435);
  assert.equal(new Set(tiles.map(t => [t.x,t.z].join())).size, tiles.length);
  assert.equal(new Set(tiles.map(t => t.path)).size, tiles.length);
  const heights = gunzipSync(read("terrain.bin.gz"));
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

test("Bursa street contacts distinguish pavements, roof landings, walls and the chase camera", () => {
  const geo = new BufferGeometry();
  const positions = [];
  for (const y of [4, 16]) positions.push(-18,y,-18, 18,y,-18, 18,y,18, -18,y,18);
  geo.setAttribute("position", new Float32BufferAttribute(positions, 3));
  geo.setIndex([0,1,2, 0,2,3, 4,5,6, 4,6,7, 0,1,5, 0,5,4]);
  geo.computeBoundingBox();
  const part = contacts(new Group().add(new Mesh(geo)));
  assert.deepEqual(part.floor(8, 4, 5), { low: 4, top: 4 });
  assert.deepEqual(part.floor(-16, 25, -16), { low: 4, top: 16 });
  const foot = new Vector3(2,4,-17.8);
  assert.ok(part.push(foot, .4, 1.75));
  assert.ok(Math.abs(foot.z + 17.6) < 1e-6);
  assert.equal(part.push(new Vector3(2,20,-17.8), .4, 1.75), false);
  assert.equal(part.clearance(new Vector3(2,6,-14), new Vector3(0,0,-1), 5), 4);
  assert.equal(part.clearance(new Vector3(2,21,-14), new Vector3(0,0,-1), 5), 5);
});

test("the mosque and the inn have separate selections even along shared edges", () => {
  assert.equal(landmark(110399), "w26434413");
  assert.equal(landmark(108697), "r1018973");
  assert.equal(landmark(108698), "w1271698329");
  assert.equal(landmark(130908), "w1271698329");
  assert.equal(landmark(130909), "r1018973");
  assert.equal(landmark(131055), null);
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

test("the active model supports walking, roof taps, a distant landing, integrity checks and retry", {
  skip: !existsSync(new URL("../public/share/bursa/tiles/version.txt", import.meta.url)),
}, async () => {
  const original = { fetch: globalThis.fetch, matchMedia: globalThis.matchMedia, createImageBitmap: globalThis.createImageBitmap };
  let corrupt = true, closed = false;
  globalThis.fetch = async url => {
    assert.ok(url.startsWith("/share/bursa/"));
    const data = read(url.slice("/share/bursa/".length));
    if (corrupt && url.endsWith("/38.glb")) data[500] ^= 1;
    return new Response(data);
  };
  globalThis.matchMedia = () => ({ matches: false });
  globalThis.createImageBitmap = async () => ({ close() { closed = true; } });
  const center = [40.191, 29.044], kx = 111320 * Math.cos(center[0] * Math.PI / 180);
  const point = (lat, lon) => new Vector3((lon-center[1])*kx, 2000, (center[0]-lat)*111320);
  let mesh;
  try {
    mesh = await bursa(center, new AbortController().signal);
    const travel = mesh.fieldOfTravel, courtyard = point(40.184272, 29.063409);
    const visit = p => travel.prepare(p.x, p.z, () => {});
    assert.equal(await visit(courtyard), false);
    assert.ok(mesh.failed());
    corrupt = false;
    mesh.retry();
    assert.equal(await visit(courtyard), true);
    mesh.scene.updateMatrixWorld(true);
    const tap = p => mesh.pick(new Raycaster(p, new Vector3(0,-1,0)), []);
    assert.equal(tap(point(40.183924, 29.06188)).id, "w26434413");
    assert.equal(tap(point(40.184362, 29.063521)).id, "w1271698329");
    const start = courtyard.clone();
    travel.land(start);
    assert.ok(Math.hypot(start.x - courtyard.x, start.z - courtyard.z) < 1);
    assert.equal(travel.floor(start.x, start.y, start.z), start.y);
    for (let i = 0; i < 10; i++) {
      start.x += .2;
      travel.push(start, .35, 1.75);
      const y = travel.floor(start.x, start.y, start.z);
      assert.ok(Math.abs(start.y - y) < .5);
      start.y = y;
    }
    assert.ok(start.x - courtyard.x > 1.8);
    const east = point(40.20025, 29.15097);
    assert.ok(east.x > 6200);
    assert.equal(await visit(east), true);
    mesh.scene.updateMatrixWorld(true);
    const arrival = east.clone();
    travel.land(arrival);
    assert.equal(arrival.y, travel.floor(arrival.x, Infinity, arrival.z));
    assert.ok(Math.hypot(arrival.x - east.x, arrival.z - east.z) < 61);
    assert.equal(await visit(point(40.191, 30)), false);
  } finally {
    mesh?.dispose();
    Object.assign(globalThis, original);
  }
  assert.ok(closed);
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
    const [x,z] = tile.aim ?? [0,0];
    const { low, top } = contacts(group).floor(x, Infinity, z);
    assert.ok(Number.isFinite(low) && Number.isFinite(top) && top >= low, tile.path);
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
