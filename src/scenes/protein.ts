import { Color, Group, MeshPhysicalMaterial, Vector3 } from 'three';
import { addAmbience } from '../components/background';
import { createMolecule, proteinAtoms } from '../components/molecule';
import { blobShape, createDrifters } from '../components/particles';
import { createRibbon } from '../components/ribbon';
import { createSurface } from '../components/surface';
import { hold, lerp, pingpong, ramp } from '../engine/ease';
import { lighting } from '../engine/light-presets';
import type { CardId, SceneModule } from '../types';

const PROTEINS = [
  { id: '1ubq', card: 'ubiquitin', chains: 1 },
  { id: '1ema', card: 'gfp', chains: 1 },
  { id: '4hhb', card: 'haemoglobin', chains: 4 },
] as const satisfies { id: string; card: CardId; chains: number }[];
const HERO_RADIUS = 9.5;

/** Ribbon, atoms and surface of one real protein, one growing out of the other. */
export const protein: SceneModule = {
  id: 'protein',
  title: 'Protein Architecture',
  seconds: 55,
  lighting: lighting({
    key: '#e6f0ff',
    fill: '#2f5dff',
    rim: '#19c8ff',
    keyDir: [-0.55, 0.75, 0.5],
    shaft: 0.7,
  }),
  async create(ctx) {
    const { rng, palette, assets } = ctx;
    const choice = rng.pick(PROTEINS);
    const unfolds = choice.id === '1ubq';
    const [data, skin, frames] = await Promise.all([
      assets.load(choice.id),
      assets.load(`${choice.id}-surface`),
      unfolds ? assets.load('1ubq-unfold') : undefined,
    ]);
    await ctx.yield();

    const root = new Group();
    const subject = new Group();
    root.add(subject);
    const scale = HERO_RADIUS / (data.meta.radius as number);
    const hues = rng.shuffle([palette.protein, palette.bond, palette.genetic]);
    const ribbon = createRibbon(ctx, data, {
      scale,
      gradient: [hues[0]!, hues[1]!, hues[2]!],
      segments: choice.chains > 1 ? 9 : 12,
      ...(frames && { frames }),
    });
    await ctx.yield();
    const atoms = createMolecule(ctx, proteinAtoms(data), {
      scale,
      detail: unfolds ? 5 : 3,
      style: 'ball-stick',
    });
    atoms.vibration = 0.12;
    await ctx.yield();
    const surface = createSurface(ctx, skin, {
      scale,
      color: hues[0]!.clone().lerp(new Color(0, 0, 0), 0.25),
      accent: hues[1]!,
    });
    const wipe = new Vector3(rng.range(-0.5, 0.5), rng.sign(), rng.range(-0.5, 0.5));
    surface.setRevealAxis(wipe);
    subject.add(ribbon.mesh, atoms.root, surface.root);
    subject.rotation.set(rng.range(-0.35, 0.35), rng.range(0, Math.PI * 2), rng.range(-0.6, 0.6));
    await ctx.yield();

    // Waters and ions share the fluid with the protein.
    root.add(
      createDrifters(ctx, blobShape(ctx), {
        count: 150,
        box: new Vector3(64, 42, 64),
        size: [0.16, 0.26],
        clear: 13,
        spin: 0.6,
      }),
      createDrifters(ctx, blobShape(ctx, [{ x: 0, y: 0, z: 0, r: 1, color: '#ffffff' }], 5), {
        count: 46,
        box: new Vector3(64, 42, 64),
        size: [0.14, 0.24],
        clear: 13,
        colors: [palette.genetic, palette.cell],
        material: new MeshPhysicalMaterial({ roughness: 0.2, clearcoat: 1 }),
      }),
    );
    addAmbience(ctx, root, { colors: [palette.bond, palette.protein, palette.text] });

    const direction = rng.sign();
    const start = rng.range(0, Math.PI * 2);
    const tilt = rng.range(0.05, 0.3);

    return {
      root,
      update({ beat }) {
        const grown = hold(beat, 0.2, 0.4, 0.5, 0.64);
        atoms.grow = grown;
        ribbon.selfLight = lerp(0.12, 0.04, grown);
        surface.reveal = ramp(beat, 0.43, 0.6) * (1 - ramp(beat, 0.72, 0.82));
        // Solid while it closes, then clear enough to show the ribbon inside.
        surface.opacity = lerp(0.96, 0.2, ramp(beat, 0.56, 0.68));
        surface.breath = 0.5;
        if (unfolds) ribbon.unfold = Math.sin(Math.PI * ramp(beat, 0.76, 1.24)) ** 2;
      },
      pose(t, out) {
        const beat = pingpong(t / ctx.seconds);
        const angle = start + direction * t * 0.042;
        const open = unfolds ? ramp(beat, 0.74, 0.95) * 13 : 0;
        const distance = lerp(36, 30, ramp(beat, 0, 0.55)) + open;
        const height = tilt + 0.16 * Math.sin(t * 0.05);
        out.position
          .set(Math.sin(angle) * Math.cos(height), Math.sin(height), Math.cos(angle) * Math.cos(height))
          .multiplyScalar(distance);
        // Slightly off centre, which leaves room for the text.
        out.target.set(0, 0, 0).addScaledVector(out.position.clone().cross(UP).normalize(), -1.6);
        out.fov = 35;
        out.focus = distance - 2.5;
        out.aperture = 0.55;
      },
      surfacePoints: (n) => {
        const points = ribbon.surfacePoints(n, rng.fork());
        subject.updateMatrixWorld();
        const p = new Vector3();
        for (let i = 0; i < points.length; i += 3) {
          p.fromArray(points, i).applyMatrix4(subject.matrixWorld).toArray(points, i);
        }
        return points;
      },
      card: () => choice.card,
      dispose() {},
    };
  },
};

const UP = new Vector3(0, 1, 0);
