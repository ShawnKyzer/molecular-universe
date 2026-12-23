import { Color, Euler, Group, Vector3, Vector4 } from 'three';
import { addAmbience } from '../components/background';
import { createMolecule } from '../components/molecule';
import { type CloudAtom, createDensityCloud } from '../components/orbital';
import { createDrifters } from '../components/particles';
import { createElectronFlow, createLightWave, createPaths, createTrails } from '../components/reaction-light';
import { moleculeShape } from '../components/solvent';
import { createSurface } from '../components/surface';
import { element } from '../data/elements';
import { BEATS, type Reaction, reactionPositions, REACTIONS, type Tumble } from '../data/reactions';
import { hold, lerp, pingpong, ramp } from '../engine/ease';
import { lighting } from '../engine/light-presets';
import { narrowness } from '../components/framing';
import type { CardId, SceneModule } from '../types';

/** Framing of each reaction: world units per ångström, camera azimuth, tilt in the picture, and what the camera looks at. */
const STAGING: Partial<
  Record<CardId, { scale: number; yaw: number; roll: number; target: [number, number, number] }>
> = {
  'acid-base': { scale: 2.5, yaw: 0.15, roll: 0, target: [0, 0, 0] },
  oxidation: { scale: 1.38, yaw: 0.38, roll: 0.3, target: [2.6, -1.8, 0] },
  redox: { scale: 2.05, yaw: 0.1, roll: 0.56, target: [0, 0, 0] },
};
/** Nitrogen of the nicotinamide ring, and C4 opposite to it: the line on which the cofactor's body sits. */
const COFACTOR = { nitrogen: 12, opposite: 9, distance: 3, radius: 4 };

