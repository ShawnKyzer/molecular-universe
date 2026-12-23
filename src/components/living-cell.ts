import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  CapsuleGeometry,
  Color,
  DoubleSide,
  Group,
  IcosahedronGeometry,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Mesh,
  MeshPhysicalMaterial,
  type ShaderMaterial,
  Vector3,
  Vector4,
} from 'three';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { scaled } from '../engine/context';
import { type MaterialPatch, createShaderMaterial, patchMaterial, type Uniforms } from '../engine/materials';
import { Rng } from '../engine/rng';
import type { SceneContext } from '../types';
import { type CellProfile, PROFILE_ROWS } from './cell-shape';
import { createMembrane, type Membrane, MEMBRANE_RIPPLE } from './membrane';

const COLUMNS = 112;
const CHROMOSOMES = 23;
const THREAD_RINGS = 72;
const THREAD_SIDES = 6;
export const MAX_BUMPS = 8;

/** Reads the outline of the cell; `s` runs from the outer tip (0) to the inner side (1). */
const PROFILE = /* glsl */ `
uniform sampler2D uProfile;
uniform float uCore;
vec4 mu_row(float s) {
  float r = clamp(s, 0.0, 1.0) * ${(PROFILE_ROWS - 1).toFixed(1)};
  int i = min(int(r), ${PROFILE_ROWS - 2});
  return mix(texelFetch(uProfile, ivec2(i, 0), 0), texelFetch(uProfile, ivec2(i + 1, 0), 0), r - float(i));
}
// A point inside: rho 0 is the middle of the cell, 1 its skin.
vec3 mu_inside(float s, float angle, float rho) {
  vec4 row = mu_row(s);
  float y = row.y * rho;
  return vec3(mix(uCore, row.x, rho), y * cos(angle), y * sin(angle));
}`;

/** Skin of the cell with outgrowths towards the directions in `uBumps` (w: height). */
const SKIN = /* glsl */ `
uniform float uSide;
uniform float uPinch;
uniform float uCalm;
uniform vec4 uBumps[${MAX_BUMPS}];
uniform float uBumpy;
void mu_skin(float s, vec2 azimuth, out vec3 p, out vec3 n, out float rough) {
  vec4 row = mu_row(s);
  p = vec3(row.x, row.y * azimuth);
  n = vec3(row.z, row.w * azimuth);
  rough = uCalm * (1.0 - uPinch * smoothstep(0.7, 1.0, s));
  if (uBumpy > 0.0) {
    vec3 r = p - vec3(uCore, 0.0, 0.0);
    float size = max(length(r), 1e-3);
    vec3 d = r / size;
    float height = 0.0;
    vec3 slope = vec3(0.0);
    for (int i = 0; i < ${MAX_BUMPS}; i++) {
      float h = uBumps[i].w * exp(12.0 * (dot(d, uBumps[i].xyz) - 1.0));
      height += h;
      slope += 12.0 * h * (uBumps[i].xyz - d * dot(d, uBumps[i].xyz));
    }
    p += d * height * uBumpy;
    n = normalize(n - slope * uBumpy / (size + height * uBumpy));
  }
  // Half a turn, so both halves share one outline.
  p.xz *= uSide;
  n.xz *= uSide;
}`;

/** Geometry shared by all cells of a scene. */
export interface CellKit {
  skin: BufferGeometry;
  villus: BufferGeometry;
  mitochondrion: BufferGeometry;
  vesicle: BufferGeometry;
  reticulum: BufferGeometry;
  nucleolus: BufferGeometry;
  ball: BufferGeometry;
  threads: readonly [BufferGeometry, BufferGeometry];
  /** Place of each chromosome on the metaphase plate, y and z in nuclear radii. */
  plate: readonly { y: number; z: number }[];
}

export async function createCellKit(ctx: SceneContext): Promise<CellKit> {
  const { track, rng } = ctx;
  const plate = Array.from({ length: CHROMOSOMES }, (_, i) => {
    const r = 0.9 * Math.sqrt((i + 0.6) / CHROMOSOMES);
    return { y: r * Math.cos(i * 2.39996), z: r * Math.sin(i * 2.39996) };
  });
  const threadSeed = Math.floor(rng.range(0, 2 ** 31));
  const skin = track.add(lathe());
  await ctx.yield();
  const first = track.add(threads(new Rng(threadSeed), plate, 1));
  await ctx.yield();
  // The same chromosomes, turned: sister chromatids start in one place and end in two cells.
  const second = track.add(threads(new Rng(threadSeed), plate, -1));
  await ctx.yield();
  const kit: CellKit = {
    skin,
    villus: track.add(strip(5)),
    mitochondrion: track.add(mitochondrion()),
    vesicle: track.add(indexed(new IcosahedronGeometry(1, 5))),
    reticulum: track.add(reticulum()),
    nucleolus: track.add(indexed(new IcosahedronGeometry(1, 12))),
    ball: track.add(indexed(new IcosahedronGeometry(1, 32))),
    threads: [first, second],
    plate,
  };
  await ctx.yield();
  return kit;
}

