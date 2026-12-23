import { type BufferGeometry, Color, Group, Matrix4, type Object3D, Quaternion, Vector3 } from 'three';
import { addAmbience } from '../components/background';
import { field } from '../components/fields';
import { narrowness } from '../components/framing';
import { blobShape, createDrifters } from '../components/particles';
import { createSurface, type Surface } from '../components/surface';
import type { Baked } from '../data/format';
import { hold, lerp, pingpong, ramp } from '../engine/ease';
import { lighting } from '../engine/light-presets';
import type { SceneContext, SceneModule } from '../types';

/** World units per ångström for the whole antibody and, larger, for the arm on its target. */
const WHOLE = 0.112;
const CLOSE = 0.128;

/**
 * Superposes each arm of 1HZH on the trastuzumab fragment of 1N8Z (3 to 4 Å over 227 Cα), so one becomes
 * the other in place. Quaternion, then translation in ångström.
 */
const ARMS = [
  { light: 2, turn: [-0.1209, -0.3239, -0.0918, 0.9338], shift: [15.86, -72.5, 14.97] },
  { light: 3, turn: [0.9581, -0.2607, 0.1188, 0.0033], shift: [41.94, -57.83, 9.98] },
] as const;
/** 1N8Z: middle of the complex, middle of the contact area, and its normal from HER2 to the arm. */
const MIDDLE = new Vector3(-6, -6, 0);
const CONTACT = new Vector3(32.7, 12.7, 4);
const NORMAL = new Vector3(0.21, -0.97, -0.11).normalize();

