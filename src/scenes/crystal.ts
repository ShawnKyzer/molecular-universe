import {
  BufferAttribute,
  type BufferGeometry,
  Color,
  CylinderGeometry,
  Group,
  IcosahedronGeometry,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Mesh,
  MeshPhysicalMaterial,
  PlaneGeometry,
  Quaternion,
  type ShaderMaterial,
  Vector3,
  Vector4,
} from 'three';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { addAmbience } from '../components/background';
import { clipHalfSpaces, type Crystal, createCrystal } from '../components/crystal';
import { field } from '../components/fields';
import { randomDirection } from '../components/molecule';
import { createParticles } from '../components/particles';
import { element } from '../data/elements';
import type { Baked } from '../data/format';
import { scaled } from '../engine/context';
import { lerp, pingpong, ramp } from '../engine/ease';
import { lighting } from '../engine/light-presets';
import {
  createDepthMaterial,
  createShaderMaterial,
  type MaterialPatch,
  patchMaterial,
} from '../engine/materials';
import type { Rng } from '../engine/rng';
import type { SceneContext, SceneModule } from '../types';

/** Size ratio between the molecular block and the seed crystal it becomes. */
const ZOOM = 6;
const LATTICE_RADIUS = 9.4;
const HERO_RADIUS = 8.8;
/** Distance of the slowest face from the centre of the molecular block, in ångström. */
const BLOCK = 7;

