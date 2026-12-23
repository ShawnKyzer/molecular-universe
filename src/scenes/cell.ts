import {
  AdditiveBlending,
  BackSide,
  type BufferGeometry,
  Color,
  Group,
  Mesh,
  MeshPhysicalMaterial,
  type Object3D,
  PlaneGeometry,
  Quaternion,
  type ShaderMaterial,
  SphereGeometry,
  Vector3,
} from 'three';
import { createBilayer } from '../components/bilayer';
import { createActin, createMicrotubules, DIMER, Rail } from '../components/cytoskeleton';
import { createGolgi } from '../components/golgi';
import { createMitochondrion } from '../components/mitochondrion';
import { createNucleus } from '../components/nucleus';
import {
  ball,
  createInstances,
  createOrganicMaterial,
  foldedShape,
  pickVertices,
  Places,
  randomTurn,
  withPaint,
} from '../components/organic';
import { createDrifters, createParticles } from '../components/particles';
import { createReticulum } from '../components/reticulum';
import { buildTubes } from '../components/tubes';
import { ramp } from '../engine/ease';
import { lighting } from '../engine/light-presets';
import { createShaderMaterial } from '../engine/materials';
import type { SceneContext, SceneModule } from '../types';
import { Journey, type Stop } from './cell-journey';

interface Station {
  name: 'bilayer' | 'cytoskeleton' | 'mitochondrion' | 'reticulum' | 'golgi' | 'nucleus';
  root: Group;
  /** Points on the subject in the space of `root`. */
  points(n: number, next: () => number): Float32Array;
  /** Extra tilt towards the camera. */
  tilt: number;
  front: number;
  /** Colour of the light that hangs in the cytosol behind it. */
  haze: Color;
}

/** Slots clockwise on two decks. */
const SLOTS = [
  [-33, 12.5],
  [0, 13.5],
  [33, 12.5],
  [33, -12.5],
  [0, -13.5],
  [-33, -12.5],
] as const;

