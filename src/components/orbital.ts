import {
  BackSide,
  BoxGeometry,
  type Color,
  Data3DTexture,
  LinearFilter,
  Mesh,
  RedFormat,
  RepeatWrapping,
  type ShaderMaterial,
  Vector3,
  Vector4,
} from 'three';
import { createShaderMaterial, type Uniforms } from '../engine/materials';
import { Rng } from '../engine/rng';
import fragmentShader from '../shaders/orbital.frag.glsl?raw';
import vertexShader from '../shaders/orbital.vert.glsl?raw';
import type { SceneContext } from '../types';

/**
 * Quantum numbers of a real hydrogen orbital, 1 <= n <= 4, l < n, |m| <= l. The z axis is the axis of
 * quantisation. For l = 1, m = -1, 0, 1 is y, z, x. For l = 2, m = -2..2 is xy, yz, z², xz, x²-y².
 * For l = 3, m = -3..3 is y(3x²-y²), xyz, yz², z³, xz², z(x²-y²), x(x²-3y²).
 */
export interface OrbitalState {
  n: number;
  l: number;
  m: number;
}

/**
 * psi = exp(-|p| / 2) · L(|p|) · A(p) with p = 2r / n in Bohr radii. A is a homogeneous polynomial of
 * degree l. The shader and `orbitalDensity` evaluate the same six vectors:
 * 0: 1, x, y, z   1: x², y², z², xyz   2: yz, zx, xy   3: x³, y³, z³   4: x²y, y²z, z²x   5: x²z, y²x, z²y
 */
interface Wave {
  angular: Float64Array;
  /** Coefficients of the Laguerre polynomial L, including the radial normalisation. */
  radial: [number, number, number, number];
  /** |p| of the sphere that holds the share `ENCLOSED` of the electron. */
  edge: number;
  /** Square root of the mean density the electron sees; it evens out compact and wide orbitals. */
  typical: number;
}

const ENCLOSED = 0.97;

/** [index into `angular`, factor] of each real spherical harmonic, by l and then m + l. */
const HARMONICS: [index: number, factor: number][][][] = [
  [[[0, Math.sqrt(1 / 4)]]],
  [[[2, Math.sqrt(3 / 4)]], [[3, Math.sqrt(3 / 4)]], [[1, Math.sqrt(3 / 4)]]],
  [
    [[10, Math.sqrt(15 / 4)]],
    [[8, Math.sqrt(15 / 4)]],
    terms(Math.sqrt(5 / 16), [6, 2], [4, -1], [5, -1]),
    [[9, Math.sqrt(15 / 4)]],
    terms(Math.sqrt(15 / 16), [4, 1], [5, -1]),
  ],
  [
    terms(Math.sqrt(35 / 32), [16, 3], [13, -1]),
    [[7, Math.sqrt(105 / 4)]],
    terms(Math.sqrt(21 / 32), [22, 4], [16, -1], [13, -1]),
    terms(Math.sqrt(7 / 16), [14, 2], [20, -3], [17, -3]),
    terms(Math.sqrt(21 / 32), [18, 4], [12, -1], [21, -1]),
    terms(Math.sqrt(105 / 16), [20, 1], [17, -1]),
    terms(Math.sqrt(35 / 32), [12, 1], [21, -3]),
  ],
];

function terms(factor: number, ...list: [number, number][]): [number, number][] {
  return list.map(([index, value]) => [index, value * factor]);
}

const FACTORIAL = [1, 1, 2, 6, 24, 120, 720, 5040];
const waves = new Map<number, Wave>();

function waveOf(n: number, l: number, m: number): Wave {
  const key = n * 100 + l * 10 + m + l;
  const known = waves.get(key);
  if (known) return known;
  const harmonic = HARMONICS[l]?.[m + l];
  if (!harmonic || !Number.isInteger(n) || n <= l || n > 4) {
    throw new RangeError(`No orbital with n=${n}, l=${l}, m=${m}`);
  }
  const angular = new Float64Array(24);
  for (const [index, factor] of harmonic) angular[index] = factor / Math.sqrt(Math.PI);
  const degree = n - l - 1;
  const top = n + l;
  const norm = Math.sqrt(((2 / n) ** 3 * FACTORIAL[degree]!) / (2 * n * FACTORIAL[top]!));
  const radial: Wave['radial'] = [0, 0, 0, 0];
  for (let i = 0; i <= degree; i++) {
    const binomial = FACTORIAL[top]! / (FACTORIAL[degree - i]! * FACTORIAL[2 * l + 1 + i]!);
    radial[i] = (norm * (i % 2 ? -1 : 1) * binomial) / FACTORIAL[i]!;
  }

  // Radial integrals over q = |p|, whose step cancels out of both results.
  const step = 0.02;
  const shells: number[] = [];
  let total = 0;
  let square = 0;
  for (let q = step / 2; q < 60; q += step) {
    const value = (Math.exp(-q / 2) * laguerre(radial, q) * q ** l) ** 2;
    const shell = value * q * q;
    total += shell;
    square += shell * value;
    shells.push(shell);
  }
  let inside = 0;
  const edge = shells.findIndex((shell) => (inside += shell) >= total * ENCLOSED) * step;
  const wave = { angular, radial, edge, typical: Math.sqrt(square / total / (4 * Math.PI)) };
  waves.set(key, wave);
  return wave;
}

