import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  Color,
  DoubleSide,
  Group,
  IcosahedronGeometry,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Mesh,
  MeshPhysicalMaterial,
  Points,
  Vector4,
} from 'three';
import { element } from '../data/elements';
import { scaled } from '../engine/context';
import { createShaderMaterial, patchMaterial, type Uniforms } from '../engine/materials';
import type { SceneContext } from '../types';
import type { MoleculeData } from './molecule';

export interface HandoverSide {
  data: MoleculeData;
  /** World units per ångström. */
  scale: number;
}

export interface Handover {
  root: Group;
  /** Origin and extra scale of each molecule at the moment. */
  from: Vector4;
  to: Vector4;
  /** 0 before the first atom leaves, 1 after the last one has arrived. */
  setProgress(k: number): void;
}

/** While the handover runs from 0 to 1, the old molecule's `grow` falls over the first span, the new one's rises over the second. */
export const LEAVE = [0, 0.65] as const;
export const ARRIVE = [0.35, 1] as const;

/** Radius of a flying atom as a share of its van der Waals radius: the ball-and-stick size. */
const BEAD = 0.24;
const THREAD_STEPS = 64;

/**
 * Carries one molecule over into another. Each atom of the old one leaves as it vanishes there, flies on a
 * curved path with a fine thread of light behind it, and becomes an atom of the new one as that one grows.
 */
