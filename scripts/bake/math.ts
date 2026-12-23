export type V3 = [number, number, number];
/** Row-major 3×3 matrix. */
export type M3 = [number, number, number, number, number, number, number, number, number];
/** Maps `p` to `r·p + t`. */
export interface Rigid {
  r: M3;
  t: V3;
}

export const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const scale = (a: V3, k: number): V3 => [a[0] * k, a[1] * k, a[2] * k];
export const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: V3, b: V3): V3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
export const midpoint = (a: V3, b: V3): V3 => scale(add(a, b), 0.5);
export const length = (a: V3): number => Math.hypot(a[0], a[1], a[2]);
export const distance = (a: V3, b: V3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
export const unit = (a: V3): V3 => scale(a, 1 / length(a));
/** Part of `a` at right angles to the unit vector `n`, normalized. */
export const perpendicular = (a: V3, n: V3): V3 => unit(sub(a, scale(n, dot(a, n))));
export const rotate = (r: M3, p: V3): V3 => [
  r[0] * p[0] + r[1] * p[1] + r[2] * p[2],
  r[3] * p[0] + r[4] * p[1] + r[5] * p[2],
  r[6] * p[0] + r[7] * p[1] + r[8] * p[2],
];
export const transform = (m: Rigid, p: V3): V3 => add(rotate(m.r, p), m.t);
/** Rotation whose rows are the given orthonormal axes, so `x` maps to +x and so on. */
export const frame = (x: V3, y: V3, z: V3): M3 => [...x, ...y, ...z];

export function centroid(points: readonly V3[]): V3 {
  let sum: V3 = [0, 0, 0];
  for (const p of points) sum = add(sum, p);
  return scale(sum, 1 / points.length);
}

/** Eigenpairs of a symmetric matrix by cyclic Jacobi rotations, largest value first. */
export function eigenSymmetric(
  matrix: readonly (readonly number[])[],
): { value: number; vector: number[] }[] {
  const n = matrix.length;
  const a = matrix.map((row) => [...row]);
  const v = a.map((_, i) => Array.from({ length: n }, (_x, j): number => (i === j ? 1 : 0)));
  for (let sweep = 0; sweep < 60; sweep++) {
    for (let p = 0; p < n; p++) {
      for (let q = p + 1; q < n; q++) {
        const apq = a[p]![q]!;
        if (Math.abs(apq) < 1e-300) continue;
        const theta = (a[q]![q]! - a[p]![p]!) / (2 * apq);
        const t = (theta < 0 ? -1 : 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
        const c = 1 / Math.sqrt(t * t + 1);
        const s = t * c;
        for (const row of a) {
          const x = row[p]!;
          const y = row[q]!;
          row[p] = c * x - s * y;
          row[q] = s * x + c * y;
        }
        for (let k = 0; k < n; k++) {
          const x = a[p]![k]!;
          const y = a[q]![k]!;
          a[p]![k] = c * x - s * y;
          a[q]![k] = s * x + c * y;
        }
        for (const row of v) {
          const x = row[p]!;
          const y = row[q]!;
          row[p] = c * x - s * y;
          row[q] = s * x + c * y;
        }
      }
    }
  }
  return a
    .map((row, i) => ({ value: row[i]!, vector: v.map((r) => r[i]!) }))
    .toSorted((x, y) => y.value - x.value);
}

/** Principal axes of a point set, longest first. */
export function principalAxes(points: readonly V3[]): [V3, V3, V3] {
  const c = centroid(points);
  const m = [0, 1, 2].map(() => [0, 0, 0]);
  for (const p of points) {
    const d = sub(p, c);
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) m[i]![j]! += d[i]! * d[j]!;
  }
  return eigenSymmetric(m).map((e) => e.vector) as [V3, V3, V3];
}

/** Least-squares superposition of `from` onto `to` (Kabsch problem, solved with Horn's quaternion). */
export function superpose(from: readonly V3[], to: readonly V3[]): Rigid {
  const cf = centroid(from);
  const ct = centroid(to);
  const s = [0, 1, 2].map(() => [0, 0, 0]);
  from.forEach((p, k) => {
    const a = sub(p, cf);
    const b = sub(to[k]!, ct);
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) s[i]![j]! += a[i]! * b[j]!;
  });
  const [[xx, xy, xz], [yx, yy, yz], [zx, zy, zz]] = s as [V3, V3, V3];
  const best = eigenSymmetric([
    [xx + yy + zz, yz - zy, zx - xz, xy - yx],
    [yz - zy, xx - yy - zz, xy + yx, zx + xz],
    [zx - xz, xy + yx, yy - xx - zz, yz + zy],
    [xy - yx, zx + xz, yz + zy, zz - xx - yy],
  ])[0]!;
  const [w, x, y, z] = best.vector as [number, number, number, number];
  const r: M3 = [
    1 - 2 * (y * y + z * z),
    2 * (x * y - w * z),
    2 * (x * z + w * y),
    2 * (x * y + w * z),
    1 - 2 * (x * x + z * z),
    2 * (y * z - w * x),
    2 * (x * z - w * y),
    2 * (y * z + w * x),
    1 - 2 * (x * x + y * y),
  ];
  return { r, t: sub(ct, rotate(r, cf)) };
}