/** A flight through the cytoplasm past six organelles. */
export const cell: SceneModule = {
  id: 'cell',
  title: 'Inside the Human Cell',
  seconds: 60,
  freeCamera: true,
  lighting: lighting({
    key: '#f2f7ff',
    fill: '#2b6bff',
    rim: '#17d3e6',
    keyDir: [-0.5, 0.8, 0.6],
    intensity: 1.05,
    fogDensity: 0.016,
    shaft: 0.5,
  }),
  async create(ctx) {
    const { rng, palette } = ctx;
    const root = new Group();

    const [bilayer, mitochondrion, reticulum, golgi, nucleus] = [
      await createBilayer(ctx),
      await createMitochondrion(ctx),
      await createReticulum(ctx),
      await createGolgi(ctx),
      await createNucleus(ctx, { radius: 8.6 }),
    ];
    const traffic = await createTraffic(ctx);
    const mesh = (geometry: BufferGeometry) => (n: number, next: () => number) => pickVertices(geometry, n, next);
    const stations: Station[] = rng.shuffle([
      {
        name: 'bilayer',
        root: bilayer.root,
        points(n, next) {
          const out = new Float32Array(n * 3);
          for (let i = 0; i < n; i++) {
            const at = Math.floor(next() * (bilayer.points.length / 3)) * 3;
            out.set(bilayer.points.subarray(at, at + 3), i * 3);
          }
          return out;
        },
        tilt: 0.42,
        front: 4,
        haze: palette.bond,
      },
      {
        name: 'cytoskeleton',
        root: traffic.root,
        points: traffic.points,
        tilt: 0,
        front: 1,
        haze: palette.protein,
      },
      {
        name: 'mitochondrion',
        root: mitochondrion.root,
        points: mitochondrion.points,
        tilt: 0.2,
        front: 1.2,
        haze: new Color('#ff8a3a'),
      },
      {
        name: 'reticulum',
        root: reticulum.root,
        points: mesh(reticulum.geometry),
        tilt: 0.42,
        front: 3.5,
        haze: palette.cell,
      },
      { name: 'golgi', root: golgi.root, points: mesh(golgi.geometry), tilt: 0.34, front: 4, haze: palette.bond },
      {
        name: 'nucleus',
        root: nucleus.root,
        points: mesh(nucleus.geometry),
        tilt: 0,
        front: 7.4,
        haze: palette.genetic,
      },
    ] satisfies Station[]);

    // One lap visits the slots in order, either way round, from a random one.
    const direction = rng.sign();
    const first = rng.int(SLOTS.length);
    const stops: Stop[] = stations.map((station, i) => {
      const [x, y] = SLOTS[(first + direction * i + SLOTS.length) % SLOTS.length]!;
      const deep = station.name === 'nucleus' ? -18 : station.name === 'cytoskeleton' ? -15 : -13;
      const center = new Vector3(x + rng.range(-1.5, 1.5), y + rng.range(-1, 1), deep + rng.range(-1, 1));
      const view = new Vector3(x * 0.66 + rng.range(-1.5, 1.5), y * 0.6 + rng.range(-1, 1), 10.5 + rng.range(-1, 1));
      station.root.position.copy(center);
      station.root.lookAt(view.x, center.y, view.z);
      station.root.rotateX(station.tilt + rng.range(-0.06, 0.06));
      station.root.rotateZ(rng.range(-0.16, 0.16));
      root.add(station.root, createHaze(ctx, center, station.haze));
      return { center, view, front: station.front };
    });
    const journey = new Journey(stops, rng.fork());
    await ctx.yield();
    root.updateMatrixWorld(true);
    await addCytoplasm(ctx, root);

    // The last time the camera was placed; its speed setting may differ from that of the scene.
    let gazeTime = 0;
    return {
      root,
      update({ t, motion }) {
        traffic.update(t, motion);
      },
      pose(t, out) {
        gazeTime = t;
        journey.pose(t, out);
      },
      surfacePoints(n) {
        const next = rng.fork();
        const station = stations[Math.round(journey.progress(gazeTime)) % stations.length]!;
        const points = station.points(n, () => next.next());
        station.root.updateMatrixWorld();
        const p = new Vector3();
        for (let i = 0; i < points.length; i += 3)
          p.fromArray(points, i).applyMatrix4(station.root.matrixWorld).toArray(points, i);
        return points;
      },
      card: () =>
        stations[Math.round(journey.progress(gazeTime)) % stations.length]!.name === 'mitochondrion'
          ? 'mitochondrion'
          : 'cell',
      dispose() {},
    };
  },
};