export interface LivingCellOptions {
  profile: CellProfile;
  /** Reference radius for noise and organelle sizes. */
  radius: number;
  nucleus: number;
  tint: Color;
  edge: Color;
  /** -1 turns the cell by half a turn around y: the other half of a dividing cell. */
  side?: 1 | -1;
  /** Shared by the halves of one cell, so their skins meet. */
  seed: number;
  organelles?: number;
  villi?: number;
  order: number;
  uniforms?: Uniforms;
  surface?: string;
  surfacePars?: string;
}

export interface LivingCell {
  root: Group;
  /** Turned with `side`; organelles and nucleus live here. */
  inner: Group;
  nucleus: Group;
  front: Membrane;
  back: Membrane;
  bumps: Vector4[];
  uniforms: {
    uCore: { value: number };
    uPinch: { value: number };
    uCalm: { value: number };
    uBumpy: { value: number };
    uVilli: { value: number };
    /** Size of the organelles, 0 to 1. */
    uOrganelles: { value: number };
    uReticulum: { value: number };
    /** Turns mitochondria along the x axis. */
    uAlign: { value: number };
    uNucleusAt: { value: Vector3 };
    uCondense: { value: number };
    uCongress: { value: number };
    uApart: { value: number };
    uNucleolus: { value: number };
    uEnvelope: { value: number };
  };
  /** Sets draw order: larger is nearer. */
  setOrder(order: number): void;
  update(): void;
}

