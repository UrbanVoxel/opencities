// Build the distant terrain and an optional same-origin mirror from the published Bursa archive.
// node site/scripts/bursa.mjs <directory containing Bursa-Edges-Full.gltf> [--mirror]
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import sharp from "sharp";

const source = resolve(process.argv[2]), mirror = process.argv.includes("--mirror");
const out = fileURLToPath(new URL("../public/share/bursa", import.meta.url));
const read = name => readFileSync(join(source, name));
const hashes = new Map(read("SHA256SUMS").toString().trim().split(/\r?\n/).map(row => [row.slice(66), row.slice(0, 64)]));
function checked(name) {
  const data = read(name);
  if (createHash("sha256").update(data).digest("hex") !== hashes.get(name)) throw Error(name);
  return data;
}
const gltf = JSON.parse(checked("Bursa-Edges-Full.gltf"));
if (gltf.nodes.length !== 435 || gltf.buffers.length !== 435) throw Error("Incomplete archive");
const tiles = [], grid = 32, pixels = 256;
const west = -12000, north = -10000, width = 35, height = 16;
const W = pixels * width, H = pixels * height;
const image = Buffer.alloc(W * H * 4), depth = new Float32Array(W * H).fill(-Infinity);
const heights = new Int16Array((width * grid + 1) * (height * grid + 1));
mkdirSync(out, { recursive: true });
if (mirror) mkdirSync(join(out, "tiles"), { recursive: true });
for (const [i, node] of gltf.nodes.entries()) {
  const [x, , z] = node.translation, path = gltf.buffers[i].uri;
  if (!/^(edges\/models|Models|roads\/models)\/[0-9]+\.glb$/.test(path)) throw Error(path);
  const buf = checked(path);
  // The meshes cross the nominal kilometre edges. Round their actual bounds outwards for culling.
  const positions = gltf.meshes[node.mesh].primitives.map(p => gltf.accessors[p.attributes.POSITION]);
  const min = [0, 1, 2].map(j => Math.floor(Math.min(...positions.map(a => a.min[j]))));
  const max = [0, 1, 2].map(j => Math.ceil(Math.max(...positions.map(a => a.max[j]))));
  const tile = { x, z, path, bytes: buf.length, sha: Buffer.from(hashes.get(path), "hex").toString("base64"), min, max };
  tiles.push(tile);
  if (mirror) writeFileSync(join(out, "tiles", (i + 1) + ".glb"), buf);
  const u = (x - west) * pixels / 1000, v = (z - north) * pixels / 1000;
  let nearest = Infinity, target, centerCovered = false;
  for (const p of gltf.meshes[node.mesh].primitives) {
    const pos = gltf.accessors[p.attributes.POSITION], ind = gltf.accessors[p.indices];
    const vb = gltf.bufferViews[pos.bufferView], ib = gltf.bufferViews[ind.bufferView];
    if (vb.buffer !== i || ib.buffer !== i || vb.byteStride !== 16) throw Error(path);
    const verts = new Float32Array(buf.buffer, buf.byteOffset + vb.byteOffset, pos.count * 4);
    const rgba = new Uint32Array(verts.buffer, verts.byteOffset, verts.length);
    const indices = new (ind.componentType === 5125 ? Uint32Array : Uint16Array)(buf.buffer, buf.byteOffset + ib.byteOffset, ind.count);
    for (let k = 0; k < indices.length; k += 3) {
      const a = indices[k] * 4, b = indices[k + 1] * 4, c = indices[k + 2] * 4;
      const ax = u + verts[a] * .256 - .5, ay = v + verts[a + 2] * .256 - .5;
      const bx = (verts[b] - verts[a]) * .256, by = (verts[b + 2] - verts[a + 2]) * .256;
      const cx = (verts[c] - verts[a]) * .256, cy = (verts[c + 2] - verts[a + 2]) * .256;
      const det = bx * cy - by * cx;
      if (Math.abs(det) < 1e-7) continue;
      // A clipped tile's nominal centre can be empty even if a nearby height
      // sample is valid. Aim at an actual triangle, not a vertex on the edge.
      const dx = verts[a] + (verts[b] + verts[c] - 2 * verts[a]) / 3;
      const dz = verts[a+2] + (verts[b+2] + verts[c+2] - 2 * verts[a+2]) / 3;
      const d = dx * dx + dz * dz;
      if (d < nearest && Math.abs(dx) < 500 && Math.abs(dz) < 500) {
        nearest = d;
        target = [dx, dz];
      }
      const sx = u - .5 - ax, sy = v - .5 - ay;
      const s0 = (sx * cy - sy * cx) / det, t0 = (sy * bx - sx * by) / det;
      if (s0 > 0 && t0 > 0 && s0 + t0 < 1) centerCovered = true;
      const bottom = Math.min(H-1, ay + Math.max(0,by,cy)), right = Math.min(W-1, ax + Math.max(0,bx,cx));
      for (let row = Math.max(0, Math.ceil(ay + Math.min(0,by,cy))); row <= bottom; row++) {
        for (let col = Math.max(0, Math.ceil(ax + Math.min(0,bx,cx))); col <= right; col++) {
          const s = ((col-ax)*cy - (row-ay)*cx)/det, t = ((row-ay)*bx - (col-ax)*by)/det;
          if (s<0 || t<0 || s+t>1) continue;
          const index = row*W + col, y = verts[a+1]*(1-s-t) + verts[b+1]*s + verts[c+1]*t;
          if (depth[index] >= y) continue;
          depth[index] = y;
          const color = rgba[a+3];
          for (let j=0; j<3; j++) image[index*4+j] = Math.round(255*((color >> (8*j) & 255)/255)**(1/2.2));
          image[index*4+3] = 255;
        }
      }
    }
  }
  if (!target) throw Error("No surface in " + path);
  if (!centerCovered) tile.aim = target;
}
// One common height field keeps adjoining tile edges coincident. Reject rooftops near each grid point.
for (let r=0; r<=height*grid; r++) for (let c=0; c<=width*grid; c++) {
  const sorted = [];
  for (let y=Math.max(0,r*8-5); y<Math.min(H,r*8+5); y++) for (let x=Math.max(0,c*8-5); x<Math.min(W,c*8+5); x++) {
    const h=depth[y*W+x];
    if (Number.isFinite(h)) sorted.push(h);
  }
  sorted.sort((a,b)=>a-b);
  heights[r*(width*grid+1)+c]=sorted.length ? Math.round(sorted[Math.floor(sorted.length*.15)]*10) : -32768;
}
// Extend the last valid height by a single cell so interpolation at a clipped
// boundary never drops the camera or the visible edge of a hill to sea level.
const original = heights.slice(), stride = width * grid + 1;
for (let r = 0; r <= height * grid; r++) for (let c = 0; c < stride; c++) {
  const i = r * stride + c;
  if (original[i] !== -32768) continue;
  let sum = 0, count = 0;
  for (let y = Math.max(0, r - 1); y <= Math.min(height * grid, r + 1); y++) {
    for (let x = Math.max(0, c - 1); x <= Math.min(stride - 1, c + 1); x++) {
      const value = original[y * stride + x];
      if (value !== -32768) { sum += value; count++; }
    }
  }
  if (count) heights[i] = Math.round(sum / count);
}
const hash = createHash("sha256").update(read("SHA256SUMS")).digest("hex");
writeFileSync(join(out,"index.json"),JSON.stringify({west,north,width,height,grid,tiles,hash}));
writeFileSync(join(out,"terrain.bin.gz"),gzipSync(new Uint8Array(heights.buffer)));
await sharp(image,{raw:{width:W,height:H,channels:4}}).resize(width*92).webp({quality:78}).toFile(join(out,"map.webp"));
if (mirror) writeFileSync(join(out,"tiles","version.txt"),hash);
console.log("Verified",tiles.length,"tiles.",mirror ? "Local mirror ready." : "Using the public tiles.");