function angularPart(a: Float64Array, x: number, y: number, z: number): number {
  return (
    a[0]! +
    (a[1]! + a[4]! * x + a[12]! * x * x) * x +
    (a[2]! + a[5]! * y + a[13]! * y * y) * y +
    (a[3]! + a[6]! * z + a[14]! * z * z) * z +
    a[7]! * x * y * z +
    a[8]! * y * z +
    a[9]! * z * x +
    a[10]! * x * y +
    (a[16]! * y + a[20]! * z) * x * x +
    (a[17]! * z + a[21]! * x) * y * y +
    (a[18]! * x + a[22]! * y) * z * z
  );
}

const laguerre = ([a, b, c, d]: Wave['radial'], q: number) => a + q * (b + q * (c + q * d));

/** Probability density |psi|² per cubic Bohr radius at a point given in Bohr radii. */
export function orbitalDensity(n: number, l: number, m: number, x: number, y: number, z: number): number {
  const wave = waveOf(n, l, m);
  const s = 2 / n;
  const q = s * Math.hypot(x, y, z);
  const psi = Math.exp(-q / 2) * laguerre(wave.radial, q) * angularPart(wave.angular, s * x, s * y, s * z);
  return psi * psi;
}

const ORBITAL_VECTORS = 8;

/** Writes one orbital as the shader reads it: six angular vectors, the radial vector, and the scales. */
function writeState({ n, l, m }: OrbitalState, radius: number, out: Vector4[], at: number): void {
  const { angular, radial, edge, typical } = waveOf(n, l, m);
  for (let i = 0; i < 6; i++) out[at + i]!.fromArray(angular, i * 4);
  out[at + 6]!.fromArray(radial);
  out[at + 7]!.set(edge / radius, 1 / typical, 0, 0);
}

export interface VolumeOptions {
  /** Size of the sphere that holds the cloud. Default 10. */
  radius?: number;
  /** Optical density, 1 by default. */
  thickness?: number;
  /** Strength of the flowing grain, 0 to 1. Default 0.5. */
  grain?: number;
}

export interface OrbitalOptions extends VolumeOptions {
  from: OrbitalState;
  to?: OrbitalState;
  /** Where the wave function is positive. Default: palette `bond`. */
  positive?: Color;
  /** Where it is negative. Default: palette `genetic`. */
  negative?: Color;
}

export interface Volume {
  mesh: Mesh<BoxGeometry, ShaderMaterial>;
  /** 0 hides the cloud, 1 is the designed look. Multiplied with the scene's presence. */
  setOpacity(value: number): void;
}

export interface Orbital extends Volume {
  /** Which orbitals to blend. Nothing is rebuilt or compiled. */
  setStates(from: OrbitalState, to: OrbitalState): void;
  /** 0 shows `from`, 1 shows `to`; between them the cloud is their quantum superposition. */
  setMix(k: number): void;
  /** Points inside the visible lobes in mesh space, xyz packed. */
  surfacePoints(n: number, rng: Rng): Float32Array;
}