/** Paracetamol: molecules find their places, a crystal grows from them, and the view dives back in. */
export const crystal: SceneModule = {
  id: 'crystal',
  title: 'Pharmaceutical Crystallization',
  seconds: 55,
  lighting: lighting({
    key: '#dce9ff',
    fill: '#4a5dff',
    rim: '#22cfff',
    keyDir: [-0.6, 0.72, 0.3],
    env: 1.6,
    intensity: 1.3,
    shaft: 0.45,
    fogDensity: 0.01,
  }),
  async create(ctx) {
    const { rng, palette } = ctx;
    const data = await ctx.assets.load('paracetamol-crystal');
    const root = new Group();

    // Relative growth distances of the real faces; the habit differs from crystal to crystal.
    const faces = field(data, 'faces');
    const normals = Array.from({ length: faces.length / 4 }, (_, i) => new Vector3().fromArray(faces, i * 4));
    const habit = (long: number) =>
      normals.map((n, i) => faces[i * 4 + 3]! * (Math.abs(n.z) > 0.9 ? long : 1));
    const long = rng.pick([1.35, 1.7, 2.1]);
    const block = habit(long).map((w) => w * BLOCK);
    const shape = planesOf(normals, block);
    const extent = Math.max(...clipHalfSpaces(shape).vertices.map((v) => v.length()));
    const latticeScale = LATTICE_RADIUS / extent;
    const lattice = await createPacking(ctx, data, shape, latticeScale);
    root.add(lattice.mesh);
    await ctx.yield();

    // The hero lies on one of its prism faces.
    const seedOffsets = block.map((w) => (w * latticeScale) / ZOOM);
    const rates = normals.map(() => rng.range(0.82, 1.2));
    const grown = fitted(
      normals,
      seedOffsets.map((w, i) => w * rates[i]!),
      HERO_RADIUS,
    );
    const down = rng.int(4);
    const turn = restOn(normals[down]!, rng.range(0, Math.PI * 2));
    const hero = createCrystal(ctx, planesOf(normals, grown), {
      clarity: rng.range(0.8, 0.92),
      growthLines: 0.55,
      tint: new Color(0.84, 0.94, 1),
      fades: true,
      reflected: true,
      studio: root,
    });
    const floor = -grown[down]!;
    lattice.mesh.quaternion.copy(turn);
    await ctx.yield();

    const direction = rng.sign();
    // When the block is complete the camera looks along a lattice axis, and the order becomes plain to see.
    const axis = lattice.axes
      .map((v) => v.clone().applyQuaternion(turn).normalize())
      .reduce((p, q) => (Math.abs(p.y) <= Math.abs(q.y) ? p : q));
    const start = Math.atan2(axis.x, axis.z) - direction * 0.29 * ctx.seconds * TURN;
    const front = start + direction * 0.62 * ctx.seconds * TURN;

    const macro = new Group();
    const mirror = new Group();
    root.add(macro, mirror);
    const cluster: Grower[] = [
      {
        crystal: hero,
        small: seedOffsets,
        large: grown,
        down,
        x: 0,
        z: 0,
        radius: HERO_RADIUS,
        from: 0.43,
        to: 0.74,
        delays: rates,
      },
    ];
    const wanted = 5 + rng.int(3);
    for (let attempt = 0; attempt < 200 && cluster.length < wanted; attempt++) {
      const radius = cluster.length < 4 ? rng.range(3, 5) : rng.range(2.6, 6.5);
      const distance = cluster.length < 4 ? rng.range(10.5, 17) : rng.range(20, 36);
      const angle = rng.range(0, Math.PI * 2);
      const x = Math.cos(angle) * distance;
      const z = Math.sin(angle) * distance;
      // Nothing large may stand between the lens and the hero.
      if (Math.cos(Math.atan2(x, z) - front) > 0.35 && distance < 30) continue;
      if (cluster.some((c) => Math.hypot(c.x - x, c.z - z) < (c.radius + radius) * 0.92)) continue;
      const base = habit(rng.range(1.1, 2.6)).map((w) => w * rng.range(0.8, 1.25));
      const large = fitted(normals, base, radius);
      const small = large.map((w) => w * 0.03);
      const side = rng.pick([0, 1, 6, 7]);
      const other = createCrystal(ctx, planesOf(normals, large), {
        clarity: rng.range(0.6, 0.95),
        growthLines: rng.range(0.2, 0.8),
        tint: new Color(0.84, 0.94, 1),
        fades: true,
        reflected: true,
        studio: root,
      });
      const q = restOn(normals[side]!, rng.range(0, Math.PI * 2));
      other.mesh.quaternion.copy(q);
      const from = rng.range(0.43, 0.52);
      cluster.push({
        crystal: other,
        small,
        large,
        down: side,
        x,
        z,
        radius,
        from,
        to: from + rng.range(0.18, 0.26),
        delays: normals.map(() => rng.range(0.82, 1.2)),
      });
      await ctx.yield();
    }
    hero.mesh.quaternion.copy(turn);
    for (const { crystal: c } of cluster) {
      c.mesh.renderOrder = 3;
      macro.add(c.mesh);
      const image = c.reflection!.mesh;
      image.renderOrder = 1;
      image.quaternion.copy(c.mesh.quaternion);
      mirror.add(image);
    }
    const ground = createFloor(ctx, cluster.length);
    root.add(ground.mesh);
    await ctx.yield();

    addAmbience(ctx, root, {
      colors: [palette.text, palette.bond, palette.protein],
      shape: null,
      dust: 6500,
    });
    // Larger flakes close to the subject catch the shafts.
    root.add(
      createParticles(ctx, {
        count: 260,
        box: new Vector3(54, 30, 54),
        colors: [palette.text, palette.bond, palette.protein],
        size: [0.08, 0.34],
        brightness: 0.55,
        flow: new Vector3(0.1, -0.16, 0.06),
      }),
    );

    const offsets = new Float64Array(normals.length);
    let currentZoom = 0;

    /** 0 among the molecules, 1 in the world of the grown crystal. */
    const zoomAt = (beat: number) => ramp(beat, 0.31, 0.45) * (1 - ramp(beat, 0.82, 0.97));
    /** Height of the hero's centre above the origin, before the zoom. */
    const centerAt = (beat: number) => floor + offsetAt(cluster[0]!, down, beat);

    return {
      root,
      update({ beat }) {
        const zoom = zoomAt(beat);
        const center = centerAt(beat);
        const size = ZOOM ** (1 - zoom);
        // On the way in the skin closes at once; on the way back it must be gone before the lens gets there.
        const solid = beat < 0.6 ? ramp(zoom, 0.02, 0.4) : ramp(zoom, 0.7, 0.96);
        currentZoom = zoom;

        lattice.settle.value = Math.min(1, beat / 0.3);
        lattice.free.value = 1 - ramp(zoom, 0, 0.4);
        // On the way back the molecules come up sooner, so they already show when the crystal gives way.
        const depth = beat < 0.6 ? zoom : Math.max(0, zoom - 0.42) / 0.58;
        lattice.mesh.scale.setScalar(latticeScale * ZOOM ** -depth);
        lattice.mesh.position.y = center * zoom;
        lattice.mesh.visible = solid < 0.999;

        const shift = center * zoom - size * center;
        const height = shift + size * floor;
        macro.scale.setScalar(size);
        macro.position.y = shift;
        mirror.scale.set(size, -size, size);
        mirror.position.y = 2 * height - shift;
        const stone = beat < 0.6 ? ramp(zoom, 0.35, 0.85) : ramp(zoom, 0.72, 0.98);
        cluster.forEach((grower, i) => {
          const { crystal: c, x, z } = grower;
          for (let k = 0; k < offsets.length; k++) offsets[k] = offsetAt(grower, k, beat);
          c.setOffsets(offsets);
          c.mesh.position.set(x, floor + offsets[grower.down]!, z);
          c.reflection!.mesh.position.copy(c.mesh.position);
          c.reflection!.floor.value = height;
          c.setOpacity(solid, Math.min(solid, stone));
          ground.bodies[i]!.set(
            x * size,
            z * size,
            c.mesh.geometry.boundingSphere!.radius * size * 0.72,
            i * 3.7,
          );
        });
        ground.mesh.position.y = height;
        ground.opacity.value = stone;
        ground.mesh.visible = stone > 0.001;
      },
      pose(t, out) {
        const beat = pingpong(t / ctx.seconds);
        const zoom = zoomAt(beat);
        const angle = start + direction * t * TURN;
        const height = lerp(0.24, 0.27, zoom) + 0.05 * Math.sin(t * 0.07);
        const molecular = lerp(38, 35, ramp(beat, 0, 0.3));
        const above =
          lerp(19, 35, ramp(beat, 0.44, 0.68)) - 7 * ramp(beat, 0.74, 0.86) + 7 * ramp(beat, 0.87, 1);
        const distance = lerp(molecular, above, beat < 0.6 ? zoom : 1);
        out.position
          .set(Math.sin(angle) * Math.cos(height), Math.sin(height), Math.cos(angle) * Math.cos(height))
          .multiplyScalar(distance);
        out.target.set(0, centerAt(beat) * zoom, 0);
        out.position.y += out.target.y;
        SIDE.crossVectors(SIDE.copy(out.position).sub(out.target), UP).normalize();
        out.target.addScaledVector(SIDE, -distance * 0.02);
        out.fov = 35;
        out.focus = distance - 0.22 * (distance - 10);
        out.aperture = lerp(0.6, 0.8, zoom);
      },
      surfacePoints(n) {
        const source = currentZoom > 0.6 ? hero : lattice;
        const points = source.surfacePoints(n, rng.fork());
        source.mesh.updateWorldMatrix(true, false);
        const p = new Vector3();
        for (let i = 0; i < points.length; i += 3) {
          p.fromArray(points, i).applyMatrix4(source.mesh.matrixWorld).toArray(points, i);
        }
        return points;
      },
      card: () => 'paracetamol-crystal',
      dispose() {},
    };
  },
};

