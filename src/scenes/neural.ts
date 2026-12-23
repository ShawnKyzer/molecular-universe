import { Group, Sphere, Vector3 } from 'three';
import { addAmbience } from '../components/background';
import { growNeurons, leaning, type NeuronSite, scatterSites } from '../components/neurons';
import { hold, lerp } from '../engine/ease';
import { lighting } from '../engine/light-presets';
import type { SceneModule } from '../types';

/** Seconds for one lap of the camera; the view turns about 2 degrees per second. */
const LAP = 240;
const RING = 28;
const HEROES = 9;

/** A flight through a living network: light runs from cell to cell and a slow wave crosses the field. */
export const neural: SceneModule = {
  id: 'neural',
  title: 'Neural Universe',
  seconds: 60,
  freeCamera: true,
  lighting: lighting({
    key: '#dfeaff',
    fill: '#3a55ff',
    rim: '#38c8ff',
    keyDir: [-0.4, 0.8, 0.45],
    env: 0.4,
    fogDensity: 0.0235,
    shaft: 0.35,
  }),
  async create(ctx) {
    const { rng, palette } = ctx;
    const direction = rng.sign();
    const start = rng.range(0, Math.PI * 2);
    const phase = [rng.range(0, 6.28), rng.range(0, 6.28), rng.range(0, 6.28), rng.range(0, 6.28)] as const;
    /** Closed curve, so the flight never ends when the show stays on this scene. */
    const path = (angle: number, out: Vector3): Vector3 => {
      const r = RING + 1.8 * Math.sin(2 * angle + phase[0]) + 0.7 * Math.sin(5 * angle + phase[1]);
      const y = 3 * Math.sin(angle + phase[2]) + 1.4 * Math.sin(3 * angle + phase[3]);
      return out.set(Math.cos(angle) * r, y, Math.sin(angle) * r);
    };
    const corridor: Sphere[] = [];
    for (let i = 0; i < 72; i++) corridor.push(new Sphere(path((i / 72) * Math.PI * 2, new Vector3()), 6));

    // Heroes stand along the inside of the path at portrait distance, the rest fills the space around them.
    const sites: NeuronSite[] = [];
    for (let i = 0; i < HEROES; i++) {
      const angle = ((i + rng.range(-0.2, 0.2)) / HEROES) * Math.PI * 2;
      const position = path(angle, new Vector3());
      const lift = position.y + rng.range(-2.2, 2.2);
      position
        .setY(0)
        .setLength(position.length() - rng.range(11.5, 13.5))
        .setY(lift);
      sites.push({ position, up: leaning(rng, 0.55) });
    }
    const wide = corridor.map(({ center }) => new Sphere(center, 11.5));
    const taken = [...wide, ...sites.map(({ position }) => new Sphere(position, 9.5))];
    sites.push(
      ...scatterSites(rng, 24 - HEROES, { outer: 44, height: 17, gap: 10, tilt: 0.7, avoid: taken }),
    );

    const field = await growNeurons(ctx, { sites, avoid: corridor, synapses: 5, spines: 380 });
    const distant = await growNeurons(ctx, {
      sites: scatterSites(rng, 120, { inner: 50, outer: 100, height: 44, gap: 13, tilt: 0.9 }),
      detail: 0.25,
      extent: 19,
      synapses: 2,
      brightness: 0.8,
    });
    const root = new Group();
    root.add(distant.root, field.root);
    addAmbience(ctx, root, {
      colors: [
        palette.bond.clone().lerp(palette.protein, 0.4),
        palette.protein,
        palette.genetic,
        palette.text,
      ],
      shape: null,
      dust: 9000,
    });

    const heading = rng.range(0, Math.PI * 2);
    const wave = new Vector3(Math.cos(heading), rng.range(-0.25, 0.25), Math.sin(heading)).normalize();
    const layers = [field, distant];
    for (const { uniforms } of layers) uniforms.uWave.value.copy(wave);

    const side = new Vector3();
    const ahead = new Vector3();
    let time = 0;
    const fly = (t: number, out: Vector3): number => {
      const angle = start + direction * (t / LAP) * Math.PI * 2;
      path(angle, out);
      return angle;
    };

    return {
      root,
      update({ t, beat, motion }) {
        time = t;
        const front = lerp(-62, 62, (beat - 0.5) / 0.3);
        const level = hold(beat, 0.46, 0.56, 0.74, 0.84);
        for (const { uniforms } of layers) {
          uniforms.uWaveFront.value = front;
          uniforms.uWaveLevel.value = level * lerp(0.6, 1, motion);
          uniforms.uFiring.value = lerp(0.6, 1, motion);
        }
      },
      pose(t, out) {
        const angle = fly(t, out.position);
        // Ahead and inwards: the heroes come up in front and slide past on one side.
        path(angle + direction * 0.05, ahead)
          .sub(out.position)
          .setY(0)
          .normalize();
        side.copy(out.position).setY(0).normalize().negate();
        const inward = 0.95 + 0.1 * Math.sin(angle * 2 + phase[1]);
        out.target.copy(ahead).multiplyScalar(Math.cos(inward)).addScaledVector(side, Math.sin(inward));
        // Focus on whatever cell stands nearest to the middle of the view; the weights keep the pull smooth.
        let sum = 0;
        let focus = 0;
        let rise = 0;
        for (const { position } of sites) {
          side.subVectors(position, out.position);
          const depth = side.dot(out.target);
          if (depth < 4) continue;
          const across = Math.sqrt(Math.max(0, side.lengthSq() - depth * depth)) / depth;
          const weight = Math.exp(-((across / 0.36) ** 2) - depth / 2.5);
          sum += weight;
          focus += weight * depth;
          rise += weight * (side.y / depth);
        }
        // A steady guess joins the average, for the moments between two cells.
        out.focus = (focus + 0.0002 * 15) / (sum + 0.0002);
        out.target.y += (0.5 * rise) / (sum + 0.002);
        out.target.multiplyScalar(14).add(out.position);
        out.fov = 35;
        out.aperture = 0.95;
        out.fit = 0;
      },
      surfacePoints: (n) => {
        fly(time, side);
        // Around the cells in front of the lens rather than around the lens.
        side.multiplyScalar(0.62);
        return field.surfacePoints(n, rng.fork(), side);
      },
      card: () => 'neuron',
      dispose() {},
    };
  },
};
