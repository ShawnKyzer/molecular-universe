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

  /** One process that tapers to a fine tip, with side branches that leave from inside it. */
  const grow = (
    from: Vector3,
    heading: Vector3,
    length: number,
    radius: number,
    distance: number,
    level: number,
    bend: number,
  ): void => {
    const steps = Math.max(8, Math.round(length / 0.16));
    const step = length / steps;
    const p = from.clone();
    const d = heading.clone();
    const points: number[] = [];
    const radii: number[] = [];
    const phase = rng.range(0, 6.3);
    const axis = new Vector3(rng.gaussian() * 0.6, rng.gaussian() * 0.6, rng.sign()).normalize();
    const branches = level === 0 ? 0 : Math.round(length * (level === 2 ? 0.55 : 0.6));
    let next = 0;
    let hand = rng.sign();
    for (let i = 0; i <= steps; i++) {
      const k = i / steps;
      const along = k * length;
      points.push(p.x, p.y, p.z);
      // A trumpet where it leaves the soma, slight beads further out.
      const flare = distance === 0 ? 1 + 1.3 * Math.exp(-along * 1.5) : 1;
      const width = (radius * (1 - 0.72 * k) * flare + 0.012) * (1 - k ** 10 * 0.8);
      radii.push(width * (1 + 0.07 * Math.sin(along * 2.6 + phase)));
      if (next < branches && k > (next + 0.75) / (branches + 0.4)) {
        side.crossVectors(axis, d).normalize();
        const child = d
          .clone()
          .addScaledVector(side, hand * rng.range(0.6, 1))
          .normalize();
        const rest = (1 - k) * length;
        grow(
          p,
          child,
          rest * 0.7 + rng.range(0.8, 1.8),
          width * 0.72,
          distance + along,
          level - 1,
          bend * 1.3,
        );
        hand = hand === 1 ? -1 : 1;
        next++;
      }
      side.crossVectors(axis, d);
      d.addScaledVector(side, step * bend * Math.sin(along * 0.8 + phase)).normalize();
      p.addScaledVector(d, step);
    }
    paths.push({ points, radii, distance, branch: phase });
  };

  const dendrites = 6;
  const turn = rng.range(0, Math.PI * 2);
  for (let i = 0; i <= dendrites; i++) {
    const axon = i === dendrites;
    // Spread in the picture plane or away from the viewer, so none hides the soma; the axon takes the last gap.
    const a = turn + ((i + rng.range(-0.2, 0.2)) / (dendrites + 1)) * Math.PI * 2;
    const heading = new Vector3(Math.cos(a), Math.sin(a), rng.range(-0.55, 0.12)).normalize();
    bumps[i]!.set(heading.x, heading.y, heading.z, soma * (axon ? 0.42 : 0.36));
    const from = heading.clone().multiplyScalar(soma * 1.02);
    if (axon) grow(from, heading, 19, 0.36, 0, 1, 0.1);
    else grow(from, heading, rng.range(6, 9), rng.range(0.36, 0.5), 0, 2, 0.22);
  }
  // Wide processes first: they hide the roots of their branches.
  paths.reverse();
  const geometry = track.add(buildTubes(paths, 10));
  const uGrow = { value: 0 };
  const { uTint, uEdge } = cell.front.uniforms;
  const membrane = createMembrane(ctx, {
    radius: 5.6,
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
float tip = smoothstep(0.0, 1.8, uGrow * 21.0 - aDistance);
p = position - normal * aRadius * (1.0 - tip);
n = normal;
muRough = tip;
vRun = vec2(aDistance, aBranch);`,
    surfacePars: 'varying vec2 vRun;',
    // Slow signals leave the soma once the arbor is there.
    surface: `
float run = fract(vRun.x * 0.07 - uTime * 0.075) - 0.5;
float signal = exp(-run * run * 110.0);
vec3 sum = color * alpha + uTint * (soft * 0.07 + lit * 0.05) + uEdge * (broad * broad * 0.4 + signal * (0.07 + 0.22 * ndv * ndv));
alpha = clamp(alpha + 0.72 + signal * 0.2, 0.0, 1.0);
color = sum / alpha;`,
  });
  membrane.mesh.material.uniforms.uTint = cell.front.mesh.material.uniforms.uTint!;
  membrane.mesh.material.uniforms.uEdge = cell.front.mesh.material.uniforms.uEdge!;
  return { membrane, uGrow, geometry };
}

export interface Myofibrils {
  bundle: Mesh;
  nuclei: Mesh;
  uShow: { value: number };
  /** Half length and radius of the fibre at this moment. */
  uSpan: { value: number };
  uGirth: { value: number };
}

/** Banded contractile fibrils in a hexagonal bundle, and the extra nuclei of a muscle fibre under its skin. */
export function createMyofibrils(ctx: SceneContext, kit: CellKit): Myofibrils {
  const { palette, rng, track } = ctx;
  const uniforms = { uShow: { value: 0 }, uSpan: { value: 1 }, uGirth: { value: 1 } };

  const rod = track.add(rodGeometry(160, 12));
  const slots: number[] = [];
  for (let q = -3; q <= 3; q++) {
    for (let r = -3; r <= 3; r++) {
      if (Math.abs(q + r) <= 3)
        slots.push((q + r / 2) / 3.4, (r * Math.sqrt(0.75)) / 3.4, rng.range(-0.06, 0.06));
    }
  }
  const bundleGeometry = track.add(instancedFrom(rod, slots.length / 3));
  bundleGeometry.setAttribute('aFibre', new InstancedBufferAttribute(new Float32Array(slots), 3));
  const rose = new Color('#e2433f');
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
float u = p.x;
float room = sqrt(max(0.0, 1.0 - pow(abs(u), 6.0)));
float show = smoothstep(0.0, 1.0, clamp(uShow * 1.5 - 0.5 * fract(aFibre.z * 71.0 + 0.5), 0.0, 1.0));
vAlong = u * uSpan + aFibre.z;
p = vec3(u * uSpan, (aFibre.xy * 0.93 + p.yz * 0.13 * show) * uGirth * room);`,
        fragmentPars: 'varying float vAlong;',
        // Sarcomere: dark A band with a paler H zone, light I band split by a thin Z line.
        fragmentColor: `
float x = abs(fract(vAlong * 1.9) - 0.5) * 2.0;
float w = max(fwidth(vAlong) * 3.8, 0.1);
float aBand = 1.0 - smoothstep(0.52 - w, 0.52 + w, x);
float hZone = 1.0 - smoothstep(0.12 - w, 0.12 + w, x);
float zLine = smoothstep(0.93 - w, 0.93 + w, x);
diffuseColor.rgb *= mix(vec3(0.95, 0.85, 0.8), vec3(0.34, 0.16, 0.2), aBand) + 0.12 * hZone;
diffuseColor.rgb *= 1.0 - 0.75 * zLine;`,
        fragmentEmissive: `
float muEdge = pow(1.0 - clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0), 2.0);
totalEmissiveRadiance += diffuseColor.rgb * (0.05 + 0.35 * muEdge);`,
      }),
    ),
  );
  bundle.frustumCulled = false;

  const seats: number[] = [];
  for (let i = 0; i < 15; i++)
    seats.push(((i + 0.5) / 15) * 1.7 - 0.85 + rng.range(-0.05, 0.05), i * 2.39996);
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
  return { bundle, nuclei, ...uniforms };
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
