import { BufferAttribute, BufferGeometry, Sphere, type Vector3 } from 'three';
import type { SceneContext } from '../types';

export interface FieldOptions {
  min: Vector3;
  max: Vector3;
  /** Grid spacing; walls thinner than about two cells break up. */
  cell: number;
  /** Signed distance, or something close to it: negative inside. */
  field(x: number, y: number, z: number): number;
  /** How much faster than a true distance the field may change; blocks are skipped with this margin. */
  slack?: number;
  /** Cells per side of a skipped block, a power of two; 4 suits slender shapes in a small grid. */
  block?: number;
  /** Reach of the baked occlusion in world units. */
  occlusion?: number;
  /** Writes blend (0 to 1) and glow (0 to 1) of a surface point. */
  paint?(x: number, y: number, z: number, out: [number, number]): void;
}

/** Math.hypot guards against overflow and costs ten times as much. */
export function length(x: number, y: number, z = 0): number {
  return Math.sqrt(x * x + y * y + z * z);
}

/** Smooth union: the seam between two shapes becomes a fillet of size `k`. */
export function smin(a: number, b: number, k: number): number {
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - h * h * k * 0.25;
}

/** Smooth intersection: a rounded edge instead of a sharp cut. */
export function smax(a: number, b: number, k: number): number {
  return -smin(-a, -b, k);
}

/**
 * Meshes a distance field with naive surface nets, so membranes can fold, branch and join.
 * Attributes: `position`, `normal`, `aPaint` (occlusion, blend, glow, 0).
 */