export function rmsd(a: readonly V3[], b: readonly V3[]): number {
  let sum = 0;
  a.forEach((p, i) => (sum += distance(p, b[i]!) ** 2));
  return Math.sqrt(sum / a.length);
}

/** Uniform bins over a point set, for radius queries. */
export class PointGrid {
  #points: readonly V3[];
  #cell: number;
  #min: V3 = [Infinity, Infinity, Infinity];
  #size: V3;
  #start: Uint32Array;
  #items: Uint32Array;

  constructor(points: readonly V3[], cell: number) {
    this.#points = points;
    this.#cell = cell;
    const max: V3 = [-Infinity, -Infinity, -Infinity];
    for (const p of points) {
      for (let k = 0; k < 3; k++) {
        this.#min[k] = Math.min(this.#min[k]!, p[k]!);
        max[k] = Math.max(max[k]!, p[k]!);
      }
    }
    this.#size = max.map((m, k) => Math.floor((m - this.#min[k]!) / cell) + 1) as V3;
    const [nx, ny, nz] = this.#size;
    const bins = points.map((p) => {
      const [i, j, k] = p.map((x, a) => Math.floor((x - this.#min[a]!) / cell)) as V3;
      return i + nx * (j + ny * k);
    });
    this.#start = new Uint32Array(nx * ny * nz + 1);
    for (const b of bins) this.#start[b + 1]!++;
    for (let i = 1; i < this.#start.length; i++) this.#start[i]! += this.#start[i - 1]!;
    const fill = this.#start.slice();
    this.#items = new Uint32Array(points.length);
    bins.forEach((b, i) => (this.#items[fill[b]!++] = i));
  }

  /** Calls `visit` with every point index within `radius` and its squared distance. */
  within(x: number, y: number, z: number, radius: number, visit: (index: number, d2: number) => void): void {
    const [nx, ny, nz] = this.#size;
    const lo = (v: number, a: number): number =>
      Math.max(0, Math.floor((v - radius - this.#min[a]!) / this.#cell));
    const hi = (v: number, a: number, n: number): number =>
      Math.min(n - 1, Math.floor((v + radius - this.#min[a]!) / this.#cell));
    const i0 = lo(x, 0);
    const i1 = hi(x, 0, nx);
    const j0 = lo(y, 1);
    const j1 = hi(y, 1, ny);
    const k1 = hi(z, 2, nz);
    const r2 = radius * radius;
    for (let k = lo(z, 2); k <= k1; k++) {
      for (let j = j0; j <= j1; j++) {
        for (let i = i0; i <= i1; i++) {
          const bin = i + nx * (j + ny * k);
          for (let n = this.#start[bin]!; n < this.#start[bin + 1]!; n++) {
            const index = this.#items[n]!;
            const p = this.#points[index]!;
            const d2 = (p[0] - x) ** 2 + (p[1] - y) ** 2 + (p[2] - z) ** 2;
            if (d2 <= r2) visit(index, d2);
          }
        }
      }
    }
  }

  /** Index of the closest point, or -1 when none lies within `limit`. */
  nearest(p: V3, limit: number): number {
    for (let radius = Math.min(this.#cell, limit); ; radius = Math.min(radius * 2, limit)) {
      let best = -1;
      let bestD2 = Infinity;
      this.within(p[0], p[1], p[2], radius, (i, d2) => {
        if (d2 < bestD2) {
          best = i;
          bestD2 = d2;
        }
      });
      if (best >= 0 || radius >= limit) return best;
    }
  }
}