/** One translucent cell: far wall, organelles, nucleus with chromatin, near wall and microvilli. */
export function createLivingCell(ctx: SceneContext, kit: CellKit, options: LivingCellOptions): LivingCell {
  const { palette, track } = ctx;
  const { profile, radius, nucleus: nuclear } = options;
  const side = options.side ?? 1;
  const bumps = Array.from({ length: MAX_BUMPS }, () => new Vector4(1, 0, 0, 0));
  const uniforms: LivingCell['uniforms'] = {
    uCore: { value: 0 },
    uPinch: { value: 0 },
    uCalm: { value: 1 },
    uBumpy: { value: 0 },
    uVilli: { value: 1 },
    uOrganelles: { value: 1 },
    uReticulum: { value: 1 },
    uAlign: { value: 0 },
    uNucleusAt: { value: new Vector3() },
    uCondense: { value: 0 },
    uCongress: { value: 0 },
    uApart: { value: 0 },
    uNucleolus: { value: 1 },
    uEnvelope: { value: 1 },
  };
  const own: Uniforms = {
    ...uniforms,
    uProfile: { value: profile.texture },
    uSide: { value: side },
    uBumps: { value: bumps },
    uNuclear: { value: nuclear },
    uCellRadius: { value: radius },
  };
  const root = new Group();
  const inner = new Group();
  const nucleus = new Group();
  root.add(inner);
  inner.add(nucleus);
  if (side < 0) inner.rotation.y = Math.PI;

  const skin = {
    radius,
    amplitude: radius * 0.045,
    frequency: 1.35,
    clarity: 0.14,
    tint: options.tint,
    edge: options.edge,
    seed: options.seed,
    geometry: kit.skin,
    shapePars: `attribute float aRow;\nattribute vec2 aAzimuth;\n${PROFILE}\n${SKIN}`,
    shape: 'mu_skin(aRow, aAzimuth, p, n, muRough);',
    uniforms: { ...own, ...options.uniforms },
    ...(options.surface && { surface: options.surface }),
    ...(options.surfacePars && { surfacePars: options.surfacePars }),
  };
  const back = createMembrane(ctx, { ...skin, back: true });
  const front = createMembrane(ctx, skin);
  // One set of looks for both walls.
  for (const name of ['uTint', 'uEdge', 'uClarity', 'uAmplitude'] as const) {
    back.uniforms[name].value = front.uniforms[name].value as never;
    back.mesh.material.uniforms[name] = front.mesh.material.uniforms[name]!;
  }

  const envelope = createMembrane(ctx, {
    radius: nuclear,
    amplitude: nuclear * 0.05,
    frequency: 1.5,
    tint: palette.genetic,
    edge: palette.genetic.clone().lerp(palette.text, 0.3).multiplyScalar(1.5),
    clarity: 0.3,
    seed: options.seed + 5,
    geometry: kit.ball,
    uniforms: { uEnvelope: uniforms.uEnvelope },
    surfacePars: 'uniform float uEnvelope;',
    // Nuclear pores: small dark-rimmed dots, evenly scattered. The envelope breaks up in patches.
    surface: `
  vec3 cell = vDirection * 13.0;
  vec3 id = floor(cell);
  float nearest = 9.0;
  for (int i = 0; i < 8; i++) {
    vec3 corner = id + vec3(i & 1, (i >> 1) & 1, i >> 2);
    vec3 o = corner + (mu_hash33(corner) - 0.5) * 0.5;
    nearest = min(nearest, length(o - cell));
  }
  float pore = 1.0 - smoothstep(0.16, 0.26, nearest);
  color += uEdge * pore * 0.35 * (0.3 + lit);
  alpha = clamp(alpha + pore * 0.22, 0.0, 1.0);
  float patchy = 0.5 + 0.5 * mu_snoise(q * 2.2 + uOffset);
  alpha *= smoothstep(patchy - 0.25, patchy + 0.25, uEnvelope * 1.5 - 0.25);`,
  });
  nucleus.add(envelope.mesh);

  const chromatin = new Mesh(
    side > 0 ? kit.threads[0] : kit.threads[1],
    track.add(
      patchMaterial(
        new MeshPhysicalMaterial({ roughness: 0.42, clearcoat: 0.25, sheen: 0.3 }),
        ctx.uniforms,
        chromatinPatch({
          ...own,
          uCool: { value: palette.genetic.clone().lerp(palette.protein, 0.45) },
          uWarm: { value: palette.genetic.clone().lerp(new Color('#ff8fd0'), 0.22) },
        }),
      ),
    ),
  );
  chromatin.frustumCulled = false;
  const nucleolus = new Mesh(
    kit.nucleolus,
    track.add(
      patchMaterial(
        new MeshPhysicalMaterial({
          color: palette.genetic.clone().lerp(new Color('#ff6fae'), 0.35),
          roughness: 0.6,
          clearcoat: 0.2,
        }),
        ctx.uniforms,
        {
          key: 'nucleolus',
          uniforms: own,
          vertexPars: '#include <mu_noise>\nuniform float uNucleolus;\nuniform float uNuclear;',
          deform: `
vec4 lump = mu_snoiseGrad(p * 1.7 + 3.0);
p *= (1.0 + lump.w * 0.16) * uNuclear * 0.3 * uNucleolus;
p += vec3(0.16, 0.2, 0.22) * uNuclear;
n = normalize(n - (lump.xyz - n * dot(lump.xyz, n)) * 0.27);`,
          fragmentEmissive: SOFT_EDGE,
        },
      ),
    ),
  );
  nucleolus.frustumCulled = false;
  nucleus.add(chromatin, nucleolus);

  const share = options.organelles ?? 1;
  const mitochondria = scatter(ctx, kit.mitochondrion, {
    count: Math.round(14 * share),
    size: [0.6, 1],
    colors: [palette.reaction, palette.reaction.clone().lerp(new Color('#ff7a45'), 0.55)],
    material: new MeshPhysicalMaterial({ roughness: 0.38, clearcoat: 0.5, clearcoatRoughness: 0.35 }),
    key: 'mitochondrion',
    uniforms: own,
    align: true,
    fragmentPars: '#include <mu_noise>',
    // Folded inner membrane, seen through the outer one.
    fragmentColor: `
float warp = mu_snoise(vec3(vShape.xz * 4.0, vShape.y * 2.0) + vLook.w * 40.0);
float fold = sin(vShape.y * 34.0 + 3.4 * warp + vLook.w * 20.0);
float crista = smoothstep(-0.3, 0.9, fold) * smoothstep(-0.9, 0.2, warp) * (1.0 - smoothstep(0.42, 0.66, abs(vShape.y)));
diffuseColor.rgb *= mix(vec3(0.13, 0.09, 0.10), vec3(0.62), crista);`,
    glass: 0.92,
  });
  const vesicles = scatter(ctx, kit.vesicle, {
    count: Math.round(44 * share),
    size: [0.09, 0.36],
    colors: [palette.bond, palette.cell, palette.bond.clone().lerp(palette.text, 0.5), palette.protein],
    material: new MeshPhysicalMaterial({ roughness: 0.18, clearcoat: 1 }),
    key: 'vesicle',
    uniforms: own,
    fragmentColor: 'diffuseColor.rgb *= 0.5;',
    glass: 0.16,
  });
  const sheets = scatter(ctx, kit.reticulum, {
    count: Math.max(2, Math.round(4 * share)),
    size: [1, 1.25],
    colors: [palette.protein, palette.protein.clone().lerp(palette.bond, 0.45)],
    material: new MeshPhysicalMaterial({ roughness: 0.5, side: DoubleSide, clearcoat: 0.2 }),
    key: 'reticulum',
    uniforms: own,
    sheet: true,
    fragmentPars: '#include <mu_noise>',
    // Ribosomes stud the sheets.
    fragmentColor: 'diffuseColor.rgb *= 0.5 + 0.9 * smoothstep(0.25, 0.7, mu_snoise(vShape * 34.0));',
    glass: 0.2,
  });
  inner.add(mitochondria, vesicles, sheets);

  const villi = createVilli(ctx, kit, options, own, front);
  root.add(back.mesh, front.mesh, villi);

  const cell: LivingCell = {
    root,
    inner,
    nucleus,
    front,
    back,
    bumps,
    uniforms,
    setOrder(order) {
      back.mesh.renderOrder = order;
      sheets.renderOrder = order + 1;
      envelope.mesh.renderOrder = order + 2;
      vesicles.renderOrder = order + 2;
      front.mesh.renderOrder = order + 3;
      villi.renderOrder = order + 5;
    },
    update() {
      uniforms.uCore.value = profile.core;
      uniforms.uPinch.value = profile.pinch;
      uniforms.uNucleusAt.value.copy(nucleus.position);
      envelope.mesh.visible = uniforms.uEnvelope.value > 0.005;
      nucleolus.visible = uniforms.uNucleolus.value > 0.01;
      sheets.visible = uniforms.uReticulum.value > 0.01;
      mitochondria.visible = vesicles.visible = uniforms.uOrganelles.value > 0.01;
      villi.visible = uniforms.uVilli.value > 0.01;
    },
  };
  cell.setOrder(options.order);
  cell.update();
  return cell;
}

const SOFT_EDGE = `
float muEdge = pow(1.0 - clamp(abs(dot(normal, normalize(vViewPosition))), 0.0, 1.0), 2.2);
totalEmissiveRadiance += diffuseColor.rgb * (0.1 + 0.75 * muEdge);`;

