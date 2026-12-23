import { Group, Vector3 } from 'three';
import { addAmbience } from '../components/background';
import { ARRIVE, createHandover, type Handover, LEAVE } from '../components/handover';
import {
  createMolecule,
  loadMolecule,
  type Molecule,
  type MoleculeData,
  type MoleculeStyle,
} from '../components/molecule';
import { createDrifters } from '../components/particles';
import { moleculeShape } from '../components/solvent';
import { element } from '../data/elements';
import { hold, lerp, pingpong, ramp } from '../engine/ease';
import { lighting } from '../engine/light-presets';
import { narrowness } from '../components/framing';
import type { CardId, SceneModule } from '../types';

const MOLECULES = [
  'caffeine',
  'aspirin',
  'paracetamol',
  'glucose',
  'dopamine',
  'serotonin',
  'atp',
  'cholesterol',
  'water',
  'vitamin-c',
] as const satisfies CardId[];

type Journey = readonly [MoleculeStyle, MoleculeStyle, MoleculeStyle];

/** Three looks per hero; neighbours blend into each other. */
const JOURNEYS: readonly Journey[] = [
  ['glass', 'ball-stick', 'glass'],
  ['ball-stick', 'glass', 'space-fill'],
  ['glass', 'space-fill', 'glass'],
];
const HEROES = 3;
/** Half the length of a handover as a share of the beat: 7.2 s in all. */
const HALF = 0.06;
/** Half width and half height a hero may take, in world units. */
const FRAME = { width: 11.5, height: 7.4 };