/** One real reaction, atom by atom: approach, transition state, products. */
export const reactions: SceneModule = {
  id: 'reactions',
  title: 'Chemical Reactions',
  seconds: 50,
  lighting: lighting({
    key: '#f0f3ff',
    fill: '#2f6bff',
    rim: '#19b8ff',
    keyDir: [-0.45, 0.8, 0.5],
    env: 0.55,
    shaft: 0.45,
  }),
  async create(ctx) {
    const { rng, palette } = ctx;
    const reaction = rng.pick(REACTIONS);
    const { scale, yaw, roll, target } = STAGING[reaction.id]!;
    const atomCount = reaction.elements.length;
    const tumble: Tumble = {
      reactants: reaction.reactants.map(() => randomTurn(rng.range(0.7, 1.5), rng)),
      products: reaction.products.map(() => randomTurn(rng.range(0.5, 1.1), rng)),
    };

    const root = new Group();
    const stage = new Group();
    stage.rotation.copy(
      new Euler(rng.range(-0.15, 0.15), rng.range(-0.15, 0.15), roll + rng.range(-0.2, 0.2)),
    );
    root.add(stage);
    const hero = createMolecule(
      ctx,
      {
        // The middle state sets the plane of double bonds, right for both sides.
        position: reaction.middle,
        element: reaction.elements,
        bonds: reaction.bonds.flatMap(({ a, b }) => [a, b]),
        order: reaction.bonds.map(({ order }) => order),
      },
      {
        scale,
        refraction: true,
        detail: atomCount > 10 ? 14 : 24,
        color: (atom, out) => {
          const info = element(reaction.elements[atom]!);
          out.set(info.color);
          if (info.symbol === 'H') out.multiplyScalar(0.62);
        },
      },
    );
    hero.morph('glass', 'ball-stick', 0.12);
    stage.add(hero.root);
    await ctx.yield();

    // Everything that follows the atoms lives in their frame, in ångström.
    const frame = new Group();
    frame.scale.setScalar(scale);
    stage.add(frame);
    const paths = createPaths(ctx, atomCount, (beat, out) => reactionPositions(reaction, beat, tumble, out));
    const trails = createTrails(ctx, paths, {
      scale,
      colors: reaction.elements.map((z) => {
        const info = element(z);
        const light = new Color(info.color).lerp(palette.bond, 0.35);
        return info.symbol === 'H' ? light.multiplyScalar(0.7) : light;
      }),
    });
    const flow = createElectronFlow(ctx, paths, reaction.flow, palette.reaction);
    frame.add(...trails, flow.mesh);
    await ctx.yield();

    const cloudAtoms: CloudAtom[] = reaction.cloud.map(([atom, before]) => ({
      position: new Vector3(),
      radius: element(reaction.elements[atom]!).vdw * 0.34 * scale,
      color: new Color(element(reaction.elements[atom]!).color).lerp(palette.text, 0.12),
      weight: before,
    }));
    const cloud = createDensityCloud(ctx, cloudAtoms, { radius: 4.6 * scale, thickness: 0.3, grain: 0.45 });
    const cloudShape = cloud.mesh.material.uniforms.uAtomShape!.value as Vector4[];
    cloud.mesh.renderOrder = 30;
    stage.add(cloud.mesh);

    const wave = createLightWave(ctx, palette.protein, palette.bond.clone().lerp(palette.text, 0.3));
    root.add(wave.mesh);
    const ripple = { value: new Vector4(0, 3.2, 0, 0) };

    // The rest of the cofactor and its enzyme: a small protein surface stands for both.
    let body: ReturnType<typeof createSurface> | undefined;
    if (reaction.id === 'oxidation') {
      const skin = await ctx.assets.load('1ubq-surface');
      body = createSurface(ctx, skin, {
        scale: COFACTOR.radius / (skin.meta.radius as number),
        color: palette.genetic.clone().multiplyScalar(0.7),
        accent: palette.protein,
      });
      body.opacity = 0.9;
      body.breath = 0.5;
      body.root.rotation.set(rng.range(0, 6), rng.range(0, 6), 0);
    }
    if (body) frame.add(body.root);
    await ctx.yield();

    // The same kinds of molecules fill the surroundings: near ones small, far ones large and dim.
    const shapes = reaction.reactants
      .filter((fragment) => fragment.atoms.length > 1)
      .map((fragment) => moleculeShape(ctx, fragmentData(reaction, fragment.atoms), { atom: 0.36 }));
    // Sodium burns in dry chlorine; the other two reactions have water around them.
    const water = reaction.id === 'redox' ? [] : [moleculeShape(ctx, WATER)];
    for (const shape of [...water, ...shapes]) {
      const solvent = water.includes(shape);
      root.add(
        createDrifters(ctx, shape, {
          count: solvent ? 64 : water.length ? 14 : 40,
          box: new Vector3(84, 50, 74),
          size: solvent ? [0.4, 0.75] : [0.3, 0.55],
          clear: 16,
          spin: 0.45,
          wave: ripple,
        }),
      );
      await ctx.yield();
    }
    addAmbience(ctx, root, {
      colors: [palette.bond, palette.protein, palette.text],
      shape: shapes[0] ?? null,
      distant: [new Color(0.3, 0.36, 0.5), new Color(0.2, 0.25, 0.4)],
      bodies: 70,
      dust: 7000,
      wave: ripple,
    });

    const reshaped = reaction.bonds.map(
      (bond) => reaction.bonds.filter(({ a, b }) => a === bond.a && b === bond.b).length > 1,
    );
    const resize = Object.entries(reaction.resize ?? {}).map(
      ([atom, factor]) => [Number(atom), factor] as const,
    );
    const phase = rng.range(0, Math.PI * 2);
    const positions = new Float32Array(atomCount * 3);
    const look = new Vector3(...target);
    const side = new Vector3();

    return {
      root,
      update({ t, beat }) {
        paths.uniforms.uAt.value = t;
        reactionPositions(reaction, beat, tumble, positions);
        hero.setPositions(positions);

        const weaken = ramp(beat, ...BEATS.weaken);
        const broken = ramp(beat, 0.44, 0.56);
        const formed = ramp(beat, ...BEATS.form);
        const cool = 1 - ramp(beat, 0.64, 0.82);
        for (const [i, bond] of reaction.bonds.entries()) {
          if (bond.before && bond.after) hero.setBond(i, 1, 0);
          else if (reshaped[i]) {
            // A bond that only changes its order stays whole and warms a little.
            hero.setBond(
              i,
              bond.after ? ramp(beat, 0.46, 0.57) : 1 - ramp(beat, 0.5, 0.61),
              0.35 * weaken * cool,
            );
          } else if (bond.before) hero.setBond(i, (1 - 0.45 * weaken) * (1 - broken), weaken);
          else hero.setBond(i, formed, cool);
        }
        const charge = ramp(beat, 0.46, 0.68);
        for (const [atom, after] of resize) hero.setAtomSize(atom, lerp(1, after, charge));
        hero.vibration = 0.05 + 0.05 * hold(beat, 0.3, 0.45, 0.55, 0.75);

        const shift = ramp(beat, 0.44, 0.62);
        for (const [i, [atom, before, after]] of reaction.cloud.entries()) {
          cloudAtoms[i]!.position.fromArray(positions, atom * 3).multiplyScalar(scale);
          cloudShape[i]!.y = lerp(before, after, shift);
        }
        cloud.setOpacity(hold(beat, 0.27, 0.45, 0.56, 0.78));
        flow.strength.value = hold(beat, 0.38, 0.47, 0.53, 0.64);

        // One soft front runs outwards while the new bonds form.
        const travel = ramp(beat, 0.52, 0.8);
        const radius = 1.5 + 34 * travel;
        wave.set(radius, 0.9 * hold(beat, 0.53, 0.58, 0.59, 0.69));
        const passing = hold(beat, 0.53, 0.58, 0.7, 0.79);
        ripple.value.set(radius, 3.2, 1.8 * passing, 4 * passing);

        if (body) {
          const { nitrogen, opposite, distance } = COFACTOR;
          body.root.position.fromArray(positions, nitrogen * 3);
          side
            .fromArray(positions, opposite * 3)
            .sub(body.root.position)
            .normalize();
          body.root.position.addScaledVector(side, -distance);
        }
      },
      pose(t, out) {
        const beat = pingpong(t / ctx.seconds);
        const close = hold(beat, 0.02, 0.46, 0.6, 0.98);
        const angle = yaw + 0.3 * Math.sin(t * 0.055 + phase);
        const height = 0.12 + 0.1 * Math.sin(t * 0.047 + phase * 2);
        const narrow = narrowness();
        const distance = lerp(34, 25.5, close) * (1 + 0.45 * narrow);
        out.position
          .set(Math.sin(angle) * Math.cos(height), Math.sin(height), Math.cos(angle) * Math.cos(height))
          .multiplyScalar(distance);
        // A little off centre: the text stands at the lower left.
        out.target.copy(look).multiplyScalar(close);
        if (body) out.target.y -= 2 * (1 - close);
        const aside = 1.4 * (1 - narrow);
        out.target.x -= aside * Math.cos(angle);
        out.target.z += aside * Math.sin(angle);
        out.position.add(out.target);
        out.fov = 35;
        out.focus = distance - 1;
        out.aperture = lerp(0.6, 0.85, close);
      },
      surfacePoints: (n) => {
        const points = hero.surfacePoints(n, rng.fork());
        stage.updateMatrixWorld();
        const p = new Vector3();
        for (let i = 0; i < points.length; i += 3) {
          p.fromArray(points, i).applyMatrix4(stage.matrixWorld).toArray(points, i);
        }
        return points;
      },
      card: () => reaction.id,
      dispose() {},
    };
  },
};