/** Fine hairs of the skin. Only those near the outline show, as a soft fringe. */
function createVilli(
  ctx: SceneContext,
  kit: CellKit,
  options: LivingCellOptions,
  own: Uniforms,
  skin: Membrane,
): Mesh<InstancedBufferGeometry, ShaderMaterial> {
  const { rng, track } = ctx;
  const count = scaled(ctx, options.villi ?? 3200);
  const roots = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) {
    const s = Math.acos(1 - 2 * rng.next()) / Math.PI;
    roots.set([s, rng.range(0, Math.PI * 2), 0.4 + 0.6 * rng.next() ** 2, rng.next()], i * 4);
  }
  const geometry = track.add(instancedFrom(kit.villus, count));
  geometry.setAttribute('aRoot', new InstancedBufferAttribute(roots, 4));
  const { uRadius, uAmplitude, uFrequency, uOffset, uEdge } = skin.uniforms;
  const material = track.add(
    createShaderMaterial(ctx.uniforms, {
      transparent: true,
      // Without depth the lens would treat the fringe as background and smear it.
      depthWrite: true,
      side: DoubleSide,
      defines: { MU_SPEED: '0.120' },
      uniforms: { ...own, uRadius, uAmplitude, uFrequency, uOffset, uEdge },
      vertexShader: /* glsl */ `
#include <mu_noise>
uniform float uTime;
uniform float uMotion;
uniform float uVilli;
attribute vec4 aRoot;
varying vec3 vMuPosition;
varying vec3 vNormalW;
varying float vAlpha;
varying float vDepth;
${MEMBRANE_RIPPLE}
${PROFILE}
${SKIN}
void main() {
  vec3 p;
  vec3 n;
  float rough;
  mu_skin(aRoot.x, vec2(cos(aRoot.y), sin(aRoot.y)), p, n, rough);
  mu_ripple(p, n, rough);
  vec3 lean = mu_hash31(aRoot.w * 917.0) - 0.5;
  lean += 0.35 * uMotion * sin(uTime * (0.5 + aRoot.w * 0.5) + p * 1.7 + aRoot.w * 6.0);
  float along = position.y;
  float size = uRadius * 0.075 * aRoot.z * uVilli * (1.0 - 0.7 * uPinch * smoothstep(0.7, 1.0, aRoot.x));
  vec3 axis = normalize(n + lean * 0.7);
  p += (axis + lean * along * 0.5) * along * size;
  mat3 m = mat3(modelMatrix);
  vec4 world = modelMatrix * vec4(p, 1.0);
  vec3 view = normalize(cameraPosition - world.xyz);
  vec3 flank = cross(m * axis, view);
  world.xyz += flank / max(length(flank), 1e-3) * position.x * mix(0.021, 0.008, along);
  vec4 mv = viewMatrix * world;
  vNormalW = normalize(m * n);
  float facing = abs(dot(vNormalW, view));
  vAlpha = (1.0 - along * along) * (1.0 - smoothstep(0.12, 0.5, facing)) * 0.6;
  vMuPosition = p;
  vDepth = -mv.z;
  gl_Position = projectionMatrix * mv;
}`,
      fragmentShader: /* glsl */ `
#include <mu_presence>
#include <mu_light>
uniform vec3 uEdge;
varying vec3 vNormalW;
varying float vAlpha;
varying float vDepth;
void main() {
  if (vAlpha < 0.02) discard;
  mu_presenceDiscard();
  vec3 color = uEdge * (0.25 + 0.7 * mu_wrapLight(normalize(vNormalW), 1.0));
  gl_FragColor = vec4(mu_applyFog(color, vDepth), vAlpha);
  mu_presenceGlow(gl_FragColor.rgb);
}`,
    }),
  );
  const mesh = new Mesh(geometry, material);
  mesh.frustumCulled = false;
  return mesh;
}

interface ScatterOptions {
  count: number;
  size: readonly [number, number];
  colors: readonly Color[];
  material: MeshPhysicalMaterial;
  key: string;
  uniforms: Uniforms;
  align?: boolean;
  /** Bends around the nucleus instead of floating in the cytoplasm. */
  sheet?: boolean;
  fragmentPars?: string;
  fragmentColor?: string;
  /** Opacity where the surface faces the lens; its outline is always solid. */
  glass: number;
}

