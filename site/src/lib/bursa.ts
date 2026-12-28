import * as THREE from "three";
import type { MapSurface } from "opencities/engine";

type Tile = { x: number; z: number; bytes: number; path: string; sha: string; aim?: [number, number]; min: number[]; max: number[] };
type Index = { west: number; north: number; width: number; height: number; grid: number; tiles: Tile[]; hash: string };
type Status = { tile: number; pending: number; failed: boolean };
const root = "/share/bursa";
const archive = "/bursa/source";
const gamma = Uint8Array.from({ length: 256 }, (_, i) => Math.round(255 * (i / 255) ** (1 / 2.2)));

// The export uses one interleaved XYZ/RGBA buffer and an index buffer per primitive.
// Keep positions and indices in place, and convert the linear vertex palette for the map's linear framebuffer.
export function geometry(bytes: ArrayBuffer, material: THREE.Material) {
  const header = new DataView(bytes);
  if (header.getUint32(0, true) !== 0x46546c67 || header.getUint32(8, true) !== bytes.byteLength) throw Error("Invalid GLB");
  const size = header.getUint32(12, true), base = 28 + size;
  const data = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes, 20, size)));
  const group = new THREE.Group();
  for (const p of data.meshes[0].primitives) {
    const a = data.accessors[p.attributes.POSITION], i = data.accessors[p.indices];
    const start = base + data.bufferViews[a.bufferView].byteOffset, at = base + data.bufferViews[i.bufferView].byteOffset;
    const shape = new THREE.BufferGeometry();
    const points = new THREE.InterleavedBuffer(new Float32Array(bytes, start, a.count * 4), 4);
    const colors = new Uint8Array(a.count * 3), raw = new Uint8Array(bytes, start, a.count * 16);
    for (let j = 0; j < colors.length; j += 3) {
      const k = (j / 3) * 16 + 12;
      colors[j] = gamma[raw[k]];
      colors[j + 1] = gamma[raw[k + 1]];
      colors[j + 2] = gamma[raw[k + 2]];
    }
    shape.setAttribute("position", new THREE.InterleavedBufferAttribute(points, 3, 0));
    shape.setAttribute("color", new THREE.BufferAttribute(colors, 3, true));
    shape.setIndex(new THREE.BufferAttribute(new (i.componentType === 5125 ? Uint32Array : Uint16Array)(bytes, at, i.count), 1));
    shape.boundingBox = new THREE.Box3(new THREE.Vector3(...a.min), new THREE.Vector3(...a.max));
    shape.boundingSphere = shape.boundingBox.getBoundingSphere(new THREE.Sphere());
    const mesh = new THREE.Mesh(shape, material);
    mesh.castShadow = mesh.receiveShadow = true;
    group.add(mesh);
  }
  return group;
}

const disposeShapes = (group: THREE.Object3D) => group.traverse(child => {
  if (child instanceof THREE.Mesh) child.geometry.dispose();
});

/** Work in model space. Only rank nearby tiles, and let visible detail take priority over cached neighbors. */
export function tileSelector(tiles: Tile[], budget: number) {
  const boxes = tiles.map(({ x, z, min, max }) => new THREE.Box3(
    new THREE.Vector3(...min), new THREE.Vector3(...max),
  ).translate(new THREE.Vector3(x, 0, z)).expandByScalar(32));
  const frustum = new THREE.Frustum(), distances = new Float64Array(tiles.length);
  const nearby: number[] = [];
  return (focus: THREE.Vector3, distance: number, clip: THREE.Matrix4, active: ReadonlyMap<number, unknown>) => {
    nearby.length = 0;
    let nearest = 0;
    for (let i = 0; i < tiles.length; i++) {
      const { x, z } = tiles[i];
      distances[i] = (x - focus.x) ** 2 + (z - focus.z) ** 2;
      if (distances[i] < distances[nearest]) nearest = i;
      if (distance < 3300 && distances[i] <= 1850 ** 2) nearby.push(i);
    }
    const wanted = new Set<number>();
    if (nearby.length) {
      frustum.setFromProjectionMatrix(clip);
      nearby.sort((a, b) => distances[a] - distances[b]);
      let used = 0;
      const include = (i: number) => {
        if (wanted.size >= 13 || used + tiles[i].bytes > budget) return;
        wanted.add(i);
        used += tiles[i].bytes;
      };
      for (const i of nearby) if (i === nearest || frustum.intersectsBox(boxes[i])) include(i);
      // A small turn should not evict a tile only to download it again on the return turn.
      for (const i of nearby) if (active.has(i) && !wanted.has(i)) include(i);
    }
    return { nearest, wanted };
  };
}