export function createHandover(ctx: SceneContext, from: HandoverSide, to: HandoverSide): Handover {
  const rng = ctx.rng.fork();
  const nFrom = from.data.element.length;
  const nTo = to.data.element.length;
  // The larger side sets the number of flights, so no atom is left out on either side.
  const flights = Math.max(nFrom, nTo);
  const start = new Float32Array(flights * 4);
  const end = new Float32Array(flights * 4);
  const timing = new Float32Array(flights * 4);
  const colorA = new Float32Array(flights * 3);
  const colorB = new Float32Array(flights * 3);
  const color = new Color();
  const place = (side: HandoverSide, atom: number, i: number, out: Float32Array, colors: Float32Array) => {
    const info = element(side.data.element[atom]!);
    for (let c = 0; c < 3; c++) out[i * 4 + c] = side.data.position[atom * 3 + c]! * side.scale;
    out[i * 4 + 3] = info.vdw * BEAD * side.scale;
    color.set(info.color);
    if (info.symbol === 'H') color.multiplyScalar(0.6);
    color.toArray(colors, i * 3);
  };
  for (let i = 0; i < flights; i++) {
    // `grow` removes the last atoms first and adds the first atoms first.
    const a = nFrom - 1 - Math.floor((i * nFrom) / flights);
    const b = Math.floor((i * nTo) / flights);
    place(from, a, i, start, colorA);
    place(to, b, i, end, colorB);
    // Flights beyond the smaller side's atoms start from, or end as, light alone.
    if (i > 0 && a === nFrom - 1 - Math.floor(((i - 1) * nFrom) / flights)) start[i * 4 + 3] = 0;
    if (i > 0 && b === Math.floor(((i - 1) * nTo) / flights)) end[i * 4 + 3] = 0;
    const leave = LEAVE[0] + (LEAVE[1] - LEAVE[0]) * crossing(1 - a / Math.max(1, nFrom - 1));
    const land = ARRIVE[0] + (ARRIVE[1] - ARRIVE[0]) * crossing(b / Math.max(1, nTo - 1));
    timing.set([leave, Math.max(land, leave + 0.2), rng.next(), rng.next()], i * 4);
  }

  const shift = { from: new Vector4(0, 0, 0, 1), to: new Vector4(0, 0, 0, 1) };
  const progress = { value: 0 };
  const uniforms: Uniforms = { uProgress: progress, uFrom: { value: shift.from }, uTo: { value: shift.to } };
  const root = new Group();
  root.visible = false;
  const flight = (geometry: InstancedBufferGeometry) => {
    geometry.setAttribute('aStart', new InstancedBufferAttribute(start, 4));
    geometry.setAttribute('aEnd', new InstancedBufferAttribute(end, 4));
    geometry.setAttribute('aTiming', new InstancedBufferAttribute(timing, 4));
    geometry.setAttribute('aColorA', new InstancedBufferAttribute(colorA, 3));
    geometry.setAttribute('aColorB', new InstancedBufferAttribute(colorB, 3));
    geometry.instanceCount = flights;
    return ctx.track.add(geometry);
  };

  // The atoms themselves.
  const ball = new IcosahedronGeometry(1, 8);
  const beads = new InstancedBufferGeometry();
  beads.setAttribute('position', ball.getAttribute('position'));
  beads.setAttribute('normal', ball.getAttribute('normal'));
  const beadMaterial = ctx.track.add(
    patchMaterial(
      new MeshPhysicalMaterial({ roughness: 0.2, clearcoat: 0.8, clearcoatRoughness: 0.1 }),
      ctx.uniforms,
      {
        key: 'handover-bead',
        uniforms,
        vertexPars: `${FLIGHT}\nvarying vec3 vTint;`,
        deform: `
float e = mu_flightAt(uProgress);
float shown = smoothstep(aTiming.x - 0.06, aTiming.x, uProgress) * (1.0 - smoothstep(aTiming.y, aTiming.y + 0.06, uProgress));
float size = mix(aStart.w * uFrom.w, aEnd.w * uTo.w, e) * (1.0 - 0.3 * sin(e * 3.14159265));
n = position;
p = mu_flightPath(e) + position * size * shown;
vTint = mix(aColorA, aColorB, smoothstep(0.35, 0.65, e));`,
        fragmentPars: 'varying vec3 vTint;',
        fragmentColor: 'diffuseColor.rgb = vTint;',
        fragmentEmissive: `
float muEdge = pow(1.0 - clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0), 2.5);
totalEmissiveRadiance += diffuseColor.rgb * (0.16 + 0.7 * muEdge);`,
      },
    ),
  );

  // Threads: strips that face the camera, from each atom back along its path.
  const strip = new Float32Array((THREAD_STEPS + 1) * 2 * 3);
  const index: number[] = [];
  for (let i = 0; i <= THREAD_STEPS; i++) {
    strip.set([i / THREAD_STEPS, -1, 0, i / THREAD_STEPS, 1, 0], i * 6);
    if (i < THREAD_STEPS) index.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 2, i * 2 + 1, i * 2 + 3);
  }
  const threads = new InstancedBufferGeometry();
  threads.setIndex(index);
  threads.setAttribute('position', new BufferAttribute(strip, 3));
  const threadMaterial = ctx.track.add(
    createShaderMaterial(ctx.uniforms, {
      transparent: true,
      // Depth keeps the threads sharp: the lens would otherwise blur them with the backdrop behind.
      depthWrite: true,
      blending: AdditiveBlending,
      side: DoubleSide,
      uniforms: { ...uniforms, uLight: { value: ctx.palette.bond } },
      vertexShader: THREAD_VERTEX,
      fragmentShader: THREAD_FRAGMENT,
    }),
  );

  // Fine dust that the flights leave in the air.
  const count = scaled(ctx, 14000);
  const pick = (source: Float32Array, size: number) => {
    const out = new Float32Array(count * size);
    for (let i = 0; i < count; i++) {
      for (let c = 0; c < size; c++) out[i * size + c] = source[(i % flights) * size + c]!;
    }
    return new BufferAttribute(out, size);
  };
  const dust = ctx.track.add(new BufferGeometry());
  const grains = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) grains.set([rng.gaussian(), rng.gaussian(), rng.gaussian()], i * 3);
  dust.setAttribute('position', new BufferAttribute(grains, 3));
  dust.setAttribute('aStart', pick(start, 4));
  dust.setAttribute('aEnd', pick(end, 4));
  dust.setAttribute('aTiming', pick(timing, 4));
  dust.setAttribute('aColorA', pick(colorA, 3));
  dust.setAttribute('aColorB', pick(colorB, 3));
  const dustMaterial = ctx.track.add(
    createShaderMaterial(ctx.uniforms, {
      transparent: true,
      depthWrite: false,
      blending: AdditiveBlending,
      uniforms: { ...uniforms, uLight: { value: ctx.palette.bond } },
      vertexShader: DUST_VERTEX,
      fragmentShader: DUST_FRAGMENT,
    }),
  );

  const meshes = [
    new Mesh(flight(beads), beadMaterial),
    new Mesh(flight(threads), threadMaterial),
    new Points(dust, dustMaterial),
  ];
  for (const [i, mesh] of meshes.entries()) {
    mesh.frustumCulled = false;
    mesh.renderOrder = i === 0 ? 0 : 44 + i;
    root.add(mesh);
  }
  return {
    root,
    ...shift,
    setProgress(k) {
      progress.value = k;
      root.visible = k > 0 && k < 1;
    },
  };
}

/** Where a smooth ramp makes the atom with this chain order half grown (see `mu_grow` in molecule.ts). */
function crossing(order: number): number {
  const y = 0.7 * order + 0.15;
  return 0.5 - Math.sin(Math.asin(1 - 2 * y) / 3);
}

