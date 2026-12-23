import { BackSide, type BufferGeometry, Color, Group, Mesh, Quaternion, Vector3 } from 'three';
import type { SceneContext } from '../types';
import { createMembrane } from './membrane';
import { createInstances, createOrganicMaterial, foldedShape, fuse, Places, withPaint } from './organic';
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
  const nucleolus = new Vector3(rng.range(-0.25, 0.25), rng.range(-0.2, 0.2), rng.range(0, 0.3)).multiplyScalar(R);
  const paths: TubePath[] = [];
  const territories = 34;
  for (let c = 0; c < territories; c++) {
    const z = 1 - (2 * (c + 0.5)) / territories;
    const a = c * 2.39996 + rng.range(-0.3, 0.3);
    const ring = Math.sqrt(1 - z * z);
    home.set(ring * Math.cos(a), ring * Math.sin(a), z).multiplyScalar(R * rng.range(0.42, 0.72));
    p.copy(home);
    d.set(rng.gaussian(), rng.gaussian(), rng.gaussian()).normalize();
    const points: number[] = [];
    const radii: number[] = [];
    const beads = 3;
    for (let i = 0; i < 420; i++) {
      d.x += rng.gaussian() * 0.36;
      d.y += rng.gaussian() * 0.36;
      d.z += rng.gaussian() * 0.36;
      d.addScaledVector(p, -0.055 / R).addScaledVector(home, 0.055 / R).normalize();
      const from = p.distanceTo(nucleolus);
      if (from < R * 0.34) d.addScaledVector(p, 0.5 / from).addScaledVector(nucleolus, -0.5 / from).normalize();
      if (p.length() > R * 0.82) d.addScaledVector(p, -0.4 / R).normalize();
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

  const lumps = Array.from({ length: 13 }, () => ({
    x: rng.gaussian() * 0.36,
    y: rng.gaussian() * 0.36,
    z: rng.gaussian() * 0.36,
    r: rng.range(0.3, 0.55),
    blend: rng.next(),
  }));
  const core = new Mesh(
    await fuse(ctx, lumps, 0.075, 0.2),
    createOrganicMaterial(ctx, {
      color: new Color('#ff5fa8').lerp(palette.genetic, 0.45).multiplyScalar(0.55),
      second: palette.genetic.clone().multiplyScalar(0.7),
      edge: palette.text,
      glow: new Color('#ff5fa8').lerp(palette.genetic, 0.4),
      glowStrength: 0.35,
      gloss: 0.35,
      bump: [5, 0.05],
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

  const envelope = createMembrane(ctx, {
    radius: R,
    amplitude: 0,
    detail: 40,
    clarity: 0.1,
    tint: palette.genetic.clone().multiplyScalar(0.9),
    edge: palette.genetic.clone().lerp(palette.bond, 0.3),
    shapePars: ENVELOPE,
    shape: 'mu_envelope(d, uRadius, p, n);',
  });
  root.add(envelope.mesh);

  // The far half of the envelope closes the view: the nucleoplasm is dense, not a window.
  const wall = createMembrane(ctx, {
    radius: R * 0.995,
    amplitude: 0,
    detail: 24,
    tint: palette.genetic,
    edge: palette.genetic,
    shapePars: ENVELOPE,
    shape: 'mu_envelope(d, uRadius, p, n);',
    surface: `
  float cloud = 0.5 + 0.5 * mu_snoise(vMuPosition * ${(3.2 / R).toFixed(3)});
  float facing = clamp(dot(-n, v), 0.0, 1.0);
  color = uTint * (0.012 + 0.03 * cloud) + uTint * pow(1.0 - facing, 3.0) * 0.3;
  alpha = 1.0;`,
  });
  wall.mesh.material.side = BackSide;
  wall.mesh.material.transparent = false;
  wall.mesh.renderOrder = 0;
  root.add(wall.mesh);
  await ctx.yield();

  // Transcripts and regulators in the nucleoplasm.
  const free = new Places();
  for (let i = 0; i < 220; i++) {
    p.set(rng.gaussian(), rng.gaussian(), rng.gaussian()).normalize().multiplyScalar(R * 0.86 * Math.cbrt(rng.next()));
    if (p.distanceTo(nucleolus) < R * 0.3) continue;
    free.add(p, R * rng.range(0.01, 0.022), turn, rng.pick([palette.bond, palette.reaction, palette.protein]), rng.next());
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