/** Organelles in places that follow the outline of the cell, slowly carried around by the cytoplasm. */
function scatter(
  ctx: SceneContext,
  shape: BufferGeometry,
  options: ScatterOptions,
): Mesh<InstancedBufferGeometry, MeshPhysicalMaterial> {
  const { rng, track } = ctx;
  const { count } = options;
  const slot = new Float32Array(count * 4);
  const axis = new Float32Array(count * 4);
  const tint = new Float32Array(count * 3);
  const [small, large] = options.size;
  const turn = rng.range(0, Math.PI * 2);
  for (let i = 0; i < count; i++) {
    // Even spread: one organelle per latitude band, turned by the golden angle.
    const s = Math.acos(1 - (2 * (i + rng.range(0.2, 0.8))) / count) / Math.PI;
    slot.set(
      [
        Math.min(s, 0.93),
        turn + i * 2.39996 + rng.range(-0.3, 0.3),
        rng.range(0.56, 0.86),
        small + (large - small) * rng.next() ** 2,
      ],
      i * 4,
    );
    const v = new Vector3(rng.gaussian(), rng.gaussian(), rng.gaussian()).normalize();
    axis.set([v.x, v.y, v.z, rng.next()], i * 4);
    rng.pick(options.colors).toArray(tint, i * 3);
  }
  const geometry = track.add(instancedFrom(shape, count));
  geometry.setAttribute('aSlot', new InstancedBufferAttribute(slot, 4));
  geometry.setAttribute('aAxis', new InstancedBufferAttribute(axis, 4));
  geometry.setAttribute('aTint', new InstancedBufferAttribute(tint, 3));
  const place = options.sheet
    ? `
vec3 to = mu_inside(aSlot.x * 0.8, aSlot.y + stream, 1.0) - vec3(uCore, 0.0, 0.0);
vec3 z = normalize(to + vec3(1e-3));
vec3 x = normalize(cross(aAxis.xyz + vec3(0.0, 0.0, 1e-2), z));
vec3 y = cross(z, x);
float size = aSlot.w * uNuclear * 1.22 * mix(0.8, 1.0, uReticulum);
vec3 local = p;
local.xy *= uReticulum;
p = uNucleusAt + (x * local.x + y * local.y + z * local.z) * size;
n = x * n.x + y * n.y + z * n.z;`
    : `
float drift = aAxis.w * 6.283;
float rho = aSlot.z + 0.05 * uMotion * sin(uTime * 0.21 + drift);
float s = aSlot.x + 0.02 * uMotion * sin(uTime * 0.17 + drift * 1.7);
vec3 c = mu_inside(s, aSlot.y + stream, rho);
vec3 y = normalize(aAxis.xyz + 0.4 * uMotion * vec3(sin(uTime * 0.13 + drift), cos(uTime * 0.11 + drift), 0.0));
${options.align ? 'y = normalize(mix(y, vec3(1.0, 0.0, 0.02), uAlign));' : ''}
vec3 x = normalize(cross(y, abs(y.z) < 0.9 ? vec3(0.0, 0.0, 1.0) : vec3(1.0, 0.0, 0.0)));
vec3 z = cross(x, y);
p = c + (x * p.x + y * p.y + z * p.z) * aSlot.w * uOrganelles;
n = x * n.x + y * n.y + z * n.z;`;
  const material = track.add(
    patchMaterial(options.material, ctx.uniforms, {
      key: `cell-${options.key}`,
      uniforms: options.uniforms,
      vertexPars: `
attribute vec4 aSlot;
attribute vec4 aAxis;
attribute vec3 aTint;
uniform float uOrganelles;
uniform float uReticulum;
uniform float uAlign;
uniform float uNuclear;
uniform vec3 uNucleusAt;
varying vec4 vLook;
varying vec3 vShape;
${PROFILE}`,
      deform: `
vShape = p;
vLook = vec4(aTint, aAxis.w);
float stream = uTime * 0.018 + 0.22 * uMotion * sin(uTime * 0.09 + aSlot.x * 5.0);
${place}`,
      fragmentPars: `varying vec4 vLook;\nvarying vec3 vShape;\n${options.fragmentPars ?? ''}`,
      fragmentColor: `diffuseColor.rgb *= vLook.rgb;\n${options.fragmentColor ?? ''}`,
      fragmentEmissive: SOFT_EDGE,
      ...(options.glass < 0.9 && {
        fragmentEnd: `gl_FragColor.a = mix(${options.glass.toFixed(2)}, 1.0, muEdge);`,
      }),
    }),
  );
  if (options.glass < 0.9) material.transparent = true;
  const mesh = new Mesh(geometry, material);
  mesh.frustumCulled = false;
  return mesh;
}

/**
 * Chromatin threads that condense into chromatids, line up on a plate and leave it with their arms trailing.
 * Positions are relative to the nucleus; `uApart` only shapes the arms, the nucleus group itself moves.
 */