const FLIGHT = /* glsl */ `
#include <mu_noise>
uniform float uProgress;
uniform vec4 uFrom;
uniform vec4 uTo;
// Position and radius of the atom on both sides.
attribute vec4 aStart;
attribute vec4 aEnd;
// Departure, landing, two random numbers.
attribute vec4 aTiming;
attribute vec3 aColorA;
attribute vec3 aColorB;
float mu_flightAt(float progress) {
  float k = clamp((progress - aTiming.x) / (aTiming.y - aTiming.x), 0.0, 1.0);
  return k * k * (3.0 - 2.0 * k);
}
vec3 mu_flightPath(float e) {
  vec3 p = mix(aStart.xyz * uFrom.w + uFrom.xyz, aEnd.xyz * uTo.w + uTo.xyz, e);
  float arc = sin(e * 3.14159265);
  // All flights wind loosely around the line between the two molecules, like fibres of one cord.
  float turn = 6.2831853 * aTiming.z + 3.4 * e;
  float reach = arc * (1.2 + 3.6 * aTiming.w) * mix(0.6, 1.0, uMotion);
  return p + vec3(0.6 * sin(turn * 0.5), 0.8 * cos(turn), sin(turn)) * reach;
}`;

const THREAD_VERTEX = /* glsl */ `
uniform float uTime;
uniform float uMotion;
uniform float uPresence;
uniform vec2 uResolution;
uniform vec3 uLight;
varying vec3 vColor;
varying float vSide;
${FLIGHT}
void main() {
  float lag = position.x;
  float head = mu_flightAt(uProgress);
  // The tail drains into the atom after landing.
  float tail = mu_flightAt(uProgress - 0.17);
  float e = mix(head, tail, lag);
  vec4 a = modelViewMatrix * vec4(mu_flightPath(e), 1.0);
  vec4 b = modelViewMatrix * vec4(mu_flightPath(e + 0.01), 1.0);
  vec2 along = b.xy - a.xy;
  vec2 across = vec2(-along.y, along.x) / max(length(along), 1e-5);
  float pixel = -a.z * 2.0 / (projectionMatrix[1][1] * uResolution.y);
  float width = 0.075 * (1.0 - lag);
  // Thinner than a pixel and a half: keep the width, lose light.
  float drawn = max(width, pixel * 1.5);
  a.xy += across * position.y * drawn;
  gl_Position = projectionMatrix * a;
  vSide = position.y;
  float tone = smoothstep(0.35, 0.65, e);
  vec3 tint = mix(mix(aColorA, aColorB, tone), uLight, 0.45);
  float fade = pow(1.0 - lag, 1.6) * smoothstep(0.0, 0.05, head - tail);
  vColor = tint * fade * (width / drawn) * 1.1 * uPresence;
}`;

const THREAD_FRAGMENT = /* glsl */ `
varying vec3 vColor;
varying float vSide;
void main() {
  float light = dot(vColor, vec3(1.0));
  if (light < 0.01) discard;
  gl_FragColor = vec4(vColor * (1.0 - vSide * vSide), 1.0);
}`;

const DUST_VERTEX = /* glsl */ `
uniform float uTime;
uniform float uMotion;
uniform float uPresence;
uniform vec2 uResolution;
uniform vec3 uLight;
varying vec3 vColor;
${FLIGHT}
void main() {
  // Each grain drops out of its flight somewhere on the way and drifts apart.
  float h = mu_hash11(position.x * 71.3 + position.y * 13.7);
  float dropped = mix(aTiming.x, aTiming.y, h);
  float age = uProgress - dropped;
  float e = mu_flightAt(dropped);
  float spread = 0.08 + 2.2 * max(age, 0.0);
  vec3 p = mu_flightPath(e) + position * spread;
  p += mu_curl(p * 0.16 + uTime * 0.05) * max(age, 0.0) * 2.0;
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  float depth = -mv.z;
  gl_Position = projectionMatrix * mv;
  float world = 0.06 + 0.12 * h * h;
  float pixels = world * projectionMatrix[1][1] * uResolution.y * 0.5 / max(depth, 0.1);
  gl_PointSize = clamp(pixels, 2.0, 40.0);
  float life = smoothstep(0.0, 0.015, age) * (1.0 - smoothstep(0.03, 0.3, age)) * (1.0 - smoothstep(0.85, 1.0, uProgress));
  vec3 tint = mix(mix(aColorA, aColorB, smoothstep(0.35, 0.65, e)), uLight, 0.4);
  vColor = tint * life * min(1.0, pixels * pixels / 4.0) * 1.3 * uPresence;
}`;

const DUST_FRAGMENT = /* glsl */ `
varying vec3 vColor;
void main() {
  float a = 1.0 - smoothstep(0.0, 1.0, length(gl_PointCoord - 0.5) * 2.0);
  gl_FragColor = vec4(vColor * a * a, 1.0);
}`;
