import { element } from '../../src/data/elements';
import { cross, dot, length, PointGrid, sub, unit, type V3 } from './math';
import type { Fields } from './mub';

const SHARPNESS = 1.2;
/** Beyond this many radii an atom adds less than 0.001 to the density. */
const REACH = 2.6;
const AO_RAYS = 48;
const AO_REACH = 12;
/** Vertices this close to the partner count as interface or pocket. */
const TAG_REACH = 5;

export interface Mesh {
  positions: V3[];
  /** Triangles, counter-clockwise seen from outside. */
  index: number[];
}

export interface SurfaceInput {
  positions: readonly V3[];
  elements: readonly number[];
  /** Residue per atom. */
  residues: readonly number[];
  /** Grid spacing in ångström. */
  spacing: number;
  /** Atoms of the partner or ligand, for `tag`. */
  partner?: readonly V3[];
}

export interface Surface extends Mesh {
  normals: V3[];
  residues: number[];
  /** Share of open sky, 0 to 1. */
  ao: number[];
  tags: number[];
}

/** Scalar field on a regular grid, x fastest. */
export interface Field {
  size: V3;
  origin: V3;
  spacing: number;
  values: Float32Array;
}

function densityField({ positions, elements, spacing }: SurfaceInput): Field {
  const radii = elements.map((z) => element(z).vdw);
  const margin = REACH * Math.max(...new Set(radii)) + 2 * spacing;
  const min: V3 = [Infinity, Infinity, Infinity];
  const max: V3 = [-Infinity, -Infinity, -Infinity];
  for (const p of positions) {
    for (let a = 0; a < 3; a++) {
      min[a] = Math.min(min[a]!, p[a]! - margin);
      max[a] = Math.max(max[a]!, p[a]! + margin);
    }
  }
  const size = max.map((m, a) => Math.ceil((m - min[a]!) / spacing) + 1) as V3;
  const [nx, ny, nz] = size;
  const values = new Float32Array(nx * ny * nz);
  positions.forEach((p, n) => {
    const r = radii[n]!;
    const reach = REACH * r;
    const lo = p.map((x, a) => Math.ceil((x - reach - min[a]!) / spacing)) as V3;
    const hi = p.map((x, a) => Math.floor((x + reach - min[a]!) / spacing)) as V3;
    for (let k = lo[2]; k <= hi[2]; k++) {
      const dz = min[2] + k * spacing - p[2];
      for (let j = lo[1]; j <= hi[1]; j++) {
        const dy = min[1] + j * spacing - p[1];
        for (let i = lo[0]; i <= hi[0]; i++) {
          const dx = min[0] + i * spacing - p[0];
          const d2 = dx * dx + dy * dy + dz * dz;
          if (d2 <= reach * reach) {
            values[i + nx * (j + ny * k)]! += Math.exp(-SHARPNESS * (d2 / (r * r) - 1));
          }
        }
      }
    }
  });
  return { size, origin: min, spacing, values };
}

/** Closed pockets inside the protein are never seen; fill them so that they cost no triangles. */
function fillCavities({ size: [nx, ny, nz], values }: Field, iso: number): void {
  const outside = new Uint8Array(values.length);
  const stack = [0];
  outside[0] = 1;
  const visit = (n: number): void => {
    if (outside[n] || values[n]! >= iso) return;
    outside[n] = 1;
    stack.push(n);
  };
  for (let n = stack.pop(); n !== undefined; n = stack.pop()) {
    const i = n % nx;
    const j = Math.floor(n / nx) % ny;
    const k = Math.floor(n / (nx * ny));
    if (i > 0) visit(n - 1);
    if (i < nx - 1) visit(n + 1);
    if (j > 0) visit(n - nx);
    if (j < ny - 1) visit(n + nx);
    if (k > 0) visit(n - nx * ny);
    if (k < nz - 1) visit(n + nx * ny);
  }
  values.forEach((v, n) => {
    if (v < iso && !outside[n]) values[n] = iso * 1.001;
  });
}

