import {
  BufferAttribute,
  BufferGeometry,
  Color,
  InstancedBufferAttribute,
  Mesh,
  MeshPhysicalMaterial,
  Vector3,
  type Vector4,
} from 'three';
import { patchMaterial } from '../engine/materials';
import type { SceneContext } from '../types';
import { type CellKit, instancedFrom, type LivingCell } from './living-cell';
import { createMembrane, type Membrane } from './membrane';
import { buildTubes, type TubePath } from './tubes';

export interface Neurites {
  membrane: Membrane;
  uGrow: { value: number };
  geometry: BufferGeometry;
}

/** Dendrites and one axon that grow out of a soma at the origin; `bumps` receives their directions. */
export function createNeurites(
  ctx: SceneContext,
  soma: number,
  cell: LivingCell,
  bumps: Vector4[],
): Neurites {
  const { rng, track } = ctx;
  const paths: TubePath[] = [];
  const side = new Vector3();

  const walk = (
    from: Vector3,
    heading: Vector3,
    length: number,
    radius: number,
    end: number,
    distance: number,
    depth: number,
    bend: number,
  ): void => {
    const steps = Math.max(6, Math.round(length / 0.2));
    const step = length / steps;
    const p = from.clone();
    const d = heading.clone();
    const points: number[] = [];
    const radii: number[] = [];
    const phase = rng.range(0, 6.3);
    const axis = new Vector3(rng.gaussian(), rng.gaussian(), rng.gaussian() * 0.5).normalize();
    const branch = rng.next();
    for (let i = 0; i <= steps; i++) {
      const k = i / steps;
      points.push(p.x, p.y, p.z);
      // Slight beads, as in living dendrites.
      radii.push((radius + (end - radius) * k) * (1 + 0.09 * Math.sin(k * length * 2.6 + phase)));
      side.crossVectors(axis, d);
      d.addScaledVector(side, step * bend * Math.sin(k * length * 0.7 + phase)).normalize();
      p.addScaledVector(d, step);
    }
    paths.push({ points, radii, distance, branch });
    if (depth === 0) return;
    const spread = rng.range(0.32, 0.55);
    side.set(-d.y, d.x, rng.range(-0.5, 0.5)).normalize();
    for (const sign of [1, -1]) {
      const child = d.clone().addScaledVector(side, sign * spread * rng.range(0.7, 1.3)).normalize();
      walk(p, child, length * rng.range(0.6, 0.85), end * 0.86, end * 0.42, distance + length, depth - 1, bend);
    }
  };

  const dendrites = 6;
  const turn = rng.range(0, Math.PI * 2);
  for (let i = 0; i <= dendrites; i++) {
    const axon = i === dendrites;
    // Spread in the picture plane, with some depth; the axon takes the last gap.
    const a = turn + ((i + rng.range(-0.18, 0.18)) / (dendrites + 1)) * Math.PI * 2;
    const heading = new Vector3(Math.cos(a), Math.sin(a), rng.range(-0.45, 0.45)).normalize();
    bumps[i]!.set(heading.x, heading.y, heading.z, soma * (axon ? 0.42 : 0.34));
    const from = heading.clone().multiplyScalar(soma * 0.92);
    if (axon) walk(from, heading, 12, 0.36, 0.2, 0, 2, 0.12);
    else walk(from, heading, rng.range(2.4, 3.4), rng.range(0.34, 0.48), 0.2, 0, 3, 0.3);
  }
  const geometry = track.add(buildTubes(paths, 10));
  const uGrow = { value: 0 };
  const { uTint, uEdge } = cell.front.uniforms;
  const membrane = createMembrane(ctx, {
    radius: 5.9,
    amplitude: 0.1,
    frequency: 2.2,
    tint: uTint.value,
    edge: uEdge.value,
    clarity: 0.5,
    geometry,
    uniforms: { uGrow },
    shapePars: `
attribute float aDistance;
attribute float aRadius;
attribute float aBranch;
uniform float uGrow;
varying vec2 vRun;`,
    // Everything beyond the growing tip has no width yet.
    shape: `
float tip = smoothstep(0.0, 1.8, uGrow * 19.0 - aDistance);
p = position - normal * aRadius * (1.0 - tip);
n = normal;
muRough = tip;
vRun = vec2(aDistance, aBranch);`,
    surfacePars: 'varying vec2 vRun;',
    // Slow signals leave the soma once the arbor is there.
    surface: `
float run = fract(vRun.x * 0.07 - uTime * 0.075) - 0.5;
color += uEdge * exp(-run * run * 90.0) * 0.55;
alpha = clamp(alpha + 0.12 + exp(-run * run * 90.0) * 0.2, 0.0, 1.0);`,
  });
  membrane.mesh.material.uniforms.uTint = cell.front.mesh.material.uniforms.uTint!;
  membrane.mesh.material.uniforms.uEdge = cell.front.mesh.material.uniforms.uEdge!;
  return { membrane, uGrow, geometry };
}

export interface Myofibrils {
  bundle: Mesh;
  nuclei: Mesh;
  uShow: { value: number };
}

