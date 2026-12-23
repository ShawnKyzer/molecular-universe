import { Color, Group, LatheGeometry, MeshPhysicalMaterial, Quaternion, Vector2, Vector3 } from 'three';
import { addAmbience, globule } from '../components/background';
import { createMyofibrils, createNeurites } from '../components/cell-fates';
import {
  bloodOutline,
  CellProfile,
  fibreOutline,
  HALF_RADIUS,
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

const PARENT = 5.6;
const DAUGHTER = PARENT * HALF_RADIUS;
const NUCLEUS = 2.35;
const SOMA = 2.35;
const DISC = 5.4;
const FIBRE_LENGTH = 24;
const FIBRE_RADIUS = 2.9;

type Fate = 'neuron' | 'muscle' | 'blood';
const FATES: Record<Fate, { card: CardId; outline: Outline; turn: readonly [number, number, number] }> = {
  neuron: { card: 'neuron', outline: sphereOutline(SOMA), turn: [0, 0.35, 0] },
  muscle: { card: 'muscle-cell', outline: fibreOutline(FIBRE_LENGTH, FIBRE_RADIUS), turn: [0.3, -0.5, 0.2] },
  blood: { card: 'red-blood-cell', outline: bloodOutline(DISC), turn: [0, -0.75, 0.42] },
};

/** One stem cell divides; one daughter stays a stem cell, the other becomes a specialised cell. */
export const stemCells: SceneModule = {
  id: 'stem-cells',
  title: 'Stem Cells and Regenerative Medicine',
  seconds: 60,
  lighting: lighting({
    key: '#ffe6d2',
    fill: '#1f7dff',
    rim: '#4fe0ff',
    keyDir: [-0.6, 0.7, 0.45],
    env: 0.4,
    fogDensity: 0.011,
    shaft: 0.22,
  }),
  async create(ctx) {
    const { rng, palette } = ctx;
    const companions = 1 + rng.int(3);
    const flip = rng.sign();
    const warmth = rng.next();
    // Green over cyan to blue: every showing has its own culture medium.
    const culture = (k: number) =>
      palette.cell
        .clone()
        .lerp(palette.bond, Math.min(1, k * 1.7))
        .lerp(palette.protein, Math.max(0, k - 0.6) * 1.3);
    const fateName = rng.pick(['neuron', 'muscle', 'blood'] as const);
    const fate = FATES[fateName];
    const flow = new Vector3(rng.range(0.1, 0.32) * rng.sign(), rng.range(0.04, 0.2), rng.range(-0.08, 0.08));
    const tint = culture(warmth);
    const edge = culture(warmth * 0.8 + 0.15).lerp(palette.text, 0.2);

    const root = new Group();
    const kit = await createCellKit(ctx);

    // The dividing cell: two halves that share one skin until they part.
    const hero = new Group();
    hero.rotation.set(
      0,
      rng.range(-0.25, 0.25) + (flip < 0 ? Math.PI : 0),
      rng.sign() * rng.range(0.15, 0.6),
    );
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
  // The dimple faces along the axis: thin, so it lets more light through and catches less.
  float rimward = 1.0 - smoothstep(0.55, 0.98, abs(vDirection.x));
  vec3 shade = mu_wrapLight(nf, 0.12);
  vec3 flesh = uTint * (shade * mix(0.35, 0.75, rimward) + soft * 0.1 + through * 0.35 * (1.2 - rimward));
  flesh *= 0.85 + 0.3 * cloud;
  flesh += uEdge * (halo * 0.55 + line * 0.7) * (0.2 + 0.7 * soft);
  flesh += mu_specular(nf, v, 28.0) * vec3(1.0, 0.72, 0.62) * 0.22 + gloss;
  color = mix(color, flesh, uSolid);
  alpha = mix(alpha, mix(0.8, 0.96, rimward), uSolid);
}`,
    });
    await ctx.yield();
    const sister = createLivingCell(ctx, kit, { ...skin, profile: profiles[1], side: -1, order: 10 });
    await ctx.yield();
    const spindle = createSpindle(ctx, kit, NUCLEUS);
    spindle.mesh.renderOrder = 11;
    hero.add(chosen.root, sister.root, spindle.mesh);

    const neurites = fateName === 'neuron' ? createNeurites(ctx, SOMA, chosen, chosen.bumps) : undefined;
    const muscle = fateName === 'muscle' ? createMyofibrils(ctx, kit) : undefined;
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
      new Vector3(23 * flip, 8, -19),
      new Vector3(-28 * flip, -11, -26),
      new Vector3(8 * flip, 19, -38),
    ];
    const others: { cell: LivingCell; seat: Vector3; phase: number }[] = [];
    for (let i = 0; i < companions; i++) {
      const radius = rng.range(4.6, 6.2);
      const profile = ctx.track.add(new CellProfile()).sphere(radius);
      const cell = createLivingCell(ctx, kit, {
        profile,
        radius,
        nucleus: radius * rng.range(0.38, 0.44),
        tint: culture(rng.next()),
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
        count: 44,
        colors: [tint, palette.bond, palette.protein],
        nucleus: palette.genetic,
        flow: flow.clone().multiplyScalar(1.5),
      }),
      createDrifters(ctx, globule(ctx, 7), {
        count: 90,
        box: new Vector3(70, 44, 60),
        size: [0.07, 0.2],
        clear: 12,
        colors: [palette.reaction, palette.bond, palette.genetic],
        flow,
        material: new MeshPhysicalMaterial({ roughness: 0.3, clearcoat: 0.8 }),
      }),
    );
    addAmbience(ctx, root, {
      colors: [palette.bond, palette.cell, palette.reaction],
      shape: null,
      dust: 5500,
    });

    if (fateName === 'blood') {
      // The marrow around already carries mature cells.
      const mature = createDrifters(ctx, ctx.track.add(discGeometry()), {
        count: 26,
        box: new Vector3(120, 70, 50),
        size: [1.6, 2.8],
        colors: [new Color('#8c1218'), new Color('#a81c1c')],
        flow: flow.clone().multiplyScalar(1.4),
        spin: 0.12,
        material: new MeshPhysicalMaterial({ roughness: 0.42, clearcoat: 0.3 }),
      });
      mature.position.z = -34;
      root.add(mature);
    }

    // Where the daughters go, in the space of the dividing cell.
    const toHero = hero.quaternion.clone().invert();
    const facing = turned(fate.turn, fateName === 'muscle' ? 1 : flip);
    const stage = new Vector3(0, 0, 1);
    // The near end of the long fibre runs out of the picture past the lens.
    if (fateName === 'muscle') stage.add(new Vector3(8, 0, 0).applyQuaternion(facing));
    stage.applyQuaternion(toHero);
    const aside = new Vector3(-14.5 * flip, 6.5, -12).applyQuaternion(toHero);
    const still = new Quaternion();
    const posed = toHero.clone().multiply(facing);
    const turnedAside = new Quaternion().setFromAxisAngle(new Vector3(0.3, 1, 0.2).normalize(), 0.9);
    const pivot = new Vector3();
    const spot = new Vector3();
    const place = (
      cell: LivingCell,
      x: number,
      target: Vector3,
      spin: Quaternion,
      drift: number,
      k: number,
    ) => {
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
      fateName === 'neuron'
        ? palette.bond.clone().lerp(palette.text, 0.2)
        : new Color('#ffab8c').multiplyScalar(1.25);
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

      // By way of ice white: a straight mix of green and red would turn muddy.
      const pale = hold(beat, 0.58, 0.68, 0.69, 0.82) * (neurites ? 0 : 1);
      uTint.value.lerpColors(tint, fateTint, coloured).lerp(palette.text, pale * 0.85);
      uEdge.value.lerpColors(edge, fateEdge, coloured).lerp(palette.text, pale * 0.85);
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
        uClarity.value = lerp(0.14, 0.34, changed);
      } else if (muscle) {
        muscle.uShow.value = ramp(beat, 0.68, 0.92);
        muscle.uSpan.value = lerp(DAUGHTER, FIBRE_LENGTH, changed);
        muscle.uGirth.value = lerp(DAUGHTER, FIBRE_RADIUS, changed);
        muscle.bundle.visible = muscle.nuclei.visible = muscle.uShow.value > 0;
        own.uAlign.value = changed;
        own.uVilli.value = 1 - changed;
        own.uOrganelles.value = lerp(1, 0.6, changed);
        own.uReticulum.value *= 1 - ramp(beat, 0.58, 0.68);
        // Nuclei of a fibre lie flat under its skin.
        const flat = ramp(beat, 0.62, 0.8);
        chosen.nucleus.position.y = lerp(0, FIBRE_RADIUS * 0.84, flat);
        chosen.nucleus.scale.multiplyScalar(lerp(1, 0.4, flat));
        chosen.nucleus.scale.y *= lerp(1, 0.4, flat);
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
        uSolid.value = ramp(beat, 0.7, 0.88);
        uAmplitude.value = lerp(PARENT * 0.045, 0.07, changed);
        uClarity.value = lerp(0.14, 0.6, coloured);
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
        // Close for the spindle, wide for the parting halves, then in on the daughter that changes.
        const close = hold(beat, 0.05, 0.18, 0.22, 0.34);
        const distance = lerp(31, 25, close) + 3.5 * hold(beat, 0.24, 0.36, 0.44, 0.62);
        const up = height + 0.1 * Math.sin(t * 0.043 + phase * 2);
        out.position
          .set(Math.sin(angle) * Math.cos(up), Math.sin(up), Math.cos(angle) * Math.cos(up))
          .multiplyScalar(distance);
        out.target.set(-1.2 * (1 - close * 0.6), 0, 0);
        out.fov = 35;
        out.focus = distance - lerp(2.2, 1.6, ramp(beat, 0.5, 0.75));
        out.aperture = 0.8;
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

/** Red blood cell of unit radius, turned around y. */
function discGeometry(): LatheGeometry {
  const outline = bloodOutline(1);
  const at = { x: 0, y: 0 };
  const points = Array.from({ length: 33 }, (_, i) => {
    outline(Math.PI * (1 - i / 32), at);
    return new Vector2(Math.max(at.y, 0), at.x);
  });
  const geometry = new LatheGeometry(points, 48);
  geometry.deleteAttribute('uv');
  return geometry;
}

function turned([x, y, z]: readonly [number, number, number], flip: number): Quaternion {
  return new Quaternion()
    .setFromAxisAngle(new Vector3(0, 0, 1), z)
    .multiply(new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), y * flip))
    .multiply(new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), x));
}