/** Radians per second. */
const TURN = 0.043;
const UP = new Vector3(0, 1, 0);
const SIDE = new Vector3();

/** One crystal on the floor. Face `i` moves from `small[i]` to `large[i]`, each at its own pace. */
interface Grower {
  crystal: Crystal;
  small: readonly number[];
  large: readonly number[];
  down: number;
  x: number;
  z: number;
  radius: number;
  from: number;
  to: number;
  delays: readonly number[];
}

function offsetAt({ small, large, from, to, delays }: Grower, face: number, beat: number): number {
  const k = ramp(beat, from, lerp(from, to, 0.78 + 0.2 * (delays[face]! - 0.82) * 2.6));
  return lerp(small[face]!, large[face]!, k);
}

function planesOf(normals: readonly Vector3[], offsets: readonly number[]): Vector4[] {
  return normals.map((n, i) => new Vector4(n.x, n.y, n.z, offsets[i]!));
}

/** Scales plane distances so that the farthest corner lies at `radius`. */
function fitted(normals: readonly Vector3[], offsets: readonly number[], radius: number): number[] {
  const far = Math.max(...clipHalfSpaces(planesOf(normals, offsets)).vertices.map((v) => v.length()));
  return offsets.map((w) => (w * radius) / far);
}

/** Turns the face with this normal to the ground. */
function restOn(normal: Vector3, yaw: number): Quaternion {
  const q = new Quaternion().setFromUnitVectors(normal, new Vector3(0, -1, 0));
  return q.premultiply(new Quaternion().setFromAxisAngle(UP, yaw));
}

