import { Color, Group, MeshPhysicalMaterial, Quaternion, Vector3 } from 'three';
import { addAmbience, globule } from '../components/background';
import { createMyofibrils, createNeurites } from '../components/cell-fates';
import {
  bloodOutline,
  CellProfile,
  fibreOutline,

  type Outline,
  PROFILE_ROWS,
  sphereOutline,
} from '../components/cell-shape';
import { createFarCells } from '../components/far-cells';
import { createCellKit, createLivingCell, createSpindle, type LivingCell } from '../components/living-cell';
import { createDrifters } from '../components/particles';
import { hold, lerp, pingpong, ramp } from '../engine/ease';
import { lighting } from '../engine/light-presets';
import type { CardId, SceneModule } from '../types';

const PARENT = 5.9;
const NUCLEUS = 2.45;
const SOMA = 2.7;
const DISC = 5.4;
const FIBRE_LENGTH = 11.5;
const FIBRE_RADIUS = 2.7;

type Fate = 'neuron' | 'muscle' | 'blood';
const FATES: Record<Fate, { card: CardId; outline: Outline; turn: readonly [number, number, number] }> = {
  neuron: { card: 'neuron', outline: sphereOutline(SOMA), turn: [0, 0.35, 0] },
  muscle: { card: 'muscle-cell', outline: fibreOutline(FIBRE_LENGTH, FIBRE_RADIUS), turn: [0.3, 0.42, 0.2] },
  blood: { card: 'red-blood-cell', outline: bloodOutline(DISC), turn: [0, -0.95, 0.5] },
};