/** A whole antibody, then one arm of an antibody drug that finds its receptor. */
export const antibody: SceneModule = {
  id: 'antibody',
  title: 'Antibodies and Biologics',
  seconds: 55,
  lighting: lighting({
    key: '#eef3ff',
    fill: '#2747c4',
    rim: '#19c8ff',
    keyDir: [-0.5, 0.8, 0.5],
    shaft: 0.7,
  }),
  async create(ctx) {
    const { rng, palette, assets } = ctx;
    const [iggSkin, iggData, fabSkin, fabData, targetSkin] = await Promise.all([
      assets.load('1hzh-surface'),
      assets.load('1hzh'),
      assets.load('1n8z-fab-surface'),
      assets.load('1n8z-fab'),
      assets.load('1n8z-her2-surface'),
    ]);
    await ctx.yield();

    // Heavy chains in deep blue, light chains in a brighter one.
    const [heavy, light] = rng.pick([
      [
        palette.protein.clone().multiplyScalar(0.45),
        palette.bond.clone().lerp(palette.protein, 0.3).multiplyScalar(0.6),
      ],
      [
        palette.protein.clone().multiplyScalar(0.36),
        palette.text.clone().lerp(palette.protein, 0.45).multiplyScalar(0.62),
      ],
      [
        palette.bond.clone().lerp(palette.protein, 0.45).multiplyScalar(0.3),
        palette.protein.clone().multiplyScalar(0.9),
      ],
    ] as const);
    const white = new Color(1, 1, 1);
    const gold = palette.reaction.clone().multiplyScalar(0.8);
    const chainOf = field(iggData, 'chain');
    const fabChain = field(fabData, 'chain');
    const look = { accentMix: 0.12, scatter: 0.3, relief: 0.45, edge: 0.5, color: white, tagColor: gold };
    const igg = createSurface(ctx, iggSkin, {
      ...look,
      accent: palette.bond,
      residueColor: (r) => (chainOf[r]! >= 2 ? light : heavy),
    });
    await ctx.yield();
    const fab = createSurface(ctx, fabSkin, {
      ...look,
      accent: palette.bond,
      residueColor: (r) => (fabChain[r] === 0 ? light : heavy),
    });
    await ctx.yield();
    const targetHue = rng.pick([
      palette.genetic.clone().multiplyScalar(0.5),
      palette.genetic.clone().lerp(palette.protein, 0.5).multiplyScalar(0.45),
      palette.cell.clone().lerp(palette.protein, 0.35).multiplyScalar(0.26),
    ]);
    const target = createSurface(ctx, targetSkin, {
      ...look,
      color: targetHue,
      accent: targetHue.clone().lerp(palette.bond, 0.3),
      accentMix: 0.6,
    });
    igg.breath = 0.5;
    fab.breath = target.breath = 0.3;
    await ctx.yield();

    const root = new Group();
    const iggGroup = new Group();
    const fabGroup = new Group();
    const targetGroup = new Group();
    iggGroup.add(igg.root);
    fabGroup.add(fab.root);
    targetGroup.add(target.root);
    root.add(iggGroup, fabGroup, targetGroup);

    root.add(
      createDrifters(ctx, distantAntibody(ctx, iggData), {
        count: 26,
        box: new Vector3(150, 80, 150),
        size: [0.055, 0.1],
        clear: 30,
        spin: 0.1,
        colors: [
          palette.protein.clone().multiplyScalar(0.3),
          palette.protein.clone().lerp(palette.bond, 0.5).multiplyScalar(0.2),
          palette.genetic.clone().multiplyScalar(0.2),
        ],
      }),
      createDrifters(ctx, blobShape(ctx, [{ x: 0, y: 0, z: 0, r: 1, color: '#ffffff' }], 4), {
        count: 60,
        box: new Vector3(64, 42, 64),
        size: [0.07, 0.17],
        clear: 14,
        colors: [palette.genetic, palette.bond, palette.text].map((c) => c.clone().multiplyScalar(0.6)),
      }),
    );
    addAmbience(ctx, root, { colors: [palette.bond, palette.protein, palette.text], bodies: 60 });
    await ctx.yield();

    // The arm comes from the right or, mirrored by half a turn, from the left.
    const side = rng.sign();
    const scenic = new Quaternion().setFromRotationMatrix(
      new Matrix4()
        .makeBasis(new Vector3(0, -side, 0), new Vector3(-1, 0, 0), new Vector3(0, 0, -side))
        .transpose(),
    );
    const upright = uprightY(iggData);
    const spin = rng.sign();
    // Swings through its widest view, seen from the front or from behind.
    const spinStart = rng.pick([0, Math.PI]) - spin * rng.range(0.7, 0.95);
    const lean = rng.range(-0.18, 0.18);
    const arm = rng.pick(ARMS);
    const armTurn = new Quaternion(...arm.turn).normalize();
    const armShift = new Vector3(...arm.shift);
    const armCentre = chainCentre(iggData, arm.light);
    const drift = new Vector3(rng.range(-52, -38), 0, rng.range(-16, 16));
    const tumble = new Vector3(rng.range(-1, 1), rng.range(-0.4, 0.4), rng.range(-1, 1)).normalize();
    const tumbleBy = rng.range(0.35, 0.6);
    const swayPhase = rng.range(0, 6.28);
    const across = new Vector3(side, 0, 0);

    const q = new Quaternion();
    const free = new Quaternion();
    const v = new Vector3();
    const w = new Vector3();
    const offset = new Vector3();
    const contact = CONTACT.clone().sub(MIDDLE).multiplyScalar(CLOSE).applyQuaternion(scenic);
    let shown = 0;

    /** Puts a body of the complex in the world: `shift` in ångström, `turn` about the contact, in world axes. */
    const place = (group: Object3D, shift: Vector3, turn: Quaternion) => {
      group.scale.setScalar(CLOSE);
      group.quaternion.copy(turn).multiply(scenic);
      group.position
        .copy(CONTACT)
        .multiplyScalar(-CLOSE)
        .applyQuaternion(group.quaternion)
        .addScaledVector(offset.copy(shift).applyQuaternion(scenic), CLOSE)
        .add(contact);
    };

    return {
      root,
      update({ beat, t, motion }) {
        shown = beat;
        const sway = Math.sin(t * 0.13 + swayPhase) * 0.09 * motion;
        const approach = 1 - ramp(beat, 0.5, 0.74);
        const open = hold(beat, 0.77, 0.85, 0.89, 0.985);

        // The faces of the contact open to the viewer like the pages of a book.
        const page = open * 1.15 * side;
        v.copy(NORMAL)
          .multiplyScalar(approach * 52 + open * 24)
          .addScaledVector(drift, ramp(approach, 0.35, 1));
        q.setFromAxisAngle(tumble, tumbleBy * ramp(approach, 0, 1));
        q.premultiply(free.setFromAxisAngle(AXIS_Y, page + sway * 0.5));
        place(fabGroup, v, q);
        w.copy(NORMAL).multiplyScalar(-approach * 12 - open * 12);
        place(targetGroup, w, q.setFromAxisAngle(AXIS_Y, -page + sway * 0.5));

        // The whole antibody turns, then brings one arm to where the fragment starts.
        const join = ramp(beat, 0.27, 0.45);
        free
          .copy(upright)
          .premultiply(q.setFromAxisAngle(AXIS_Y, spinStart + spin * ramp(beat, 0, 0.42) * 1.6 + sway))
          .premultiply(q.setFromAxisAngle(AXIS_Z, lean));
        q.copy(fabGroup.quaternion).multiply(armTurn);
        const size = lerp(WHOLE, CLOSE, join);
        // Where the arm is at the start and at the end of the move; it travels in a straight line.
        v.copy(armCentre).multiplyScalar(WHOLE).applyQuaternion(free);
        w.copy(armCentre).applyQuaternion(armTurn).add(armShift);
        w.multiplyScalar(CLOSE).applyQuaternion(fabGroup.quaternion).add(fabGroup.position);
        v.lerp(w, join);
        iggGroup.quaternion.slerpQuaternions(free, q, join);
        iggGroup.scale.setScalar(size);
        iggGroup.position
          .copy(v)
          .sub(w.copy(armCentre).multiplyScalar(size).applyQuaternion(iggGroup.quaternion));

        // One front sweeps across: the antibody ahead of it, the fragment and then its target behind it.
        const front = lerp(28, -14, ramp(beat, 0.36, 0.56));
        wipe(igg, iggGroup, across, front, 1);
        wipe(fab, fabGroup, across, front, -1);
        wipe(target, targetGroup, across, front, -1);

        const glow = ramp(beat, 0.7, 0.8);
        const pulse = 0.5 + 0.5 * Math.sin(t * 0.9) * motion;
        fab.tagGlow = glow * (0.4 + 0.2 * pulse);
        target.tagGlow = Math.max(glow * (0.4 + 0.2 * pulse), 0.24 * ramp(beat, 0.56, 0.66));
      },
      pose(t, out) {
        const beat = pingpong(t / ctx.seconds);
        const pair = ramp(beat, 0.34, 0.52);
        const close = ramp(beat, 0.72, 0.84);
        const angle = lerp(0.3, 0.12, pair) * Math.sin(t * 0.075 + swayPhase);
        const height = lerp(0.1, 0.05, pair) + 0.07 * Math.sin(t * 0.06);
        const narrow = narrowness();
        const distance = lerp(lerp(34, 36, pair), 33, close) * (1 + 0.35 * narrow * pair);
        // Beside the text at first; later halfway between the two partners.
        out.target
          .set(-1.5 * (1 - narrow), 0, 0)
          .lerp(v2.set(side * 2.2, 0, 0), pair)
          .lerp(v2.set(contact.x, 0, 0), close);
        out.position
          .set(Math.sin(angle) * Math.cos(height), Math.sin(height), Math.cos(angle) * Math.cos(height))
          .multiplyScalar(distance)
          .add(out.target);
        out.fov = 35;
        out.focus = distance - 3.5;
        out.aperture = 0.5;
      },
      surfacePoints: (n) => {
        if (shown < 0.44) return worldPoints(igg, iggGroup, n);
        const half = n >> 1;
        const points = new Float32Array(n * 3);
        points.set(worldPoints(fab, fabGroup, half));
        points.set(worldPoints(target, targetGroup, n - half), half * 3);
        return points;
      },
      card: (t) => (pingpong(t / ctx.seconds) < 0.46 ? 'igg' : 'trastuzumab'),
      dispose() {},
    };

    function worldPoints(surface: Surface, group: Group, n: number): Float32Array {
      const points = surface.surfacePoints(n, rng.fork());
      group.updateMatrix();
      const p = new Vector3();
      for (let i = 0; i < points.length; i += 3) {
        p.fromArray(points, i).applyMatrix4(group.matrix).toArray(points, i);
      }
      return points;
    }
  },
};