/** Glass molecules of everyday chemistry, each dissolving into the next. */
export const chemistry: SceneModule = {
  id: 'chemistry',
  title: 'Chemistry of Life',
  seconds: 60,
  lighting: lighting({
    key: '#eaf2ff',
    fill: '#2f6bff',
    rim: '#7d5cff',
    keyDir: [-0.5, 0.8, 0.45],
    env: 0.6,
    shaft: 0.55,
  }),
  async create(ctx) {
    const { rng, palette } = ctx;
    const order = rng.shuffle([...MOLECULES]);
    // Water has too few atoms to read as a shape in the distance.
    const chosen = [
      ...order.slice(0, HEROES),
      ...order
        .slice(HEROES)
        .filter((key) => key !== 'water')
        .slice(0, 3),
    ];
    const data = await Promise.all(chosen.map((key) => loadMolecule(ctx, key)));
    await ctx.yield();

    const root = new Group();
    const stage = new Group();
    root.add(stage);
    const heroes: { molecule: Molecule; data: MoleculeData; scale: number; journey: Journey }[] = [];
    for (let i = 0; i < HEROES; i++) {
      const roll = rng.sign() * rng.range(0.12, 0.35);
      const { oriented, width, height } = frontal(data[i]!, roll);
      // Water is a hundredth of ATP; its scale is capped so that it stays a molecule, not a planet.
      const scale = Math.min(FRAME.width / width, FRAME.height / height, 5.7);
      const molecule = createMolecule(ctx, oriented, {
        scale,
        refraction: true,
        detail: scale > 3 ? 24 : 12,
        // Hydrogen is almost white and outnumbers everything else.
        color: (atom, out) => {
          const info = element(oriented.element[atom]!);
          out.set(info.color);
          if (info.symbol === 'H') out.multiplyScalar(0.6);
        },
      });
      molecule.vibration = 0.05;
      stage.add(molecule.root);
      heroes.push({ molecule, data: oriented, scale, journey: rng.pick(JOURNEYS) });
      await ctx.yield();
    }
    const handovers: Handover[] = [];
    for (let i = 0; i + 1 < HEROES; i++) {
      const handover = createHandover(ctx, heroes[i]!, heroes[i + 1]!);
      stage.add(handover.root);
      handovers.push(handover);
      await ctx.yield();
    }

    // Three more molecules, far behind and out of focus, turn with the camera at half its rate.
    const distant = new Group();
    root.add(distant);
    const mirror = rng.sign();
    const places = [new Vector3(-34, 6, -40), new Vector3(33, -8, -46), new Vector3(8, 25, -75)];
    const spins = places.map(() => new Vector3(rng.range(0, 6), rng.range(0, 6), rng.range(-0.05, 0.05)));
    const others = places.map((place, i) => {
      const source = data[HEROES + i]!;
      const other = createMolecule(ctx, source, {
        scale: rng.range(12, 15) / extent(source),
        detail: 7,
        shadows: false,
        color: (atom, out) => out.set(element(source.element[atom]!).color).multiplyScalar(0.3),
      });
      other.morph('glass', 'ball-stick', 0.4);
      other.bondMaterial.emissive.multiplyScalar(0.3);
      other.root.position.copy(place);
      other.root.position.x *= mirror;
      distant.add(other.root);
      return other;
    });
    await ctx.yield();

    for (const key of ['water', 'alanine'] as const) {
      const small = await loadMolecule(ctx, key);
      root.add(
        createDrifters(ctx, moleculeShape(ctx, small), {
          count: key === 'water' ? 64 : 22,
          box: new Vector3(80, 46, 70),
          size: key === 'water' ? [0.4, 0.75] : [0.3, 0.5],
          clear: 15,
          spin: 0.5,
        }),
      );
      await ctx.yield();
    }
    addAmbience(ctx, root, {
      colors: [palette.bond, palette.protein, palette.text],
      shape: null,
      dust: 6000,
    });

    const phase = rng.range(0, Math.PI * 2);
    const side = rng.sign();
    const yaw = (t: number) => side * 0.55 * Math.sin(t * 0.052 + phase);
    const entry = new Vector3(9.5 * side, 1, -4);
    const exit = new Vector3(-9.5 * side, -1, -4);
    const cut = (i: number) => (i + 1) / HEROES;
    /** Progress of the handover after hero `i`, 0 to 1; runs on outside, for motion that starts early. */
    const passage = (beat: number, i: number) =>
      i < 0 ? 9 : i > HEROES - 2 ? -9 : (beat - cut(i) + HALF) / (2 * HALF);

    return {
      root,
      update({ t, beat, motion }) {
        for (let i = 0; i < HEROES; i++) {
          const { molecule, journey } = heroes[i]!;
          const u = beat * HEROES - i;
          const second = ramp(u, 0.3, 0.44);
          const third = ramp(u, 0.6, 0.74);
          // On a return trip reverse the same blend, including its partial space-fill endpoint.
          if (journey[0] === journey[2]) {
            molecule.morph(journey[0], journey[1], second * (1 - third) * fill(journey[1]));
          } else if (third > 0) molecule.morph(journey[1], journey[2], third * fill(journey[2]));
          else molecule.morph(journey[0], journey[1], second * fill(journey[1]));
          const bulk =
            (journey[1] === 'space-fill' ? second * (1 - third) : 0) +
            (journey[2] === 'space-fill' ? third : 0);
          const before = passage(beat, i - 1);
          const after = passage(beat, i);
          molecule.grow = ramp(before, ...ARRIVE) * (1 - ramp(after, ...LEAVE));
          // The old one yields to one side while the next takes shape on the other.
          const away = 1 - ramp(before, 0.55, 1.12);
          const gone = ramp(after, -0.12, 0.45);
          const { root: group } = molecule;
          group.position.copy(entry).multiplyScalar(away).addScaledVector(exit, gone);
          group.scale.setScalar(heroes[i]!.scale * (1 - 0.22 * (away + gone)) * (1 - 0.17 * bulk));
        }
        for (const [i, handover] of handovers.entries()) {
          for (let j = 0; j < 2; j++) {
            const end = j === 0 ? handover.from : handover.to;
            const hero = heroes[i + j]!;
            const { position, scale } = hero.molecule.root;
            end.set(position.x, position.y, position.z, scale.x / hero.scale);
          }
          handover.setProgress(passage(beat, i));
        }
        // The flat side stays towards the camera, or a planar molecule would turn into a line.
        const swing = lerp(0.6, 1, motion);
        stage.rotation.set(
          0.26 * swing * Math.sin(t * 0.11 + phase * 1.7),
          yaw(t) + 0.55 * swing * Math.sin(t * 0.135 + phase),
          0,
        );
        distant.rotation.y = yaw(t) * 0.55;
        for (const [i, other] of others.entries()) {
          const spin = spins[i]!;
          other.root.rotation.set(spin.x + t * spin.z, spin.y + t * 0.035, 0);
        }
      },
      pose(t, out) {
        const beat = pingpong(t / ctx.seconds);
        let passing = 0;
        for (let i = 0; i + 1 < HEROES; i++) {
          passing = Math.max(passing, hold(beat, cut(i) - 0.07, cut(i) - 0.02, cut(i) + 0.02, cut(i) + 0.07));
        }
        const angle = yaw(t);
        const height = 0.1 + 0.1 * Math.sin(t * 0.043 + phase);
        const narrow = narrowness();
        const distance = (28 + 5 * passing) * (1 + 0.45 * narrow);
        out.position
          .set(Math.sin(angle) * Math.cos(height), Math.sin(height), Math.cos(angle) * Math.cos(height))
          .multiplyScalar(distance);
        const aside = 1.6 * (1 - narrow);
        out.target.set(-aside * Math.cos(angle), 0, aside * Math.sin(angle));
        out.fov = 35;
        // The exchange happens a little deeper; the lens follows and opens its depth of field.
        out.focus = distance - 1.5 + 4 * passing;
        out.aperture = lerp(0.9, 0.6, passing);
      },
      surfacePoints: (n) => {
        const shown = heroes.reduce((a, b) => (b.molecule.root.visible ? b : a));
        const points = shown.molecule.surfacePoints(n, rng.fork());
        stage.updateMatrixWorld();
        const p = new Vector3();
        for (let i = 0; i < points.length; i += 3) {
          p.fromArray(points, i).applyMatrix4(stage.matrixWorld).toArray(points, i);
        }
        return points;
      },
      card(t) {
        const beat = pingpong(t / ctx.seconds);
        return chosen[Math.min(HEROES - 1, Math.floor(beat * HEROES))]!;
      },
      dispose() {},
    };
  },
};

