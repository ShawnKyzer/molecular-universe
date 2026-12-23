import {
  BufferAttribute,
  BufferGeometry,
  Color,
  DynamicDrawUsage,
  Matrix4,
  Mesh,
  type Object3D,
  type ShaderMaterial,
  Vector3,
  Vector4,
} from 'three';
import { createShaderMaterial } from '../engine/materials';
import type { Rng } from '../engine/rng';
import fragmentShader from '../shaders/crystal.frag.glsl?raw';
import vertexShader from '../shaders/crystal.vert.glsl?raw';
import type { SceneContext } from '../types';

export const MAX_PLANES = 16;
/** A face starts as a quad and gains at most one corner per cut. */
const MAX_CORNERS = MAX_PLANES + 4;
/** Corners closer than this fraction of the crystal size are one corner. */
const WELD = 1e-5;

const loop = new Float64Array(MAX_CORNERS * 3);
const cut = new Float64Array(MAX_CORNERS * 3);

/** Outline of face `k`, counter-clockwise from outside, written to `loop`. Returns the number of corners. */
function clipFace(planes: ArrayLike<number>, count: number, k: number, size: number): number {
  const nx = planes[k * 4]!;
  const ny = planes[k * 4 + 1]!;
  const nz = planes[k * 4 + 2]!;
  const w = planes[k * 4 + 3]!;
  const epsilon = size * 1e-9;

  // A quad on the plane, far larger than the crystal. (u, v, n) is right-handed.
  const far = size * 1e3;
  const flat = Math.abs(nx) < 0.6;
  let ux = flat ? 0 : -nz;
  let uy = flat ? nz : 0;
  let uz = flat ? -ny : nx;
  const scale = far / Math.hypot(ux, uy, uz);
  ux *= scale;
  uy *= scale;
  uz *= scale;
  const vx = ny * uz - nz * uy;
  const vy = nz * ux - nx * uz;
  const vz = nx * uy - ny * ux;
  let corners = 4;
  for (let i = 0; i < 4; i++) {
    const a = i === 0 || i === 3 ? -1 : 1;
    const b = i < 2 ? -1 : 1;
    loop[i * 3] = nx * w + a * ux + b * vx;
    loop[i * 3 + 1] = ny * w + a * uy + b * vy;
    loop[i * 3 + 2] = nz * w + a * uz + b * vz;
  }

  for (let j = 0; j < count; j++) {
    if (j === k) continue;
    const mx = planes[j * 4]!;
    const my = planes[j * 4 + 1]!;
    const mz = planes[j * 4 + 2]!;
    const mw = planes[j * 4 + 3]!;
    // Of two equal planes only the first makes a face.
    if (j < k && nx * mx + ny * my + nz * mz > 1 - 1e-9 && Math.abs(w - mw) <= epsilon) return 0;
    let kept = 0;
    let px = loop[(corners - 1) * 3]!;
    let py = loop[(corners - 1) * 3 + 1]!;
    let pz = loop[(corners - 1) * 3 + 2]!;
    let pd = mw - (mx * px + my * py + mz * pz);
    for (let i = 0; i < corners; i++) {
      const x = loop[i * 3]!;
      const y = loop[i * 3 + 1]!;
      const z = loop[i * 3 + 2]!;
      const d = mw - (mx * x + my * y + mz * z);
      if (d >= -epsilon !== pd >= -epsilon) {
        const s = pd / (pd - d);
        cut[kept * 3] = px + (x - px) * s;
        cut[kept * 3 + 1] = py + (y - py) * s;
        cut[kept++ * 3 + 2] = pz + (z - pz) * s;
      }
      if (d >= -epsilon) {
        cut[kept * 3] = x;
        cut[kept * 3 + 1] = y;
        cut[kept++ * 3 + 2] = z;
      }
      px = x;
      py = y;
      pz = z;
      pd = d;
    }
    loop.set(cut);
    corners = kept;
    if (corners < 3) return 0;
  }

  // Drop repeated corners; a plane that only touches the solid collapses here.
  const weld = size * WELD;
  let kept = 0;
  for (let i = 0; i < corners; i++) {
    const last = (kept === 0 ? corners - 1 : kept - 1) * 3;
    const x = loop[i * 3]!;
    const y = loop[i * 3 + 1]!;
    const z = loop[i * 3 + 2]!;
    if (Math.hypot(x - loop[last]!, y - loop[last + 1]!, z - loop[last + 2]!) <= weld) continue;
    loop[kept * 3] = x;
    loop[kept * 3 + 1] = y;
    loop[kept++ * 3 + 2] = z;
  }
  return kept < 3 ? 0 : kept;
}

