import {
  Color,
  CylinderGeometry,
  DataTexture,
  DynamicDrawUsage,
  FloatType,
  Group,
  IcosahedronGeometry,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Mesh,
  MeshPhysicalMaterial,
  RGBAFormat,
  Vector3,
} from 'three';
import { element as elementOf } from '../data/elements';
import type { Baked } from '../data/format';
import { createDepthMaterial, type MaterialPatch, patchMaterial } from '../engine/materials';
import type { Rng } from '../engine/rng';
import type { SceneContext } from '../types';
import { field } from './fields';

export interface MoleculeData {
  /** Ångström, xyz packed. */
  position: ArrayLike<number>;
  element: ArrayLike<number>;
  /** Atom index pairs. */
  bonds: ArrayLike<number>;
  /** 1, 2, 3, or 4 for aromatic. */
  order: ArrayLike<number>;
}

export type MoleculeStyle = 'glass' | 'ball-stick' | 'space-fill';

export interface MoleculeOptions {
  style?: MoleculeStyle;
  /** World units per ångström. */
  scale?: number;
  /** Sphere subdivision; 10 for a hero close to the camera, 3 for thousands of atoms. */
  detail?: number;
  /** Cost of refraction is one extra scene pass, so only hero molecules use it. */
  refraction?: boolean;
  shadows?: boolean;
  /** Replaces CPK colours. */
  color?: (atom: number, out: Color) => void;
}

/** Atom radius = van der Waals radius × `atom`; bond radius in ångström. */
const STYLES: Record<MoleculeStyle, { atom: number; bond: number; glass: number }> = {
  glass: { atom: 0.42, bond: 0.075, glass: 1 },
  'ball-stick': { atom: 0.24, bond: 0.12, glass: 0 },
  'space-fill': { atom: 0.98, bond: 0.05, glass: 0 },
};
const TEXTURE_WIDTH = 256;

const FETCH = /* glsl */ `
uniform highp sampler2D uAtoms;
uniform float uVibration;
vec3 mu_atom(float index) {
  int i = int(index + 0.5);
  vec3 c = texelFetch(uAtoms, ivec2(i % ${TEXTURE_WIDTH}, i / ${TEXTURE_WIDTH}), 0).xyz;
  // Three incommensurate modes per atom: thermal motion, not a loop.
  vec3 k = fract(vec3(index) * vec3(0.7548, 0.5698, 0.3247)) * 6.2831853;
  vec3 v = sin(uTime * vec3(2.1, 1.7, 2.6) + k) + sin(uTime * vec3(3.7, 4.3, 3.1) + k.yzx) * 0.5 + sin(uTime * 0.9 + k.zxy);
  return c + v * uVibration * uMotion * 0.4;
}
uniform float uGrow;
float mu_grow(float order) { return smoothstep(order * 0.7, order * 0.7 + 0.3, uGrow); }
`;