function chromatinPatch(uniforms: Uniforms): MaterialPatch {
  return {
    key: 'chromatin',
    uniforms,
    vertexPars: `
attribute vec3 aSlope;
attribute vec3 aFrame;
attribute vec2 aRing;
attribute vec4 aHome;
attribute vec4 aPlace;
uniform float uCondense;
uniform float uCongress;
uniform float uApart;
uniform float uNuclear;
uniform float uSide;
uniform vec3 uCool;
uniform vec3 uWarm;
varying vec3 vTint;
// Chromatid of half length 'size' through its centromere.
vec3 mu_arm(float t, vec3 home, vec3 arm, float size) {
  float trail = sin(clamp(uApart * 1.15, 0.0, 1.0) * 3.14159);
  float bend = pow(abs(t) + 0.02, 1.4);
  vec3 c = home + arm * t * size * (1.0 - 0.45 * trail);
  c.x += (0.045 + 0.10 * t * t) * (1.0 - trail) * uCongress - bend * size * 1.05 * trail;
  return c;
}`,
    deform: `
float t = aRing.x * 2.0 - 1.0;
vec3 arm = vec3(0.0, cos(aPlace.z), sin(aPlace.z));
arm = normalize(mix(normalize(vec3(sin(aHome.w * 40.0), cos(aHome.w * 33.0), 0.4)) * vec3(uSide, 1.0, uSide), arm, uCongress));
vec3 home = mix(aHome.xyz * 0.8, vec3(0.0, aPlace.xy * mix(1.0, 0.62, uApart)), uCongress);
vec3 b0 = mu_arm(t - 0.02, home, arm, aPlace.w);
vec3 b1 = mu_arm(t + 0.02, home, arm, aPlace.w);
// Each thread shortens at its own moment.
float k = smoothstep(0.0, 1.0, clamp(uCondense * 1.5 - 0.5 * aHome.w, 0.0, 1.0));
vec3 breathe = 0.02 * uMotion * sin(uTime * 0.4 + p.yzx * 6.0 + aHome.w * 9.0);
vec3 c = mix(p + breathe, 0.5 * (b0 + b1), k);
vec3 slope = mix(aSlope, (b1 - b0) * 50.0, k);
vec3 z = slope / max(length(slope), 1e-4);
vec3 u = aFrame - z * dot(aFrame, z);
u /= max(length(u), 1e-3);
vec3 w = cross(z, u);
float angle = aRing.y;
n = u * cos(angle) + w * sin(angle);
// Round ends, a waist at the centromere, and coils along the condensed arms.
float cap = sqrt(max(0.0, 1.0 - pow(abs(t), 14.0)));
float waist = 1.0 - 0.42 * exp(-t * t * 60.0);
float coil = 1.0 + 0.07 * sin(t * 46.0 * aPlace.w + angle);
float thick = mix(0.012, 0.066 * waist * coil, k) * cap;
p = (c + n * thick) * uNuclear;
vTint = mix(uCool, uWarm, aHome.w);`,
    fragmentPars: 'varying vec3 vTint;',
    fragmentColor: 'diffuseColor.rgb *= vTint;',
    fragmentEmissive: `
float muEdge = pow(1.0 - clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0), 2.0);
totalEmissiveRadiance += diffuseColor.rgb * (0.22 + 0.8 * muEdge);`,
  };
}

