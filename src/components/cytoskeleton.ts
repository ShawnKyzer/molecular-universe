import { BufferAttribute, BufferGeometry, Color, type Mesh, Matrix4, Quaternion, Vector3 } from 'three';
import type { SceneContext } from '../types';
import { ball, createInstances, Places, withPaint } from './organic';

/** Centre line with evenly spaced points and frames that do not twist. */
export class Rail {
  readonly length: number;
  readonly count: number;
  readonly #points: Float32Array;
  readonly #sides: Float32Array;

  constructor(
    at: (k: number, out: Vector3) => Vector3,
    readonly step: number,
  ) {
    const fine: number[] = [];
    const lengths: number[] = [];
    const p = new Vector3();
    const q = new Vector3();
    let total = 0;
    const samples = 160;
    for (let i = 0; i <= samples; i++) {
      at(i / samples, p);
      if (i > 0) total += p.distanceTo(q);
      q.copy(p);
      fine.push(p.x, p.y, p.z);
      lengths.push(total);
    }
    this.length = total;
    this.count = Math.floor(total / step) + 1;
    this.#points = new Float32Array(this.count * 3);
    this.#sides = new Float32Array(this.count * 3);
    let i = 0;
    for (let n = 0; n < this.count; n++) {
      while (i < samples - 1 && lengths[i + 1]! < n * step) i++;
      const k = (n * step - lengths[i]!) / (lengths[i + 1]! - lengths[i]!);
      p.fromArray(fine, i * 3)
        .lerp(q.fromArray(fine, i * 3 + 3), k)
        .toArray(this.#points, n * 3);
    }
    const t = new Vector3();
    const u = new Vector3(0.3, 1, 0.1);
    for (let n = 0; n < this.count; n++) {
      this.tangent(n, t);
      u.addScaledVector(t, -u.dot(t))
        .normalize()
        .toArray(this.#sides, n * 3);
    }
  }

  point(n: number, out: Vector3): Vector3 {
    return out.fromArray(this.#points, n * 3);
  }

  tangent(n: number, out: Vector3): Vector3 {
    const a = Math.max(0, n - 1) * 3;
    const b = Math.min(this.count - 1, n + 1) * 3;
    const p = this.#points;
    return out.set(p[b]! - p[a]!, p[b + 1]! - p[a + 1]!, p[b + 2]! - p[a + 2]!).normalize();
  }

  /** Point `along` the rail, moved `out` units off the axis on the side `angle`; writes the local frame. */
  frame(along: number, angle: number, off: number, position: Vector3, turn: Quaternion): void {
    const x = Math.min(this.count - 1.001, Math.max(0, along / this.step));
    const n = Math.floor(x);
    const p = this.#points;
    const s = this.#sides;
    const k = x - n;
    const at = n * 3;
    this.tangent(n, T)
      .lerp(this.tangent(n + 1, W), k)
      .normalize();
    U.fromArray(s, at).lerp(W.fromArray(s, at + 3), k);
    U.addScaledVector(T, -U.dot(T)).normalize();
    W.crossVectors(T, U);
    N.copy(U).multiplyScalar(Math.cos(angle)).addScaledVector(W, Math.sin(angle));
    position
      .set(
        p[at]! + (p[at + 3]! - p[at]!) * k,
        p[at + 1]! + (p[at + 4]! - p[at + 1]!) * k,
        p[at + 2]! + (p[at + 5]! - p[at + 2]!) * k,
      )
      .addScaledVector(N, off);
    // y points away from the axis, z along it.
    U.crossVectors(N, T);
    turn.setFromRotationMatrix(M.makeBasis(U, N, T));
  }
}

const T = new Vector3();
const U = new Vector3();
const W = new Vector3();
const N = new Vector3();
const M = new Matrix4();
const PROTOFILAMENTS = 13;

/** Length of one tubulin dimer for a microtubule of radius 1: 8 nm against 12.5 nm. */
export const DIMER = 0.66;

/**
 * One dimer layer of a microtubule of radius 1 along z. Thirteen protofilaments; every turn climbs three
 * monomers, which is why a real microtubule has a seam.
 */
function dimerRing(ctx: SceneContext, detail: number): BufferGeometry {
  const around = PROTOFILAMENTS * (detail + 2);
  const along = detail * 2 + 2;
  const monomer = DIMER / 2;
  const surface = (i: number, j: number, out: Vector3) => {
    const pf = (i / around) * PROTOFILAMENTS;
    const s = (j / along) * 2;
    const a = (pf - Math.floor(pf + 1e-6)) * 2 - 1;
    const b = (s - Math.floor(s + 1e-6)) * 2 - 1;
    // Rounded bumps with deep creases between protofilaments and shallow ones along them.
    const bump =
      Math.sqrt(Math.max(0, 1 - a * a * 0.92)) * (0.55 + 0.45 * Math.sqrt(Math.max(0, 1 - b * b * 0.9)));
    const angle = (i / around) * Math.PI * 2;
    const r = 0.78 + 0.22 * bump;
    return out.set(r * Math.cos(angle), r * Math.sin(angle), s * monomer + (3 * monomer * i) / around);
  };
  const p = new Vector3();
  const du = new Vector3();
  const dv = new Vector3();
  const position: number[] = [];
  const normal: number[] = [];
  const depth: number[] = [];
  const index: number[] = [];
  for (let j = 0; j <= along; j++) {
    for (let i = 0; i <= around; i++) {
      surface(i, j, p);
      position.push(p.x, p.y, p.z);
      depth.push(Math.hypot(p.x, p.y));
      const h = 0.35;
      du.copy(surface(i + h, j, dv)).sub(surface(i - h, j, dv));
      const up = surface(i, j + h, new Vector3());
      dv.copy(up.sub(surface(i, j - h, dv)));
      du.cross(dv).normalize();
      normal.push(du.x, du.y, du.z);
      if (i < around && j < along) {
        const v = j * (around + 1) + i;
        index.push(v, v + 1, v + around + 1, v + 1, v + around + 2, v + around + 1);
      }
    }
  }
  const geometry = ctx.track.add(new BufferGeometry());
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(position), 3));
  geometry.setAttribute('normal', new BufferAttribute(new Float32Array(normal), 3));
  geometry.setIndex(index);
  return withPaint(geometry, (i, _p, out) => {
    out[0] = Math.min(1, Math.max(0.1, (depth[i]! - 0.8) / 0.17));
    // The two halves of the dimer differ slightly in tone.
    out[1] = Math.floor(i / (around + 1)) < along / 2 ? 0 : 1;
  });
}

/** Microtubules along `rails`, whose step must be `DIMER * radius`; `detail` 1 is enough far away. One mesh per rail, so each is culled. */
export function createMicrotubules(
  ctx: SceneContext,
  rails: readonly Rail[],
  options: { radius: number; color: Color; second: Color; edge: Color; detail?: number },
): Mesh[] {
  const ring = dimerRing(ctx, options.detail ?? 4);
  const p = new Vector3();
  const q = new Quaternion();
  return rails.map((rail) => {
    const places = new Places();
    for (let n = 0; n < rail.count; n++) {
      rail.frame(n * rail.step, 0, 0, p, q);
      places.add(p, options.radius, q, WHITE, 0);
    }
    return createInstances(ctx, ring, places, {
      color: options.color,
      second: options.second,
      edge: options.edge,
      glow: options.color,
      glowStrength: 0.12,
      gloss: 0.45,
    });
  });
}

/** Actin: two strands of globular monomers wound around each other. The rail step is the monomer rise. */
export function createActin(
  ctx: SceneContext,
  rails: readonly Rail[],
  options: { radius: number; color: Color; edge: Color },
): Mesh {
  const places = new Places();
  const p = new Vector3();
  const q = new Quaternion();
  for (const rail of rails) {
    for (let n = 0; n < rail.count; n++) {
      // 13 monomers for six turns.
      rail.frame(n * rail.step, n * (166.2 / 180) * Math.PI, options.radius * 0.62, p, q);
      places.add(p, options.radius, q, WHITE, 0);
    }
  }
  return createInstances(ctx, ball(ctx, 2), places, {
    color: options.color,
    edge: options.edge,
    gloss: 0.35,
    surface: 'ao = 0.8;',
  });
}

const WHITE = new Color(1, 1, 1);
