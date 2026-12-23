import { Color, Group, MeshPhysicalMaterial, Quaternion, Vector3 } from 'three';
import { globule } from '../components/background';
import { type ChromatinState, createChromatin } from '../components/chromatin';
import { blobShape, createDrifters, createParticles } from '../components/particles';
import { hold, lerp, pingpong, ramp } from '../engine/ease';
import { lighting } from '../engine/light-presets';
import type { CameraPose, SceneModule } from '../types';

/** World units per ångström: beside the helix, and with the whole fibre in view. */
const ATOMIC_SCALE = 0.43;
const FIBRE_SCALE = 0.075;
/** Base pairs passed on the flight along the groove, and by the open fork. */
const FLIGHT = 28;
const FORK_TRAVEL = 12;

/** One double helix from its atoms, through an open fork, to the chromatin fibre it winds into. */
export const dna: SceneModule = {
  id: 'dna',
  title: 'DNA and Genetics',
  seconds: 60,
  lighting: lighting({
    key: '#eaf2ff',
    fill: '#4a3dff',
    rim: '#19c8ff',
    keyDir: [-0.5, 0.8, 0.55],
    shaft: 0.6,
  }),
  async create(ctx) {
    const { rng, palette, assets } = ctx;
    const [templates, superhelix, histones, histoneChains] = await Promise.all([
      assets.load('dna'),
      assets.load('1kx5-dna'),
      assets.load('1kx5-surface'),
      assets.load('1kx5'),
    ]);
    await ctx.yield();

    const root = new Group();
    const chromatin = await createChromatin(
      ctx,
      { dna: templates, superhelix, histones, histoneChains },
      {
        nucleosomes: 18,
        curl: rng.range(1.15, 1.75),
        linker: rng.range(70, 105),
        baseColors: [palette.cell, palette.reaction, palette.bond, palette.genetic],
      },
    );
    root.add(chromatin.root);
    await ctx.yield();

    // The helix rises from near the lens into the depth, to one side or the other.
    const side = rng.sign();
    const axis = new Vector3(rng.range(0.38, 0.68) * side, rng.range(0.46, 0.6), -0.67).normalize();
    const upright = new Quaternion().setFromUnitVectors(UP, axis);
    const toUpright = upright.clone().invert();
    const lens = new Vector3();
    const spin = new Quaternion();
    const start = rng.range(-0.55, 0.55);
    const unroll = rng.range(-1.6, 1.6);
    const travel = rng.sign();
    const fork = chromatin.middle + rng.range(-30, 30);

    const flow = new Vector3();
    const waters = createDrifters(ctx, blobShape(ctx), {
      count: 90,
      box: new Vector3(70, 44, 70),
      size: [0.14, 0.22],
      clear: 9,
      spin: 0.5,
      flow,
    });
    root.add(
      createParticles(ctx, {
        count: 5000,
        box: new Vector3(90, 60, 90),
        colors: [palette.bond, palette.genetic, palette.text],
        size: [0.03, 0.17],
        brightness: 0.9,
        flow,
      }),
      waters,
      createDrifters(ctx, globule(ctx), {
        count: 80,
        box: new Vector3(190, 110, 190),
        size: [1.2, 3.4],
        clear: 46,
        colors: [
          palette.protein.clone().multiplyScalar(0.26),
          palette.genetic.clone().multiplyScalar(0.22),
          new Color(palette.bond).multiplyScalar(0.12),
        ],
        spin: 0.08,
        flow: new Vector3(0.25, 0.12, 0.1),
        material: new MeshPhysicalMaterial({ roughness: 0.75 }),
      }),
    );

    // More of the genome far behind.
    const copies = [
      { group: chromatin.copy(), at: new Vector3(70 * side, -26, -92), turn: 0.7, tilt: 0.5 },
      { group: chromatin.copy(), at: new Vector3(-80 * side, 30, -128), turn: 2.9, tilt: -0.7 },
    ];
    for (const copy of copies) root.add(copy.group);

    const state: ChromatinState = { wrap: 0, focus: 0, fork: 0, opening: 0, eye: new Vector3() };
    const pose = { position: new Vector3(), target: new Vector3() } as CameraPose;
    const tilt = new Quaternion();
    const shift = new Vector3();
    /** Eases away from rest at beat 0, then runs evenly, so the turn of the beat is soft. */
    const flown = (beat: number) => {
      const k = Math.min(1, beat / 0.4);
      if (k < 0.25) return (2 * k * k) / 0.75;
      return k < 0.75 ? (k - 0.125) / 0.75 : 1 - (2 * (1 - k) ** 2) / 0.75;
    };

    const camera = (t: number, out: CameraPose) => {
      const beat = pingpong(t / ctx.seconds);
      const aside = ramp(beat, 0.24, 0.46);
      const away = ramp(beat, 0.58, 0.9);
      out.position.copy(GROOVE).lerp(BESIDE, aside).lerp(FAR, away).normalize();
      out.position.x *= side;
      const distance = lerp(lerp(24.5, 32, aside), 40, away);
      out.position.multiplyScalar(distance);
      // A little off the axis: the near end needs room.
      out.target.set(-1.5 * side * (1 - aside), 0.8 * (1 - aside), 0);
      out.fov = 35;
      out.focus = distance - lerp(4, 1.5, aside);
      out.aperture = lerp(0.6, 0.42, away);
      out.fit = 1;
    };

    const apply = (t: number) => {
      const beat = pingpong(t / ctx.seconds);
      const zoom = ramp(beat, 0.57, 0.9);
      const scale = ATOMIC_SCALE * (FIBRE_SCALE / ATOMIC_SCALE) ** zoom;
      state.wrap = ramp(beat, 0.68, 0.96);
      state.fork = fork + travel * FORK_TRAVEL * ramp(beat, 0.33, 0.6);
      state.focus = state.fork - travel * FLIGHT * (1 - flown(beat));
      state.opening = hold(beat, 0.33, 0.43, 0.52, 0.61);
      camera(t, pose);
      // The show may turn the whole scene about +y; the level of detail is measured in the world.
      root.updateWorldMatrix(true, false);
      state.eye.copy(pose.position).applyMatrix4(root.matrixWorld);

      // The major groove lies on +x of a base pair. It faces the lens at the pair in focus, so the flight
      // follows it and the strands of the fork part across the view.
      lens.copy(pose.position).applyQuaternion(toUpright);
      const roll =
        Math.atan2(-lens.z, lens.x) -
        chromatin.twist * (state.focus - chromatin.middle) +
        start +
        0.7 * travel * (1 - flown(beat)) +
        0.12 * Math.sin(t * 0.13) +
        unroll * ramp(beat, 0.6, 1);
      spin.setFromAxisAngle(UP, roll);
      const place = (group: Group, scaleBy: number) => {
        group.scale.setScalar(scaleBy);
        // The point in focus stays at the origin; at the end this is the middle of the fibre.
        shift.set(0, -chromatin.axisAt(state.focus) * (1 - state.wrap) * scaleBy, 0);
        group.position.copy(shift.applyQuaternion(group.quaternion));
      };
      chromatin.root.quaternion.copy(upright).multiply(spin);
      place(chromatin.root, scale);
      chromatin.root.updateMatrixWorld();
      for (const copy of copies) {
        tilt.setFromAxisAngle(FORWARD, copy.tilt * side);
        copy.group.quaternion
          .copy(tilt)
          .multiply(upright)
          .multiply(spin.setFromAxisAngle(UP, roll + copy.turn));
        place(copy.group, scale * 1.4);
        copy.group.position.add(copy.at);
      }
      chromatin.set(state);
      // Waters keep their size next to the helix, so they vanish with the atoms.
      waters.scale.setScalar(scale / ATOMIC_SCALE);
      waters.visible = zoom < 0.7;
      // Fluid streams past with the helix. The shader multiplies the flow by time.
      const passed = chromatin.rise * ATOMIC_SCALE * (state.focus - fork + travel * FLIGHT);
      flow
        .copy(axis)
        .multiplyScalar(t > 0 ? -passed / t : 0)
        .addScalar(0.08);
    };
    apply(0);

    return {
      root,
      update: ({ t }) => apply(t),
      pose: camera,
      surfacePoints: (n) => {
        const wide = state.wrap > 0.5;
        const from = wide ? 0 : state.focus - 24;
        const to = wide ? chromatin.pairs : state.focus + 40;
        return chromatin.surfacePoints(n, rng.fork(), from, to);
      },
      card: (t) => (pingpong(t / ctx.seconds) > 0.78 ? 'nucleosome' : 'dna'),
      dispose() {},
    };
  },
};

const UP = new Vector3(0, 1, 0);
const FORWARD = new Vector3(0, 0, 1);
/** Directions from the subject to the lens: down the groove, beside the fork, and in front of the fibre. */
const GROOVE = new Vector3(-0.08, -0.12, 0.98).normalize();
const BESIDE = new Vector3(0.35, 0.02, 0.94).normalize();
const FAR = new Vector3(0.12, 0.1, 0.99).normalize();