function threads(rng: Rng, plate: CellKit['plate'], side: 1 | -1): BufferGeometry {
  const row = THREAD_SIDES + 1;
  const total = CHROMOSOMES * THREAD_RINGS * row;
  const position = new Float32Array(total * 3);
  const slope = new Float32Array(total * 3);
  const frame = new Float32Array(total * 3);
  const ring = new Float32Array(total * 2);
  const home = new Float32Array(total * 4);
  const place = new Float32Array(total * 4);
  const index: number[] = [];
  const curve = new Float32Array(THREAD_RINGS * 3);
  const p = new Vector3();
  const tangent = new Vector3();
  const u = new Vector3();
  let v = 0;
  for (let c = 0; c < CHROMOSOMES; c++) {
    // Each chromosome keeps its own territory in the nucleus.
    const y = 1 - (2 * (c + 0.5)) / CHROMOSOMES;
    const r = Math.sqrt(1 - y * y);
    const reach = c % 3 === 0 ? 0.36 : 0.8;
    const at = [r * Math.cos(c * 2.39996) * reach, y * reach, r * Math.sin(c * 2.39996) * reach] as const;
    const waves = Array.from({ length: 4 }, (_, k) => ({
      f: (k + 1) * 2.4 + rng.range(-0.5, 0.5),
      a: [rng.gaussian(), rng.gaussian(), rng.gaussian()].map((g) => (g * 0.26) / (1 + k * 0.45)),
      o: [rng.range(0, 6.3), rng.range(0, 6.3), rng.range(0, 6.3)],
    }));
    for (let i = 0; i < THREAD_RINGS; i++) {
      const s = i / (THREAD_RINGS - 1);
      p.set(...at);
      for (const { f, a, o } of waves) {
        p.x += a[0]! * Math.sin(f * s * 5 + o[0]!);
        p.y += a[1]! * Math.sin(f * s * 5 + o[1]!);
        p.z += a[2]! * Math.sin(f * s * 5 + o[2]!);
      }
      // Soft limit just inside the envelope.
      const length = p.length();
      p.multiplyScalar((0.88 * Math.tanh(length / 0.88)) / Math.max(length, 1e-4));
      p.x *= side;
      p.z *= side;
      p.toArray(curve, i * 3);
    }
    const phase = rng.next();
    const lean = Math.atan2(plate[c]!.z, plate[c]!.y) + rng.range(-0.7, 0.7);
    const size = rng.range(0.17, 0.33);
    for (let i = 0; i < THREAD_RINGS; i++) {
      const a = Math.max(0, i - 1);
      const b = Math.min(THREAD_RINGS - 1, i + 1);
      p.fromArray(curve, i * 3);
      tangent.fromArray(curve, b * 3);
      tangent.x -= curve[a * 3]!;
      tangent.y -= curve[a * 3 + 1]!;
      tangent.z -= curve[a * 3 + 2]!;
      tangent.multiplyScalar((THREAD_RINGS - 1) / (b - a));
      const length2 = Math.max(tangent.lengthSq(), 1e-8);
      if (i === 0) u.set(0.3, 0.2, 1);
      u.addScaledVector(tangent, -u.dot(tangent) / length2).normalize();
      for (let j = 0; j <= THREAD_SIDES; j++, v++) {
        p.toArray(position, v * 3);
        tangent.toArray(slope, v * 3);
        u.toArray(frame, v * 3);
        ring.set([i / (THREAD_RINGS - 1), (j / THREAD_SIDES) * Math.PI * 2], v * 2);
        home.set([at[0] * side, at[1], at[2] * side, phase], v * 4);
        // Half a turn about y maps (y, z) to (y, -z), so sisters lie side by side on the plate.
        place.set([plate[c]!.y, plate[c]!.z * side, lean * side, size], v * 4);
        if (i < THREAD_RINGS - 1 && j < THREAD_SIDES) {
          index.push(v, v + 1, v + row, v + 1, v + row + 1, v + row);
        }
      }
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(position, 3));
  // Replaced in the shader, but three needs it to light the material.
  geometry.setAttribute('normal', new BufferAttribute(frame.slice(), 3));
  geometry.setAttribute('aSlope', new BufferAttribute(slope, 3));
  geometry.setAttribute('aFrame', new BufferAttribute(frame, 3));
  geometry.setAttribute('aRing', new BufferAttribute(ring, 2));
  geometry.setAttribute('aHome', new BufferAttribute(home, 4));
  geometry.setAttribute('aPlace', new BufferAttribute(place, 4));
  geometry.setIndex(index);
  return geometry;
}

export interface Spindle {
  mesh: Mesh<InstancedBufferGeometry, ShaderMaterial>;
  uniforms: {
    uShow: { value: number };
    uPole: { value: number };
    uNucleusX: { value: number };
    uApart: { value: number };
  };
}

/** Spindle fibres between two poles and the chromosomes, in the space of the dividing cell. */
export function createSpindle(ctx: SceneContext, kit: CellKit, nuclear: number): Spindle {
  const { rng, track, palette } = ctx;
  const lines: number[] = [];
  for (const side of [1, -1]) {
    // Kinetochore fibres end at a chromosome, polar ones cross the middle, astral ones reach for the skin.
    for (const { y, z } of kit.plate) lines.push(y, z, side, 0);
    for (let i = 0; i < 16; i++) {
      const a = i * 2.39996 + side;
      const r = rng.range(0.5, 1.2);
      lines.push(r * Math.cos(a), r * Math.sin(a), side, 1);
    }
    for (let i = 0; i < 18; i++) {
      const a = i * 2.39996;
      const r = 0.25 + 0.9 * Math.sqrt((i + 0.5) / 18);
      lines.push(r * Math.cos(a), r * Math.sin(a), side, 2);
    }
  }
  const geometry = track.add(instancedFrom(track.add(strip(20)), lines.length / 4));
  geometry.setAttribute('aLine', new InstancedBufferAttribute(new Float32Array(lines), 4));
  const uniforms = {
    uShow: { value: 0 },
    uPole: { value: nuclear * 1.3 },
    uNucleusX: { value: 0 },
    uApart: { value: 0 },
  };
  const material = track.add(
    createShaderMaterial(ctx.uniforms, {
      transparent: true,
      depthWrite: false,
      side: DoubleSide,
      blending: AdditiveBlending,
      uniforms: { ...uniforms, uNuclear: { value: nuclear }, uColor: { value: palette.bond } },
      vertexShader: /* glsl */ `
attribute vec4 aLine;
uniform float uPole;
uniform float uNucleusX;
uniform float uApart;
uniform float uNuclear;
uniform float uShow;
uniform float uTime;
uniform float uMotion;
varying vec3 vMuPosition;
varying float vAlpha;
varying float vDepth;
vec3 fibre(float k) {
  vec2 yz = aLine.xy * uNuclear;
  float side = aLine.z;
  if (aLine.w > 1.5) {
    vec3 ray = normalize(vec3(1.05 - 0.75 * length(aLine.xy), aLine.xy));
    return vec3(side * (uPole + ray.x * k * uNuclear * 0.75), ray.yz * k * uNuclear * 0.95);
  }
  float polar = step(0.5, aLine.w);
  float end = mix(uNucleusX, -0.35 * uNuclear, polar);
  yz *= mix(mix(1.0, 0.62, uApart), 1.0, polar);
  float bow = k * (1.0 + 0.7 * (1.0 - k));
  return vec3(side * mix(uPole, end, k), yz * bow);
}
void main() {
  float k = position.y;
  vec3 p = fibre(k);
  vec3 axis = fibre(k + 0.02) - fibre(k - 0.02);
  p.yz += 0.02 * uMotion * sin(uTime * 0.7 + p.x * 2.0 + aLine.xy * 9.0);
  vec4 world = modelMatrix * vec4(p, 1.0);
  vec3 view = normalize(cameraPosition - world.xyz);
  vec3 flank = cross(mat3(modelMatrix) * axis, view);
  world.xyz += flank / max(length(flank), 1e-4) * position.x * 0.022;
  vec4 mv = viewMatrix * world;
  float astral = step(1.5, aLine.w);
  vAlpha = uShow * mix(0.6 * (1.0 - step(0.5, aLine.w) * smoothstep(0.6, 1.0, k)), 0.3 * (1.0 - k), astral);
  // Microtubules turn over: a faint brightness travels along them.
  vAlpha *= 0.75 + 0.25 * sin(k * 9.0 - uTime * 0.9 + aLine.x * 20.0);
  vMuPosition = p;
  vDepth = -mv.z;
  gl_Position = projectionMatrix * mv;
}`,
      fragmentShader: /* glsl */ `
#include <mu_presence>
#include <mu_light>
uniform vec3 uColor;
varying float vAlpha;
varying float vDepth;
void main() {
  mu_presenceDiscard();
  gl_FragColor = vec4(uColor * vAlpha * (1.0 - mu_fogAmount(vDepth)), 1.0);
}`,
    }),
  );
  const mesh = new Mesh(geometry, material);
  mesh.frustumCulled = false;
  return { mesh, uniforms };
}

/** Flat ribbon, x -1 to 1, y 0 to 1. */
export function strip(segments: number): BufferGeometry {
  const position = new Float32Array((segments + 1) * 6);
  const index: number[] = [];
  for (let i = 0; i <= segments; i++) {
    position.set([-1, i / segments, 0, 1, i / segments, 0], i * 6);
    if (i < segments) index.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2);
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(position, 3));
  geometry.setIndex(index);
  return geometry;
}