/** The experimental packing, cut to the crystal's own shape, plus free molecules in the solution around it. */
async function createPacking(ctx: SceneContext, data: Baked, shape: readonly Vector4[], scale: number) {
  const { rng, palette, track } = ctx;
  const position = field(data, 'position');
  const elements = field(data, 'element');
  const molecule = field(data, 'molecule');
  const bonds = field(data, 'bonds');
  const cell = data.meta.cell as [number, number, number][];
  const [a, b, c] = cell.map((v) => new Vector3(...v)) as [Vector3, Vector3, Vector3];
  const settle = { value: 0 };
  const free = { value: 1 };
  const mesh = new Group();
  const homes: Vector3[] = [];
  const starts: Vector3[] = [];
  const delays: number[] = [];
  const reach = LATTICE_RADIUS / scale;
  const wanderers = scaled(ctx, 14);
  const patch = packingPatch(settle, free, reach);

  const copies = Math.max(...molecule) + 1;
  for (let m = 0; m < copies; m++) {
    const atoms = [...elements.keys()].filter((i) => molecule[i] === m);
    const center = new Vector3();
    for (const i of atoms) center.add(new Vector3().fromArray(position, i * 3));
    center.divideScalar(atoms.length);

    const home: number[] = [];
    const from: number[] = [];
    const spin: number[] = [];
    const place = (site: Vector3, start: Vector3, delay: number, loose: number) => {
      home.push(site.x, site.y, site.z, delay);
      from.push(start.x, start.y, start.z, loose);
      const axis = randomDirection(rng, new Vector3());
      spin.push(axis.x, axis.y, axis.z, rng.next());
    };
    for (let i = -6; i <= 6; i++) {
      for (let j = -6; j <= 6; j++) {
        for (let k = -6; k <= 6; k++) {
          const site = center.clone().addScaledVector(a, i).addScaledVector(b, j).addScaledVector(c, k);
          if (shape.some((p) => p.x * site.x + p.y * site.y + p.z * site.z > p.w)) continue;
          const start = site
            .clone()
            .normalize()
            .multiplyScalar(reach * rng.range(1.1, 2.1));
          start.add(randomDirection(rng, new Vector3()).multiplyScalar(reach * 0.45));
          const delay = Math.max(0, (site.length() / reach - 0.26) / 0.74) * rng.range(0.9, 1);
          place(site, start, delay, 0);
          homes.push(site);
          starts.push(start);
          delays.push(delay);
        }
      }
    }
    for (let i = 0; i < wanderers; i++) {
      const start = randomDirection(rng, new Vector3()).multiplyScalar(reach * rng.range(2.4, 7));
      place(start, start, 0, 1);
    }

    const base = moleculeGeometry(position, elements, bonds, atoms, center, palette.bond);
    const geometry = track.add(new InstancedBufferGeometry());
    geometry.setIndex(base.getIndex());
    for (const [name, attribute] of Object.entries(base.attributes)) geometry.setAttribute(name, attribute);
    geometry.setAttribute('aHome', new InstancedBufferAttribute(new Float32Array(home), 4));
    geometry.setAttribute('aFrom', new InstancedBufferAttribute(new Float32Array(from), 4));
    geometry.setAttribute('aSpin', new InstancedBufferAttribute(new Float32Array(spin), 4));
    geometry.instanceCount = home.length / 4;
    const material = track.add(
      patchMaterial(
        new MeshPhysicalMaterial({
          vertexColors: true,
          roughness: 0.26,
          clearcoat: 0.6,
          clearcoatRoughness: 0.15,
        }),
        ctx.uniforms,
        patch,
      ),
    );
    const part = new Mesh(geometry, material);
    part.frustumCulled = false;
    part.castShadow = part.receiveShadow = true;
    part.customDepthMaterial = track.add(createDepthMaterial(ctx.uniforms, patch));
    mesh.add(part);
    await ctx.yield();
  }

  return {
    mesh,
    axes: [a, b, c],
    settle,
    free,
    /** In the space of `mesh`. */
    surfacePoints(n: number, random: Rng): Float32Array {
      const points = new Float32Array(n * 3);
      const p = new Vector3();
      for (let i = 0; i < n; i++) {
        const k = random.int(homes.length);
        const at = delays[k]! <= settle.value ? homes[k]! : starts[k]!;
        randomDirection(random, p)
          .multiplyScalar(random.range(1, 3))
          .add(at)
          .toArray(points, i * 3);
      }
      return points;
    },
  };
}

