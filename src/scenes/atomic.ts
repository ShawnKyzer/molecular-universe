import {
  AdditiveBlending,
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
  type ShaderMaterial,
  Vector3,
} from 'three';
import { addAmbience } from '../components/background';
import { randomDirection } from '../components/molecule';
import { createDensityCloud, createOrbital, type OrbitalState } from '../components/orbital';
import { element } from '../data/elements';
import { scaled } from '../engine/context';
import { hold, lerp, pingpong, ramp } from '../engine/ease';
import { lighting } from '../engine/light-presets';
import {
  createDepthMaterial,
  createShaderMaterial,
  type MaterialPatch,
  patchMaterial,
} from '../engine/materials';
import type { Rng } from '../engine/rng';
import type { SceneContext, SceneModule } from '../types';

/** Beats at which one orbital turns into the next. */
const CHANGES = [
  [0.1, 0.165],
  [0.24, 0.305],
  [0.38, 0.445],
] satisfies [number, number][];
const HALF_ANGLE = (104.5 * Math.PI) / 360;
/** O–H distance in the water beat, in world units. */
const BOND = 6.2;

/** Orbitals of one electron, a water molecule sharing its electrons, and a lattice of millions of atoms. */
export const atomic: SceneModule = {
  id: 'atomic',
  title: 'The Atomic World',
  seconds: 55,
  lighting: lighting({
    key: '#dfeaff',
    fill: '#5b35ff',
    rim: '#12d5ff',
    keyDir: [-0.5, 0.7, 0.55],
    shaft: 0.35,
  }),
  async create(ctx) {
    const { rng, palette } = ctx;
    const root = new Group();

    const states: OrbitalState[] = [
      { n: 1, l: 0, m: 0 },
      { n: 2, l: 1, m: 0 },
      { n: 3, l: 2, m: rng.pick([0, 0, 2]) },
      { n: 4, l: 3, m: rng.pick([0, -2, 2, 3]) },
    ];
    const swap = rng.next() < 0.5;
    const orbital = createOrbital(ctx, {
      from: states[0]!,
      to: states[1]!,
      positive: swap ? palette.genetic : palette.bond,
      negative: swap ? palette.bond : palette.genetic,
      grain: 0.6,
    });
    orbital.mesh.rotation.set(-Math.PI / 2 + rng.range(-0.5, 0.5), 0, rng.range(-0.5, 0.5));
    root.add(orbital.mesh);
    await ctx.yield();

    const red = new Color(element(8).color);
    const oxygen = { position: new Vector3(), radius: 2.05, color: red, weight: 1.6 };
    const hydrogens = [-1, 1].map((side) => ({
      side,
      position: new Vector3(),
      radius: 1.5,
      color: palette.text,
      weight: 1.2,
    }));
    const water = new Group();
    const cloud = createDensityCloud(ctx, [oxygen, ...hydrogens], { grain: 0.6, thickness: 0.6 });
    water.add(cloud.mesh);
    water.rotation.z = rng.range(-0.5, 0.5);
    root.add(water);
    const nucleus = createNucleus(ctx, 1.5);
    const protons = [createNucleus(ctx, 1), createNucleus(ctx, 1)];
    water.add(nucleus, ...protons);
    await ctx.yield();

    const salt = rng.next() < 0.5;
    const lattice = createLattice(ctx, salt ? saltSites() : diamondSites(), salt ? 0.2 : 0.16);
    lattice.root.rotation.set(rng.range(0.1, 0.4), rng.range(0, Math.PI), rng.range(-0.25, 0.25));
    root.add(lattice.root);
    await ctx.yield();

    root.add(createFarAtoms(ctx));
    addAmbience(ctx, root, {
      colors: [palette.bond, palette.genetic, palette.text],
      shape: null,
      dust: 3600,
    });

    const direction = rng.sign();
    const start = rng.range(0, Math.PI * 2);
    const tilt = rng.range(0.08, 0.28);
    // Keep the bent molecule legible even when the seeded orbit would see it edge-on.
    water.rotation.y = start + direction * ctx.seconds * 0.69 * 0.05;
    const gold = palette.reaction;
    let now = 0;

    return {
      root,
      update({ t, beat }) {
        now = beat;
        const leg = CHANGES.findIndex(([, end]) => beat < end);
        const from = leg < 0 ? 2 : leg;
        orbital.setStates(states[from]!, states[from + 1]!);
        orbital.setMix(ramp(beat, ...CHANGES[from]!));
        orbital.setOpacity(1 - ramp(beat, 0.53, 0.6));
        orbital.mesh.rotation.y = Math.sin(t * 0.07) * 0.25;

        // The nucleus of the last orbital stays and becomes the oxygen of the water.
        cloud.setOpacity(hold(beat, 0.545, 0.615, 0.74, 0.785));
        const reach = BOND + 9 * (1 - ramp(beat, 0.56, 0.68)) ** 1.5;
        const swing = HALF_ANGLE + 0.7 * (1 - ramp(beat, 0.56, 0.7));
        const joined = hold(beat, 0.56, 0.61, 0.74, 0.78);
        hydrogens.forEach(({ side, position }, i) => {
          position.set(Math.sin(side * swing) * reach, -Math.cos(swing) * reach, 0);
          protons[i]!.position.copy(position);
          glow(protons[i]!, palette.text, joined * 0.75);
        });
        glow(nucleus, NUCLEUS.copy(gold).lerp(red, ramp(beat, 0.53, 0.62)), 1 - ramp(beat, 0.74, 0.785));

        lattice.settle.value = Math.min(1, Math.max(0, (beat - 0.76) / 0.21));
        lattice.root.visible = beat > 0.76;
      },
      pose(t, out) {
        const beat = pingpong(t / ctx.seconds);
        const angle = start + direction * t * 0.05;
        const height = tilt + 0.1 * Math.sin(t * 0.06);
        const inside = hold(beat, 0.755, 0.84, 0.85, 0.96);
        const distance = lerp(37, 36, ramp(beat, 0.1, 0.5)) - 2 * ramp(beat, 0.85, 0.96) - inside * 15;
        out.position
          .set(Math.sin(angle) * Math.cos(height), Math.sin(height), Math.cos(angle) * Math.cos(height))
          .multiplyScalar(distance);
        out.target.set(0, 0, 0).addScaledVector(SIDE.crossVectors(out.position, UP).normalize(), -0.65);
        out.fov = 35;
        const solid = ramp(beat, 0.8, 0.88);
        out.focus = distance - lerp(0, 5, solid);
        // Clouds write no depth: an open lens would blur them with the space behind.
        out.aperture = 0.6 * solid;
      },
      surfacePoints(n) {
        const points =
          now > 0.77
            ? lattice.surfacePoints(n, rng.fork())
            : now > 0.57
              ? waterPoints(n, rng.fork(), [oxygen, ...hydrogens])
              : orbital.surfacePoints(n, rng.fork());
        const parent = now > 0.77 ? lattice.root : now > 0.57 ? water : orbital.mesh;
        parent.updateWorldMatrix(true, false);
        const p = new Vector3();
        for (let i = 0; i < points.length; i += 3) {
          p.fromArray(points, i).applyMatrix4(parent.matrixWorld).toArray(points, i);
        }
        return points;
      },
      card: (t) => {
        const beat = pingpong(t / ctx.seconds);
        return beat < 0.56 ? 'orbital' : beat < 0.77 ? 'water' : salt ? 'salt-crystal' : 'diamond';
      },
      dispose() {},
    };
  },
};