export async function bursa(center: number[], signal: AbortSignal, report: (s: Status) => void) {
  const file = async (path: string) => {
    const response = await fetch(root + "/" + path, { signal });
    if (!response.ok) throw Error(path);
    return response;
  };
  const [info, heights, photo, version]: [Index, ArrayBuffer, Blob, string] = await Promise.all([
    file("index.json").then(r => r.json()), file("terrain.bin").then(r => r.arrayBuffer()),
    file("map.webp").then(r => r.blob()), file("tiles/version.txt").then(r => r.text()).catch(() => ""),
  ]);
  const { west, north, width, height, grid, tiles } = info;
  const bitmap = await createImageBitmap(photo, { imageOrientation: "flipY" });
  if (signal.aborted) { bitmap.close(); signal.throwIfAborted(); }
  const map = new THREE.CanvasTexture(bitmap);
  const material = new THREE.MeshBasicMaterial({ map, alphaTest: .35, side: THREE.DoubleSide });
  const walls = new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 1, side: THREE.DoubleSide });
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0xd5e4ea);
  const fog = new THREE.Fog(0xd5e4ea, 500, 4000);
  scene.fog = fog;
  const sun = new THREE.DirectionalLight(0xfff7e4, 2.15);
  sun.position.set(-550, 950, 420);
  scene.add(new THREE.HemisphereLight(0xf2f8ff, 0xd6cbbc, 1.95), sun, sun.target);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -390, right: 390, bottom: -390, top: 390, near: 5, far: 2300 });
  sun.shadow.camera.updateProjectionMatrix();
  sun.shadow.normalBias = .3;
  sun.shadow.bias = -.00012;
  const field = new Int16Array(heights), stride = width * grid + 1;
  const step = 1000 / grid;
  const at = (col: number, row: number) => field[row * stride + col];
  const terrain = new THREE.Group();
  scene.add(terrain);
  // Coordinate transform from the published model to OpenCities' east/south metres.
  const kx = 111320 * Math.cos(center[0] * Math.PI / 180);
  // Fit to OSM road centerlines, including grid convergence. See places/tr/bursa/LESSONS.md.
  const dx = (28.97249188 - center[1]) * kx, dz = (center[0] - 40.21375736) * 111320;
  const scale = kx / (111320 * Math.cos(40.2 * Math.PI / 180));
  terrain.matrixAutoUpdate = false;
  terrain.matrix.set(
    .99863411 * scale, 0, -.02311821 * scale, dx,
    0, 1, 0, 0,
    .02312569, 0, 1.00237558, dz,
    0, 0, 0, 1,
  );
  const inverse = terrain.matrix.clone().invert(), local = new THREE.Vector3();
  const bounds = new THREE.Box3(new THREE.Vector3(west, 0, north), new THREE.Vector3(west + width * 1000, 0, north + height * 1000)).applyMatrix4(terrain.matrix);
  // The 435 overview patches all have the same topology and need no normals.
  const patch = new THREE.PlaneGeometry(1000, 1000, grid, grid).rotateX(-Math.PI / 2);
  const plane = tiles.map(({ x, z }) => {
    const u = (x - 500 - west) / step, v = (z - 500 - north) / step;
    const geo = new THREE.BufferGeometry(), pos = patch.attributes.position.clone();
    const uv = new THREE.BufferAttribute(new Float32Array(pos.count * 2), 2);
    geo.setIndex(patch.index);
    geo.setAttribute("position", pos);
    geo.setAttribute("uv", uv);
    let low = Infinity, high = -Infinity;
    for (let j = 0; j < pos.count; j++) {
      const c = u + j % (grid + 1), r = v + Math.floor(j / (grid + 1));
      const h = at(c, r), y = h === -32768 ? 0 : h / 10 - 1;
      low = Math.min(low, y);
      high = Math.max(high, y);
      pos.setY(j, y);
      uv.setXY(j, c / (width * grid), 1 - r / (height * grid));
    }
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, (low + high) / 2, 0), Math.hypot(500, 500, (high - low) / 2));
    const mesh = new THREE.Mesh(geo, material);
    mesh.position.set(x, 0, z);
    terrain.add(mesh);
    return mesh;
  });
  const active = new Map<number, THREE.Group>(), pending = new Map<number, AbortController>(), failed = new Set<number>();
  const budget = matchMedia("(max-width: 750px)").matches ? 65e6 : 145e6;
  const selectTiles = tileSelector(tiles, budget), clip = new THREE.Matrix4();
  const focus = new THREE.Vector3(), shadow = new THREE.Vector3(Infinity, 0, 0);
  let dirty = true, lastStatus = "", disposed = false;
  const coords = (x: number, z: number): [number, number] => {
    const p = local.set(x, 0, z).applyMatrix4(terrain.matrix);
    return [center[0] - p.z / 111320, center[1] + p.x / kx];
  };
  const layer: MapSurface = {
    bounds: [bounds.min.x, bounds.min.z, bounds.max.x, bounds.max.z],
    ground(x, z) {
      local.set(x, 0, z).applyMatrix4(inverse);
      const u = (local.x - west) / step, v = (local.z - north) / step;
      const c = Math.floor(u), r = Math.floor(v);
      if (c < 0 || r < 0 || c >= width * grid || r >= height * grid) return 0;
      const value = (i: number, j: number) => at(i, j) === -32768 ? 0 : at(i, j) / 10;
      const row = (j: number) => THREE.MathUtils.lerp(value(c, j), value(c + 1, j), u - c);
      return THREE.MathUtils.lerp(row(r), row(r + 1), v - r);
    },
    draw(renderer, camera, look, distance, wake) {
      focus.copy(look).applyMatrix4(inverse);
      clip.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).multiply(terrain.matrix);
      const { nearest, wanted } = selectTiles(focus, distance, clip, active);
      for (const [i, group] of active) if (!wanted.has(i)) {
        terrain.remove(group);
        disposeShapes(group);
        active.delete(i);
        plane[i].visible = true;
        dirty = true;
      }
      for (const [i, task] of pending) if (!wanted.has(i)) { task.abort(); pending.delete(i); }
      for (const i of wanted) {
        if (pending.size >= 2) break;
        if (active.has(i) || pending.has(i) || failed.has(i)) continue;
        const tile = tiles[i], task = new AbortController();
        pending.set(i, task);
        const url = version === info.hash ? root + "/tiles/" + (i + 1) + ".glb" : archive + "/" + tile.path;
        fetch(url, { signal: task.signal, integrity: "sha256-" + tile.sha, credentials: "omit", referrerPolicy: "no-referrer" })
          .then(r => { if (!r.ok) throw Error(tile.path); return r.arrayBuffer(); })
          .then(bytes => {
            if (disposed || task.signal.aborted) return;
            const group = geometry(bytes, walls);
            group.position.set(tile.x, 0, tile.z);
            terrain.add(group);
            active.set(i, group);
            plane[i].visible = false;
            dirty = true;
          }).catch(() => { if (!task.signal.aborted) failed.add(i); })
          .finally(() => { if (pending.get(i) === task) { pending.delete(i); wake(); } });
      }
      const status = { tile: nearest + 1, pending: pending.size, failed: [...wanted].some(i => failed.has(i)) };
      const key = JSON.stringify(status);
      if (lastStatus !== key) { lastStatus = key; report(status); }
      fog.near = Math.max(500, distance * 1.05);
      fog.far = Math.max(3400, distance * 3.5);
      const old = renderer.shadowMap, enabled = old.enabled, auto = old.autoUpdate;
      old.enabled = distance < 1050 && budget > 65e6;
      old.autoUpdate = false;
      if (old.enabled && (dirty || shadow.distanceTo(look) > 100)) {
        shadow.copy(look);
        sun.position.copy(look).add(new THREE.Vector3(-550, 950, 420));
        sun.target.position.copy(look);
        old.needsUpdate = true;
        dirty = false;
      }
      try { renderer.render(scene, camera); } finally { old.enabled = enabled; old.autoUpdate = auto; }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      pending.forEach(task => task.abort());
      pending.clear();
      disposeShapes(terrain);
      sun.shadow.dispose();
      map.dispose();
      bitmap.close();
      walls.dispose();
      material.dispose();
    },
  };
  const target = ({ x, z, aim = [0, 0] }: Tile) => ({
    at: coords(x + aim[0], z + aim[1]), distance: 550, facing: 22, rise: .53,
  });
  return { layer, coords, tiles, target, retry() { failed.clear(); lastStatus = ""; } };
}