/** Banded contractile fibrils in a hexagonal bundle, and the extra nuclei of a muscle fibre under its skin. */
export function createMyofibrils(
  ctx: SceneContext,
  kit: CellKit,
  halfLength: number,
  radius: number,
): Myofibrils {
  const { palette, rng, track } = ctx;
  const uShow = { value: 0 };
  const uniforms = { uShow, uSpan: { value: halfLength }, uGirth: { value: radius } };

  const rod = track.add(rodGeometry(128, 12));
  const slots: number[] = [];
  for (let q = -2; q <= 2; q++) {
    for (let r = -2; r <= 2; r++) {
      if (Math.abs(q + r) <= 2) slots.push((q + r / 2) / 2.45, (r * Math.sqrt(0.75)) / 2.45, rng.range(-0.05, 0.05));
    }
  }
  const bundleGeometry = track.add(instancedFrom(rod, slots.length / 3));
  bundleGeometry.setAttribute('aFibre', new InstancedBufferAttribute(new Float32Array(slots), 3));
  const rose = new Color('#ff5a5f').lerp(palette.genetic, 0.18);
  const bundle = new Mesh(
    bundleGeometry,
    track.add(
      patchMaterial(new MeshPhysicalMaterial({ color: rose, roughness: 0.4, clearcoat: 0.4 }), ctx.uniforms, {
        key: 'myofibril',
        uniforms,
        vertexPars: `
attribute vec3 aFibre;
uniform float uShow;
uniform float uSpan;
uniform float uGirth;
varying float vAlong;`,
        deform: `
float u = p.x * 0.93;
float room = sqrt(max(0.0, 1.0 - pow(abs(u), 6.0)));
float show = smoothstep(0.0, 1.0, clamp(uShow * 1.6 - 0.6 * abs(u), 0.0, 1.0));
vAlong = u * uSpan + aFibre.z;
p = vec3(u * uSpan, (aFibre.xy * 0.82 + p.yz * 0.155) * uGirth * room * show);`,
        fragmentPars: 'varying float vAlong;',
        // Sarcomere: dark A band with a paler H zone, light I band split by a thin Z line.
        fragmentColor: `
float x = abs(fract(vAlong * 1.05) - 0.5) * 2.0;
float w = max(fwidth(vAlong) * 2.1, 0.03);
float aBand = 1.0 - smoothstep(0.52 - w, 0.52 + w, x);
float hZone = 1.0 - smoothstep(0.12 - w, 0.12 + w, x);
float zLine = smoothstep(0.93 - w, 0.93 + w, x);
diffuseColor.rgb *= mix(vec3(1.35, 1.1, 1.0), vec3(0.42, 0.24, 0.36), aBand) + 0.28 * hZone;
diffuseColor.rgb *= 1.0 - 0.75 * zLine;`,
        fragmentEmissive: `
float muEdge = pow(1.0 - clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0), 2.0);
totalEmissiveRadiance += diffuseColor.rgb * (0.12 + 0.5 * muEdge);`,
      }),
    ),
  );
  bundle.frustumCulled = false;

  const seats: number[] = [];
  for (let i = 0; i < 9; i++) seats.push(((i + 0.5) / 9) * 1.7 - 0.85 + rng.range(-0.05, 0.05), i * 2.39996);
  const seatGeometry = track.add(instancedFrom(kit.vesicle, seats.length / 2));
  seatGeometry.setAttribute('aSeat', new InstancedBufferAttribute(new Float32Array(seats), 2));
  const nuclei = new Mesh(
    seatGeometry,
    track.add(
      patchMaterial(
        new MeshPhysicalMaterial({ color: palette.genetic, roughness: 0.45, clearcoat: 0.3 }),
        ctx.uniforms,
        {
          key: 'myonucleus',
          uniforms,
          vertexPars: `
attribute vec2 aSeat;
uniform float uShow;
uniform float uSpan;
uniform float uGirth;`,
          deform: `
float room = sqrt(max(0.0, 1.0 - pow(abs(aSeat.x), 6.0)));
vec3 away = vec3(0.0, cos(aSeat.y), sin(aSeat.y));
vec3 flat_ = vec3(0.62, 0.3, 0.3);
flat_ *= smoothstep(0.35, 1.0, uShow);
vec3 q = p * flat_;
q -= away * dot(q, away) * 0.45;
n = normalize(n / max(flat_, vec3(1e-3)) + away * dot(n, away));
p = vec3(aSeat.x * uSpan, away.yz * uGirth * room * 0.93) + q;`,
          fragmentEmissive: `
float muEdge = pow(1.0 - clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0), 2.2);
totalEmissiveRadiance += diffuseColor.rgb * (0.12 + 0.8 * muEdge);`,
        },
      ),
    ),
  );
  nuclei.frustumCulled = false;
  return { bundle, nuclei, uShow };
}

/** Unit rod along x with rounded ends hidden by the taper of the bundle. */
function rodGeometry(segments: number, sides: number): BufferGeometry {
  const row = sides + 1;
  const position = new Float32Array((segments + 1) * row * 3);
  const normal = new Float32Array(position.length);
  const index: number[] = [];
  let v = 0;
  for (let i = 0; i <= segments; i++) {
    for (let j = 0; j <= sides; j++, v++) {
      const a = (j / sides) * Math.PI * 2;
      position.set([(i / segments) * 2 - 1, Math.cos(a), Math.sin(a)], v * 3);
      normal.set([0, Math.cos(a), Math.sin(a)], v * 3);
      if (i < segments && j < sides) index.push(v, v + 1, v + row, v + 1, v + row + 1, v + row);
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(position, 3));
  geometry.setAttribute('normal', new BufferAttribute(normal, 3));
  geometry.setIndex(index);
  return geometry;
}