const UP = new Vector3(0, 1, 0);
const SIDE = new Vector3();
const NUCLEUS = new Color();

function waterPoints(n: number, rng: Rng, atoms: { position: Vector3; radius: number }[]): Float32Array {
  const points = new Float32Array(n * 3);
  const p = new Vector3();
  for (let i = 0; i < n; i++) {
    const atom = rng.pick(atoms);
    randomDirection(rng, p).multiplyScalar(atom.radius * rng.range(0.6, 1.6));
    p.add(atom.position).toArray(points, i * 3);
  }
  return points;
}

const BILLBOARD = /* glsl */ `
vec4 mu_billboard(vec3 center, float size) {
  vec4 mv = modelViewMatrix * vec4(center, 1.0);
  mv.xy += position.xy * size;
  return mv;
}`;

type Nucleus = Mesh<PlaneGeometry, ShaderMaterial>;

function glow({ material }: Nucleus, color: Color, strength: number): void {
  material.uniforms.uColor!.value.copy(color);
  material.uniforms.uStrength!.value = strength;
}

/** A point of light with a soft halo, drawn over the cloud around it. */
function createNucleus(ctx: SceneContext, size: number): Nucleus {
  const material = createShaderMaterial(ctx.uniforms, {
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
    uniforms: { uColor: { value: new Color() }, uStrength: { value: 0 }, uHalo: { value: size * 2.4 } },
    vertexShader: /* glsl */ `
uniform float uHalo;
varying vec2 vAt;
${BILLBOARD}
void main() {
  vAt = position.xy;
  gl_Position = projectionMatrix * mu_billboard(vec3(0.0), uHalo);
}`,
    fragmentShader: /* glsl */ `
uniform vec3 uColor;
uniform float uStrength;
uniform float uPresence;
uniform float uTime;
uniform float uMotion;
varying vec2 vAt;
void main() {
  float r = length(vAt);
  float edge = 1.0 - smoothstep(0.55, 1.0, r);
  float breath = 1.0 + 0.07 * uMotion * sin(uTime * 1.1);
  float core = exp(-r * r * 900.0);
  float halo = 0.26 * exp(-r * 13.0) + 0.05 * exp(-r * 4.0);
  vec3 c = mix(uColor, vec3(1.0), core * 0.7) * (core * 1.7 + halo * breath) * edge;
  gl_FragColor = vec4(c * uStrength * uPresence, 1.0);
}`,
  });
  const mesh = new Mesh(ctx.track.add(new PlaneGeometry(2, 2)), ctx.track.add(material));
  mesh.renderOrder = 30;
  mesh.frustumCulled = false;
  return mesh;
}