/** Naive surface nets: one vertex per mixed cell, one quad per grid edge that crosses the surface. */
export function surfaceNets({ size, origin, spacing, values }: Field, iso: number): Mesh {
  const [nx, ny, nz] = size;
  const step = [1, nx, nx * ny] as const;
  const vertexOf = new Int32Array(values.length).fill(-1);
  const positions: V3[] = [];
  const index: number[] = [];
  const inside = (n: number): boolean => values[n]! >= iso;

  for (let k = 0; k < nz - 1; k++) {
    for (let j = 0; j < ny - 1; j++) {
      for (let i = 0; i < nx - 1; i++) {
        const cell = i + nx * (j + ny * k);
        let crossings = 0;
        const sum: V3 = [0, 0, 0];
        for (let axis = 0; axis < 3; axis++) {
          const u = (axis + 1) % 3;
          const v = (axis + 2) % 3;
          for (let corner = 0; corner < 4; corner++) {
            const a = cell + (corner & 1) * step[u]! + (corner >> 1) * step[v]!;
            const b = a + step[axis]!;
            if (inside(a) === inside(b)) continue;
            crossings++;
            sum[axis]! += (iso - values[a]!) / (values[b]! - values[a]!);
            sum[u]! += corner & 1;
            sum[v]! += corner >> 1;
          }
        }
        if (crossings === 0) continue;
        vertexOf[cell] = positions.length;
        positions.push([
          origin[0] + spacing * (i + sum[0] / crossings),
          origin[1] + spacing * (j + sum[1] / crossings),
          origin[2] + spacing * (k + sum[2] / crossings),
        ]);
      }
    }
  }

  for (let k = 1; k < nz - 1; k++) {
    for (let j = 1; j < ny - 1; j++) {
      for (let i = 1; i < nx - 1; i++) {
        const n = i + nx * (j + ny * k);
        for (let axis = 0; axis < 3; axis++) {
          const here = inside(n);
          if (here === inside(n + step[axis]!)) continue;
          const u = step[(axis + 1) % 3]!;
          const v = step[(axis + 2) % 3]!;
          const quad = [n - u - v, n - v, n, n - u].map((cell) => vertexOf[cell]!);
          if (!here) quad.reverse();
          const [a, b, c, d] = quad as [number, number, number, number];
          const short =
            length(sub(positions[a]!, positions[c]!)) <= length(sub(positions[b]!, positions[d]!));
          index.push(...(short ? [a, b, c, a, c, d] : [b, c, d, b, d, a]));
        }
      }
    }
  }
  return { positions, index };
}

/** Taubin smoothing: a shrinking and an inflating step per pass, so the volume stays. */
export function taubin({ positions, index }: Mesh, passes: number): Mesh {
  const count = new Uint16Array(positions.length);
  for (const v of index) count[v]!++;
  let current = positions;
  for (let step = 0; step < passes * 2; step++) {
    const k = step % 2 === 0 ? 0.5 : -0.53;
    const sum = positions.map((): V3 => [0, 0, 0]);
    // Every neighbour is seen once in each direction because the mesh is closed.
    for (let t = 0; t < index.length; t += 3) {
      for (let e = 0; e < 3; e++) {
        const s = sum[index[t + e]!]!;
        const p = current[index[t + ((e + 1) % 3)]!]!;
        s[0] += p[0];
        s[1] += p[1];
        s[2] += p[2];
      }
    }
    current = current.map((p, i) => p.map((x, a) => x + k * (sum[i]![a]! / count[i]! - x)) as V3);
  }
  return { positions: current, index };
}

/** Outward unit normals: the direction in which the density falls fastest. */
function densityNormals(points: readonly V3[], input: SurfaceInput, atoms: PointGrid): V3[] {
  const radii = input.elements.map((z) => element(z).vdw);
  const reach = REACH * Math.max(...new Set(radii));
  return points.map(([x, y, z]) => {
    const n: V3 = [0, 0, 0];
    atoms.within(x, y, z, reach, (i, d2) => {
      const r2 = radii[i]! ** 2;
      const p = input.positions[i]!;
      const w = Math.exp(-SHARPNESS * (d2 / r2 - 1)) / r2;
      n[0] += w * (x - p[0]);
      n[1] += w * (y - p[1]);
      n[2] += w * (z - p[2]);
    });
    return unit(n);
  });
}

/** Cosine-weighted directions around +z, spread evenly by the golden angle. */
const RAYS = Array.from({ length: AO_RAYS }, (_, i): V3 => {
  const u = (i + 0.5) / AO_RAYS;
  const angle = i * Math.PI * (3 - Math.sqrt(5));
  return [Math.sqrt(u) * Math.cos(angle), Math.sqrt(u) * Math.sin(angle), Math.sqrt(1 - u)];
});

