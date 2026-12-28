import * as THREE from "three";

// Only the tiles under a traveler need this index. Each cell holds offsets into
// the original triangle lists, so there is no second copy of the city mesh.
const CELL = 12;
export function contacts(group: THREE.Group) {
  const triangle = new THREE.Triangle(), { a, b, c } = triangle;
  const point = new THREE.Vector3(), nearest = new THREE.Vector3(), normal = new THREE.Vector3();
  const ray = new THREE.Ray(), hit = new THREE.Vector3();
  const parts = group.children.map(child => {
    const shape = (child as THREE.Mesh).geometry, pos = shape.attributes.position, faces = shape.index!.array;
    const { min, max } = shape.boundingBox!;
    const col = (x: number) => Math.floor((x - min.x) / CELL), row = (z: number) => Math.floor((z - min.z) / CELL);
    const width = col(max.x) + 1, depth = row(max.z) + 1;
    const start = new Uint32Array(width * depth + 1);
    function index(list?: Uint32Array) {
      for (let i = 0; i < faces.length; i += 3) {
        const u = faces[i], v = faces[i+1], w = faces[i+2];
        const x = pos.getX(u), y = pos.getX(v), z = pos.getX(w);
        const p = pos.getZ(u), q = pos.getZ(v), r = pos.getZ(w);
        const left = col(Math.min(x,y,z)), right = col(Math.max(x,y,z)), bottom = row(Math.max(p,q,r));
        for (let j = row(Math.min(p,q,r)); j <= bottom; j++) for (let k = left; k <= right; k++) {
          const cell = j * width + k;
          if (list) list[--start[cell]] = i;
          else start[cell]++;
        }
      }
    }
    index();
    for (let i = 1; i < start.length; i++) start[i] += start[i-1];
    const list = new Uint32Array(start[start.length - 1]);
    index(list);
    return (x: number, z: number, radius: number, visit: () => void) => {
      const right = Math.min(width - 1, col(x + radius)), bottom = Math.min(depth - 1, row(z + radius));
      for (let j = Math.max(0, row(z - radius)); j <= bottom; j++) for (let k = Math.max(0, col(x - radius)); k <= right; k++) {
        const cell = j * width + k;
        for (let n = start[cell]; n < start[cell+1]; n++) {
          const i = list[n];
          a.fromBufferAttribute(pos, faces[i]);
          b.fromBufferAttribute(pos, faces[i+1]);
          c.fromBufferAttribute(pos, faces[i+2]);
          visit();
        }
      }
    };
  });
  return {
    floor(x: number, y: number, z: number) {
      let low = Infinity, top = -Infinity;
      ray.origin.set(x, 4000, z);
      ray.direction.set(0, -1, 0);
      const sample = () => {
        if (!ray.intersectTriangle(a, b, c, false, hit)) return;
        low = Math.min(low, hit.y);
        if (hit.y <= y + .65) top = Math.max(top, hit.y);
      };
      for (const part of parts) part(x, z, 0, sample);
      return { low, top };
    },
    push(p: THREE.Vector3, radius: number, tall: number) {
      point.copy(p);
      point.y += tall * .55;
      let moved = false;
      const check = () => {
        if (Math.max(a.y,b.y,c.y) < p.y + .45 || Math.min(a.y,b.y,c.y) > p.y + tall) return;
        if (Math.abs(triangle.getNormal(normal).y) > .65) return;
        triangle.closestPointToPoint(point, nearest);
        const x = point.x - nearest.x, z = point.z - nearest.z, d = Math.hypot(x,z);
        if (d >= radius || d < 1e-7 || Math.abs(point.y - nearest.y) > tall * .5) return;
        point.x += x * (radius / d - 1);
        point.z += z * (radius / d - 1);
        moved = true;
      };
      for (const part of parts) part(p.x, p.z, radius, check);
      p.x = point.x;
      p.z = point.z;
      return moved;
    },
    // The chase camera is only a few metres behind the avatar.
    clearance(origin: THREE.Vector3, direction: THREE.Vector3, far: number) {
      ray.set(origin, direction);
      let result = far;
      const check = () => {
        if (ray.intersectTriangle(a, b, c, false, hit)) result = Math.min(result, hit.distanceTo(origin));
      };
      for (const part of parts) part(origin.x, origin.z, far, check);
      return result;
    },
  };
}