export function instancedFrom(shape: BufferGeometry, count: number): InstancedBufferGeometry {
  const geometry = new InstancedBufferGeometry();
  geometry.setIndex(shape.getIndex());
  for (const [name, attribute] of Object.entries(shape.attributes)) geometry.setAttribute(name, attribute);
  geometry.instanceCount = count;
  return geometry;
}

/** Sphere grid by outline row and azimuth; the row at 1 stays an open ring while the halves are joined. */
function lathe(): BufferGeometry {
  const row = COLUMNS + 1;
  const count = PROFILE_ROWS * row;
  const position = new Float32Array(count * 3);
  const rows = new Float32Array(count);
  const azimuth = new Float32Array(count * 2);
  const index = new Uint32Array((PROFILE_ROWS - 1) * COLUMNS * 6);
  let v = 0;
  let k = 0;
  for (let i = 0; i < PROFILE_ROWS; i++) {
    const s = i / (PROFILE_ROWS - 1);
    for (let j = 0; j <= COLUMNS; j++, v++) {
      const a = (j / COLUMNS) * Math.PI * 2;
      const c = j === COLUMNS ? 1 : Math.cos(a);
      const w = j === COLUMNS ? 0 : Math.sin(a);
      position.set([Math.cos(s * Math.PI), Math.sin(s * Math.PI) * c, Math.sin(s * Math.PI) * w], v * 3);
      rows[v] = s;
      azimuth.set([c, w], v * 2);
      if (i < PROFILE_ROWS - 1 && j < COLUMNS) {
        index.set([v, v + row, v + 1, v + 1, v + row, v + row + 1], k);
        k += 6;
      }
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(position, 3));
  geometry.setAttribute('aRow', new BufferAttribute(rows, 1));
  geometry.setAttribute('aAzimuth', new BufferAttribute(azimuth, 2));
  geometry.setIndex(new BufferAttribute(index, 1));
  return geometry;
}

function mitochondrion(): BufferGeometry {
  const geometry = new CapsuleGeometry(0.27, 0.8, 8, 18, 24);
  const position = geometry.getAttribute('position');
  for (let i = 0; i < position.count; i++) {
    const y = position.getY(i);
    // Bent like a bean, with a slight waist.
    const waist = 1 - 0.1 * Math.cos(y * 7);
    position.setXYZ(i, position.getX(i) * waist + 0.32 * y * y - 0.08, y, position.getZ(i) * waist);
  }
  geometry.deleteAttribute('uv');
  geometry.computeVertexNormals();
  return geometry;
}

/** Three stacked, wavy sheets on patches of a unit sphere around z. */
function reticulum(): BufferGeometry {
  const parts = [0, 1, 2].map((layer) => {
    const nu = 44;
    const nv = 14;
    const position = new Float32Array((nu + 1) * (nv + 1) * 3);
    const index: number[] = [];
    let v = 0;
    for (let i = 0; i <= nu; i++) {
      for (let j = 0; j <= nv; j++, v++) {
        const u = (i / nu) * 2 - 1;
        const w = (j / nv) * 2 - 1;
        const edge = 1 + 0.12 * Math.sin(u * 9 + layer * 2);
        const a = u * (0.62 - layer * 0.08) + layer * 0.06;
        const b =
          w * (0.3 - layer * 0.03) * edge * Math.sqrt(Math.max(0, 1 - u ** 6)) +
          0.09 * Math.sin(u * 4 + layer);
        const r = 1 + layer * 0.1 + 0.022 * Math.sin(u * 11 + w * 3 + layer * 2.3);
        position.set([r * Math.sin(a) * Math.cos(b), r * Math.sin(b), r * Math.cos(a) * Math.cos(b)], v * 3);
        if (i < nu && j < nv) index.push(v, v + nv + 1, v + 1, v + 1, v + nv + 1, v + nv + 2);
      }
    }
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(position, 3));
    geometry.setIndex(index);
    geometry.computeVertexNormals();
    return geometry;
  });
  return mergeGeometries(parts);
}

function indexed(geometry: BufferGeometry): BufferGeometry {
  geometry.deleteAttribute('uv');
  geometry.deleteAttribute('normal');
  const merged = mergeVertices(geometry, 1e-5);
  // A unit sphere is its own normal.
  merged.setAttribute('normal', merged.getAttribute('position').clone());
  return merged;
}