/** Ball-and-stick geometry of the listed atoms around `center`, in ångström, coloured per vertex. */
function moleculeGeometry(
  position: ArrayLike<number>,
  elements: ArrayLike<number>,
  bonds: ArrayLike<number>,
  atoms: readonly number[],
  center: Vector3,
  bondColor: Color,
): BufferGeometry {
  const ball = new IcosahedronGeometry(1, 2);
  ball.deleteAttribute('uv');
  const smooth = mergeVertices(ball);
  const parts: BufferGeometry[] = [];
  const paint = (geometry: BufferGeometry, color: Color, glow: number) => {
    const count = geometry.getAttribute('position').count;
    const colors = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) color.toArray(colors, i * 3);
    geometry.setAttribute('color', new BufferAttribute(colors, 3));
    geometry.setAttribute('aGlow', new BufferAttribute(new Float32Array(count).fill(glow), 1));
    parts.push(geometry);
  };
  const at = (i: number) => new Vector3().fromArray(position, i * 3).sub(center);
  for (const i of atoms) {
    const { vdw, color } = element(elements[i]!);
    const p = at(i);
    const radius = vdw * (elements[i] === 1 ? 0.2 : 0.29);
    // Carbon a little lighter than in the table: dozens of molecules shade each other.
    const tint = new Color(color);
    if (elements[i] === 6) tint.multiplyScalar(1.35);
    paint(smooth.clone().scale(radius, radius, radius).translate(p.x, p.y, p.z), tint, 0);
  }
  for (let k = 0; k < bonds.length; k += 2) {
    if (!atoms.includes(bonds[k]!)) continue;
    const from = at(bonds[k]!);
    const axis = at(bonds[k + 1]!).sub(from);
    const rod = new CylinderGeometry(0.13, 0.13, axis.length(), 8, 1, true);
    rod.deleteAttribute('uv');
    rod.applyQuaternion(new Quaternion().setFromUnitVectors(UP, axis.clone().normalize()));
    from.addScaledVector(axis, 0.5);
    rod.translate(from.x, from.y, from.z);
    paint(rod, bondColor.clone().multiplyScalar(0.3), 1);
  }
  return mergeGeometries(parts);
}

function packingPatch(settle: { value: number }, free: { value: number }, reach: number): MaterialPatch {
  return {
    key: 'packing',
    uniforms: { uSettle: settle, uFree: free, uReach: { value: reach } },
    vertexPars: /* glsl */ `
uniform float uSettle;
uniform float uFree;
attribute vec4 aHome;
attribute vec4 aFrom;
attribute vec4 aSpin;
attribute float aGlow;
varying float vGlow;
varying float vShade;
uniform float uReach;
vec3 mu_turn(vec3 v, vec3 axis, float angle) {
  float c = cos(angle);
  return v * c + cross(axis, v) * sin(angle) + axis * dot(axis, v) * (1.0 - c);
}`,
    deform: /* glsl */ `
float loose = aFrom.w;
float s = (1.0 - loose) * smoothstep(aHome.w - 0.3, aHome.w, uSettle);
float phase = aSpin.w * 6.2831853;
vec3 wander = sin(uTime * vec3(0.17, 0.13, 0.15) * (0.6 + aSpin.w) + aFrom.zxy + phase) * vec3(3.5, 4.5, 3.5) * uMotion;
vec3 c = mix(aFrom.xyz + wander, aHome.xyz, s);
c += sin(uTime * vec3(1.9, 2.3, 1.6) + aHome.xyz) * 0.05 * uMotion;
// Tumbles freely, then finds the one orientation that fits.
float angle = (1.0 - s) * (uTime * 0.16 * (0.5 + aSpin.w) + phase);
float close = smoothstep(6.0, 14.0, distance((modelMatrix * vec4(c, 1.0)).xyz, cameraPosition));
p = c + mu_turn(p, aSpin.xyz, angle) * mix(1.0, uFree, loose) * close;
n = mu_turn(n, aSpin.xyz, angle);
vGlow = aGlow;
// Light reaches the inside of the block only between its molecules.
vShade = mix(0.75, mix(0.2, 0.95, smoothstep(0.35, 0.95, length(aHome.xyz) / uReach)), s);`,
    fragmentPars: 'varying float vGlow;\nvarying float vShade;',
    fragmentColor: 'diffuseColor.rgb *= vShade;',
    fragmentEmissive: /* glsl */ `
float muRim = pow(1.0 - clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0), 2.6);
totalEmissiveRadiance += diffuseColor.rgb * (0.12 + 0.7 * muRim + vGlow * (0.35 + 0.6 * muRim));`,
  };
}