/** Soft coloured light in the fluid behind a station. It never writes depth and stays far below white. */
function createHaze(ctx: SceneContext, center: Vector3, color: Color): Object3D {
  const material = ctx.track.add(
    createShaderMaterial(ctx.uniforms, {
      transparent: true,
      depthWrite: false,
      blending: AdditiveBlending,
      uniforms: { uTint: { value: color }, uSeed: { value: ctx.rng.range(0, 50) } },
      vertexShader: /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv * 2.0 - 1.0;
  // Always faces the camera.
  vec4 mv = modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0);
  mv.xy += position.xy;
  gl_Position = projectionMatrix * mv;
}`,
      fragmentShader: /* glsl */ `
#include <mu_noise>
uniform vec3 uTint;
uniform float uSeed;
uniform float uTime;
uniform float uPresence;
varying vec2 vUv;
void main() {
  float r = length(vUv);
  float cloud = 0.5 + 0.5 * mu_snoise(vec3(vUv * 1.6, uSeed + uTime * 0.02));
  float fine = 0.5 + 0.5 * mu_snoise(vec3(vUv * 4.2 + cloud, uSeed - uTime * 0.03));
  float body = 1.0 - smoothstep(0.0, 1.0, r);
  gl_FragColor = vec4(uTint * body * body * (0.45 + 0.55 * cloud * fine) * 0.055 * uPresence, 1.0);
}`,
    }),
  );
  const mesh = new Mesh(ctx.track.add(new PlaneGeometry(62, 46)), material);
  mesh.position.copy(center).add(new Vector3(0, 0, -16));
  mesh.frustumCulled = false;
  mesh.renderOrder = -50;
  return mesh;
}

/** Microtubules with kinesin-driven vesicles, and actin bundles behind them. */
async function createTraffic(ctx: SceneContext) {
  const { palette } = ctx;
  const rng = ctx.rng.fork();
  const root = new Group();
  const radius = 0.92;
  const slope = rng.sign() * rng.range(0.16, 0.26);
  const phase = rng.range(0, 6);
  // Tracks fan out of a common direction and cross the frame at slightly different depths.
  const lanes = [
    { y: -2.6, z: 1.4, lean: 0 },
    { y: 2.6, z: -2.6, lean: 0.07 },
    { y: 5.6, z: -7.5, lean: -0.05 },
    { y: -6.2, z: -5.5, lean: 0.1 },
  ].map(
    ({ y, z, lean }, i) =>
      new Rail((k, out) => {
        const x = (k - 0.5) * 62;
        return out.set(
          x,
          y + x * (slope + lean) + 0.7 * Math.sin(x * 0.09 + phase + i),
          z - 0.05 * Math.max(0, Math.abs(x) - 7) ** 2 + 0.9 * Math.sin(x * 0.07 + i * 2 + phase),
        );
      }, DIMER * radius),
  );
  root.add(
    ...createMicrotubules(ctx, lanes, {
      radius,
      color: palette.protein.clone().multiplyScalar(0.6),
      second: palette.protein.clone().lerp(palette.bond, 0.3).multiplyScalar(0.6),
      edge: palette.bond.clone().lerp(palette.text, 0.35),
    }),
  );
  await ctx.yield();

  const threads = Array.from({ length: 11 }, (_, i) => {
    const y = -9 + i * 1.8 + rng.range(-0.8, 0.8);
    const z = rng.range(-15, -4);
    const lean = -slope * 2.2 + rng.range(-0.25, 0.25);
    const wave = rng.range(0, 6);
    return new Rail(
      (k, out) => out.set((k - 0.5) * 44, y + (k - 0.5) * 44 * lean + 0.8 * Math.sin(k * 7 + wave), z + 1.5 * Math.sin(k * 5 + wave)),
      0.2,
    );
  });
  root.add(
    createActin(ctx, threads, {
      radius: 0.2,
      color: palette.bond.clone().lerp(palette.genetic, 0.55).multiplyScalar(0.42),
      edge: palette.bond,
    }),
  );
  await ctx.yield();

  // One vesicle per motor: membrane shell, cargo, coiled stalk and two walking heads.
  const shellShape = ball(ctx, 24);
  const cargoShape = await foldedShape(ctx, 6, 0.16);
  const headShape = await foldedShape(ctx, 5, 0.16);
  const stalkShape = ctx.track.add(
    withPaint(
      buildTubes(
        [0, Math.PI].map((offset) => {
          const points: number[] = [];
          const radii: number[] = [];
          for (let i = 0; i <= 40; i++) {
            const k = i / 40;
            points.push(0.07 * Math.cos(k * 16 + offset), 0.35 + k * 1.75, 0.07 * Math.sin(k * 16 + offset));
            radii.push(0.075);
          }
          return { points, radii };
        }),
        7,
      ),
    ),
  );
  const shellMaterial = createOrganicMaterial(ctx, {
    color: palette.cell.clone().lerp(palette.bond, 0.35).multiplyScalar(0.62),
    edge: palette.cell.clone().lerp(palette.text, 0.35),
    opacity: 0.3,
    gloss: 0.9,
    bump: [3.4, 0.05],
    vertexPars: '',
    deform: `
vec4 wob = mu_snoiseGrad(p * 1.1 + uTime * 0.12);
p += n * wob.w * 0.035 * uMotion;`,
  });
  const cargoMaterial = createOrganicMaterial(ctx, {
    color: palette.reaction.clone().multiplyScalar(0.75),
    edge: palette.text,
    glow: palette.reaction,
    glowStrength: 0.3,
    surface: 'paint.z = 0.25;',
  });
  const motorMaterial = createOrganicMaterial(ctx, {
    color: palette.reaction.clone().lerp(palette.text, 0.35).multiplyScalar(0.75),
    edge: palette.text,
    glow: palette.reaction,
    glowStrength: 0.15,
  });
  const riders = [
    { lane: 0, start: 0.42, speed: 0.75, size: 1.75, angle: 0 },
    { lane: 1, start: 0.2, speed: -0.6, size: 1.35, angle: 0.2 },
    { lane: 1, start: 0.75, speed: -0.6, size: 1.1, angle: -0.3 },
    { lane: 0, start: 0.05, speed: 0.75, size: 1.2, angle: 0.3 },
    { lane: 3, start: 0.5, speed: 0.68, size: 1.3, angle: 0.1 },
    { lane: 2, start: 0.55, speed: 0.5, size: 1.4, angle: 0 },
  ].map((spec) => {
    const group = new Group();
    const shell = new Mesh(shellShape, shellMaterial);
    const lift = 2.05 + spec.size * 0.94;
    shell.position.y = lift;
    shell.scale.setScalar(spec.size);
    shell.renderOrder = 12;
    group.add(shell, new Mesh(stalkShape, motorMaterial));
    for (let i = 0; i < 7; i++) {
      const cargo = new Mesh(cargoShape, cargoMaterial);
      cargo.position
        .set(rng.gaussian(), rng.gaussian(), rng.gaussian())
        .normalize()
        .multiplyScalar(spec.size * 0.56 * Math.cbrt(rng.next()));
      cargo.position.y += lift;
      cargo.scale.setScalar(spec.size * rng.range(0.16, 0.26));
      cargo.quaternion.copy(randomTurn(() => rng.next()));
      group.add(cargo);
    }
    const heads = [new Mesh(headShape, motorMaterial), new Mesh(headShape, motorMaterial)] as const;
    for (const head of heads) head.scale.setScalar(0.42);
    group.add(...heads);
    root.add(group);
    // Kinesins walk on top; phase in steps.
    const rail = lanes[spec.lane]!;
    // The rail frame starts its angle from the side vector, which points up.
    return { ...spec, group, heads, rail, start: spec.start * rail.length };
  });

  const position = new Vector3();
  const turn = new Quaternion();
  const stepLength = DIMER * radius;
  function update(t: number, motion: number): void {
    for (const { group, heads, rail, start, speed, size, angle } of riders) {
      const along = (((start + t * speed) % rail.length) + rail.length) % rail.length;
      rail.frame(along, angle, radius, position, turn);
      group.position.copy(position);
      group.quaternion.copy(turn);
      // Boards and leaves far outside the picture.
      const edge = Math.min(along, rail.length - along);
      group.scale.setScalar(Math.max(1e-3, ramp(edge, 0, 5)));
      // Hand over hand: each head rests on its dimer, then swings past the other.
      const stride = along / stepLength / 2;
      for (const [i, head] of heads.entries()) {
        const k = stride + i / 2;
        const cycle = k - Math.floor(k);
        const swing = ramp(cycle, 0.5, 1);
        head.position.set((i ? 1 : -1) * 0.16, 0.26 + 0.3 * Math.sin(Math.PI * swing), (swing - cycle) * 2 * stepLength + 0.3);
      }
      group.rotateZ(0.09 * motion * Math.sin(t * 0.7 + size * 9));
    }
  }
  update(0, 1);

  const p = new Vector3();
  return {
    root,
    update,
    points(n: number, next: () => number): Float32Array {
      const out = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) {
        const rail = lanes[Math.floor(next() * 4)]!;
        rail.frame(rail.length * (0.25 + 0.5 * next()), next() * 6.283, radius, p, turn);
        p.toArray(out, i * 3);
      }
      return out;
    },
  };
}

/** Everything between and behind the stations. */
async function addCytoplasm(ctx: SceneContext, root: Group): Promise<void> {
  const { palette } = ctx;
  const rng = ctx.rng.fork();
  const next = () => rng.next();
  const p = new Vector3();
  root.add(createCytosol(ctx));

  // Long tracks behind the stations tie the whole cell together.
  const farRadius = 0.8;
  const rails = Array.from({ length: 7 }, (_, i) => {
    const y = -30 + i * 10 + rng.range(-2, 2);
    const z = -32 - (i % 3) * 9 + rng.range(-3, 3);
    const lean = rng.range(-0.35, 0.35);
    const wave = rng.range(0, 6);
    return new Rail(
      (k, out) => out.set((k - 0.5) * 230, y + (k - 0.5) * 230 * lean + 3 * Math.sin(k * 8 + wave), z + 4 * Math.sin(k * 7 + wave * 2)),
      DIMER * farRadius,
    );
  });
  root.add(
    ...createMicrotubules(ctx, rails, {
      radius: farRadius,
      color: palette.protein.clone().multiplyScalar(0.4),
      second: palette.protein.clone().lerp(palette.bond, 0.2).multiplyScalar(0.4),
      edge: palette.bond,
      fine: false,
    }),
  );
  await ctx.yield();

  // Distant whole mitochondria.
  const small = await createMitochondrion(ctx, { length: 11, radius: 2.4, open: false, detail: 0.09 });
  const distant = new Places();
  for (let i = 0; i < 11; i++) {
    p.set(rng.range(-70, 70), rng.range(-34, 34), rng.range(-66, -42));
    const turn = randomTurn(next);
    distant.add(p, rng.range(0.8, 1.7), turn, new Color(1, 1, 1), next());
  }
  root.add(
    createInstances(ctx, small.geometry, distant, {
      color: palette.cell.clone().lerp(palette.bond, 0.4).multiplyScalar(0.2),
      second: new Color('#ff8a3a').multiplyScalar(0.55),
      edge: palette.cell.clone().lerp(palette.bond, 0.4),
      gloss: 0.5,
      neutral: 0.8,
      bump: [2.2, 0.03],
      // Cristae glow through the skin as warm bands.
      surface: `
float bands = sin(vLocal.x * 7.5 + 1.6 * mu_snoise(vLocal * 0.9) + sin(vLocal.y * 2.0));
paint.y = smoothstep(-0.5, 0.9, bands) * (0.35 + 0.65 * smoothstep(0.1, 0.9, dot(n, v)));
base = mix(uColor, uSecond, paint.y) * vTint;`,
    }),
  );
  await ctx.yield();

  // Lysosomes, peroxisomes and vesicles in every depth layer, clear of the flight and of the stations.
  const bodies = new Places();
  const cores = new Places();
  const tones = [
    palette.cell.clone().lerp(palette.bond, 0.4),
    palette.bond.clone(),
    palette.cell.clone(),
    palette.protein.clone().lerp(palette.bond, 0.3),
  ];
  const place = (z: number, size: number) => {
    p.set(rng.range(-62, 62), rng.range(-30, 30), z);
    for (const [x, y] of SLOTS) if (z > -26 && Math.hypot((p.x - x) / 13, (p.y - y) / 8.5) < 1) return;
    const turn = randomTurn(next);
    const phase = next();
    bodies.add(p, size, turn, rng.pick(tones).clone().multiplyScalar(0.8), phase);
    cores.add(p, size * rng.range(0.3, 0.55), turn, rng.pick([palette.reaction, palette.genetic, palette.cell]).clone().multiplyScalar(0.6), phase);
  };
  for (let i = 0; i < 46; i++) place(rng.range(-26, -9), rng.range(0.4, 1.25));
  for (let i = 0; i < 70; i++) place(rng.range(-60, -27), rng.range(0.7, 2.6));
  const sway = 'place += 0.6 * uMotion * sin(uTime * vec3(0.17, 0.21, 0.13) + phase * vec3(40.0, 71.0, 93.0));';
  const skins = createInstances(ctx, ball(ctx, 14), bodies, {
    opacity: 0.34,
    edge: palette.text,
    gloss: 0.8,
    bump: [2.6, 0.05],
    deform: `${sway}\np += n * 0.05 * mu_snoise(p * 1.4 + phase * 40.0 + uTime * 0.1 * uMotion);`,
  });
  skins.renderOrder = 10;
  root.add(
    createInstances(ctx, await foldedShape(ctx, 9, 0.15), cores, {
      gloss: 0.3,
      deform: sway,
    }),
    skins,
  );
  await ctx.yield();

  // Crowded macromolecules. Close ones shrink before they reach the lens.
  const shapes = [await foldedShape(ctx, 8, 0.2), await foldedShape(ctx, 12, 0.2)];
  const crowd = [
    { count: 900, size: [0.16, 0.42], box: new Vector3(110, 62, 60), z: -20 },
    { count: 420, size: [0.6, 1.5], box: new Vector3(170, 84, 50), z: -56 },
  ] as const;
  const hues = [
    palette.protein.clone().multiplyScalar(0.55),
    palette.protein.clone().lerp(palette.bond, 0.5).multiplyScalar(0.5),
    palette.genetic.clone().multiplyScalar(0.4),
    palette.cell.clone().lerp(palette.bond, 0.5).multiplyScalar(0.4),
    palette.reaction.clone().multiplyScalar(0.3),
  ];
  for (const [i, layer] of crowd.entries()) {
    const drifters = createDrifters(ctx, shapes[i]!, {
      count: layer.count,
      box: layer.box,
      size: layer.size,
      colors: hues,
      spin: 0.3,
      material: new MeshPhysicalMaterial({ roughness: 0.5 }),
    });
    drifters.position.z = layer.z;
    root.add(drifters);
    await ctx.yield();
  }
  const dust = createParticles(ctx, {
    count: 9000,
    box: new Vector3(130, 70, 80),
    colors: [palette.bond, palette.text, palette.cell, palette.reaction],
    size: [0.03, 0.15],
    brightness: 0.8,
  });
  dust.position.z = -20;
  root.add(dust);
}

/** The far cytosol: dim blue-green clouds instead of empty navy. */
function createCytosol(ctx: SceneContext): Mesh<SphereGeometry, ShaderMaterial> {
  const material = ctx.track.add(
    createShaderMaterial(ctx.uniforms, {
      side: BackSide,
      transparent: true,
      depthWrite: false,
      blending: AdditiveBlending,
      uniforms: {
        uDeep: { value: ctx.palette.protein },
        uWarm: { value: ctx.palette.cell.clone().lerp(ctx.palette.bond, 0.5) },
        uSeed: { value: ctx.rng.range(0, 90) },
      },
      vertexShader: /* glsl */ `
varying vec3 vDirection;
void main() {
  vDirection = position;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`,
      fragmentShader: /* glsl */ `
#include <mu_noise>
uniform vec3 uDeep;
uniform vec3 uWarm;
uniform float uSeed;
uniform float uTime;
uniform float uPresence;
varying vec3 vDirection;
void main() {
  vec3 d = normalize(vDirection);
  float a = 0.5 + 0.5 * mu_snoise(d * 2.1 + uSeed + vec3(0.0, uTime * 0.008, 0.0));
  float b = 0.5 + 0.5 * mu_snoise(d * 5.3 - uSeed + a);
  float body = a * (0.4 + 0.6 * b);
  vec3 color = uDeep * (0.002 + 0.012 * body) + uWarm * 0.007 * a * a * smoothstep(-0.5, 0.6, d.y);
  gl_FragColor = vec4(color * uPresence, 1.0);
}`,
    }),
  );
  const mesh = new Mesh(ctx.track.add(new SphereGeometry(170, 32, 20)), material);
  mesh.frustumCulled = false;
  mesh.renderOrder = -90;
  return mesh;
}