/** H–O–H 104.5°, O–H 0.957 Å. */
const WATER = {
  position: [0, -0.2, 0, 0.757, 0.386, 0, -0.757, 0.386, 0],
  element: [8, 1, 1],
  bonds: [0, 1, 0, 2],
  order: [1, 1],
};

/** A reactant on its own, centred. */
function fragmentData(reaction: Reaction, atoms: readonly number[]) {
  const centre = new Vector3();
  const point = new Vector3();
  for (const atom of atoms) centre.add(point.fromArray(reaction.before, atom * 3));
  centre.divideScalar(atoms.length);
  const inside = reaction.bonds.filter(
    ({ a, b, before }) => before && atoms.includes(a) && atoms.includes(b),
  );
  return {
    position: atoms.flatMap((atom) =>
      point
        .fromArray(reaction.before, atom * 3)
        .sub(centre)
        .toArray(),
    ),
    element: atoms.map((atom) => reaction.elements[atom]!),
    bonds: inside.flatMap(({ a, b }) => [atoms.indexOf(a), atoms.indexOf(b)]),
    order: inside.map(({ order }) => order),
  };
}

/** Rotation vector of the given angle about a random axis. */
function randomTurn(angle: number, rng: { gaussian(): number }): Vector3 {
  return new Vector3(rng.gaussian(), rng.gaussian(), rng.gaussian() + 0.01).normalize().multiplyScalar(angle);
}