/** Polished dark stone: mirrors by angle, holds a pool of key light, shadows and caustics, and has no horizon. */
function createFloor(ctx: SceneContext, count: number) {
  // x, z, radius and noise seed of each crystal, in world units.
  const bodies = Array.from({ length: count }, () => new Vector4(0, 0, 1, 0));
  const opacity = { value: 0 };
  const material = createShaderMaterial(ctx.uniforms, {
    transparent: true,
    defines: { BODIES: count },
    uniforms: { uBodies: { value: bodies }, uOpacity: opacity },
    vertexShader: /* glsl */ `
uniform vec3 uKeyDir;
varying vec3 vWorld;
varying vec2 vHere;
flat varying vec2 vAway;
void main() {
  vec4 world = modelMatrix * vec4(position, 1.0);
  vWorld = world.xyz;
  vHere = position.xz;
  // The scene may be turned, so the light comes back into its own space.
  vAway = -normalize((uKeyDir * mat3(modelMatrix)).xz);
  gl_Position = projectionMatrix * viewMatrix * world;
}`,
    fragmentShader: /* glsl */ `
#include <mu_noise>
#include <mu_light>
uniform vec4 uBodies[BODIES];
uniform float uOpacity;
uniform float uPresence;
uniform float uTime;
uniform float uMotion;
varying vec3 vWorld;
varying vec2 vHere;
flat varying vec2 vAway;
float ridge(vec2 p, float seed) {
  float a = 1.0 - abs(mu_snoise(vec3(p, seed)));
  return a * a * a * a * a * a;
}
void main() {
  vec3 toEye = cameraPosition - vWorld;
  float distance = length(toEye);
  vec3 v = toEye / distance;
  float grazing = 1.0 - clamp(v.y, 0.0, 1.0);
  float mirror = mix(0.1, 0.72, grazing * grazing * grazing);
  vec2 q = vHere;
  float grain = mu_snoise(vec3(q * 0.55, 2.0)) * 0.5 + mu_snoise(vec3(q * 2.3, 5.0)) * 0.3;
  float pool = exp(-dot(q, q) / 420.0);
  vec3 light = uKeyColor * vec3(0.5, 0.8, 1.2) * uKeyDir.y * 0.055 * pool * (1.0 + 0.35 * grain);
  vec3 caustic = vec3(0.0);
  float shade = 1.0;
  for (int i = 0; i < BODIES; i++) {
    vec4 body = uBodies[i];
    vec2 p = (q - body.xy) / max(body.z, 0.05);
    float along = dot(p, vAway);
    float side = dot(p, vec2(-vAway.y, vAway.x));
    if (abs(side) > 2.4 || along > 5.0 || along < -2.4) continue;
    shade *= 1.0 - 0.75 * exp(-dot(p, p) * 1.1);
    shade *= 1.0 - 0.5 * exp(-side * side * 1.7) * smoothstep(-0.4, 0.6, along) * exp(-max(along - 0.6, 0.0) * 0.9);
    float reach = smoothstep(0.5, 1.2, along) * exp(-(along - 0.9) * 0.95) * exp(-side * side * 1.5);
    if (reach < 0.004) continue;
    float slow = uTime * 0.02 * uMotion + body.w;
    vec2 s = vec2(side * 1.9, along * 0.75);
    // Each colour bends by its own amount.
    vec3 web = vec3(ridge(s, slow), ridge(s * 1.035 + 0.02, slow), ridge(s * 1.07 + 0.04, slow));
    caustic += web * reach;
  }
  vec3 color = uFogColor * 0.95 + light * shade + uKeyColor * caustic * 0.16;
  // Its own sheen where the rim light grazes the stone.
  color += uRimColor * 0.012 * grazing * grazing * pool * shade;
  float edge = 1.0 - smoothstep(14.0, 80.0, length(q));
  color = mu_applyFog(color, distance);
  gl_FragColor = vec4(color, (1.0 - mirror) * edge * uOpacity * uPresence);
}`,
  });
  const geometry = ctx.track.add(new PlaneGeometry(160, 160).rotateX(-Math.PI / 2));
  const mesh: Mesh<PlaneGeometry, ShaderMaterial> = new Mesh(geometry, ctx.track.add(material));
  mesh.renderOrder = 2;
  return { mesh, bodies, opacity };
}
