import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  Color,
  CylinderGeometry,
  DataTexture,
  FloatType,
  Group,
  IcosahedronGeometry,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  MathUtils,
  Matrix4,
  Mesh,
  MeshPhysicalMaterial,
  Quaternion,
  RGBAFormat,
  Vector3,
  Vector4,
} from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Baked } from '../data/format';
import { createDepthMaterial, type MaterialPatch, patchMaterial, type Uniforms } from '../engine/materials';
import type { Rng } from '../engine/rng';
import type { SceneContext } from '../types';
import { field } from './fields';

/** Order of the templates; a pair's type is its index here. */
const PAIR_TYPES = ['AT', 'TA', 'GC', 'CG'] as const;
const ATOMS = 41;
const RODS = 49;
const WRAPPED = 147;
const PATH_WIDTH = 256;
/** Pairs drawn with atoms, around the point of the helix that is nearest to the lens. */
const WINDOW = 74;
/** Ångström from the lens at which the last atom has given way to the smooth model. */
const DETAIL_END = 116;
/** World units after which the fog hides everything. */
const VISIBLE = 230;
const SEGMENTS = 3;
const SIDES = 14;
const FORK_SOFTNESS = 2.4;
const BEND = { amplitude: 6, rate: 0.034 } as const;

export interface ChromatinData {
  dna: Baked;
  superhelix: Baked;
  histones: Baked;
  histoneChains: Baked;
}

export interface ChromatinOptions {
  nucleosomes: number;
  /** Turn between neighbours around the fibre axis, radians. */
  curl: number;
  /** Straight part of the linker, ångström. */
  linker: number;
  /** A, T, G, C. */
  baseColors: readonly [Color, Color, Color, Color];
}

/** What the scene animates. All lengths are in ångström and all positions in base pairs. */
export interface ChromatinState {
  /** 0 straight DNA, 1 chromatin fibre. */
  wrap: number;
  /** Pair at the centre of attention. */
  focus: number;
  fork: number;
  /** 0 closed, 1 open. */
  opening: number;
  /** World position of the lens, which decides the level of detail. */
  eye: Vector3;
}

type Instances = Mesh<InstancedBufferGeometry, MeshPhysicalMaterial>;

interface Fibre {
  pairs: number;
  /** Per pair: position, roll; tangent, type. */
  texels: Float32Array;
  cores: { center: Vector3; turn: Quaternion; index: number }[];
}

/**
 * One long double helix that can open locally and wind itself onto histone cores. Every vertex finds its
 * base-pair frame in the vertex shader; the processor only writes a few uniforms.
 */
export class Chromatin {
  readonly root = new Group();
  readonly pairs: number;
  readonly rise: number;
  readonly twist: number;
  #texels: Float32Array;
  #cores: Fibre['cores'];
  #atoms: Instances;
  #rods: Instances;
  #slabs: Instances;
  #tubes: BufferGeometry;
  #sleeve: Mesh<BufferGeometry, MeshPhysicalMaterial>;
  #histones: Instances;
  #anchor: Vector3;
  #uniforms;
  #local = new Vector3();
  #inverse = new Matrix4();

  constructor(
    ctx: SceneContext,
    data: ChromatinData,
    fibre: Fibre,
    parts: { tubes: BufferGeometry },
    options: ChromatinOptions,
  ) {
    const { track, palette } = ctx;
    this.rise = data.dna.meta.rise as number;
    this.twist = MathUtils.degToRad(data.dna.meta.twist as number);
    this.pairs = fibre.pairs;
    this.#texels = fibre.texels;
    this.#cores = fibre.cores;
    const path = track.add(
      new DataTexture(fibre.texels, PATH_WIDTH, fibre.texels.length / 4 / PATH_WIDTH, RGBAFormat, FloatType),
    );
    path.needsUpdate = true;
    const { texture, anchor } = templates(ctx, data.dna);
    this.#anchor = anchor;
    this.#uniforms = {
      uPath: { value: path },
      uTemplates: { value: texture },
      uWrap: { value: 0 },
      uPairs: { value: fibre.pairs },
      uMid: { value: (fibre.pairs - 1) / 2 },
      uFocus: { value: 0 },
      // Centre, half width in pairs, opening per strand in ångström, unwinding per open pair in radians.
      uFork: { value: new Vector4(0, 7, 0, 0) },
      uEye: { value: new Vector3() },
      uFirst: { value: 0 },
      uSlabFirst: { value: 0 },
      uAnchor: { value: anchor },
      uBases: { value: options.baseColors.map((c) => c.clone()) },
      uIce: { value: palette.text.clone().lerp(palette.bond, 0.42) },
      uBond: { value: palette.bond.clone() },
      uCore: { value: palette.protein.clone().multiplyScalar(0.42) },
      uCoreAccent: { value: palette.protein.clone().lerp(palette.genetic, 0.6).multiplyScalar(0.36) },
    } satisfies Uniforms;
    const frame = frameChunk(data.histones.meta.extent as number, this.rise, this.twist);
    const add = (geometry: BufferGeometry, material: MeshPhysicalMaterial, patch: MaterialPatch) => {
      const full = { ...patch, uniforms: this.#uniforms, vertexPars: frame + patch.vertexPars };
      const mesh = new Mesh(geometry, track.add(patchMaterial(material, ctx.uniforms, full)));
      // Vertices are placed by the shader, so three cannot know the bounds.
      mesh.frustumCulled = false;
      mesh.castShadow = mesh.receiveShadow = true;
      mesh.customDepthMaterial = track.add(createDepthMaterial(ctx.uniforms, full));
      this.root.add(mesh);
      return mesh;
    };

    add(parts.tubes, new MeshPhysicalMaterial({ roughness: 0.24, clearcoat: 0.8 }), TUBE);

    // Near the lens the strand turns into a glass sleeve around its atoms.
    const sleeve = track.add(new BufferGeometry());
    sleeve.setIndex(parts.tubes.getIndex());
    copyAttributes(parts.tubes, sleeve);
    this.#sleeve = add(
      sleeve,
      new MeshPhysicalMaterial({ roughness: 0.3, clearcoat: 0.4, transparent: true }),
      SLEEVE,
    );
    this.#sleeve.castShadow = this.#sleeve.receiveShadow = false;
    this.#sleeve.renderOrder = 5;

