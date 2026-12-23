import { BackSide, type BufferGeometry, Color, Group, Mesh, Quaternion, Vector3 } from 'three';
import type { SceneContext } from '../types';
import {
  ball,
  createInstances,
  createOrganicMaterial,
  foldedShape,
  fuse,
  Places,
  withPaint,
} from './organic';
import { buildTubes, type TubePath } from './tubes';

export interface Nucleus {
  root: Group;
  /** Chromatin, for surface points. */
  geometry: BufferGeometry;
}

/** Pores ride on the envelope, so both read the same shape. */
const ENVELOPE = /* glsl */ `
void mu_envelope(vec3 d, float radius, out vec3 p, out vec3 n) {
  vec4 a = mu_snoiseGrad(d * 1.15 + vec3(0.0, uTime * 0.02, 3.7));
  float h = 0.045 * mix(0.6, 1.0, uMotion);
  p = d * radius * (1.0 + h * a.w);
  n = normalize(d - (a.xyz - d * dot(a.xyz, d)) * 1.15 * h);
}`;

/** Translucent nucleus: double envelope with pore complexes, chromatin territories and a nucleolus. */
export async function createNucleus(ctx: SceneContext, options: { radius?: number } = {}): Promise<Nucleus> {
  const { palette } = ctx;
  const rng = ctx.rng.fork();
  const R = options.radius ?? 9;
  const root = new Group();
  const p = new Vector3();
  const d = new Vector3();
  const home = new Vector3();

  // Every chromosome keeps to its own territory; a bead chain wanders around that centre.
  const nucleolus = new Vector3(
    rng.range(-0.25, 0.25),
    rng.range(-0.2, 0.2),
    rng.range(0, 0.3),
  ).multiplyScalar(R);
  const paths: TubePath[] = [];
  const territories = 34;
  for (let c = 0; c < territories; c++) {
    const z = 1 - (2 * (c + 0.5)) / territories;
    const a = c * 2.39996 + rng.range(-0.3, 0.3);
    const ring = Math.sqrt(1 - z * z);
    home.set(ring * Math.cos(a), ring * Math.sin(a), z).multiplyScalar(R * rng.range(0.45, 0.8));
    p.copy(home);
    d.set(rng.gaussian(), rng.gaussian(), rng.gaussian()).normalize();
    const points: number[] = [];
    const radii: number[] = [];
    const beads = 3;
    for (let i = 0; i < 420; i++) {
      d.x += rng.gaussian() * 0.36;
      d.y += rng.gaussian() * 0.36;
      d.z += rng.gaussian() * 0.36;
      d.addScaledVector(p, -0.055 / R)
        .addScaledVector(home, 0.055 / R)
        .normalize();
      const from = p.distanceTo(nucleolus);
      if (from < R * 0.34)
        d.addScaledVector(p, 0.5 / from)
          .addScaledVector(nucleolus, -0.5 / from)
          .normalize();
      if (p.length() > R * 0.9) d.addScaledVector(p, -0.4 / R).normalize();
      p.addScaledVector(d, R * 0.0135);
      points.push(p.x, p.y, p.z);
      radii.push(R * (i % beads === 0 ? 0.0065 : 0.0118));
    }
    paths.push({ points, radii, branch: rng.next() });
    if (c % 6 === 5) await ctx.yield();
  }
  const threads = ctx.track.add(buildTubes(paths, 7));
  const branch = threads.getAttribute('aBranch');
  const thickness = threads.getAttribute('aRadius');
  withPaint(threads, (i, position, out) => {
    // Depth inside the ball stands in for occlusion.
    p.set(position.getX(i), position.getY(i), position.getZ(i));
    const depth = p.length() / R;
    out[0] = (0.15 + 0.85 * Math.min(1, depth * 1.12) ** 2) * (thickness.getX(i) > R * 0.009 ? 1 : 0.6);
    out[1] = branch.getX(i);
  });
  await ctx.yield();
  root.add(
    new Mesh(
      threads,
      createOrganicMaterial(ctx, {
        color: palette.genetic.clone().lerp(new Color('#ff4fb0'), 0.3).multiplyScalar(0.62),
        second: palette.genetic.clone().lerp(palette.protein, 0.8).multiplyScalar(0.7),
        edge: palette.genetic.clone().lerp(palette.text, 0.5),
        glow: palette.genetic,
        glowStrength: 0.16,
        gloss: 0.45,
        // The whole mass breathes slowly.
        deform: `p += ${(R * 0.011).toFixed(4)} * uMotion * sin(uTime * vec3(0.31, 0.27, 0.23) + p.yzx * ${(9 / R).toFixed(3)});`,
      }),
    ),
  );

  const lumps = Array.from({ length: 46 }, () => ({
    x: rng.gaussian() * 0.42,
    y: rng.gaussian() * 0.42,
    z: rng.gaussian() * 0.42,
    r: rng.range(0.14, 0.34),
    blend: rng.next(),
  }));
  const core = new Mesh(
    await fuse(ctx, lumps, 0.07, 0.12),
    createOrganicMaterial(ctx, {
      color: new Color('#ff5fa8').lerp(palette.genetic, 0.45).multiplyScalar(0.55),
      second: palette.genetic.clone().multiplyScalar(0.7),
      edge: palette.text,
      glow: new Color('#ff5fa8').lerp(palette.genetic, 0.4),
      glowStrength: 0.28,
      gloss: 0.3,
    }),
  );
  core.position.copy(nucleolus);
  core.scale.setScalar(R * 0.23);
  root.add(core);

  // Eightfold ring around a dark channel with a central plug.
  const rings = Array.from({ length: 8 }, (_, i) => {
    const a = (i / 8) * Math.PI * 2;
    return { x: Math.cos(a) * 0.78, y: 0.05, z: Math.sin(a) * 0.78, r: 0.36, blend: 0 };
  });
  const pore = await fuse(ctx, [...rings, { x: 0, y: -0.06, z: 0, r: 0.27, blend: 1 }], 0.14, 0.24);
  const places = new Places();
  const turn = new Quaternion();
  const white = new Color(1, 1, 1);
  const pores = 250;
  for (let i = 0; i < pores; i++) {
    const y = 1 - (2 * (i + 0.5)) / pores;
    const a = i * 2.39996;
    const ring = Math.sqrt(1 - y * y);
    d.set(ring * Math.cos(a), y, ring * Math.sin(a));
    d.x += rng.range(-0.06, 0.06);
    d.y += rng.range(-0.06, 0.06);
    d.z += rng.range(-0.06, 0.06);
    d.normalize();
    places.add(d, R * 0.036, turn.setFromUnitVectors(UP, d), white, rng.next());
  }
  root.add(
    createInstances(ctx, pore, places, {
      color: palette.protein.clone().lerp(palette.bond, 0.25).multiplyScalar(0.8),
      second: palette.reaction.clone().multiplyScalar(0.7),
      edge: palette.bond,
      glow: palette.protein,
      glowStrength: 0.15,
      gloss: 0.5,
      margin: R * 1.1,
      vertexPars: ENVELOPE,
      deform: `
vec3 on;
vec3 up;
mu_envelope(place, ${R.toFixed(3)}, on, up);
place = on;`,
    }),
  );

  // A thin film: clear in front, dense and lit at the edge.
  const sphere = ball(ctx, 40);
  const ride = `
vec3 on;
vec3 up;
mu_envelope(p, ${R.toFixed(3)}, on, up);
p = on;
n = up;`;
  const envelope = new Mesh(
    sphere,
    createOrganicMaterial(ctx, {
      color: palette.genetic.clone().multiplyScalar(0.8),
      edge: palette.genetic.clone().lerp(palette.bond, 0.3).multiplyScalar(1.6),
      opacity: 0.12,
      gloss: 0.35,
      bump: [9 / R, 0.02],
      vertexPars: ENVELOPE,
      deform: ride,
    }),
  );
  envelope.renderOrder = 20;
  // The far half closes the view: the nucleoplasm is dense, not a window.
  const wall = new Mesh(
    sphere,
    createOrganicMaterial(ctx, {
      color: palette.genetic,
      vertexPars: ENVELOPE,
      deform: ride,
      finish: `
  float murk = 0.5 + 0.5 * mu_snoise(vLocal * ${(3.2 / R).toFixed(3)});
  color = uColor * (0.012 + 0.03 * murk + 0.3 * pow(1.0 - clamp(dot(-n, v), 0.0, 1.0), 3.0));`,
    }),
  );
  wall.material.side = BackSide;
  for (const mesh of [envelope, wall]) {
    mesh.frustumCulled = false;
    root.add(mesh);
  }
  await ctx.yield();

  // Transcripts and regulators in the nucleoplasm.
  const free = new Places();
  for (let i = 0; i < 220; i++) {
    p.set(rng.gaussian(), rng.gaussian(), rng.gaussian())
      .normalize()
      .multiplyScalar(R * 0.86 * Math.cbrt(rng.next()));
    if (p.distanceTo(nucleolus) < R * 0.3) continue;
    free.add(
      p,
      R * rng.range(0.01, 0.022),
      turn,
      rng.pick([palette.bond, palette.reaction, palette.protein]),
      rng.next(),
    );
  }
  root.add(
    createInstances(ctx, await foldedShape(ctx, 5, 0.22), free, {
      gloss: 0.3,
      deform: `place += ${(R * 0.03).toFixed(3)} * uMotion * sin(uTime * vec3(0.21, 0.26, 0.18) + phase * vec3(40.0, 71.0, 93.0));`,
    }),
  );
  return { root, geometry: threads };
}

const UP = new Vector3(0, 1, 0);