/** Faint atoms on all sides, far behind the subject: each a cloud with a spark in it. */
function createFarAtoms(ctx: SceneContext): Mesh<InstancedBufferGeometry, ShaderMaterial> {
  const { rng, palette, track } = ctx;
  const count = scaled(ctx, 130);
  const place = new Float32Array(count * 4);
  const tint = new Float32Array(count * 3);
  const p = new Vector3();
  for (let i = 0; i < count; i++) {
    randomDirection(rng, p).multiplyScalar(rng.range(38, 120));
    place.set([p.x, p.y * 0.7, p.z, rng.range(3.5, 9)], i * 4);
    rng.pick([palette.bond, palette.protein, palette.genetic, palette.genetic]).toArray(tint, i * 3);
  }
  const plane = track.add(new PlaneGeometry(2, 2));
  const geometry = track.add(new InstancedBufferGeometry());
  geometry.setIndex(plane.getIndex());
  geometry.setAttribute('position', plane.getAttribute('position'));
  geometry.setAttribute('aPlace', new InstancedBufferAttribute(place, 4));
  geometry.setAttribute('aTint', new InstancedBufferAttribute(tint, 3));
  geometry.instanceCount = count;
  const material = createShaderMaterial(ctx.uniforms, {
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
    vertexShader: /* glsl */ `
attribute vec4 aPlace;
attribute vec3 aTint;
uniform float uTime;
uniform float uFogDensity;
varying vec2 vAt;
varying vec3 vTint;
${BILLBOARD}
void main() {
  vAt = position.xy;
  vec3 k = aPlace.xyz;
  vec3 drift = sin(uTime * vec3(0.05, 0.043, 0.037) + k.yzx) * 2.5;
  vec4 mv = mu_billboard(k + drift, aPlace.w);
  float depth = -mv.z;
  float fog = uFogDensity * depth * 0.7;
  vTint = aTint * exp(-fog * fog) * smoothstep(24.0, 44.0, depth);
  gl_Position = projectionMatrix * mv;
}`,
    fragmentShader: /* glsl */ `
uniform float uPresence;
varying vec2 vAt;
varying vec3 vTint;
void main() {
  float r = length(vAt);
  float edge = 1.0 - smoothstep(0.5, 1.0, r);
  float light = 0.085 * exp(-r * 3.2) + 0.5 * exp(-r * r * 1400.0) + 0.05 * exp(-r * 16.0);
  gl_FragColor = vec4(vTint * light * edge * uPresence, 1.0);
}`,
  });
  const mesh = new Mesh(geometry, track.add(material));
  mesh.frustumCulled = false;
  mesh.renderOrder = -1;
  return mesh;
}

interface Site {
  /** World units, centred. */
  at: Vector3;
  radius: number;
  color: Color;
}
interface Sites {
  atoms: Site[];
  /** Nearest-neighbour distance in world units. */
  bond: number;
}