function occlusion(points: readonly V3[], normals: readonly V3[], field: Field, iso: number): number[] {
  const {
    size: [nx, ny, nz],
    origin,
    spacing,
    values,
  } = field;
  const slab = nx * ny;
  const lerp = (a: number, b: number, k: number): number => a + (b - a) * k;
  const solid = (x: number, y: number, z: number): boolean => {
    const gx = (x - origin[0]) / spacing;
    const gy = (y - origin[1]) / spacing;
    const gz = (z - origin[2]) / spacing;
    const i = Math.floor(gx);
    const j = Math.floor(gy);
    const k = Math.floor(gz);
    if (i < 0 || j < 0 || k < 0 || i >= nx - 1 || j >= ny - 1 || k >= nz - 1) return false;
    const fx = gx - i;
    const fy = gy - j;
    const n = i + nx * j + slab * k;
    const low = lerp(
      lerp(values[n]!, values[n + 1]!, fx),
      lerp(values[n + nx]!, values[n + nx + 1]!, fx),
      fy,
    );
    const m = n + slab;
    const high = lerp(
      lerp(values[m]!, values[m + 1]!, fx),
      lerp(values[m + nx]!, values[m + nx + 1]!, fx),
      fy,
    );
    return lerp(low, high, gz - k) >= iso;
  };
  return points.map((p, v) => {
    const n = normals[v]!;
    const t = unit(cross(Math.abs(n[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0], n));
    const b = cross(n, t);
    let open = 0;
    for (const [rx, ry, rz] of RAYS) {
      const dx = t[0] * rx + b[0] * ry + n[0] * rz;
      const dy = t[1] * rx + b[1] * ry + n[1] * rz;
      const dz = t[2] * rx + b[2] * ry + n[2] * rz;
      let hit = false;
      // Rays start one cell above the surface, clear of the vertex's own bump.
      const x = p[0] + n[0] * spacing;
      const y = p[1] + n[1] * spacing;
      const z = p[2] + n[2] * spacing;
      for (let d = 0; d <= AO_REACH && !hit; d += spacing * 0.7)
        hit = solid(x + dx * d, y + dy * d, z + dz * d);
      if (!hit) open++;
    }
    return open / AO_RAYS;
  });
}

export function buildSurface(input: SurfaceInput): Surface {
  const field = densityField(input);
  fillCavities(field, 1);
  const { positions, index } = taubin(surfaceNets(field, 1), 2);
  const atoms = new PointGrid(input.positions, 3);
  const normals = densityNormals(positions, input, atoms);
  const partner = input.partner && new PointGrid(input.partner, TAG_REACH);
  return {
    positions,
    index,
    normals,
    residues: positions.map((p) => {
      const atom = atoms.nearest(p, 10);
      if (atom < 0) throw new Error('Surface vertex far from every atom');
      return input.residues[atom]!;
    }),
    ao: occlusion(positions, normals, field, 1),
    tags: positions.map((p) => (partner && partner.nearest(p, TAG_REACH) >= 0 ? 1 : 0)),
  };
}

/** Edges whose two directions are not used equally often. A closed, consistently wound mesh has none. */
export function openEdges({ index }: Mesh): number {
  const balance = new Map<number, number>();
  for (let t = 0; t < index.length; t += 3) {
    for (let e = 0; e < 3; e++) {
      const a = index[t + e]!;
      const b = index[t + ((e + 1) % 3)]!;
      const key = Math.min(a, b) * 2 ** 26 + Math.max(a, b);
      balance.set(key, (balance.get(key) ?? 0) + (a < b ? 1 : -1));
    }
  }
  let open = 0;
  for (const n of balance.values()) if (n !== 0) open++;
  return open;
}

/** Enclosed volume; positive when the triangles face outward. */
export function signedVolume({ positions, index }: Mesh): number {
  let sum = 0;
  for (let t = 0; t < index.length; t += 3) {
    const [a, b, c] = [0, 1, 2].map((e) => positions[index[t + e]!]!) as [V3, V3, V3];
    sum += dot(a, cross(b, c));
  }
  return sum / 6;
}

export function surfaceFields(surface: Surface): { extent: number; fields: Fields } {
  let extent = 0;
  for (const p of surface.positions) for (const x of p) extent = Math.max(extent, Math.abs(x));
  const quantize = (x: number, k: number): number => Math.round(x * k);
  return {
    extent,
    fields: {
      position: {
        data: new Int16Array(surface.positions.flatMap((p) => p.map((x) => quantize(x / extent, 32767)))),
        itemSize: 3,
      },
      normal: {
        data: new Int8Array(surface.normals.flatMap((n) => n.map((x) => quantize(x, 127)))),
        itemSize: 3,
      },
      residue: { data: new Uint16Array(surface.residues), itemSize: 1 },
      ao: { data: new Uint8Array(surface.ao.map((x) => quantize(x, 255))), itemSize: 1 },
      tag: { data: new Uint8Array(surface.tags), itemSize: 1 },
      index: { data: new Uint32Array(surface.index), itemSize: 1 },
    },
  };
}