/** Atoms and bonds of one molecule, drawn in two calls. Styles are uniforms, so they can blend. */
export class Molecule {
  readonly root = new Group();
  readonly atomCount: number;
  readonly bondCount: number;
  /** Largest atom distance from the origin, in world units. */
  readonly radius: number;
  readonly atomMaterial: MeshPhysicalMaterial;
  readonly bondMaterial: MeshPhysicalMaterial;
  #scale: number;
  #positions: Float32Array;
  #texture: DataTexture;
  #radii: Float32Array;
  #state: InstancedBufferAttribute;
  #atoms: InstancedBufferAttribute;
  #rods: number[][];
  #refraction: boolean;
  #uniforms = {
    uAtoms: { value: null as DataTexture | null },
    uVibration: { value: 0.04 },
    uGrow: { value: 1 },
    uAtomScale: { value: 1 },
    uBondRadius: { value: 0.1 },
    uGlass: { value: 1 },
    uHeat: { value: new Color() },
    uCore: { value: 0 },
  };

  constructor(ctx: SceneContext, data: MoleculeData, options: MoleculeOptions = {}) {
    const { track, uniforms, palette } = ctx;
    const count = data.element.length;
    this.atomCount = count;
    this.bondCount = data.bonds.length / 2;
    this.#scale = options.scale ?? 1;
    this.#refraction = options.refraction ?? false;
    this.root.scale.setScalar(this.#scale);
    this.#uniforms.uHeat.value.copy(palette.reaction);

    const height = Math.ceil(count / TEXTURE_WIDTH);
    const texels = new Float32Array(TEXTURE_WIDTH * height * 4);
    this.#positions = Float32Array.from(data.position);
    this.#texture = track.add(new DataTexture(texels, TEXTURE_WIDTH, height, RGBAFormat, FloatType));
    this.#uniforms.uAtoms.value = this.#texture;
    this.#writePositions();

    const color = new Color();
    const colors = new Float32Array(count * 3);
    const atoms = new Float32Array(count * 3);
    this.#radii = new Float32Array(count);
    let radius = 0;
    for (let i = 0; i < count; i++) {
      const element = elementOf(data.element[i]!);
      this.#radii[i] = element.vdw;
      if (options.color) options.color(i, color);
      else color.set(element.color);
      color.toArray(colors, i * 3);
      atoms.set([i, element.vdw, i / Math.max(1, count - 1)], i * 3);
      radius = Math.max(
        radius,
        Math.hypot(data.position[i * 3]!, data.position[i * 3 + 1]!, data.position[i * 3 + 2]!) +
          element.vdw * 0.4,
      );
    }
    this.radius = radius * this.#scale;

    const shared = { ...this.#uniforms };
    const atomPatch: MaterialPatch = {
      key: `atom-${this.#refraction}`,
      uniforms: shared,
      vertexPars: `${FETCH}
attribute vec3 aAtom;
uniform float uAtomScale;`,
      deform: `p = mu_atom(aAtom.x) + position * aAtom.y * uAtomScale * mu_grow(aAtom.z);
n = position;`,
      fragmentPars: 'uniform float uGlass;\nuniform float uCore;',
      fragmentEmissive: `
vec3 muV = normalize(vViewPosition);
float muNdv = clamp(dot(normal, muV), 0.0, 1.0);
float muRim = pow(1.0 - muNdv, 3.0);
// Glass on a dark stage needs light of its own: a tinted edge and a soft luminous heart.
totalEmissiveRadiance += diffuseColor.rgb * (muRim * mix(0.25, 0.9, uGlass) + uGlass * (0.10 + 0.55 * pow(muNdv, 7.0)) + uCore);`,
    };
    const sphere = new IcosahedronGeometry(1, options.detail ?? 10);
    const atomGeometry = track.add(new InstancedBufferGeometry());
    atomGeometry.setAttribute('position', sphere.getAttribute('position'));
    atomGeometry.setAttribute('normal', sphere.getAttribute('normal'));
    atomGeometry.setAttribute('color', new InstancedBufferAttribute(colors, 3));
    this.#atoms = new InstancedBufferAttribute(atoms, 3);
    atomGeometry.setAttribute('aAtom', this.#atoms);
    atomGeometry.instanceCount = count;
    this.atomMaterial = track.add(
      patchMaterial(
        new MeshPhysicalMaterial({
          vertexColors: true,
          roughness: 0.22,
          clearcoat: 0.6,
          clearcoatRoughness: 0.12,
          ior: 1.35,
          thickness: 0.6,
          transmission: this.#refraction ? 1 : 0,
        }),
        uniforms,
        atomPatch,
      ),
    );
    const atomMesh = new Mesh(atomGeometry, this.atomMaterial);

    // One rod per single bond; two for double and aromatic, three for triple.
    const neighbours: number[][] = Array.from({ length: count }, () => []);
    for (let b = 0; b < this.bondCount; b++) {
      const i = data.bonds[b * 2]!;
      const j = data.bonds[b * 2 + 1]!;
      neighbours[i]!.push(j);
      neighbours[j]!.push(i);
    }
    const ends: number[] = [];
    const offsets: number[] = [];
    const at = (i: number, out: Vector3) => out.fromArray(this.#positions, i * 3);
    const a = new Vector3();
    const b = new Vector3();
    const side = new Vector3();
    const other = new Vector3();
    this.#rods = Array.from({ length: this.bondCount }, () => []);
    for (let bond = 0; bond < this.bondCount; bond++) {
      const i = data.bonds[bond * 2]!;
      const j = data.bonds[bond * 2 + 1]!;
      const order = data.order[bond] ?? 1;
      at(i, a);
      at(j, b);
      const axis = b.clone().sub(a).normalize();
      side.set(0, 0, 0);
      for (const [from, base] of [
        [i, a],
        [j, b],
      ] as const) {
        for (const k of neighbours[from]!)
          if (k !== i && k !== j) side.add(at(k, other).sub(base).normalize());
      }
      side.addScaledVector(axis, -side.dot(axis));
      if (side.lengthSq() < 1e-4) side.set(axis.y, -axis.x, 0.3).addScaledVector(axis, -side.dot(axis));
      side.normalize();
      const rods: [number, number][] =
        order === 2
          ? [
              [-0.13, 0.72],
              [0.13, 0.72],
            ]
          : order === 3
            ? [
                [-0.2, 0.6],
                [0, 0.6],
                [0.2, 0.6],
              ]
            : order === 4
              ? [
                  [0, 1],
                  [0.26, 0.45],
                ]
              : [[0, 1]];
      for (const [shift, width] of rods) {
        this.#rods[bond]!.push(ends.length / 4);
        ends.push(i, j, width, Math.max(i, j) / Math.max(1, count - 1));
        offsets.push(side.x * shift, side.y * shift, side.z * shift);
      }
    }
    const rodCount = ends.length / 4;
    const state = new Float32Array(rodCount * 2);
    for (let i = 0; i < rodCount; i++) state[i * 2] = 1;
    this.#state = new InstancedBufferAttribute(state, 2);
    this.#state.setUsage(DynamicDrawUsage);

    const bondPatch: MaterialPatch = {
      key: 'bond',
      uniforms: shared,
      vertexPars: `${FETCH}
attribute vec4 aEnds;
attribute vec3 aShift;
attribute vec2 aState;
uniform float uBondRadius;
varying vec2 vState;
varying float vAlong;`,
      deform: `
vec3 a = mu_atom(aEnds.x) + aShift;
vec3 b = mu_atom(aEnds.y) + aShift;
vec3 axis = b - a;
float len = max(length(axis), 1e-4);
axis /= len;
vec3 u = normalize(cross(axis, abs(axis.y) < 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0)));
vec3 w = cross(axis, u);
// A weakening bond thins from the middle.
float neck = mix(1.0, aState.x, 1.0 - 0.55 * abs(position.y) * 2.0);
float r = uBondRadius * aEnds.z * neck * mu_grow(aEnds.w) * step(0.01, aState.x);
n = u * position.x + w * position.z;
p = a + axis * (position.y + 0.5) * len + n * r;
vState = aState;
vAlong = position.y;`,
      fragmentPars: 'varying vec2 vState;\nvarying float vAlong;\nuniform vec3 uHeat;',
      fragmentEmissive: `
vec3 muHot = mix(totalEmissiveRadiance, uHeat * 2.2, vState.y);
float muEdge = pow(1.0 - clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0), 2.0);
totalEmissiveRadiance = muHot * (0.55 + 0.9 * muEdge);`,
    };
    const rod = new CylinderGeometry(1, 1, 1, options.detail && options.detail < 5 ? 8 : 20, 4, true);
    const bondGeometry = track.add(new InstancedBufferGeometry());
    bondGeometry.setIndex(rod.getIndex());
    bondGeometry.setAttribute('position', rod.getAttribute('position'));
    bondGeometry.setAttribute('normal', rod.getAttribute('normal'));
    bondGeometry.setAttribute('aEnds', new InstancedBufferAttribute(new Float32Array(ends), 4));
    bondGeometry.setAttribute('aShift', new InstancedBufferAttribute(new Float32Array(offsets), 3));
    bondGeometry.setAttribute('aState', this.#state);
    bondGeometry.instanceCount = rodCount;
    this.bondMaterial = track.add(
      patchMaterial(
        new MeshPhysicalMaterial({
          color: palette.bond.clone().multiplyScalar(0.35),
          emissive: palette.bond.clone().multiplyScalar(0.55),
          roughness: 0.3,
        }),
        uniforms,
        bondPatch,
      ),
    );
    const bondMesh = new Mesh(bondGeometry, this.bondMaterial);

    for (const [mesh, patch] of [
      [atomMesh, atomPatch],
      [bondMesh, bondPatch],
    ] as const) {
      // Positions live in a texture, so three cannot know the bounds.
      mesh.frustumCulled = false;
      if (options.shadows ?? true) {
        mesh.castShadow = mesh.receiveShadow = true;
        mesh.customDepthMaterial = track.add(createDepthMaterial(uniforms, patch));
      }
      this.root.add(mesh);
    }
    const style = options.style ?? 'ball-stick';
    this.morph(style, style, 0);
  }

  /** Blends two styles. */
  morph(from: MoleculeStyle, to: MoleculeStyle, k: number): void {
    const a = STYLES[from];
    const b = STYLES[to];
    const glass = a.glass + (b.glass - a.glass) * k;
    this.#uniforms.uAtomScale.value = a.atom + (b.atom - a.atom) * k;
    this.#uniforms.uBondRadius.value = a.bond + (b.bond - a.bond) * k;
    this.#uniforms.uGlass.value = glass;
    // Never exactly 0: that would switch the shader program.
    if (this.#refraction) this.atomMaterial.transmission = Math.max(0.001, glass);
    this.atomMaterial.roughness = 0.34 - 0.28 * glass;
  }

  /** 0 hides the molecule, 1 shows it; atoms appear in chain order. */
  set grow(value: number) {
    this.#uniforms.uGrow.value = value;
    this.root.visible = value > 0.001;
  }

  /** Extra self-light of the atoms. */
  set glow(value: number) {
    this.#uniforms.uCore.value = value;
  }

  /** Amplitude of thermal motion in ångström. */
  set vibration(value: number) {
    this.#uniforms.uVibration.value = value;
  }

  /** Moves the atoms. `xyz` is in ångström, like the source data. */
  setPositions(xyz: ArrayLike<number>): void {
    this.#positions.set(xyz);
    this.#writePositions();
  }

  /** `strength` 0..1 is bond thickness, `heat` 0..1 blends its light to the reaction colour. */
  setBond(bond: number, strength: number, heat: number): void {
    for (const rod of this.#rods[bond]!) this.#state.setXY(rod, strength, heat);
    this.#state.needsUpdate = true;
  }

  /** Scales one atom's sphere: an atom that loses its outer electrons shrinks. */
  setAtomSize(atom: number, factor: number): void {
    this.#atoms.setY(atom, this.#radii[atom]! * factor);
    this.#atoms.needsUpdate = true;
  }

  /** Points on the atoms' spheres in the parent's space. */
  surfacePoints(n: number, rng: Rng): Float32Array {
    const out = new Float32Array(n * 3);
    const point = new Vector3();
    this.root.updateMatrix();
    for (let i = 0; i < n; i++) {
      const atom = rng.int(this.atomCount);
      randomDirection(rng, point).multiplyScalar(this.#radii[atom]! * this.#uniforms.uAtomScale.value);
      point.x += this.#positions[atom * 3]!;
      point.y += this.#positions[atom * 3 + 1]!;
      point.z += this.#positions[atom * 3 + 2]!;
      point.applyMatrix4(this.root.matrix).toArray(out, i * 3);
    }
    return out;
  }

  #writePositions(): void {
    const texels = this.#texture.image.data as unknown as Float32Array;
    for (let i = 0; i < this.atomCount; i++) {
      texels[i * 4] = this.#positions[i * 3]!;
      texels[i * 4 + 1] = this.#positions[i * 3 + 1]!;
      texels[i * 4 + 2] = this.#positions[i * 3 + 2]!;
    }
    this.#texture.needsUpdate = true;
  }
}

export function randomDirection(rng: Rng, out: Vector3): Vector3 {
  const z = rng.range(-1, 1);
  const angle = rng.range(0, Math.PI * 2);
  const r = Math.sqrt(1 - z * z);
  return out.set(r * Math.cos(angle), r * Math.sin(angle), z);
}

export function createMolecule(ctx: SceneContext, data: MoleculeData, options?: MoleculeOptions): Molecule {
  return new Molecule(ctx, data, options);
}

/** One entry of `molecules.mub`, for example `caffeine`. */
export async function loadMolecule(ctx: SceneContext, key: string): Promise<MoleculeData> {
  const baked = await ctx.assets.load('molecules');
  return {
    position: field(baked, `${key}.position`),
    element: field(baked, `${key}.element`),
    bonds: field(baked, `${key}.bonds`),
    order: field(baked, `${key}.order`),
  };
}

/** All atoms of a baked protein. Bond orders are not known, so every bond is single. */
export function proteinAtoms(protein: Baked): MoleculeData {
  const bonds = field(protein, 'bonds');
  return {
    position: field(protein, 'atomPos'),
    element: field(protein, 'atomElement'),
    bonds,
    order: new Uint8Array(bonds.length / 2).fill(1),
  };
}