/** Rock salt, a = 5.640 Å: a cube of alternating ions, drawn at 62 % of their ionic radii. */
function saltSites(): Sites {
  const half = 3;
  const scale = 0.68;
  const step = (5.64 / 2) * scale;
  const colors = [new Color(element(11).color), new Color(element(17).color)];
  const atoms: Site[] = [];
  for (let x = -half; x <= half; x++) {
    for (let y = -half; y <= half; y++) {
      for (let z = -half; z <= half; z++) {
        const chloride = (x + y + z) & 1;
        atoms.push({
          at: new Vector3(x, y, z).multiplyScalar(step),
          radius: (chloride ? 1.81 : 1.02) * scale * 0.62,
          color: colors[chloride]!,
        });
      }
    }
  }
  return { atoms, bond: step };
}

/** Diamond, a = 3.567 Å, cut to the octahedron in which it often grows. */
function diamondSites(): Sites {
  const a = 3.567;
  const scale = 0.92;
  const reach = 3.05 * a;
  const color = new Color('#9db8d6');
  const sites: Vector3[] = [];
  const cells = 4;
  for (let i = -cells; i <= cells; i++) {
    for (let j = -cells; j <= cells; j++) {
      for (let k = -cells; k <= cells; k++) {
        for (const [x, y, z] of DIAMOND_BASIS) {
          // Centred between two atoms, so both sublattices end alike.
          const p = new Vector3(i + x - 0.125, j + y - 0.125, k + z - 0.125).multiplyScalar(a);
          if (Math.abs(p.x) + Math.abs(p.y) + Math.abs(p.z) <= reach) sites.push(p);
        }
      }
    }
  }
  const bond = (a * Math.sqrt(3)) / 4;
  // Loose ends with a single bond do not exist on a real face.
  const kept = sites.filter((p) => sites.filter((q) => p !== q && p.distanceTo(q) < bond * 1.05).length > 1);
  return {
    atoms: kept.map((p) => ({ at: p.multiplyScalar(scale), radius: 0.42 * scale, color })),
    bond: bond * scale,
  };
}

const DIAMOND_BASIS = [
  [0, 0, 0],
  [0.5, 0.5, 0],
  [0.5, 0, 0.5],
  [0, 0.5, 0.5],
  [0.25, 0.25, 0.25],
  [0.75, 0.75, 0.25],
  [0.75, 0.25, 0.75],
  [0.25, 0.75, 0.75],
] as const;

const SETTLE = /* glsl */ `
uniform float uSettle;
float mu_settled(float delay) { return smoothstep(delay * 0.62, delay * 0.62 + 0.38, uSettle); }`;