function sizeOf(planes: ArrayLike<number>, count: number): number {
  let size = 0;
  for (let i = 0; i < count; i++) size = Math.max(size, Math.abs(planes[i * 4 + 3]!));
  return size;
}

export interface Polyhedron {
  vertices: Vector3[];
  /** `plane` indexes the input; `loop` runs counter-clockwise seen from outside. */
  faces: { plane: number; loop: number[] }[];
}

/**
 * Convex solid of all points with `x·p.x + y·p.y + z·p.z <= p.w` for every plane. Normals have unit length
 * and point outwards. The planes must enclose a finite volume.
 */
export function clipHalfSpaces(planes: Vector4[]): Polyhedron {
  if (planes.length > MAX_PLANES) throw new RangeError(`More than ${MAX_PLANES} planes`);
  const packed = planes.flatMap((p) => p.toArray());
  const size = sizeOf(packed, planes.length);
  const vertices: Vector3[] = [];
  const faces: Polyhedron['faces'] = [];
  const point = new Vector3();
  for (let k = 0; k < planes.length; k++) {
    const corners = clipFace(packed, planes.length, k, size);
    if (corners === 0) continue;
    const indices: number[] = [];
    for (let i = 0; i < corners; i++) {
      point.fromArray(loop, i * 3);
      let index = vertices.findIndex((v) => v.distanceTo(point) <= size * WELD * 2);
      if (index < 0) index = vertices.push(point.clone()) - 1;
      indices.push(index);
    }
    faces.push({ plane: k, loop: indices });
  }
  return { vertices, faces };
}

export interface CrystalOptions {
  /** Colour of light that crossed the whole crystal. Default: a trace of ice blue. */
  tint?: Color;
  /** 1 is flawless; lower values add veils, inclusions and a milky body. Default 0.8. */
  clarity?: number;
  /** Strength of growth zoning parallel to the faces, 0 to 1. Default 0.35. */
  growthLines?: number;
  /** Changes the inclusions. Default: drawn from `ctx.rng`. */
  seed?: number;
  /** Lets `setOpacity` blend the crystal over what lies inside it. */
  fades?: boolean;
  /** The studio lamps turn with this object, for a scene that the show may rotate. Default: fixed in the world. */
  studio?: Object3D;
  /** Also builds the mirror image for a polished floor. */
  reflected?: boolean;
}

export interface Crystal {
  mesh: Mesh<BufferGeometry, ShaderMaterial>;
  /** New plane distances in the order of the input planes. Cheap enough for every frame. */
  setOffsets(offsets: ArrayLike<number>): void;
  /** `n` uniform points on the present surface in object space, xyz packed. */
  surfacePoints(n: number, rng: Rng): Float32Array;
  /** Needs the option `fades`. The mirror image may fade on its own. */
  setOpacity(value: number, reflected?: number): void;
  /**
   * Mirror image, with the option `reflected`. Give it the pose of `mesh` under a parent whose y scale is
   * negative. It darkens with the depth below the floor at world height `floor.value`.
   */
  reflection: { mesh: Mesh<BufferGeometry, ShaderMaterial>; floor: { value: number } } | null;
}

/**
 * Transparent crystal whose inside is ray-traced analytically. Move, turn and scale it uniformly through
 * `mesh` or its parents. Inclusion and growth-line spacing follow the size at creation.
 */