/** Space-filling atoms stop short of opaque, so the bonds inside stay visible. */
function fill(style: MoleculeStyle): number {
  return style === 'space-fill' ? 0.62 : 1;
}

/** Largest distance of an atom from the origin, in ångström. */
function extent({ position }: MoleculeData): number {
  let largest = 1;
  for (let i = 0; i < position.length; i += 3) {
    largest = Math.max(largest, Math.hypot(position[i]!, position[i + 1]!, position[i + 2]!));
  }
  return largest;
}

/** Turns a molecule so that its longest axis lies across the frame and its thinnest points at the camera. */
function frontal(
  data: MoleculeData,
  roll: number,
): { oriented: MoleculeData; width: number; height: number } {
  const count = data.element.length;
  const covariance = Array.from({ length: 3 }, () => new Vector3());
  const p = new Vector3();
  for (let i = 0; i < count; i++) {
    p.fromArray(data.position as number[], i * 3);
    for (let c = 0; c < 3; c++) covariance[c]!.addScaledVector(p, p.getComponent(c));
  }
  const dominant = (start: Vector3, exclude?: Vector3) => {
    const v = start.clone();
    const next = new Vector3();
    for (let i = 0; i < 60; i++) {
      next.set(covariance[0]!.dot(v), covariance[1]!.dot(v), covariance[2]!.dot(v));
      if (exclude) next.addScaledVector(exclude, -next.dot(exclude));
      v.copy(next).normalize();
    }
    return v;
  };
  const x = dominant(new Vector3(1, 0.31, 0.17));
  const y = dominant(new Vector3(0.23, 1, -0.41), x);
  // A cross product keeps the frame right-handed: a mirrored drug would be another substance.
  const z = x.clone().cross(y);
  const position = new Float32Array(count * 3);
  let width = 0;
  let height = 0;
  const c = Math.cos(roll);
  const s = Math.sin(roll);
  for (let i = 0; i < count; i++) {
    p.fromArray(data.position as number[], i * 3);
    const u = p.dot(x);
    const v = p.dot(y);
    const pad = element(data.element[i]!).vdw * 0.42;
    position.set([u * c - v * s, u * s + v * c, p.dot(z)], i * 3);
    width = Math.max(width, Math.abs(position[i * 3]!) + pad);
    height = Math.max(height, Math.abs(position[i * 3 + 1]!) + pad);
  }
  return { oriented: { ...data, position }, width, height };
}