/** One stem cell divides; one daughter stays a stem cell, the other becomes a specialised cell. */
export const stemCells: SceneModule = {
  id: 'stem-cells',
  title: 'Stem Cells and Regenerative Medicine',
  seconds: 60,
  lighting: lighting({
    key: '#ffd9b8',
    fill: '#1f7dff',
    rim: '#4fe0ff',
    keyDir: [-0.6, 0.7, 0.45],
    env: 0.4,
    fogDensity: 0.011,
    shaft: 0.75,
  }),
  async create(ctx) {
    const { rng, palette } = ctx;
    const fateName = rng.pick(['neuron', 'muscle', 'blood'] as const);
    const fate = FATES[fateName];
    const companions = 1 + rng.int(3);
    const flip = rng.sign();
    const flow = new Vector3(rng.range(0.1, 0.32) * rng.sign(), rng.range(0.04, 0.2), rng.range(-0.08, 0.08));
    const tint = palette.cell.clone().lerp(palette.bond, rng.range(0, 0.6));
    const edge = palette.bond.clone().lerp(palette.cell, rng.range(0, 0.55)).lerp(palette.text, 0.18);

    const root = new Group();
    const kit = await createCellKit(ctx);

    // The dividing cell: two halves that share one skin until they part.
    const hero = new Group();
    hero.rotation.set(0, rng.range(-0.25, 0.25) + (flip < 0 ? Math.PI : 0), rng.range(-0.3, 0.3));
    root.add(hero);
    const profiles = [new CellProfile(), new CellProfile()] as const;
    for (const profile of profiles) ctx.track.add(profile);
    const seed = rng.range(0, 100);
    const skin = { radius: PARENT, nucleus: NUCLEUS, tint, edge, seed } as const;
    const uSolid = { value: 0 };
    const chosen = createLivingCell(ctx, kit, {
      ...skin,
      profile: profiles[0],
      side: 1,
      order: 10,
      uniforms: { uSolid },
      surfacePars: 'uniform float uSolid;',
      // Packed with haemoglobin the cell is a coloured body, thinner and paler in the middle of the disc.
      surface: `
if (uSolid > 0.0) {
  vec3 flesh = uTint * (soft * 0.42 + through * 0.45 + 0.03) * (0.75 + 0.35 * cloud);
  flesh += uEdge * (halo * 0.5 + line * 0.8) * (0.3 + 0.6 * soft) + gloss * 0.7 + mirror * 0.5;
  color = mix(color, flesh, uSolid);
  alpha = mix(alpha, 0.94, uSolid);
}`,
    });
    await ctx.yield();
    const sister = createLivingCell(ctx, kit, { ...skin, profile: profiles[1], side: -1, order: 10 });
    await ctx.yield();
    const spindle = createSpindle(ctx, kit, NUCLEUS);
    spindle.mesh.renderOrder = 11;
    hero.add(chosen.root, sister.root, spindle.mesh);

    const neurites = fateName === 'neuron' ? createNeurites(ctx, SOMA, chosen, chosen.bumps) : undefined;
    const muscle = fateName === 'muscle' ? createMyofibrils(ctx, kit, FIBRE_LENGTH, FIBRE_RADIUS) : undefined;
    const attached = new Group();
    chosen.root.add(attached);
    if (neurites) {
      attached.add(neurites.membrane.mesh);
      neurites.membrane.mesh.renderOrder = 14;
    }
    if (muscle) attached.add(muscle.bundle, muscle.nuclei);
    // The nucleus leaves a maturing red blood cell through this bulge.
    if (fateName === 'blood') chosen.bumps[0]!.set(0, 1, 0, 1.5);
    await ctx.yield();

    // Neighbours in the same fluid, further from the lens.
    const seats = [
      new Vector3(15.5 * flip, 5.5, -17),
      new Vector3(-15 * flip, -7.5, -24),
      new Vector3(6 * flip, 13, -34),
    ];
    const others: { cell: LivingCell; seat: Vector3; phase: number }[] = [];
    for (let i = 0; i < companions; i++) {
      const radius = rng.range(4.6, 6.2);
      const profile = ctx.track.add(new CellProfile()).sphere(radius);
      const cell = createLivingCell(ctx, kit, {
        profile,
        radius,
        nucleus: radius * rng.range(0.38, 0.44),
        tint: palette.cell.clone().lerp(palette.bond, rng.range(0, 0.8)),
        edge,
        seed: rng.range(0, 100),
        organelles: 1.6,
        villi: 1400,
        order: -30 + i * -8,
      });
      cell.root.rotation.set(rng.range(0, 6), rng.range(0, 6), 0);
      root.add(cell.root);
      others.push({ cell, seat: seats[i]!, phase: rng.range(0, 6) });
      await ctx.yield();
    }

    root.add(
      createFarCells(ctx, {
        count: 60,
        colors: [tint, palette.bond, palette.protein],
        nucleus: palette.genetic,
        flow: flow.clone().multiplyScalar(1.5),
      }),
      createDrifters(ctx, globule(ctx, 7), {
        count: 90,
        box: new Vector3(70, 44, 60),
        size: [0.07, 0.2],
        clear: 12,
        colors: [palette.reaction, palette.bond, palette.genetic, palette.text],
        flow,
        material: new MeshPhysicalMaterial({ roughness: 0.3, clearcoat: 0.8 }),
      }),
    );
    addAmbience(ctx, root, { colors: [palette.bond, palette.cell, palette.reaction], shape: null, dust: 5500 });

    // Where the daughters go, in the space of the dividing cell.
    const toHero = hero.quaternion.clone().invert();
    const stage = new Vector3(0, 0, 1).applyQuaternion(toHero);
    const aside = new Vector3(-13 * flip, 2.5, -13).applyQuaternion(toHero);
    const still = new Quaternion();
    const posed = toHero.clone().multiply(turned(fate.turn, flip));
    const turnedAside = new Quaternion().setFromAxisAngle(new Vector3(0.3, 1, 0.2).normalize(), 0.9);
    const pivot = new Vector3();
    const spot = new Vector3();
    const place = (cell: LivingCell, x: number, target: Vector3, spin: Quaternion, drift: number, k: number) => {
      pivot.set(x, 0, 0);
      cell.root.quaternion.slerpQuaternions(still, spin, k);
      cell.root.position
        .copy(pivot)
        .applyQuaternion(cell.root.quaternion)
        .negate()
        .add(spot.set(x + Math.sign(x) * drift, 0, 0).lerp(target, k));
    };

    const fateTint =
      fateName === 'neuron'
        ? palette.protein.clone().lerp(palette.genetic, rng.range(0.1, 0.5))
        : new Color(fateName === 'muscle' ? '#ff7a6b' : '#e01f26');
    const fateEdge =
      fateName === 'neuron' ? palette.bond.clone().lerp(palette.text, 0.2) : new Color('#ffb59a');
    const { uTint, uEdge, uClarity, uAmplitude } = chosen.front.uniforms;
    const swing = rng.sign() * rng.range(0.22, 0.32);
    const phase = rng.range(0, Math.PI * 2);
    const height = rng.range(0.02, 0.2);

    function update(beat: number, t: number, motion: number): void {
      const neck = lerp(1, -0.75, ramp(beat, 0.235, 0.44));
      const round = ramp(beat, 0.4, 0.54);
      const changed = ramp(beat, 0.6, 0.86);
      const coloured = ramp(beat, 0.62, 0.84);
      profiles[0].divide(PARENT, neck, 0.3, round);
      profiles[1].rows.set(profiles[0].rows);
      profiles[1].core = profiles[0].core;
      profiles[1].pinch = profiles[0].pinch;
      profiles[1].texture.needsUpdate = true;
      profiles[0].morph(fate.outline, changed);

      const condense = ramp(beat, 0.07, 0.17) * (1 - ramp(beat, 0.39, 0.48));
      const congress = ramp(beat, 0.125, 0.205);
      const apart = ramp(beat, 0.235, 0.35);
      const reform = ramp(beat, 0.385, 0.46);
      const { core } = profiles[0];
      const nucleusX = lerp(3.3 * ramp(beat, 0.235, 0.33), core, ramp(beat, 0.33, 0.42));
      for (const cell of [chosen, sister]) {
        const { uniforms } = cell;
        const first = cell === chosen ? 1 : 0;
        uniforms.uCondense.value = condense;
        uniforms.uCongress.value = congress;
        uniforms.uApart.value = apart;
        uniforms.uEnvelope.value = first * (1 - ramp(beat, 0.1, 0.16)) + reform;
        uniforms.uNucleolus.value = first * (1 - ramp(beat, 0.09, 0.14)) + ramp(beat, 0.41, 0.49);
        uniforms.uReticulum.value = 1 - ramp(beat, 0.09, 0.16) + ramp(beat, 0.41, 0.5);
        cell.nucleus.position.set(nucleusX, 0, 0);
        cell.nucleus.scale.setScalar(lerp(1, 0.8, apart));
      }
      spindle.uniforms.uShow.value = hold(beat, 0.135, 0.2, 0.32, 0.39);
      spindle.uniforms.uPole.value = lerp(NUCLEUS * 1.3, 4.9, apart);
      spindle.uniforms.uNucleusX.value = nucleusX;
      spindle.uniforms.uApart.value = apart;
      spindle.mesh.visible = spindle.uniforms.uShow.value > 0.005;

      // One daughter comes to the middle, its sister falls back out of focus.
      const drift = 1.1 * ramp(beat, 0.43, 0.56);
      const travel = ramp(beat, 0.5, 0.74);
      place(chosen, core, stage, posed, drift, travel);
      place(sister, -core, aside, turnedAside, drift, travel);

      uTint.value.lerpColors(tint, fateTint, coloured);
      uEdge.value.lerpColors(edge, fateEdge, coloured);
      const own = chosen.uniforms;
      attached.position.x = core;
      if (neurites) {
        neurites.uGrow.value = ramp(beat, 0.64, 0.99);
        neurites.membrane.mesh.visible = neurites.uGrow.value > 0;
        own.uBumpy.value = ramp(beat, 0.61, 0.76);
        own.uVilli.value = 1 - changed;
        own.uOrganelles.value = lerp(1, 0.62, changed);
        own.uReticulum.value *= 1 - ramp(beat, 0.58, 0.68);
        chosen.nucleus.scale.multiplyScalar(lerp(1, 0.68, changed));
      } else if (muscle) {
        muscle.uShow.value = ramp(beat, 0.7, 0.92);
        muscle.bundle.visible = muscle.nuclei.visible = muscle.uShow.value > 0;
        own.uAlign.value = changed;
        own.uVilli.value = 1 - changed;
        own.uOrganelles.value = lerp(1, 0.6, changed);
        own.uReticulum.value *= 1 - ramp(beat, 0.58, 0.68);
        // Nuclei of a fibre lie flat under its skin.
        chosen.nucleus.position.y = lerp(0, FIBRE_RADIUS * 0.8, ramp(beat, 0.64, 0.8));
        chosen.nucleus.scale.multiplyScalar(lerp(1, 0.4, ramp(beat, 0.6, 0.78)));
        uAmplitude.value = lerp(PARENT * 0.045, 0.09, changed);
      } else {
        const leave = ramp(beat, 0.62, 0.84);
        chosen.nucleus.position.y = leave * 8.8;
        chosen.nucleus.position.x += leave * 0.8;
        chosen.nucleus.scale.multiplyScalar(lerp(1, 0.5, ramp(beat, 0.58, 0.72)));
        own.uBumpy.value = hold(beat, 0.62, 0.69, 0.71, 0.8);
        own.uOrganelles.value = 1 - ramp(beat, 0.58, 0.72);
        own.uReticulum.value *= 1 - ramp(beat, 0.56, 0.66);
        own.uVilli.value = 1 - ramp(beat, 0.58, 0.74);
        uSolid.value = ramp(beat, 0.66, 0.86);
        uAmplitude.value = lerp(PARENT * 0.045, 0.07, changed);
        uClarity.value = lerp(0.16, 0.6, coloured);
      }
      chosen.update();
      sister.update();
      if (neurites) neurites.membrane.mesh.position.set(0, 0, 0);
      for (const { cell, seat, phase: p } of others) {
        cell.root.position.set(
          seat.x + motion * 0.9 * Math.sin(t * 0.07 + p),
          seat.y + motion * 0.7 * Math.sin(t * 0.055 + p * 2),
          seat.z + motion * 0.8 * Math.sin(t * 0.045 + p * 3),
        );
      }
    }
    update(0, 0, 1);

    return {
      root,
      update: ({ beat, t, motion }) => update(beat, t, motion),
      pose(t, out) {
        const beat = pingpong(t / ctx.seconds);
        const angle = swing * Math.sin(t * 0.055 + phase);
        const close = hold(beat, 0.05, 0.2, 0.3, 0.46);
        const distance = lerp(31, 26, close) + 2.5 * ramp(beat, 0.42, 0.55);
        const up = height + 0.1 * Math.sin(t * 0.043 + phase * 2);
        out.position
          .set(Math.sin(angle) * Math.cos(up), Math.sin(up), Math.cos(angle) * Math.cos(up))
          .multiplyScalar(distance);
        out.target.set(-1.2 * (1 - close * 0.6), 0, 0);
        out.fov = 35;
        out.focus = distance - lerp(3.4, 2.4, ramp(beat, 0.5, 0.75));
        out.aperture = 0.85;
      },
      surfacePoints: (n) => {
        const points = new Float32Array(n * 3);
        const p = new Vector3();
        const pick = rng.fork();
        root.updateMatrixWorld(true);
        const arbor = neurites?.geometry.getAttribute('position');
        for (let i = 0; i < n; i++) {
          const half = i % 2;
          if (arbor && half === 0 && neurites!.uGrow.value > 0.6 && i % 3 === 0) {
            p.fromBufferAttribute(arbor, pick.int(arbor.count)).applyMatrix4(attached.matrixWorld);
          } else {
            const row = pick.int(PROFILE_ROWS) * 4;
            const a = pick.range(0, Math.PI * 2);
            const { rows } = profiles[half as 0 | 1];
            const side = half ? -1 : 1;
            p.set(rows[row]! * side, rows[row + 1]! * Math.cos(a), rows[row + 1]! * Math.sin(a) * side);
            p.applyMatrix4((half ? sister : chosen).root.matrixWorld);
          }
          p.toArray(points, i * 3);
        }
        return points;
      },
      card(t) {
        const beat = pingpong(t / ctx.seconds);
        if (beat < 0.12) return 'stem-cell';
        return beat < 0.64 ? 'cell-division' : fate.card;
      },
      dispose() {},
    };
  },
};

function turned([x, y, z]: readonly [number, number, number], flip: number): Quaternion {
  return new Quaternion()
    .setFromAxisAngle(new Vector3(0, 0, 1), z)
    .multiply(new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), y * flip))
    .multiply(new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), x));
}