export function createCrystal(ctx: SceneContext, planes: Vector4[], options: CrystalOptions = {}): Crystal {
  const count = planes.length;
  if (count > MAX_PLANES) throw new RangeError(`More than ${MAX_PLANES} planes`);
  const uniformPlanes = planes.map((p) => p.clone());
  const packed = new Float64Array(count * 4);
  planes.forEach((p, i) => p.toArray(packed, i * 4));

  // A solid with F faces fans into at most 4F - 12 triangles.
  const position = new BufferAttribute(new Float32Array(count * 4 * 9), 3).setUsage(DynamicDrawUsage);
  const face = new BufferAttribute(new Float32Array(count * 4 * 3), 1).setUsage(DynamicDrawUsage);
  const geometry = ctx.track.add(new BufferGeometry());
  geometry.setAttribute('position', position);
  geometry.setAttribute('face', face);
  let corners = 0;

  function rebuild(): void {
    const size = sizeOf(packed, count);
    const out = position.array;
    corners = 0;
    for (let k = 0; k < count; k++) {
      const sides = clipFace(packed, count, k, size);
      for (let i = 2; i < sides; i++) {
        for (const corner of [0, i - 1, i]) {
          out[corners * 3] = loop[corner * 3]!;
          out[corners * 3 + 1] = loop[corner * 3 + 1]!;
          out[corners * 3 + 2] = loop[corner * 3 + 2]!;
          face.array[corners++] = k;
        }
      }
    }
    geometry.setDrawRange(0, corners);
    position.needsUpdate = true;
    face.needsUpdate = true;
    // Around the origin, so it never needs a second pass over the corners.
    let radius = 0;
    for (let i = 0; i < corners * 3; i += 3) {
      radius = Math.max(radius, Math.hypot(out[i]!, out[i + 1]!, out[i + 2]!));
    }
    geometry.boundingSphere!.radius = radius;
  }
  geometry.computeBoundingSphere();
  geometry.boundingSphere!.center.set(0, 0, 0);
  rebuild();

  const { raySteps } = ctx.quality;
  const opacity = { value: 1 };
  const mirrored = { value: 1 };
  const uniforms = {
    uPlanes: { value: uniformPlanes },
    uTint: { value: options.tint ?? new Color(0.82, 0.93, 1) },
    uClarity: { value: options.clarity ?? 0.8 },
    uGrowth: { value: options.growthLines ?? 0.35 },
    uSize: { value: sizeOf(packed, count) },
    uSeed: { value: options.seed ?? ctx.rng.range(0, 100) },
    uOpacity: opacity,
    uStudio: { value: options.studio?.matrixWorld ?? new Matrix4() },
  };
  const transparent = options.fades ?? false;
  const mesh = new Mesh(
    geometry,
    ctx.track.add(
      createShaderMaterial(ctx.uniforms, {
        vertexShader,
        fragmentShader,
        transparent,
        defines: { PLANES: count, SAMPLES: raySteps >= 96 ? 4 : raySteps >= 72 ? 2 : 1 },
        uniforms,
      }),
    ),
  );
  mesh.castShadow = true;
  let reflection: Crystal['reflection'] = null;
  if (options.reflected) {
    const floor = { value: 0 };
    const material = createShaderMaterial(ctx.uniforms, {
      vertexShader,
      fragmentShader,
      transparent,
      defines: { PLANES: count, SAMPLES: 1, REFLECTION: '' },
      uniforms: { ...uniforms, uOpacity: mirrored, uFloor: floor },
    });
    reflection = { mesh: new Mesh(geometry, ctx.track.add(material)), floor };
  }

  return {
    mesh,
    reflection,
    setOpacity(value, reflected = value) {
      opacity.value = value;
      mesh.visible = value > 0.001;
      if (!reflection) return;
      mirrored.value = reflected;
      reflection.mesh.visible = reflected > 0.001;
    },
    setOffsets(offsets) {
      let changed = false;
      for (let i = 0; i < count; i++) {
        if (packed[i * 4 + 3] === offsets[i]) continue;
        changed = true;
        packed[i * 4 + 3] = offsets[i]!;
        uniformPlanes[i]!.w = offsets[i]!;
      }
      if (changed) rebuild();
    },
    surfacePoints(n, rng) {
      const p = position.array;
      const triangles = corners / 3;
      const sums = new Float64Array(triangles);
      const a = new Vector3();
      const b = new Vector3();
      const c = new Vector3();
      let area = 0;
      for (let i = 0; i < triangles; i++) {
        a.fromArray(p, i * 9);
        b.fromArray(p, i * 9 + 3).sub(a);
        c.fromArray(p, i * 9 + 6).sub(a);
        area += b.cross(c).length();
        sums[i] = area;
      }
      const points = new Float32Array(n * 3);
      if (triangles === 0) return points;
      for (let i = 0; i < n; i++) {
        const target = rng.next() * area;
        let k = 0;
        while (k < triangles - 1 && sums[k]! < target) k++;
        let u = rng.next();
        let v = rng.next();
        if (u + v > 1) {
          u = 1 - u;
          v = 1 - v;
        }
        for (let axis = 0; axis < 3; axis++) {
          const at = k * 9 + axis;
          points[i * 3 + axis] = p[at]! * (1 - u - v) + p[at + 3]! * u + p[at + 6]! * v;
        }
      }
      return points;
    },
  };
}
