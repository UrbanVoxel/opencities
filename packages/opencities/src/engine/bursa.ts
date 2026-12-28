import * as THREE from "three";
import { contacts } from "./mesh-contact.ts";
import { apart, type Solid } from "./pick.ts";

type Tile = { x: number; z: number; bytes: number; path: string; sha: string; aim?: [number, number]; min: number[]; max: number[] };
type Index = { west: number; north: number; width: number; height: number; grid: number; tiles: Tile[]; hash: string };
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
      if (distance < 3300 && distances[i] <= (distance <= 65 ? 1450 : 1850) ** 2) nearby.push(i);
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
      for (const i of nearby) if (i === nearest || (distance <= 65 && distances[i] < 810 ** 2) || frustum.intersectsBox(boxes[i])) include(i);
      // A small turn should not evict a tile only to download it again on the return turn.
      for (const i of nearby) if (active.has(i) && !wanted.has(i)) include(i);
    }
    return { nearest, wanted };
  };
}

export async function bursa(center: number[], signal: AbortSignal) {
  const file = async (path: string) => {
    const response = await fetch(root + "/" + path, { signal });
    if (!response.ok) throw Error(path);
    return response;
  };
  const [info, heights, photo, version]: [Index, ArrayBuffer, Blob, string] = await Promise.all([
    file("index.json").then(r => r.json()), file("terrain.bin.gz").then(r => new Response(r.body!.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer()),
    file("map.webp").then(r => r.blob()), file("tiles/version.txt").then(r => r.text()).catch(() => ""),
  ]);
  const { west, north, width, height, grid, tiles } = info;
  const bitmap = await createImageBitmap(photo, { imageOrientation: "flipY" });
  if (signal.aborted) { bitmap.close(); signal.throwIfAborted(); }
  const map = new THREE.CanvasTexture(bitmap);
  const material = new THREE.MeshBasicMaterial({ map, alphaTest: .35, side: THREE.DoubleSide });
  const walls = new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 1, side: THREE.DoubleSide });
  const scene = new THREE.Group();
  const fog = new THREE.Fog(0xd5e4ea, 500, 4000);
  const sky = new THREE.HemisphereLight(0xf2f8ff, 0xd6cbbc, 1.95);
  const sun = new THREE.DirectionalLight(0xfff7e4, 2.15);
  sun.position.set(-550, 950, 420);
  scene.add(sky, sun, sun.target);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -390, right: 390, bottom: -390, top: 390, near: 5, far: 2300 });
  sun.shadow.camera.updateProjectionMatrix();
  sun.shadow.normalBias = .3;
  sun.shadow.bias = -.00038;
  const field = new Int16Array(heights), stride = width * grid + 1;
  const step = 1000 / grid;
  const at = (col: number, row: number) => field[row * stride + col];
  const terrain = new THREE.Group();
  scene.add(terrain);
  // Coordinate transform from the published model to OpenCities' east/south metres.
  const kx = 111320 * Math.cos(center[0] * Math.PI / 180);
  // Fit to OSM road centerlines, including grid convergence. See places/tr/bursa/LESSONS.md.
  const dx = (28.97249188 - center[1]) * kx + .73, dz = (center[0] - 40.21375736) * 111320 - 3.04;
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
  const plane: THREE.Mesh[] = [];
  let slice = performance.now();
  for (const { x, z } of tiles) {
    if (performance.now() - slice > 9) {
      await new Promise(resolve => setTimeout(resolve, 0));
      if (signal.aborted) { bitmap.close(); signal.throwIfAborted(); }
      slice = performance.now();
    }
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
    plane.push(mesh);
  }
  const active = new Map<number, THREE.Group>(), pending = new Map<number, AbortController>(), failed = new Set<number>();
  const budget = matchMedia("(max-width: 750px)").matches ? 65e6 : 145e6;
  const selectTiles = tileSelector(tiles, budget), clip = new THREE.Matrix4();
  const focus = new THREE.Vector3(), shadow = new THREE.Vector3(Infinity, 0, 0);
  let dirty = true, disposed = false;
  const coords = (x: number, z: number): [number, number] => {
    const p = local.set(x, 0, z).applyMatrix4(terrain.matrix);
    return [center[0] - p.z / 111320, center[1] + p.x / kx];
  };
  function ground(x: number, z: number) {
    local.set(x, 0, z).applyMatrix4(inverse);
    const u = (local.x - west) / step, v = (local.z - north) / step;
    const c = Math.floor(u), r = Math.floor(v);
    if (c < 0 || r < 0 || c >= width * grid || r >= height * grid) return 0;
    const value = (i: number, j: number) => at(i, j) === -32768 ? 0 : at(i, j) / 10;
    const row = (j: number) => THREE.MathUtils.lerp(value(c, j), value(c + 1, j), u - c);
    return THREE.MathUtils.lerp(row(r), row(r + 1), v - r);
  }
  const cells = new Map(tiles.map((t, i) => [Math.floor((t.z - north) / 1000) * width + Math.floor((t.x - west) / 1000), i]));
  function tileAt(x: number, z: number) {
    local.set(x, 0, z).applyMatrix4(inverse);
    const c = Math.floor((local.x - west) / 1000), r = Math.floor((local.z - north) / 1000);
    if (c < 0 || c >= width || r < 0 || r >= height) return -1;
    return cells.get(r * width + c) ?? -1;
  }
  const coverage = (x: number, z: number) => {
    if (tileAt(x, z) < 0) return false;
    const c = Math.round((local.x - west) / step), r = Math.round((local.z - north) / step);
    return at(c, r) !== -32768;
  };
  const pendingWork = new Map<number, Promise<void>>();
  let landing = -1, failedHere = false;
  function load(i: number, wake: () => void) {
    if (active.has(i) || failed.has(i)) return;
    if (pendingWork.has(i)) return pendingWork.get(i);
    const tile = tiles[i], task = new AbortController();
    pending.set(i, task);
    const url = version === info.hash ? root + "/tiles/" + (i + 1) + ".glb" : archive + "/" + tile.path;
    const work = fetch(url, { signal: task.signal, credentials: "omit", referrerPolicy: "no-referrer" })
      .then(r => { if (!r.ok) throw Error(tile.path); return r.arrayBuffer(); })
      .then(async bytes => {
        // Verify the bytes before parsing, without a second synchronous read of the full response.
        if (bytes.byteLength !== tile.bytes) throw Error(tile.path);
        const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
        if (btoa(String.fromCharCode(...digest)) !== tile.sha) throw Error(tile.path);
        if (disposed || task.signal.aborted) return;
        const group = geometry(bytes, walls);
        group.position.set(tile.x, 0, tile.z);
        terrain.add(group);
        active.set(i, group);
        plane[i].visible = false;
        dirty = true;
      }).catch(() => { if (!task.signal.aborted) failed.add(i); })
      .finally(() => { if (pending.get(i) === task) { pending.delete(i); pendingWork.delete(i); wake(); } });
    pendingWork.set(i, work);
    return work;
  }

  const built = new WeakMap<THREE.Group, ReturnType<typeof contacts>>();
  const here = new THREE.Vector3(), direction = new THREE.Vector3();
  function nearby(p: THREE.Vector3, radius: number, visit: (part: ReturnType<typeof contacts>, group: THREE.Group) => void) {
    for (const [i, group] of active) {
      const { min, max, x, z } = tiles[i];
      if (p.x < x + min[0] - radius || p.x > x + max[0] + radius ||
          p.z < z + min[2] - radius || p.z > z + max[2] + radius) continue;
      let part = built.get(group);
      if (!part) { part = contacts(group); built.set(group, part); }
      visit(part, group);
    }
  }
  function levels(x: number, y: number, z: number) {
    let low = Infinity, top = -Infinity;
    // Only project XZ. Infinity is a valid ceiling when looking for roofs.
    here.set(x, 0, z).applyMatrix4(inverse);
    nearby(here, 0, (part, group) => {
      const h = part.floor(here.x - group.position.x, y, here.z - group.position.z);
      low = Math.min(low, h.low);
      top = Math.max(top, h.top);
    });
    return { low, top };
  }
  function floor(x: number, y: number, z: number) {
    const { low, top } = levels(x, y, z);
    return Number.isFinite(top) ? top : Number.isFinite(low) ? low : ground(x,z);
  }
  const fieldOfTravel = {
    floor,
    // A tap on the small map can land under a roof. Look for a patch of
    // pavement open to the sky, or land on the roof if this is a very large block.
    land(p: THREE.Vector3) {
      const { x, z } = p;
      for (const r of [0, 2, 4, 7, 10, 15, 20, 30, 45, 60]) {
        const steps = r ? 16 : 1;
        for (let j = 0; j < steps; j++) {
          const angle = 2 * Math.PI * j / steps, u = x + r * Math.cos(angle), v = z + r * Math.sin(angle);
          if (!active.has(tileAt(u, v)) || !coverage(u, v)) continue;
          const { low, top } = levels(u, Infinity, v);
          if (!Number.isFinite(top) || top - low > 1.4 || top - ground(u, v) > 3) continue;
          const candidate = new THREE.Vector3(u, top, v);
          if (!this.push(candidate, .6, 1.75)) { p.copy(candidate); return; }
        }
      }
      p.y = floor(x, Infinity, z);
    },
    ready: (x: number, z: number) => active.has(tileAt(x, z)),
    async prepare(x: number, z: number, wake: () => void) {
      const i = tileAt(x, z);
      if (i === -1 || disposed || !coverage(x, z)) return false;
      landing = i;
      await load(i, wake);
      if (landing !== i || disposed) return false;
      landing = -1;
      if (failed.has(i)) { failedHere = true; wake(); }
      return active.has(i);
    },
    push(p: { x: number; y: number; z: number }, radius: number, tall: number) {
      here.set(p.x, p.y, p.z).applyMatrix4(inverse);
      let moved = false;
      nearby(here, radius, (part, group) => {
        here.sub(group.position);
        moved = part.push(here, radius, tall) || moved;
        here.add(group.position);
      });
      if (moved) {
        here.applyMatrix4(terrain.matrix);
        p.x = here.x;
        p.z = here.z;
      }
      return moved;
    },
    clearance(ray: THREE.Ray, far: number) {
      here.copy(ray.origin).applyMatrix4(inverse);
      direction.copy(ray.direction).transformDirection(inverse);
      let room = far + .4;
      nearby(here, room, (part, group) => {
        room = part.clearance(local.copy(here).sub(group.position), direction, room);
      });
      return Math.max(.15, room - .4);
    },
    coverage,
  };
  return {
    scene, fog, ground, bounds, fieldOfTravel,
    // Prepare both materials while the place metadata streams in.
    mapTexture: map,
    previews: [plane[0], new THREE.Mesh(patch, walls)],
    // The city survey covers only the central districts. Under the street labels
    // draw the archive overview with the same transform as the rendered surface.
    map(pen: CanvasRenderingContext2D) {
      const m = terrain.matrix.elements;
      pen.save();
      pen.transform(m[0], m[2], m[8], m[10], m[12], m[14]);
      pen.translate(west, north + height * 1000);
      pen.scale(1, -1);
      pen.globalAlpha = .55;
      pen.drawImage(bitmap, 0, 0, width * 1000, height * 1000);
      pen.restore();
    },
    failed: () => failedHere,
    retry() { failed.clear(); failedHere = false; },
    pick(ray: THREE.Raycaster, solids: Solid[]) {
      const hit = ray.intersectObjects([...active.values()], true)[0];
      if (!hit || hit.faceIndex == null) return null;
      const i = [...active.keys()].find(k => active.get(k) === hit.object.parent)!;
      const { x, y, z } = hit.point;
      const exact = i === 37 && hit.object === active.get(i)!.children[0] ? landmark(hit.faceIndex) : null;
      const wall = Math.abs(hit.face?.normal.y ?? 1) < .3;
      const height = y - ground(x,z);
      if (!exact && !wall && height < 1.8) return null;
      const rgb = (hit.object as THREE.Mesh).geometry.attributes.color, a = hit.face!.a;
      if (!exact && rgb.getY(a) > rgb.getX(a) * 1.18 && rgb.getY(a) > rgb.getZ(a) * 1.18) return null;
      let id = exact, distance = 2;
      if (!exact) for (const s of solids) {
        if (!s.id || x < s.box.min.x - distance || x > s.box.max.x + distance ||
            z < s.box.min.z - distance || z > s.box.max.z + distance) continue;
        const d = apart(s.ring, x, -z);
        if (d < distance) { id = s.id; distance = d; }
      }
      local.copy(hit.point).applyMatrix4(inverse);
      const [lat, lon] = coords(local.x, local.z);
      return { id, point: hit.point, label: "Bursa · " + (i+1) + " · " + lat.toFixed(5) + ", " + lon.toFixed(5) };
    },
    update(camera: THREE.Camera, look: THREE.Vector3, distance: number, night: number, wake: () => void) {
      focus.copy(look).applyMatrix4(inverse);
      clip.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).multiply(terrain.matrix);
      const { wanted } = selectTiles(focus, distance, clip, active);
      if (landing >= 0) wanted.add(landing);
      for (const [i, group] of active) if (!wanted.has(i)) {
        terrain.remove(group);
        disposeShapes(group);
        active.delete(i);
        plane[i].visible = true;
        dirty = true;
      }
      for (const [i, task] of pending) if (!wanted.has(i)) { task.abort(); pending.delete(i); pendingWork.delete(i); }
      for (const i of wanted) {
        if (pending.size >= (budget <= 65e6 ? 1 : 2)) break;
        void load(i, wake);
      }
      failedHere = [...wanted].some(i => failed.has(i));
      sky.intensity = 1.95 - 1.38 * night;
      sun.intensity = 2.15 * (1 - night);
      material.color.setScalar(1 - .77 * night);
      fog.color.setHex(0xd5e4ea).multiplyScalar(1 - .95 * night);
      fog.near = Math.max(500, distance * 1.05);
      fog.far = Math.max(3400, distance * 3.5);
      if (dirty || shadow.distanceTo(look) > 100) {
        shadow.copy(look);
        sun.position.copy(look).add(new THREE.Vector3(-550, 950, 420));
        sun.target.position.copy(look);
        sun.shadow.needsUpdate = true;
        dirty = false;
      }
      sun.shadow.autoUpdate = false;
      return distance < 1050 && budget > 65e6;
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
}

// These triangle ranges are from the licensed export, before any simplification.
// See places/tr/bursa/LESSONS.md. Do not let the surrounding inn take the courtyard.
export function landmark(face: number) {
  const inRange = (start: number, end: number) => face >= start && face < end;
  if (inRange(110399,119584) || inRange(123448,124260)) return "w26434413";
  if (inRange(99364,108698) || inRange(121496,122826) || inRange(124709,129709) || inRange(130909,131055)) return "r1018973";
  if (inRange(108698,110286) || inRange(122826,122950) || inRange(129709,130909)) return "w1271698329";
  return null;
}