/** Atoms that drift in from all sides and take their places, the innermost first; then bonds close. */
function createLattice(ctx: SceneContext, { atoms, bond }: Sites, stick: number) {
  const { rng, track, palette } = ctx;
  const root = new Group();
  const settle = { value: 0 };
  const far = Math.max(...atoms.map((a) => a.at.length()));
  const delays = atoms.map((a) => a.at.length() / far);

  const site = new Float32Array(atoms.length * 4);
  const scatter = new Float32Array(atoms.length * 4);
  const tint = new Float32Array(atoms.length * 3);
  const p = new Vector3();
  atoms.forEach((atom, i) => {
    site.set([...atom.at.toArray(), delays[i]!], i * 4);
    randomDirection(rng, p).multiplyScalar(rng.range(5, 16));
    p.addScaledVector(atom.at, 2.6);
    scatter.set([...p.toArray(), atom.radius], i * 4);
    atom.color.toArray(tint, i * 3);
  });
  const atomPatch: MaterialPatch = {
    key: 'atomic-site',
    uniforms: { uSettle: settle },
    vertexPars: `${SETTLE}
attribute vec4 aSite;
attribute vec4 aScatter;
attribute vec3 aTint;
varying vec3 vTint;`,
    deform: `
float s = mu_settled(aSite.w);
float free = 1.0 - s;
float turn = free * free * 1.3;
vec3 from = aScatter.xyz;
from.xz = mat2(cos(turn), sin(turn), -sin(turn), cos(turn)) * from.xz;
from += sin(uTime * vec3(0.31, 0.27, 0.23) + aScatter.zxy) * 1.1 * uMotion;
vec3 c = mix(from, aSite.xyz, s);
c += sin(uTime * vec3(2.3, 1.9, 2.7) + aScatter.xyz * 5.0) * 0.035 * uMotion;
float close = smoothstep(5.0, 11.0, distance((modelMatrix * vec4(c, 1.0)).xyz, cameraPosition));
n = position;
p = c + position * aScatter.w * smoothstep(0.02, 0.2, uSettle) * close;
vTint = aTint;`,
    fragmentPars: 'varying vec3 vTint;',
    fragmentColor: 'diffuseColor.rgb *= vTint * 0.3;',
    // A dark body with a lit skin and a faint heart: an electron shell, not a painted ball.
    fragmentEmissive: `
float muNdv = clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0);
totalEmissiveRadiance += vTint * (0.62 * pow(1.0 - muNdv, 2.4) + 0.16 * pow(muNdv, 9.0));`,
  };
  const sphere = new IcosahedronGeometry(1, 7);
  root.add(
    instanced(ctx, sphere, { aSite: [site, 4], aScatter: [scatter, 4], aTint: [tint, 3] }, atomPatch, {
      roughness: 0.2,
      clearcoat: 0.8,
      clearcoatRoughness: 0.12,
    }),
  );

  const ends: number[] = [];
  for (let i = 0; i < atoms.length; i++) {
    for (let j = i + 1; j < atoms.length; j++) {
      if (atoms[i]!.at.distanceTo(atoms[j]!.at) > bond * 1.05) continue;
      ends.push(
        ...atoms[i]!.at.toArray(),
        Math.max(delays[i]!, delays[j]!),
        ...atoms[j]!.at.toArray(),
        stick,
      );
    }
  }
  const pairs = new Float32Array(ends);
  const a = new Float32Array(pairs.length / 2);
  const b = new Float32Array(pairs.length / 2);
  for (let i = 0; i < pairs.length / 8; i++) {
    a.set(pairs.subarray(i * 8, i * 8 + 4), i * 4);
    b.set(pairs.subarray(i * 8 + 4, i * 8 + 8), i * 4);
  }
  const bondPatch: MaterialPatch = {
    key: 'atomic-bond',
    uniforms: { uSettle: settle },
    vertexPars: `${SETTLE}\nattribute vec4 aFrom;\nattribute vec4 aTo;`,
    deform: `
// Closes from the middle once both atoms have arrived.
float s = smoothstep(0.93, 1.0, mu_settled(aFrom.w));
vec3 axis = aTo.xyz - aFrom.xyz;
vec3 d = normalize(axis);
vec3 u = normalize(cross(d, abs(d.y) < 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0)));
vec3 w = cross(d, u);
n = u * position.x + w * position.z;
p = (aFrom.xyz + aTo.xyz) * 0.5 + axis * position.y * s + n * aTo.w * 0.5 * s;`,
    fragmentEmissive: `
float muEdge = pow(1.0 - clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0), 2.0);
totalEmissiveRadiance *= 0.5 + 0.9 * muEdge;`,
  };
  const rod = new CylinderGeometry(1, 1, 1, 12, 1, true);
  root.add(
    instanced(ctx, rod, { aFrom: [a, 4], aTo: [b, 4] }, bondPatch, {
      color: palette.bond.clone().multiplyScalar(0.35),
      emissive: palette.bond.clone().multiplyScalar(0.2),
      roughness: 0.3,
    }),
  );
  track.add(sphere);
  track.add(rod);

  return {
    root,
    settle,
    surfacePoints(n: number, random: Rng): Float32Array {
      const points = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) {
        const atom = random.pick(atoms);
        randomDirection(random, p)
          .multiplyScalar(atom.radius)
          .add(atom.at)
          .toArray(points, i * 3);
      }
      return points;
    },
  };
}

function instanced(
  ctx: SceneContext,
  shape: BufferGeometry,
  attributes: Record<string, [Float32Array, number]>,
  patch: MaterialPatch,
  look: ConstructorParameters<typeof MeshPhysicalMaterial>[0],
): Mesh {
  const geometry = ctx.track.add(new InstancedBufferGeometry());
  geometry.setIndex(shape.getIndex());
  geometry.setAttribute('position', shape.getAttribute('position'));
  geometry.setAttribute('normal', shape.getAttribute('normal'));
  for (const [name, [data, size]] of Object.entries(attributes)) {
    geometry.setAttribute(name, new InstancedBufferAttribute(data, size));
    geometry.instanceCount = data.length / size;
  }
  const material = ctx.track.add(patchMaterial(new MeshPhysicalMaterial(look), ctx.uniforms, patch));
  const mesh = new Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.castShadow = mesh.receiveShadow = true;
  mesh.customDepthMaterial = ctx.track.add(createDepthMaterial(ctx.uniforms, patch));
  return mesh;
}