    this.#tubes = parts.tubes;
    const box = track.add(new InstancedBufferGeometry());
    copyGeometry(roundedSlab(), box);
    box.instanceCount = fibre.pairs * 2;
    // No clear coat: a stack of flat plates would flash like mirrors.
    this.#slabs = add(box, new MeshPhysicalMaterial({ roughness: 0.55 }), SLAB) as Instances;

    // Lost in the shadow of the strands.
    this.#slabs.castShadow = false;

    const ball = track.add(new InstancedBufferGeometry());
    const sphere = new IcosahedronGeometry(1, 3);
    sphere.deleteAttribute('uv');
    copyGeometry(mergeVertices(sphere), ball);
    ball.instanceCount = WINDOW * ATOMS;
    this.#atoms = add(
      ball,
      new MeshPhysicalMaterial({ roughness: 0.26, clearcoat: 0.7, clearcoatRoughness: 0.15 }),
      ATOM,
    ) as Instances;

    const stick = track.add(new InstancedBufferGeometry());
    copyGeometry(new CylinderGeometry(1, 1, 1, 10, 1, true), stick);
    stick.instanceCount = WINDOW * RODS;
    this.#rods = add(stick, new MeshPhysicalMaterial({ roughness: 0.3 }), ROD) as Instances;

    this.#histones = add(
      track.add(histoneGeometry(data, fibre.cores)),
      new MeshPhysicalMaterial({ roughness: 0.42, clearcoat: 0.35, clearcoatRoughness: 0.35 }),
      HISTONE,
    ) as Instances;
    this.#histones.geometry.instanceCount = fibre.cores.length;
  }

  /** The same fibre again for the background: no atoms, no shadows, no memory. */
  copy(): Group {
    const group = new Group();
    for (const child of this.root.children) {
      if (child === this.#atoms || child === this.#rods || child === this.#sleeve) continue;
      const source = child as Mesh;
      const mesh = new Mesh(source.geometry, source.material);
      mesh.frustumCulled = false;
      group.add(mesh);
    }
    return group;
  }

  /** Writes the state. The world matrix of `root` must be current. */
  set(state: ChromatinState): void {
    const u = this.#uniforms;
    u.uWrap.value = state.wrap;
    u.uFocus.value = state.focus;
    u.uFork.value.set(state.fork, 7, state.opening * 8.5, state.opening * this.twist * 0.62);
    u.uEye.value.copy(state.eye);
    this.#local.copy(state.eye).applyMatrix4(this.#inverse.copy(this.root.matrixWorld).invert());
    u.uFirst.value = Math.round(this.#local.y / this.rise + u.uMid.value) - (WINDOW >> 1);
    this.#atoms.visible =
      this.#rods.visible =
      this.#sleeve.visible =
        state.wrap < 0.02 && Math.hypot(this.#local.x, this.#local.z) < DETAIL_END;
    // Of the straight helix only the stretch this side of the fog is drawn; the wound fibre is all in view.
    const reach = state.wrap > 0 ? this.pairs : Math.ceil(VISIBLE / this.root.scale.x / this.rise);
    const first = Math.max(0, Math.round(state.focus) - reach);
    const count = Math.min(this.pairs, Math.round(state.focus) + reach) - first;
    const ring = SIDES * 2 * 6 * SEGMENTS;
    u.uSlabFirst.value = first;
    this.#slabs.geometry.instanceCount = count * 2;
    this.#tubes.setDrawRange(first * ring, count * ring);
    this.#sleeve.geometry.setDrawRange(Math.max(0, u.uFirst.value) * ring, WINDOW * ring);
    this.#histones.visible = state.wrap > 0.2;
  }

  /** Axis point of a pair of the straight helix, in ångström. */
  axisAt(pair: number): number {
    return (pair - this.#uniforms.uMid.value) * this.rise;
  }

  get middle(): number {
    return this.#uniforms.uMid.value;
  }

  /** World points on the strands and cores between two pairs, in the state last set. */
  surfacePoints(n: number, rng: Rng, first: number, last: number): Float32Array {
    this.root.updateWorldMatrix(true, false);
    const out = new Float32Array(n * 3);
    const p = new Vector3();
    const c = new Vector3();
    const x = new Vector3();
    const y = new Vector3();
    const z = new Vector3();
    const wrap = this.#uniforms.uWrap.value;
    const mid = this.#uniforms.uMid.value;
    const { x: ax, y: ay, z: az } = this.#anchor;
    for (let k = 0; k < n; k++) {
      if (wrap > 0.7 && rng.next() < 0.45) {
        const core = rng.pick(this.#cores);
        p.set(rng.gaussian(), rng.gaussian() * 0.8, rng.gaussian())
          .normalize()
          .multiplyScalar(30)
          .applyQuaternion(core.turn)
          .add(core.center);
      } else {
        const i = Math.min(this.pairs - 1, Math.max(0, Math.floor(rng.range(first, last))));
        const at = i * 8;
        const t = this.#texels;
        const line = (i - mid) * this.rise;
        c.set(t[at]! * wrap, line + (t[at + 1]! - line) * wrap, t[at + 2]! * wrap);
        y.set(t[at + 4]! * wrap, 1 + (t[at + 5]! - 1) * wrap, t[at + 6]! * wrap).normalize();
        const roll = this.twist * (i - mid) + t[at + 3]! * wrap;
        basis(y, roll, x, z);
        const side = rng.next() < 0.5 ? -1 : 1;
        // Half on the backbone, half across the bases.
        const across = rng.next() < 0.5 ? 1 : rng.next();
        p.copy(c)
          .addScaledVector(x, ax * across)
          .addScaledVector(y, ay * across * -side)
          .addScaledVector(z, az * across * side);
      }
      p.applyMatrix4(this.root.matrixWorld).toArray(out, k * 3);
    }
    return out;
  }
}

/** Builds the fibre in slices, so the running scene keeps its frame rate. */
export async function createChromatin(
  ctx: SceneContext,
  data: ChromatinData,
  options: ChromatinOptions,
): Promise<Chromatin> {
  const fibre = layFibre(ctx.rng, data, options);
  await ctx.yield();
  const tubes = ctx.track.add(strandGeometry(fibre.pairs, SIDES));
  await ctx.yield();
  return new Chromatin(ctx, data, fibre, { tubes }, options);
}

/** Axes of a base pair: the shortest turn that brings +y to the tangent, then the roll around it. */
function basis(t: Vector3, roll: number, x: Vector3, z: Vector3): void {
  const k = 1 / (1 + t.y);
  const s = Math.sin(roll);
  const c = Math.cos(roll);
  const ux = t.y + k * t.z * t.z;
  const xz = -k * t.x * t.z;
  const wz = t.y + k * t.x * t.x;
  x.set(ux * c - xz * s, -t.x * c + t.z * s, xz * c - wz * s);
  z.set(xz * c + ux * s, -t.z * c - t.x * s, wz * c + xz * s);
}

/** Nucleosomes in their crystal geometry on a helical fibre, joined by linkers that leave along the DNA. */
function layFibre(rng: Rng, data: ChromatinData, options: ChromatinOptions): Fibre {
  const rise = data.dna.meta.rise as number;
  const twist = MathUtils.degToRad(data.dna.meta.twist as number);
  const source = field(data.superhelix, 'pairs');
  const normals = field(data.superhelix, 'normal');
  const tangents = field(data.superhelix, 'tangent');
  const position: number[] = [];
  const tangent: number[] = [];
  const phase: number[] = [];
  const cores: Fibre['cores'] = [];
  const up = new Vector3(0, 1, 0);
  const at = (from: ArrayLike<number>, i: number) => new Vector3().fromArray(from as number[], i * 3);
  const near = (angle: number, wanted: number) =>
    angle + Math.round((wanted - angle) / (2 * Math.PI)) * 2 * Math.PI;
  const x = new Vector3();
  const z = new Vector3();
  const center = new Vector3();
  let angle = 0;
  for (let k = 0; k < options.nucleosomes; k++) {
    const turn = new Quaternion().setFromAxisAngle(up, angle);
    const lean = new Quaternion().setFromAxisAngle(
      new Vector3(rng.gaussian(), 0, rng.gaussian() + 0.01).normalize(),
      rng.range(-0.14, 0.14),
    );
    turn.premultiply(lean);
    const entry = at(source, 0).applyQuaternion(turn);
    const entryTangent = at(tangents, 0).applyQuaternion(turn).normalize();
    if (k > 0) {
      // Straight on from the exit for the length of the linker, then the next core starts.
      const from = new Vector3().fromArray(position, position.length - 3);
      const out = new Vector3().fromArray(tangent, tangent.length - 3);
      const heading = out.clone().add(entryTangent).normalize();
      const to = from.clone().addScaledVector(heading, options.linker * rng.range(0.92, 1.08));
      center.copy(to).sub(entry);
      const reach = from.distanceTo(to);
      const curve = (s: number) => {
        const a = 2 * s ** 3 - 3 * s ** 2 + 1;
        const b = s ** 3 - 2 * s ** 2 + s;
        const c = s ** 3 - s ** 2;
        return new Vector3()
          .addScaledVector(from, a)
          .addScaledVector(out, b * reach)
          .addScaledVector(to, 1 - a)
          .addScaledVector(entryTangent, c * reach);
      };
      const steps = Math.max(2, Math.round(reach / rise));
      const nz = at(normals, 0).applyQuaternion(turn);
      basis(entryTangent, 0, x, z);
      const last = phase.at(-1)!;
      const next = near(Math.atan2(nz.dot(x), nz.dot(z)), last + twist * steps);
      for (let i = 1; i < steps; i++) {
        const s = i / steps;
        curve(s).toArray(position, position.length);
        curve(s + 0.01)
          .sub(curve(s - 0.01))
          .normalize()
          .toArray(tangent, tangent.length);
        phase.push(last + (next - last) * s);
      }
    }
    cores.push({ center: center.clone(), turn, index: position.length / 3 + (WRAPPED - 1) / 2 });
    for (let i = 0; i < WRAPPED; i++) {
      at(source, i).applyQuaternion(turn).add(center).toArray(position, position.length);
      const t = at(tangents, i).applyQuaternion(turn).normalize();
      t.toArray(tangent, tangent.length);
      const n = at(normals, i).applyQuaternion(turn);
      basis(t, 0, x, z);
      const own = Math.atan2(n.dot(x), n.dot(z));
      phase.push(phase.length ? near(own, phase.at(-1)! + twist) : own);
    }
    angle += options.curl + rng.range(-0.06, 0.06);
  }

  const pairs = phase.length;
  const middle = cores
    .reduce((sum, core) => sum.add(core.center), new Vector3())
    .multiplyScalar(1 / cores.length);
  for (const core of cores) core.center.sub(middle);
  const rows = Math.ceil((pairs * 2) / PATH_WIDTH);
  const texels = new Float32Array(PATH_WIDTH * rows * 4);
  const mid = (pairs - 1) / 2;
  const base = phase[Math.round(mid)]!;
  const turns = Math.round(base / (2 * Math.PI)) * 2 * Math.PI;
  for (let i = 0; i < pairs; i++) {
    texels.set(
      [
        position[i * 3]! - middle.x,
        position[i * 3 + 1]! - middle.y,
        position[i * 3 + 2]! - middle.z,
        phase[i]! - turns - twist * (i - mid),
        tangent[i * 3]!,
        tangent[i * 3 + 1]!,
        tangent[i * 3 + 2]!,
        rng.int(4),
      ],
      i * 8,
    );
  }
  return { pairs, texels, cores };
}

/**
 * Atoms and rods of the four pair types in one texture, a row per type and kind:
 * rows 0–3 position and van der Waals radius, 4–7 strand, part and element class,
 * 8–11 rods: atom, atom, pair offset of the second, kind (0 bond, 1 hydrogen bond, -1 none),
 * 12–15 base plates, three texels per strand: inner end and width, outer end, unit normal.
 */
function templates(ctx: SceneContext, dna: Baked): { texture: DataTexture; anchor: Vector3 } {
  const width = Math.max(ATOMS, RODS);
  const texels = new Float32Array(width * 16 * 4);
  const links = dna.meta.links as Record<string, [number, number][]>;
  const anchor = new Vector3();
  let backbone = 0;
  PAIR_TYPES.forEach((key, type) => {
    const position = field(dna, `${key}.position`);
    const element = field(dna, `${key}.element`);
    const bonds = field(dna, `${key}.bonds`);
    const strand = field(dna, `${key}.strand`);
    const part = field(dna, `${key}.part`);
    if (element.length !== ATOMS || bonds.length !== (RODS - 5) * 2)
      throw new Error(`Unexpected ${key} pair`);
    for (let i = 0; i < ATOMS; i++) {
      const [px, py, pz] = [position[i * 3]!, position[i * 3 + 1]!, position[i * 3 + 2]!];
      const vdw = element[i] === 15 ? 1.9 : element[i] === 6 ? 1.7 : 1.55;
      texels.set([px, py, pz, vdw], (type * width + i) * 4);
      const tone = element[i] === 6 ? 0 : element[i] === 7 ? 1 : element[i] === 8 ? 2 : 3;
      texels.set([strand[i]!, part[i]!, tone, 0], ((4 + type) * width + i) * 4);
      if (part[i] !== 2) {
        // Strand 1 is strand 0 turned by half around x, so one anchor serves both.
        const side = strand[i] ? 1 : -1;
        anchor.add(new Vector3(px, py * -side, pz * side));
        backbone++;
      }
    }
    for (const side of [0, 1]) {
      const base = Array.from({ length: ATOMS }, (_, i) => i)
        .filter((i) => strand[i] === side && part[i] === 2)
        .map((i) => new Vector3().fromArray(position as unknown as number[], i * 3));
      plate(base, side ? 1 : -1).forEach((texel, k) =>
        texels.set(texel, ((12 + type) * width + side * 3 + k) * 4),
      );
    }
    const rods: number[][] = [];
    for (let b = 0; b < bonds.length; b += 2) rods.push([bonds[b]!, bonds[b + 1]!, 0, 0]);
    const [up, down] = links[key]!;
    // The P that follows belongs to the next pair, whose type has another atom count on strand 1: see ROD.
    rods.push([up![0], up![1], 1, 0], [down![1], down![0], 1, 0]);
    const hydrogen: number[][] = [];
    for (let i = 0; i < ATOMS; i++) {
      for (let j = i + 1; j < ATOMS; j++) {
        if (strand[i] === strand[j] || part[i] !== 2 || part[j] !== 2) continue;
        if (element[i] === 6 || element[j] === 6) continue;
        const d = Math.hypot(
          position[i * 3]! - position[j * 3]!,
          position[i * 3 + 1]! - position[j * 3 + 1]!,
          position[i * 3 + 2]! - position[j * 3 + 2]!,
        );
        if (d < 3.35) hydrogen.push([i, j, 0, 1, d]);
      }
    }
    hydrogen.sort((a, b) => a[4]! - b[4]!);
    for (let k = 0; k < 3; k++) rods.push(hydrogen[k]?.slice(0, 4) ?? [0, 0, 0, -1]);
    rods.forEach((rod, i) => texels.set(rod, ((8 + type) * width + i) * 4));
  });
  anchor.multiplyScalar(1 / backbone);
  const texture = ctx.track.add(new DataTexture(texels, width, 16, RGBAFormat, FloatType));
  texture.needsUpdate = true;
  return { texture, anchor };
}

/** The flat box around a base: its ends across the helix, its width and its normal. */
function plate(atoms: readonly Vector3[], side: number): number[][] {
  const center = atoms.reduce((sum, p) => sum.add(p), new Vector3()).multiplyScalar(1 / atoms.length);
  // Newton's step towards the direction in which the atoms spread least.
  const normal = new Vector3(0, 1, 0);
  const d = new Vector3();
  const pull = new Vector3();
  for (let step = 0; step < 60; step++) {
    pull.set(0, 0, 0);
    for (const p of atoms) pull.addScaledVector(d.subVectors(p, center), d.dot(normal));
    normal.addScaledVector(pull, -0.02).normalize();
  }
  const along = new Vector3(0, 0, side).addScaledVector(normal, -side * normal.z).normalize();
  const across = new Vector3().crossVectors(normal, along);
  let [near, far, left, right] = [9, -9, 9, -9];
  for (const p of atoms) {
    d.subVectors(p, center);
    near = Math.min(near, d.dot(along));
    far = Math.max(far, d.dot(along));
    left = Math.min(left, d.dot(across));
    right = Math.max(right, d.dot(across));
  }
  center.addScaledVector(across, (left + right) / 2);
  const inner = center.clone().addScaledVector(along, near);
  const outer = center.addScaledVector(along, far);
  return [
    [...inner, right - left],
    [...outer, 0],
    [...normal, 0],
  ];
}

/** Both backbones as tubes: the shader needs only the pair, the strand and the angle. */
function strandGeometry(pairs: number, sides: number): BufferGeometry {
  const rings = (pairs - 1) * SEGMENTS + 1;
  const vertices = rings * sides * 2;
  const position = new Float32Array(vertices * 3);
  const index = new Uint32Array((rings - 1) * sides * 6 * 2);
  const row = sides * 2;
  let v = 0;
  let k = 0;
  // Ring by ring over both strands, so a draw range is a stretch of the double helix.
  for (let ring = 0; ring < rings; ring++) {
    for (let strand = 0; strand < 2; strand++) {
      for (let side = 0; side < sides; side++, v++) {
        position[v * 3] = ring / SEGMENTS;
        position[v * 3 + 1] = strand;
        position[v * 3 + 2] = (side / sides) * Math.PI * 2;
        if (ring === rings - 1) continue;
        const beside = side === sides - 1 ? v - side : v + 1;
        index[k++] = v;
        index[k++] = beside;
        index[k++] = v + row;
        index[k++] = beside;
        index[k++] = beside + row;
        index[k++] = v + row;
      }
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(position, 3));
  // The shader computes the normal, but three reads the attribute.
  geometry.setAttribute('normal', new BufferAttribute(new Int8Array(vertices * 3), 3));
  geometry.setIndex(new BufferAttribute(index, 1));
  return geometry;
}

/** Unit box with soft edges: x and y centred, z from 0 to 1. */
function roundedSlab(): BufferGeometry {
  const geometry = new BoxGeometry(1, 1, 1, 3, 2, 3);
  geometry.deleteAttribute('uv');
  const position = geometry.getAttribute('position');
  const normal = geometry.getAttribute('normal');
  const p = new Vector3();
  const n = new Vector3();
  for (let i = 0; i < position.count; i++) {
    p.fromBufferAttribute(position, i).multiplyScalar(2);
    // A superellipsoid: flat sides, round edges.
    const k = (Math.abs(p.x) ** 8 + Math.abs(p.y) ** 8 + Math.abs(p.z) ** 8) ** (-1 / 8);
    p.multiplyScalar(k);
    n.set(
      Math.sign(p.x) * Math.abs(p.x) ** 7,
      Math.sign(p.y) * Math.abs(p.y) ** 7,
      Math.sign(p.z) * Math.abs(p.z) ** 7,
    );
    n.normalize();
    normal.setXYZ(i, n.x, n.y, n.z);
    position.setXYZ(i, p.x * 0.5, p.y * 0.5, p.z * 0.5 + 0.5);
  }
  return mergeVertices(geometry);
}

function copyGeometry(from: BufferGeometry, to: InstancedBufferGeometry): void {
  to.setIndex(from.getIndex());
  copyAttributes(from, to);
}

function copyAttributes(from: BufferGeometry, to: BufferGeometry): void {
  to.setAttribute('position', from.getAttribute('position'));
  to.setAttribute('normal', from.getAttribute('normal'));
}

function histoneGeometry(data: ChromatinData, cores: Fibre['cores']): InstancedBufferGeometry {
  const { histones, histoneChains } = data;
  const chain = field(histoneChains, 'chain');
  const residue = field(histones, 'residue');
  // Eight chains of four kinds in the order H3, H4, H2A, H2B, twice.
  const tone = new Uint8Array(residue.length);
  for (let i = 0; i < tone.length; i++) tone[i] = ((chain[residue[i]!]! % 4) * 255) / 3;
  const geometry = new InstancedBufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(field(histones, 'position'), 3, true));
  geometry.setAttribute('normal', new BufferAttribute(field(histones, 'normal'), 3, true));
  geometry.setAttribute('aAo', new BufferAttribute(field(histones, 'ao'), 1, true));
  geometry.setAttribute('aTone', new BufferAttribute(tone, 1, true));
  geometry.setIndex(new BufferAttribute(field(histones, 'index'), 1));
  const place = new Float32Array(cores.length * 4);
  const turn = new Float32Array(cores.length * 4);
  cores.forEach((core, i) => {
    core.center.toArray(place, i * 4);
    place[i * 4 + 3] = core.index;
    core.turn.toArray(turn, i * 4);
  });
  geometry.setAttribute('aPlace', new InstancedBufferAttribute(place, 4));
  geometry.setAttribute('aTurn', new InstancedBufferAttribute(turn, 4));
  return geometry;
}

/** Base-pair frames for the vertex shader. `Chromatin.surfacePoints` repeats this without fork and bend. */
function frameChunk(extent: number, rise: number, twist: number): string {
  return /* glsl */ `
#define EXTENT ${extent.toFixed(4)}
#define RISE ${rise.toFixed(4)}
#define TWIST ${twist.toFixed(6)}
#define SOFTNESS ${FORK_SOFTNESS.toFixed(2)}
uniform highp sampler2D uPath;
uniform highp sampler2D uTemplates;
uniform float uWrap;
uniform float uPairs;
uniform float uMid;
uniform float uFocus;
uniform vec4 uFork;
uniform vec3 uEye;
uniform float uFirst;
uniform float uSlabFirst;
uniform vec3 uAnchor;
uniform vec3 uBases[4];
uniform vec3 uIce;
varying vec3 vTint;
varying float vHeat;
vec4 mu_path(int i, int k) {
  i = clamp(i, 0, int(uPairs) - 1);
  return texelFetch(uPath, ivec2((i % ${PATH_WIDTH / 2}) * 2 + k, i / ${PATH_WIDTH / 2}), 0);
}
int mu_type(float i) { return int(mu_path(int(i + 0.5), 1).w + 0.5); }
float mu_logcosh(float x) { x = abs(x); return x + log(1.0 + exp(-2.0 * x)); }
// How far the strands are apart at pair i, 0 to 1.
float mu_open(float i) {
  vec2 x = clamp((i - uFork.x + vec2(uFork.y, -uFork.y)) / SOFTNESS, -12.0, 12.0);
  vec2 h = tanh(x);
  return 0.5 * (h.x - h.y);
}
// Integral of mu_open from the centre: the unwinding adds up along the helix.
float mu_opened(float i) {
  float x = i - uFork.x;
  return 0.5 * SOFTNESS * (mu_logcosh((x + uFork.y) / SOFTNESS) - mu_logcosh((x - uFork.y) / SOFTNESS));
}
vec2 mu_bend(float i) {
  float t = uTime * 0.21;
  return vec2(sin(i * ${BEND.rate} + t), sin(i * ${(BEND.rate * 0.77).toFixed(4)} - t * 0.83 + 1.3));
}
// Centre and axes of pair i, in ångström: x and z in the plane of the pair, z from strand 0 to 1.
void mu_frame(float i, out vec3 c, out mat3 m) {
  int whole = int(floor(i));
  float f = i - float(whole);
  vec4 a = mix(mu_path(whole, 0), mu_path(whole + 1, 0), f);
  vec3 t = mix(mu_path(whole, 1).xyz, mu_path(whole + 1, 1).xyz, f);
  float loose = (1.0 - uWrap) * ${BEND.amplitude.toFixed(1)};
  vec2 bend = (mu_bend(i) - mu_bend(uFocus)) * loose;
  vec2 slope = vec2(cos(i * ${BEND.rate} + uTime * 0.21), cos(i * ${(BEND.rate * 0.77).toFixed(4)} - uTime * 0.1743 + 1.3) * 0.77);
  slope *= loose * ${BEND.rate} / RISE;
  c = mix(vec3(0.0, RISE * (i - uMid), 0.0), a.xyz, uWrap) + vec3(bend.x, 0.0, bend.y);
  t = normalize(mix(vec3(0.0, 1.0, 0.0), t, uWrap) + vec3(slope.x, 0.0, slope.y));
  float roll = TWIST * (i - uMid) + a.w * uWrap - uFork.w * mu_opened(i);
  float k = 1.0 / (1.0 + t.y);
  vec3 u = vec3(t.y + k * t.z * t.z, -t.x, -k * t.x * t.z);
  vec3 w = vec3(-k * t.x * t.z, -t.z, t.y + k * t.x * t.x);
  float s = sin(roll);
  float e = cos(roll);
  m = mat3(u * e - w * s, t, w * e + u * s);
}
// Opens the pair: each strand moves outwards and its free bases sway around the backbone.
vec3 mu_part(vec3 q, float i, float side) {
  float o = mu_open(i) * step(0.001, uFork.z);
  q.z += side * uFork.z * o;
  vec2 hinge = vec2(uAnchor.x, side * (uAnchor.z + uFork.z * o));
  float sway = o * uMotion * (0.16 * sin(uTime * 0.9 + i * 1.7 + side) + 0.1 * sin(uTime * 1.43 + i * 2.9)) * min(uFork.z, 1.0);
  float s = sin(sway);
  float e = cos(sway);
  vec2 d = q.xz - hinge;
  q.xz = hinge + vec2(d.x * e + d.y * s, d.y * e - d.x * s);
  return q;
}
// 1 where atoms are drawn, 0 where the smooth model stands in for them.
float mu_near(vec3 c) {
  float d = distance((modelMatrix * vec4(c, 1.0)).xyz, uEye) / length(modelMatrix[0].xyz);
  return 1.0 - smoothstep(84.0, ${DETAIL_END.toFixed(1)}, d);
}
vec3 mu_strand(float i, float side) {
  vec3 c;
  mat3 m;
  mu_frame(i, c, m);
  return c + m * mu_part(vec3(uAnchor.x, uAnchor.y * -side, uAnchor.z * side), i, side);
}
`;
}

/** Glass-like edge light on a dark stage, stronger where the helix is open. */
const EDGE = /* glsl */ `
float muNdv = clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0);
float muRim = pow(1.0 - muNdv, 3.0);
`;

const TINT: Pick<MaterialPatch, 'fragmentPars' | 'fragmentColor'> = {
  fragmentPars: 'varying vec3 vTint;\nvarying float vHeat;',
  fragmentColor: 'diffuseColor.rgb = vTint;',
};

/** Vertex code of a strand; `radius` may use `near`. */
const tubeDeform = (radius: string) => `
float side = p.y * 2.0 - 1.0;
float i = p.x;
vec3 c;
mat3 m;
mu_frame(i, c, m);
vec3 at = mu_strand(i, side);
vec3 along = normalize(mu_strand(i + 0.3, side) - mu_strand(i - 0.3, side));
vec3 out1 = at - c;
out1 = normalize(out1 - along * dot(out1, along));
vec3 out2 = cross(along, out1);
float angle = p.z;
n = out1 * cos(angle) + out2 * sin(angle);
float near = mu_near(c);
p = at + n * ${radius};
vTint = uIce * (1.0 + 0.5 * uWrap);
vHeat = near;`;

const TUBE: MaterialPatch = {
  ...TINT,
  key: 'chromatin-strand',
  vertexPars: '',
  deform: tubeDeform('1.7 * (1.0 - near)'),
  fragmentColor: 'diffuseColor.rgb = vTint * 0.5;',
  fragmentEmissive: `${EDGE}
totalEmissiveRadiance += vTint * (0.05 + 0.4 * muRim);`,
};

const SLEEVE: MaterialPatch = {
  ...TINT,
  key: 'chromatin-sleeve',
  vertexPars: '',
  deform: tubeDeform('mix(1.7, 2.7, near)'),
  fragmentColor: 'diffuseColor.rgb = vTint * 0.12;',
  fragmentEmissive: `${EDGE}
float muShell = pow(1.0 - muNdv, 1.8);
totalEmissiveRadiance += vTint * 0.42 * muShell;`,
  fragmentEnd: `
// Highlights on glass this close to the lens would flare across the frame.
float muPeak = max(gl_FragColor.r, max(gl_FragColor.g, gl_FragColor.b));
gl_FragColor.rgb /= 1.0 + max(muPeak - 0.35, 0.0) * 1.1;
gl_FragColor.a = clamp(0.05 + 0.6 * muShell + min(muPeak, 0.8), 0.0, 1.0) * smoothstep(0.0, 0.5, vHeat);`,
};

const SLAB: MaterialPatch = {
  ...TINT,
  key: 'chromatin-slab',
  vertexPars: '',
  deform: `
float i = uSlabFirst + float(gl_InstanceID / 2);
int strand = gl_InstanceID % 2;
float side = float(strand) * 2.0 - 1.0;
int type = mu_type(i);
vec3 c;
mat3 m;
mu_frame(i, c, m);
float near = mu_near(c);
int base = type < 2 ? (type + strand) % 2 : 2 + (type + strand) % 2;
vec4 inner = texelFetch(uTemplates, ivec2(strand * 3, type + 12), 0);
vec3 outer = texelFetch(uTemplates, ivec2(strand * 3 + 1, type + 12), 0).xyz;
vec3 flat1 = texelFetch(uTemplates, ivec2(strand * 3 + 2, type + 12), 0).xyz;
// Without its atoms the base is a solid plate that reaches the backbone; with them a thin pane between the rings.
outer = mix(vec3(uAnchor.x * 0.6, uAnchor.y * -side, uAnchor.z * side), outer, near);
vec3 along = outer - inner.xyz;
float len = length(along);
along /= len;
flat1 = normalize(flat1 - along * dot(flat1, along));
vec3 across = cross(flat1, along);
vec3 size = vec3(inner.w * mix(0.8, 0.86, near), mix(1.2, 0.2, near), len);
vec3 q = inner.xyz + across * p.x * size.x + flat1 * p.y * size.y + along * p.z * size.z;
p = c + m * mu_part(q, i, side);
n = normalize(m * (across * n.x / size.x + flat1 * n.y / size.y + along * n.z / size.z));
vTint = mix(uBases[base] * mix(1.0, 0.6, near), uIce * 0.5, 0.25 * uWrap);
vHeat = mu_open(i) * min(uFork.z / 8.0, 1.0);`,
  fragmentEmissive: `${EDGE}
totalEmissiveRadiance += vTint * (0.05 + 0.3 * muRim + 0.5 * vHeat);`,
};

const ATOM: MaterialPatch = {
  ...TINT,
  key: 'chromatin-atom',
  vertexPars: '',
  deform: `
float i = uFirst + float(gl_InstanceID / ${ATOMS});
int atom = gl_InstanceID % ${ATOMS};
int type = mu_type(i);
vec4 place = texelFetch(uTemplates, ivec2(atom, type), 0);
vec3 kind = texelFetch(uTemplates, ivec2(atom, type + 4), 0).xyz;
float side = kind.x * 2.0 - 1.0;
vec3 c;
mat3 m;
mu_frame(i, c, m);
float near = mu_near(c) * step(0.0, i) * step(i, uPairs - 1.0);
n = p;
p = c + m * mu_part(place.xyz, i, side) + p * place.w * (kind.y > 1.5 ? 0.25 : 0.24) * near;
int strand = int(kind.x + 0.5);
int base = type < 2 ? (type + strand) % 2 : 2 + (type + strand) % 2;
if (kind.y > 1.5) {
  // Nitrogen and oxygen are a little paler, so the rings show their chemistry.
  vTint = mix(uBases[base], uIce, kind.z > 0.5 ? 0.38 : 0.0) * (kind.z > 0.5 ? 1.0 : 0.62);
} else {
  vTint = kind.z > 2.5 ? uIce : uIce * (kind.z > 1.5 ? vec3(0.42, 0.55, 0.75) : vec3(0.16, 0.27, 0.42));
}
vHeat = kind.y > 1.5 ? mu_open(i) * min(uFork.z / 8.0, 1.0) : 0.0;`,
  fragmentEmissive: `${EDGE}
totalEmissiveRadiance += vTint * (0.05 + 0.75 * muRim + 0.55 * vHeat);`,
};

const ROD: MaterialPatch = {
  ...TINT,
  key: 'chromatin-rod',
  vertexPars: `
varying vec2 vRod;
vec3 mu_atomAt(int atom, float i, out vec3 kind) {
  int type = mu_type(i);
  vec3 c;
  mat3 m;
  mu_frame(i, c, m);
  kind = texelFetch(uTemplates, ivec2(atom, type + 4), 0).xyz;
  return c + m * mu_part(texelFetch(uTemplates, ivec2(atom, type), 0).xyz, i, kind.x * 2.0 - 1.0);
}`,
  deform: `
float i = uFirst + float(gl_InstanceID / ${RODS});
int number = gl_InstanceID % ${RODS};
int type = mu_type(i);
vec4 rod = texelFetch(uTemplates, ivec2(number, type + 8), 0);
int first = int(rod.x + 0.5);
int second = int(rod.y + 0.5);
if (rod.z > 0.5) {
  // The partner atom of a backbone link sits in the next pair, at the place that pair's own type gives it.
  int next = mu_type(i + 1.0);
  second = int(texelFetch(uTemplates, ivec2(number, next + 8), 0).y + 0.5);
}
vec3 kindA;
vec3 kindB;
vec3 a = mu_atomAt(first, i, kindA);
vec3 b = mu_atomAt(second, i + rod.z, kindB);
vec3 axis = b - a;
float len = max(length(axis), 1e-3);
axis /= len;
vec3 u = normalize(cross(axis, abs(axis.y) < 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0)));
vec3 w = cross(u, axis);
float hydrogen = step(0.5, rod.w);
float o = mu_open(i) * min(uFork.z / 3.0, 1.0);
float near = mu_near(mix(a, b, 0.5)) * step(0.0, i) * step(i, uPairs - 2.0) * step(-0.5, rod.w);
float r = mix(0.26, 0.085 * (1.0 - smoothstep(0.03, 0.2, o)), hydrogen) * near;
n = u * p.x + w * p.z;
float y = p.y + 0.5;
p = a + axis * y * len + n * r;
int strand = int(kindA.x + 0.5);
int base = type < 2 ? (type + strand) % 2 : 2 + (type + strand) % 2;
vTint = kindA.y > 1.5 && kindB.y > 1.5 ? uBases[base] * 0.7 : uIce * vec3(0.3, 0.5, 0.7);
vTint = mix(vTint, uIce, hydrogen);
vHeat = kindA.y > 1.5 ? mu_open(i) * min(uFork.z / 8.0, 1.0) : 0.0;
vRod = vec2(y, hydrogen);`,
  fragmentPars: 'varying vec3 vTint;\nvarying float vHeat;\nvarying vec2 vRod;',
  // Hydrogen bonds are dotted, as in every textbook.
  fragmentColor: `
if (vRod.y > 0.5 && abs(fract(vRod.x * 4.0) - 0.5) > 0.27) discard;
diffuseColor.rgb = vTint;`,
  fragmentEmissive: `${EDGE}
totalEmissiveRadiance += vTint * (0.12 + 0.6 * muRim + 0.5 * vHeat + 0.55 * vRod.y);`,
};

const HISTONE: MaterialPatch = {
  key: 'chromatin-core',
  vertexPars: `
attribute float aAo;
attribute float aTone;
attribute vec4 aPlace;
attribute vec4 aTurn;
varying float vAo;
varying float vTone;
vec3 mu_rotate(vec3 v, vec4 q) { return v + 2.0 * cross(q.xyz, cross(q.xyz, v) + q.w * v); }`,
  deform: `
// The loops of DNA widen as they wind; the core grows inside and never touches them.
float grow = clamp(uWrap * 1.31 - 0.31, 0.0, 1.0);
vec3 at = mix(vec3(0.0, RISE * (aPlace.w - uMid), 0.0), aPlace.xyz, uWrap);
p = at + mu_rotate(p * EXTENT * grow, aTurn);
n = mu_rotate(n, aTurn);
vAo = aAo;
vTone = aTone;`,
  fragmentPars: `
varying float vAo;
varying float vTone;
uniform vec3 uCore;
uniform vec3 uCoreAccent;`,
  fragmentColor: `
diffuseColor.rgb = mix(uCore, uCoreAccent, vTone);
diffuseColor.rgb *= mix(diffuseColor.rgb * 0.35 + 0.02, vec3(1.0), vAo * vAo);`,
  fragmentEmissive: `${EDGE}
totalEmissiveRadiance += diffuseColor.rgb * (0.05 + 0.8 * muRim * vAo);`,
  fragmentEnd: 'gl_FragColor.rgb *= mix(0.55, 1.0, vAo);',
};