export async function meshField(ctx: SceneContext, options: FieldOptions): Promise<BufferGeometry> {
  const { min, max, cell, field, paint } = options;
  const slack = options.slack ?? 1.5;
  const block = options.block ?? 8;
  const reach = options.occlusion ?? cell * 8;
  const nx = Math.ceil((max.x - min.x) / cell) + 1;
  const ny = Math.ceil((max.y - min.y) / cell) + 1;
  const nz = Math.ceil((max.z - min.z) / cell) + 1;
  const row = nx;
  const slice = nx * ny;
  const grid = new Float32Array(slice * nz);

  // One cell of extra margin: no cell that holds surface may touch a skipped block.
  const bnx = Math.ceil(nx / block);
  const bny = Math.ceil(ny / block);
  const skipped = new Uint8Array(bnx * bny * Math.ceil(nz / block));
  const far = (block / 2 + 1) * cell * Math.sqrt(3) * slack;
  for (let bz = 0; bz < nz; bz += block) {
    for (let by = 0; by < ny; by += block) {
      for (let bx = 0; bx < nx; bx += block) {
        const half = (block / 2) * cell;
        const middle = field(min.x + bx * cell + half, min.y + by * cell + half, min.z + bz * cell + half);
        const empty = Math.abs(middle) > far;
        if (empty) skipped[((bz / block) * bny + by / block) * bnx + bx / block] = 1;
        const ex = Math.min(nx, bx + block);
        const ey = Math.min(ny, by + block);
        const ez = Math.min(nz, bz + block);
        for (let z = bz; z < ez; z++) {
          for (let y = by; y < ey; y++) {
            const at = z * slice + y * row;
            if (empty) grid.fill(middle, at + bx, at + ex);
            else
              for (let x = bx; x < ex; x++)
                grid[at + x] = field(min.x + x * cell, min.y + y * cell, min.z + z * cell);
          }
        }
      }
      await ctx.yield();
    }
  }

  const positions: number[] = [];
  const normals: number[] = [];
  const paints: number[] = [];
  const index: number[] = [];
  const vertexOf = new Int32Array(slice * nz).fill(-1);
  const steps = [1, row, slice] as const;
  const corner = new Float32Array(8);
  const look: [number, number] = [0, 0];
  for (let z = 0; z < nz - 1; z++) {
    for (let y = 0; y < ny - 1; y++) {
      const blocks = (((z / block) | 0) * bny + ((y / block) | 0)) * bnx;
      for (let x = 0; x < nx - 1; x++) {
        if (skipped[blocks + ((x / block) | 0)] === 1) {
          x |= block - 1;
          continue;
        }
        const at = z * slice + y * row + x;
        let inside = 0;
        for (let c = 0; c < 8; c++) {
          const value = grid[at + (c & 1) + ((c >> 1) & 1) * row + (c >> 2) * slice]!;
          corner[c] = value;
          if (value < 0) inside++;
        }
        if (inside === 0 || inside === 8) continue;

        // Mean of the edge crossings, then one Newton step onto the surface to remove grid terraces.
        let sx = 0;
        let sy = 0;
        let sz = 0;
        let crossings = 0;
        let gx = 0;
        let gy = 0;
        let gz = 0;
        for (let c = 0; c < 8; c++) {
          const a = corner[c]!;
          for (let axis = 0; axis < 3; axis++) {
            if (c & (1 << axis)) continue;
            const b = corner[c | (1 << axis)]!;
            if (axis === 0) gx += b - a;
            else if (axis === 1) gy += b - a;
            else gz += b - a;
            if (a < 0 === b < 0) continue;
            const k = a / (a - b);
            sx += (c & 1) + (axis === 0 ? k : 0);
            sy += ((c >> 1) & 1) + (axis === 1 ? k : 0);
            sz += (c >> 2) + (axis === 2 ? k : 0);
            crossings++;
          }
        }
        let px = min.x + (x + sx / crossings) * cell;
        let py = min.y + (y + sy / crossings) * cell;
        let pz = min.z + (z + sz / crossings) * cell;
        const steep = length(gx, gy, gz) || 1;
        const slope = steep / (4 * cell);
        gx /= steep;
        gy /= steep;
        gz /= steep;
        const push = Math.max(-0.5 * cell, Math.min(0.5 * cell, field(px, py, pz) / Math.max(slope, 0.3)));
        px -= gx * push;
        py -= gy * push;
        pz -= gz * push;

        // Slope of the field itself from four samples: grid differences would show in wet reflections.
        const e = cell * 0.8;
        const f0 = field(px + e, py - e, pz - e);
        const f1 = field(px - e, py - e, pz + e);
        const f2 = field(px - e, py + e, pz - e);
        const f3 = field(px + e, py + e, pz + e);
        const tx = f0 - f1 - f2 + f3;
        const ty = -f0 - f1 + f2 + f3;
        const tz = -f0 + f1 - f2 + f3;
        const size = length(tx, ty, tz);
        if (size > 1e-9) {
          gx = tx / size;
          gy = ty / size;
          gz = tz / size;
        }

        let closed = 0;
        for (let i = 1; i <= 3; i++) {
          const h = (reach * i * i) / 9;
          const free = field(px + gx * h, py + gy * h, pz + gz * h);
          closed += Math.min(1, Math.max(0, 1 - free / h)) / 3;
        }
        look[0] = look[1] = 0;
        paint?.(px, py, pz, look);
        vertexOf[at] = positions.length / 3;
        positions.push(px, py, pz);
        normals.push(gx, gy, gz);
        paints.push(1 - closed, look[0], look[1], 0);

        // Each grid edge that starts at this cell's first corner carries one quad.
        const solid = corner[0]! < 0;
        for (let axis = 0; axis < 3; axis++) {
          if (solid === corner[1 << axis]! < 0) continue;
          const u = steps[(axis + 1) % 3]!;
          const v = steps[(axis + 2) % 3]!;
          const a = vertexOf[at]!;
          const b = vertexOf[at - u] ?? -1;
          const c = vertexOf[at - u - v] ?? -1;
          const d = vertexOf[at - v] ?? -1;
          if (b < 0 || c < 0 || d < 0) continue;
          if (solid) index.push(a, b, c, a, c, d);
          else index.push(a, c, b, a, d, c);
        }
      }
    }
    await ctx.yield();
  }

  const geometry = ctx.track.add(new BufferGeometry());
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
  geometry.setAttribute('normal', new BufferAttribute(new Float32Array(normals), 3));
  geometry.setAttribute('aPaint', new BufferAttribute(new Float32Array(paints), 4));
  geometry.setIndex(new BufferAttribute(new Uint32Array(index), 1));
  const center = min.clone().add(max).multiplyScalar(0.5);
  geometry.boundingSphere = new Sphere(center, max.distanceTo(min) / 2);
  return geometry;
}