/** Glowing cloud of a hydrogen orbital that fills a sphere of the given radius around the mesh origin. */
export function createOrbital(ctx: SceneContext, options: OrbitalOptions): Orbital {
  const radius = options.radius ?? 10;
  const vectors = Array.from({ length: ORBITAL_VECTORS * 2 }, () => new Vector4());
  let states: [OrbitalState, OrbitalState];
  const setStates = (from: OrbitalState, to: OrbitalState) => {
    if (states?.[0] === from && states[1] === to) return;
    states = [from, to];
    writeState(from, radius, vectors, 0);
    writeState(to, radius, vectors, ORBITAL_VECTORS);
  };
  setStates(options.from, options.to ?? options.from);
  const weights = { value: new Vector4(1, 0) };
  const volume = createVolume(
    ctx,
    radius,
    options,
    {},
    {
      uOrbital: { value: vectors },
      uWeights: weights,
      uPositive: { value: options.positive ?? ctx.palette.bond },
      uNegative: { value: options.negative ?? ctx.palette.genetic },
    },
  );
  return {
    ...volume,
    setStates,
    setMix(k) {
      weights.value.set(Math.cos((k * Math.PI) / 2), Math.sin((k * Math.PI) / 2), 0, 0);
    },
    surfacePoints(n, rng) {
      const second = weights.value.y > weights.value.x ? 1 : 0;
      const state = states[second];
      const { x: scale, y: bright } = vectors[second * ORBITAL_VECTORS + 7]!;
      const wave = waveOf(state.n, state.l, state.m);
      const points = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) {
        // Reject points outside the ray-marched sphere before evaluating the wave.
        for (let attempt = 0; ; attempt++) {
          const x = rng.range(-radius, radius);
          const y = rng.range(-radius, radius);
          const z = rng.range(-radius, radius);
          const r2 = x * x + y * y + z * z;
          if (r2 > radius * radius) continue;
          const q = scale * Math.sqrt(r2);
          const angular = angularPart(wave.angular, x * scale, y * scale, z * scale);
          const psi = Math.exp(-q / 2) * laguerre(wave.radial, q) * angular;
          if (attempt < 59 && Math.abs(psi) * bright <= 0.5) continue;
          points[i * 3] = x;
          points[i * 3 + 1] = y;
          points[i * 3 + 2] = z;
          break;
        }
      }
      return points;
    },
  };
}

export const MAX_CLOUD_ATOMS = 8;

export interface CloudAtom {
  /** In mesh space. The cloud keeps this vector: move it and the cloud follows. */
  position: Vector3;
  /** Distance at which the wave function falls to 1/e. */
  radius: number;
  color: Color;
  /** Amplitude at the centre. Default 1. */
  weight?: number;
}

/** Shared electron cloud of a molecule: the squared sum of one Slater function per atom. */
export function createDensityCloud(
  ctx: SceneContext,
  atoms: readonly CloudAtom[],
  options: VolumeOptions = {},
): Volume {
  if (atoms.length === 0 || atoms.length > MAX_CLOUD_ATOMS) {
    throw new RangeError(`A cloud needs 1 to ${MAX_CLOUD_ATOMS} atoms`);
  }
  return createVolume(
    ctx,
    options.radius ?? 10,
    options,
    { ATOMS: atoms.length },
    {
      uAtomPosition: { value: atoms.map((a) => a.position) },
      uAtomShape: { value: atoms.map((a) => new Vector4(1 / a.radius, a.weight ?? 1)) },
      uAtomColor: { value: atoms.map((a) => a.color) },
    },
  );
}

/** One byte of white noise per cell of a tiling 32-cell cube, for the grain. */
function createNoise(): Data3DTexture {
  const size = 32;
  const rng = new Rng(1);
  const texture = new Data3DTexture(
    Uint8Array.from({ length: size ** 3 }, () => rng.int(256)),
    size,
    size,
    size,
  );
  texture.format = RedFormat;
  texture.minFilter = texture.magFilter = LinearFilter;
  texture.wrapS = texture.wrapT = texture.wrapR = RepeatWrapping;
  texture.needsUpdate = true;
  return texture;
}

function createVolume(
  ctx: SceneContext,
  radius: number,
  options: VolumeOptions,
  defines: Record<string, number>,
  uniforms: Uniforms,
): Volume {
  const opacity = { value: 1 };
  const geometry = ctx.track.add(new BoxGeometry(radius * 2, radius * 2, radius * 2));
  const material = ctx.track.add(
    createShaderMaterial(ctx.uniforms, {
      vertexShader,
      fragmentShader,
      defines: { STEPS: Math.max(32, Math.round((ctx.quality.raySteps * 2) / 3)), ...defines },
      // Back faces are drawn even with the camera inside; the shader reports the depth of the near side.
      side: BackSide,
      transparent: true,
      premultipliedAlpha: true,
      depthWrite: false,
      uniforms: {
        ...uniforms,
        uRadius: { value: radius },
        uOpacity: opacity,
        uThickness: { value: options.thickness ?? 1 },
        uNoise: { value: ctx.track.add(createNoise()) },
        uGrain: { value: options.grain ?? 0.5 },
      },
    }),
  );
  const mesh = new Mesh(geometry, material);
  return {
    mesh,
    setOpacity(value) {
      opacity.value = value;
      mesh.visible = value > 0;
    },
  };
}