const AXIS_Y = new Vector3(0, 1, 0);
const AXIS_Z = new Vector3(0, 0, 1);
const v2 = new Vector3();
const axis = new Vector3();
const inverse = new Quaternion();

/** Shows the part of a surface on one side of a world-space plane across `direction`. */
function wipe(surface: Surface, group: Group, direction: Vector3, front: number, sign: 1 | -1): void {
  axis.copy(direction).multiplyScalar(sign).applyQuaternion(inverse.copy(group.quaternion).invert());
  surface.setRevealAxis(axis);
  const reach = surface.root.scale.x * group.scale.x;
  const at = (sign * (front - group.position.dot(direction))) / reach;
  surface.reveal = Math.min(1, Math.max(0, (at + 1.25) / 2.5));
}

function chainCentre(protein: Baked, chain: number, from = 0, to = Infinity): Vector3 {
  const chains = field(protein, 'chain');
  const ca = field(protein, 'ca');
  const sum = new Vector3();
  let count = 0;
  let at = 0;
  for (let i = 0; i < chains.length; i++) {
    if (chains[i] !== chain) continue;
    if (at >= from && at < to) {
      sum.x += ca[i * 3]!;
      sum.y += ca[i * 3 + 1]!;
      sum.z += ca[i * 3 + 2]!;
      count++;
    }
    at++;
  }
  return sum.divideScalar(count);
}

/** Rotation that stands the antibody up as a Y: arms above, stem below. */
function uprightY(protein: Baked): Quaternion {
  const left = chainCentre(protein, 2);
  const right = chainCentre(protein, 3);
  // The stem holds the second half of both heavy chains.
  const stem = chainCentre(protein, 0, 245)
    .add(chainCentre(protein, 1, 245))
    .multiplyScalar(0.5);
  const up = left.clone().add(right).multiplyScalar(0.5).sub(stem).normalize();
  const x = right.clone().sub(left);
  x.addScaledVector(up, -x.dot(up)).normalize();
  return new Quaternion().setFromRotationMatrix(
    new Matrix4().makeBasis(x, up, x.clone().cross(up)).transpose(),
  );
}

/** Coarse real antibody: one ball for every 22 residues. Coordinates in ångström. */
function distantAntibody(ctx: SceneContext, protein: Baked): BufferGeometry {
  const ca = field(protein, 'ca');
  const step = 22;
  const balls = [];
  for (let i = 0; i + step <= ca.length / 3; i += step) {
    const p = new Vector3();
    for (let j = i; j < i + step; j++) {
      p.x += ca[j * 3]! / step;
      p.y += ca[j * 3 + 1]! / step;
      p.z += ca[j * 3 + 2]! / step;
    }
    balls.push({ x: p.x, y: p.y, z: p.z, r: 11, color: '#ffffff' });
  }
  return blobShape(ctx, balls, 2);
}
