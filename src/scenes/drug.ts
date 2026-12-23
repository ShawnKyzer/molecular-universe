import {
  Color,
  CylinderGeometry,
  Group,
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  MeshBasicMaterial,
  Quaternion,
  Vector3,
} from 'three';
import { addAmbience } from '../components/background';
import { field } from '../components/fields';
import { narrowness } from '../components/framing';
import { createMolecule, loadMolecule, type MoleculeData, randomDirection } from '../components/molecule';
import { blobShape, createDrifters } from '../components/particles';
import { createRibbon } from '../components/ribbon';
import { createSurface } from '../components/surface';
import type { Baked } from '../data/format';
import { hold, lerp, pingpong, ramp } from '../engine/ease';
import { lighting } from '../engine/light-presets';
import { patchMaterial } from '../engine/materials';
import type { SceneContext, SceneModule } from '../types';

const SCALE = 0.272;
const DECOYS = ['aspirin', 'caffeine', 'paracetamol'] as const;

/**
 * Way out of the pocket for a rigid imatinib, 1 Å apart, found by relaxing the ligand against every kinase
 * atom. Centroid in ångström, then a quaternion; the first entry is the crystal pose. Only entries 3 to 6
 * press on side chains, and there the surface gives way.
 */
const CHANNEL: readonly (readonly [number, number, number, number, number, number, number])[] = [
  [1.461, 8.741, -0.812, 0, 0, 0, 1],
  [1.4, 8.9, -0.8, -0.017, 0.028, 0.06, 0.998],
  [1.9, 8.8, -0.9, -0.059, 0.044, 0.109, 0.991],
  [2.9, 8.8, -1.2, -0.163, 0.08, 0.213, 0.96],
  [3.8, 7.6, -3.6, -0.416, 0.195, 0.395, 0.795],
  [6.2, 7.8, -2.9, -0.601, 0.182, 0.435, 0.645],
  [9.2, 5.3, -4.7, -0.717, 0.143, 0.386, 0.563],
  [10.5, 4.5, -4.7, -0.762, 0.098, 0.333, 0.546],
  [11.1, 4.1, -4.7, -0.763, 0.044, 0.295, 0.573],
  [12.4, 4, -4.5, -0.775, -0.023, 0.268, 0.572],
  [14.1, 3.6, -4.3, -0.78, -0.067, 0.236, 0.576],
  [15.9, 3, -4.2, -0.781, -0.093, 0.203, 0.583],
  [17.8, 2.3, -3.9, -0.783, -0.101, 0.181, 0.587],
  [19.6, 1.5, -3.6, -0.785, -0.092, 0.175, 0.587],
  [21.4, 0.7, -3.2, -0.786, -0.071, 0.175, 0.589],
  [23.2, 0, -2.8, -0.783, -0.049, 0.176, 0.595],
  [25, -0.8, -2.4, -0.78, -0.036, 0.178, 0.599],
  [26.7, -1.7, -1.9, -0.779, -0.032, 0.179, 0.6],
  [28.5, -2.6, -1.3, -0.779, -0.031, 0.179, 0.6],
  [30.2, -3.5, -0.8, -0.779, -0.031, 0.179, 0.6],
];
/** Direction that sees most of the pocket, half a right angle off the channel so that docking reads. */
const FRONT = new Vector3(0.9, 0.2, -0.38).normalize();
/** Direction with the fewest ribbon turns between the camera and the bound ligand, across its long axis. */
const INSIDE = new Vector3(0.88, 0.18, 0.45).normalize();
const CHANNEL_OUT = new Vector3(0.9, -0.42, 0.12).normalize();

interface Place {
  c: Vector3;
  q: Quaternion;
}
/** A place on the ligand's way. The ligand rests at a `stop`. */
interface Key extends Place {
  at: number;
  stop: boolean;
}

/** Imatinib searches the surface of the Abl kinase, finds the pocket and binds. */
export const drug: SceneModule = {
  id: 'drug',
  title: 'Drug Discovery',
  seconds: 55,
  lighting: lighting({
    key: '#e9f1ff',
    fill: '#2747c4',
    rim: '#19c8ff',
    keyDir: [-0.5, 0.75, 0.55],
    shaft: 0.6,
  }),
  async create(ctx) {
    const { rng, palette, assets } = ctx;
    const [skin, kinase, imatinib, ...decoyData] = await Promise.all([
      assets.load('2hyy-surface'),
      assets.load('2hyy'),
      assets.load('imatinib'),
      ...DECOYS.map((key) => loadMolecule(ctx, key)),
    ]);
    await ctx.yield();

    const root = new Group();
    const subject = new Group();
    root.add(subject);

    const [base, accent] = rng.pick([
      [palette.protein.clone().multiplyScalar(0.5), palette.genetic.clone().lerp(palette.protein, 0.35)],
      [palette.protein.clone().multiplyScalar(0.42), palette.bond.clone().multiplyScalar(0.55)],
      [palette.genetic.clone().lerp(palette.protein, 0.3).multiplyScalar(0.42), palette.protein],
      [palette.protein.clone().lerp(palette.bond, 0.45).multiplyScalar(0.36), palette.protein],
    ] as const);
    const surface = createSurface(ctx, skin, {
      scale: SCALE,
      color: base,
      accent,
      accentMix: 0.6,
      tagColor: palette.reaction,
      scatter: 0.45,
      relief: 0.45,
    });
    surface.breath = 0.35;
    await ctx.yield();
    const ribbon = createRibbon(ctx, kinase, {
      scale: SCALE,
      gradient: rng.shuffle([palette.protein, palette.genetic, palette.bond]) as [Color, Color, Color],
      segments: 10,
    });
    await ctx.yield();

    // The ligand turns about its centroid, so its atoms are stored relative to it.
    const docked = placeAt(0, { c: new Vector3(), q: new Quaternion() });
    const ligandAtoms = Float32Array.from(field(imatinib, 'position'), (x, i) => x - CHANNEL[0]![i % 3]!);
    const ice = palette.text.clone().lerp(palette.bond, 0.4).multiplyScalar(0.6);
    const ligandElements = field(imatinib, 'element');
    const cpk = new Color();
    const ligand = createMolecule(
      ctx,
      {
        position: ligandAtoms,
        element: ligandElements,
        bonds: field(imatinib, 'bonds'),
        order: field(imatinib, 'order'),
      },
      {
        scale: SCALE,
        detail: 10,
        style: 'glass',
        color: (atom, out) => {
          const element = ligandElements[atom];
          out.copy(element === 6 ? ice : cpk.set(element === 7 ? '#3478FF' : '#FF5A4F'));
        },
      },
    );
    ligand.vibration = 0.06;
    const ends = farthestPair(ligandAtoms);
    await ctx.yield();

    const partners = createMolecule(ctx, contactResidues(kinase, imatinib), {
      scale: SCALE,
      detail: 6,
      style: 'ball-stick',
    });
    partners.vibration = 0.04;
    const dashes = contactLines(ctx, field(imatinib, 'contacts'));
    subject.add(surface.root, ribbon.mesh, partners.root, dashes.mesh);
    root.add(ligand.root);
    await ctx.yield();

    // The pocket faces the camera and the channel opens to one side of the frame.
    const right = CHANNEL_OUT.clone().addScaledVector(FRONT, -CHANNEL_OUT.dot(FRONT)).normalize();
    const facing = facingCamera(FRONT, right);
    const side = rng.sign();
    const roll = (side > 0 ? 0 : Math.PI) + rng.range(-0.4, 0.4);
    facing.premultiply(new Quaternion().setFromAxisAngle(AXIS_Z, roll));
    const turn = rng.sign() * rng.range(1.6, 2.1);
    // At the end the bound ligand lies across the view.
    const long = ends[1]
      .clone()
      .sub(ends[0])
      .multiplyScalar(ends[1].x > ends[0].x ? 1 : -1);
    const inside = facingCamera(INSIDE, long.addScaledVector(INSIDE, -long.dot(INSIDE)).normalize());
    inside.premultiply(new Quaternion().setFromAxisAngle(AXIS_Z, roll * (side > 0 ? 0.6 : 1)));
    const yaw = new Quaternion();
    const orient = (beat: number, t: number, out: Quaternion) =>
      out
        .slerpQuaternions(facing, inside, ramp(beat, 0.6, 0.86))
        .premultiply(
          yaw.setFromAxisAngle(AXIS_Y, turn * (1 - ramp(beat, 0, 0.3)) + 0.05 * Math.sin(t * 0.17)),
        );

    // Two seeded poses that touch the surface near the pocket but do not fit.
    const mouth = placeAt(12, { c: new Vector3(), q: new Quaternion() }).c;
    const keys: Key[] = [];
    for (const [i, [arrive, leave]] of [
      [0.335, 0.37],
      [0.445, 0.475],
    ].entries()) {
      // First beyond the pocket, then on the side of the channel; above or below, the frame would cut it.
      const angle = (i === 0 ? Math.PI : 0) + rng.range(-0.75, 0.75);
      const up = FRONT.clone().cross(right);
      const lateral = right.clone().multiplyScalar(Math.cos(angle)).addScaledVector(up, Math.sin(angle));
      const out = FRONT.clone().addScaledVector(lateral, 0.45).normalize();
      const q = new Quaternion().setFromAxisAngle(randomDirection(rng, new Vector3()), rng.range(1.2, 2.6));
      const c = touch(kinase, ligandAtoms, q, mouth.clone().addScaledVector(lateral, 9), out);
      await ctx.yield();
      const loose = q.clone().slerp(placeAt(19, { c: new Vector3(), q: new Quaternion() }).q, 0.45);
      if (i === 0) keys.push({ at: 0.24, c: c.clone().addScaledVector(out, 30), q: loose, stop: false });
      keys.push(
        { at: arrive!, c, q, stop: true },
        { at: leave!, c, q, stop: true },
        { at: leave! + 0.032, c: c.clone().addScaledVector(out, 15), q: loose, stop: false },
      );
    }
    keys.push({ at: 0.55, ...placeAt(19, { c: new Vector3(), q: new Quaternion() }), stop: true });

    const freeAt = new Vector3(side * rng.range(12.5, 15), rng.range(2, 6), rng.range(3, 6));
    const freeSpin = randomDirection(rng, new Vector3());

    // Other small molecules, true to scale, that pass the kinase by.
    const decoys = Array.from({ length: 7 }, (_, i) => {
      const molecule = createMolecule(ctx, decoyData[i % decoyData.length]!, {
        scale: SCALE * 1.15,
        detail: 5,
        style: 'ball-stick',
        shadows: false,
      });
      root.add(molecule.root);
      return {
        molecule,
        // On both sides, so that none crosses the kinase.
        home: new Vector3((i % 2 ? 1 : -1) * rng.range(15, 25), rng.range(-8, 8), rng.range(-16, 0)),
        axis: randomDirection(rng, new Vector3()),
        phase: rng.range(0, 6.28),
      };
    });
    await ctx.yield();
    root.add(
      createDrifters(ctx, blobShape(ctx), {
        count: 70,
        box: new Vector3(64, 42, 64),
        size: [0.13, 0.22],
        clear: 13,
        spin: 0.6,
      }),
    );
    addAmbience(ctx, root, { colors: [palette.bond, palette.protein, palette.reaction] });

    const place: Place = { c: new Vector3(), q: new Quaternion() };
    const a = new Vector3();
    const b = new Vector3();
    const free = new Vector3();
    const freeQ = new Quaternion();
    const cameraDirection = new Vector3();
    const q = new Quaternion();
    const pocket = new Vector3();
    const swayPhase = rng.range(0, 6.28);

    const moveLigand = (beat: number, t: number, motion: number) => {
      const depth = channelDepth(beat);
      if (beat < 0.55) along(keys, beat, place);
      else placeAt(depth, place);
      const near = 1 - ramp(beat, 0.55, 0.58);
      // Brownian unrest, still only once bound.
      place.c.x += Math.sin(t * 1.3) * 0.35 * near * motion;
      place.c.y += Math.sin(t * 1.7 + 1) * 0.35 * near * motion;
      q.setFromAxisAngle(freeSpin, Math.sin(t * 0.9) * 0.07 * near * motion);
      place.q.premultiply(q);
      a.copy(ends[0]).applyQuaternion(place.q).add(place.c);
      b.copy(ends[1]).applyQuaternion(place.q).add(place.c);
      surface.setGuest(a, b, beat < 0.5 ? 0 : 2.7 * hold(depth, 0.2, 2.5, 9, 15));

      // Before the search the ligand floats free and does not turn with the kinase.
      const held = ramp(beat, 0.17, 0.3);
      place.c.multiplyScalar(SCALE).applyQuaternion(subject.quaternion);
      place.q.premultiply(subject.quaternion);
      free
        .copy(freeAt)
        .add(a.set(Math.sin(t * 0.21) * 1.2, Math.sin(t * 0.17 + 2) * 0.9, Math.sin(t * 0.13) * 0.8));
      freeQ.setFromAxisAngle(freeSpin, t * 0.16);
      ligand.root.position.lerpVectors(free, place.c, held);
      ligand.root.quaternion.slerpQuaternions(freeQ, place.q, held);
    };

    return {
      root,
      update({ beat, t, motion }) {
        orient(beat, t, subject.quaternion);
        moveLigand(beat, t, motion);
        const clear = ramp(beat, 0.62, 0.78);
        surface.opacity = lerp(1, 0.13, clear);
        ribbon.mesh.visible = clear > 0;
        ribbon.selfLight = lerp(0.1, 0.02, ramp(beat, 0.75, 0.9));
        const breathing = 0.5 + 0.5 * Math.sin(t * 0.85) * motion;
        const bound = ramp(beat, 0.59, 0.64);
        surface.tagGlow = lerp(0.42 + 0.38 * breathing, 0.75, bound) * lerp(1, 0.55, clear);
        ligand.glow = 0.05 + 0.15 * bound + 0.45 * ramp(beat, 0.76, 0.9) + 0.05 * breathing;
        // Slimmer atoms leave room for the interaction lines.
        ligand.morph('glass', 'ball-stick', 0.5 * ramp(beat, 0.76, 0.92));
        partners.grow = ramp(beat, 0.7, 0.86);
        dashes.show(ramp(beat, 0.8, 0.94));
        for (const { molecule, home, axis, phase } of decoys) {
          molecule.root.position.set(
            home.x + Math.sin(t * 0.09 + phase) * 2.5,
            home.y + Math.sin(t * 0.07 + phase * 2) * 1.8,
            home.z + Math.sin(t * 0.06 + phase * 3) * 2,
          );
          molecule.root.quaternion.setFromAxisAngle(axis, t * 0.12 + phase);
        }
      },
      pose(t, out) {
        const beat = pingpong(t / ctx.seconds);
        const search = hold(beat, 0.2, 0.36, 0.62, 0.78);
        const close = ramp(beat, 0.72, 0.96);
        // Inside the pocket only the prepared view is free of ribbon turns.
        const steady = 1 - 0.8 * close;
        const angle = 0.16 * steady * Math.sin(t * 0.07 + swayPhase);
        const height = steady * (0.12 + 0.08 * Math.sin(t * 0.05));
        // Leave headroom for the free ligand on narrow displays and for both rejected poses.
        const narrow = narrowness();
        const distance = lerp(lerp(35 + 18 * narrow, 41 + 4 * narrow, search), 15.5, close);
        cameraDirection.set(
          Math.sin(angle) * Math.cos(height),
          Math.sin(height),
          Math.cos(angle) * Math.cos(height),
        );
        orient(beat, t, q);
        pocket.copy(docked.c).multiplyScalar(SCALE).applyQuaternion(q);
        // Beside the text at first, then between kinase and ligand, then on the binding site.
        out.target.set(side * lerp(2.6 + narrow, 1.6, search), 0, 0).lerp(pocket, close);
        out.position.copy(out.target).addScaledVector(cameraDirection, distance);
        out.fov = 35;
        out.focus = lerp(distance - 6.5, distance - 1.5, close);
        // The depth of the clear surface counts, not of the ligand behind it, so the lens closes a little.
        out.aperture = lerp(0.5, 0.28, close);
      },
      surfacePoints: (n) => {
        const points = surface.surfacePoints(n, rng.fork());
        const p = new Vector3();
        for (let i = 0; i < points.length; i += 3) {
          p.fromArray(points, i).applyQuaternion(subject.quaternion).toArray(points, i);
        }
        return points;
      },
      card: () => 'imatinib',
      dispose() {},
    };
  },
};

const AXIS_Y = new Vector3(0, 1, 0);
const AXIS_Z = new Vector3(0, 0, 1);

/** Index into the channel: 19 outside, 0 bound. The last ångströms take longest. */
function channelDepth(beat: number): number {
  const k = Math.min(1, Math.max(0, (beat - 0.55) / 0.085));
  return 19 * (1 - k * k * (3 - 2 * k)) ** 1.25;
}

/** Rotation that turns `front` to the camera and `right` to the right. */
function facingCamera(front: Vector3, right: Vector3): Quaternion {
  return new Quaternion().setFromRotationMatrix(
    new Matrix4().makeBasis(right, front.clone().cross(right), front).transpose(),
  );
}

const qa = new Quaternion();
const qb = new Quaternion();

function placeAt(depth: number, out: Place): Place {
  const i = Math.min(CHANNEL.length - 2, Math.floor(depth));
  const f = depth - i;
  const p = CHANNEL[i]!;
  const n = CHANNEL[i + 1]!;
  out.c.set(lerp(p[0], n[0], f), lerp(p[1], n[1], f), lerp(p[2], n[2], f));
  out.q.slerpQuaternions(
    qa.set(p[3], p[4], p[5], p[6]).normalize(),
    qb.set(n[3], n[4], n[5], n[6]).normalize(),
    f,
  );
  return out;
}

/** Hermite curve through the keys; it comes to rest at every stop. */
function along(keys: readonly Key[], beat: number, out: Place): void {
  let i = 0;
  while (i < keys.length - 2 && keys[i + 1]!.at <= beat) i++;
  const p = keys[i]!;
  const n = keys[i + 1]!;
  const span = n.at - p.at;
  const k = Math.min(1, Math.max(0, (beat - p.at) / span));
  const slope = (j: number, axis: 0 | 1 | 2) => {
    const before = keys[j - 1];
    const after = keys[j + 1];
    if (keys[j]!.stop || !before || !after) return 0;
    return ((after.c.getComponent(axis) - before.c.getComponent(axis)) / (after.at - before.at)) * span;
  };
  const k2 = k * k;
  const k3 = k2 * k;
  for (const axis of [0, 1, 2] as const) {
    out.c.setComponent(
      axis,
      (2 * k3 - 3 * k2 + 1) * p.c.getComponent(axis) +
        (k3 - 2 * k2 + k) * slope(i, axis) +
        (3 * k2 - 2 * k3) * n.c.getComponent(axis) +
        (k3 - k2) * slope(i + 1, axis),
    );
  }
  out.q.slerpQuaternions(p.q, n.q, k2 * (3 - 2 * k));
}

/** Moves the ligand in along `-out` until its atoms touch the protein, and returns its centroid. */
function touch(protein: Baked, ligand: Float32Array, q: Quaternion, aim: Vector3, out: Vector3): Vector3 {
  const atoms = field(protein, 'atomPos');
  const turned: Vector3[] = [];
  for (let i = 0; i < ligand.length; i += 3)
    turned.push(new Vector3().fromArray(ligand, i).applyQuaternion(q));
  const c = aim.clone().addScaledVector(out, 45);
  for (let step = 0; step < 24; step++) {
    let nearest = Infinity;
    for (const { x, y, z } of turned) {
      for (let i = 0; i < atoms.length; i += 3) {
        const dx = atoms[i]! - x - c.x;
        const dy = atoms[i + 1]! - y - c.y;
        const dz = atoms[i + 2]! - z - c.z;
        nearest = Math.min(nearest, dx * dx + dy * dy + dz * dz);
      }
    }
    // Hydrogens are missing in the data, so contact is a little wider than the carbon radii.
    const gap = Math.sqrt(nearest) - 4.2;
    if (gap < 0.1) break;
    c.addScaledVector(out, -gap);
  }
  return c;
}

function farthestPair(xyz: Float32Array): [Vector3, Vector3] {
  let best = 0;
  const pair: [Vector3, Vector3] = [new Vector3(), new Vector3()];
  const p = new Vector3();
  const o = new Vector3();
  for (let i = 0; i < xyz.length; i += 3) {
    p.fromArray(xyz, i);
    for (let j = i + 3; j < xyz.length; j += 3) {
      const d = p.distanceToSquared(o.fromArray(xyz, j));
      if (d <= best) continue;
      best = d;
      pair[0].copy(p);
      pair[1].copy(o);
    }
  }
  return pair;
}

/** All atoms of the residues that hold the ligand. */
function contactResidues(protein: Baked, imatinib: Baked): MoleculeData {
  const contacts = field(imatinib, 'contacts');
  const position = field(protein, 'atomPos');
  const element = field(protein, 'atomElement');
  const residue = field(protein, 'atomResidue');
  const bonds = field(protein, 'bonds');
  const wanted = new Set<number>();
  for (let c = 0; c < contacts.length; c += 6) {
    let best = Infinity;
    let nearest = 0;
    for (let i = 0; i < element.length; i++) {
      const d = Math.hypot(
        position[i * 3]! - contacts[c + 3]!,
        position[i * 3 + 1]! - contacts[c + 4]!,
        position[i * 3 + 2]! - contacts[c + 5]!,
      );
      if (d >= best) continue;
      best = d;
      nearest = i;
    }
    wanted.add(residue[nearest]!);
  }
  const slot = new Map<number, number>();
  const out = {
    position: [] as number[],
    element: [] as number[],
    bonds: [] as number[],
    order: [] as number[],
  };
  for (let i = 0; i < element.length; i++) {
    if (!wanted.has(residue[i]!)) continue;
    slot.set(i, out.element.length);
    out.element.push(element[i]!);
    out.position.push(position[i * 3]!, position[i * 3 + 1]!, position[i * 3 + 2]!);
  }
  for (let b = 0; b < bonds.length; b += 2) {
    const i = slot.get(bonds[b]!);
    const j = slot.get(bonds[b + 1]!);
    if (i === undefined || j === undefined) continue;
    out.bonds.push(i, j);
    out.order.push(1);
  }
  return out;
}

/** Dashed hydrogen bonds; light runs softly from the protein to the ligand. */
function contactLines(ctx: SceneContext, contacts: ArrayLike<number>) {
  const { track, palette, uniforms } = ctx;
  const pitch = 0.42;
  const matrices: Matrix4[] = [];
  const phase: number[] = [];
  const from = new Vector3();
  const to = new Vector3();
  const count = contacts.length / 6;
  for (let c = 0; c < count; c++) {
    from.set(contacts[c * 6 + 3]!, contacts[c * 6 + 4]!, contacts[c * 6 + 5]!);
    to.set(contacts[c * 6]!, contacts[c * 6 + 1]!, contacts[c * 6 + 2]!);
    const axis = to.clone().sub(from);
    const length = axis.length();
    axis.normalize();
    const q = new Quaternion().setFromUnitVectors(AXIS_Y, axis);
    const dashes = Math.floor((length - 0.9) / pitch);
    for (let i = 0; i < dashes; i++) {
      const at = (i + 0.5) / dashes;
      const p = from.clone().addScaledVector(axis, 0.45 + at * (length - 0.9));
      matrices.push(new Matrix4().compose(p, q, new Vector3(1, 1, 1)));
      phase.push(c / count, at);
    }
  }
  const geometry = track.add(new CylinderGeometry(0.09, 0.09, pitch * 0.58, 10, 1));
  geometry.setAttribute('aPhase', new InstancedBufferAttribute(new Float32Array(phase), 2));
  const uShow = { value: 0 };
  const material = track.add(
    patchMaterial(new MeshBasicMaterial(), uniforms, {
      key: 'contact-dash',
      uniforms: { uShow, uGold: { value: palette.reaction }, uCool: { value: palette.bond } },
      vertexPars: 'attribute vec2 aPhase;\nuniform float uShow;\nvarying vec2 vPhase;',
      deform: `
vPhase = aPhase;
// Each bond draws itself from the protein to the ligand, one after the other.
float order = aPhase.x * 0.5 + aPhase.y * 0.35;
p *= smoothstep(order, order + 0.15, uShow);`,
      fragmentPars: 'varying vec2 vPhase;\nuniform vec3 uGold;\nuniform vec3 uCool;',
      fragmentColor: `
float muWave = 0.5 + 0.5 * sin(uTime * 1.5 - vPhase.y * 4.0 - vPhase.x * 9.0);
diffuseColor.rgb = mix(uGold, uCool, muWave * 0.55) * (0.9 + 0.7 * muWave * mix(0.4, 1.0, uMotion));`,
    }),
  );
  const mesh = track.add(new InstancedMesh(geometry, material, matrices.length));
  matrices.forEach((m, i) => mesh.setMatrixAt(i, m));
  mesh.frustumCulled = false;
  mesh.scale.setScalar(SCALE);
  return {
    mesh,
    show(value: number) {
      uShow.value = value;
      mesh.visible = value > 0.001;
    },
  };
}
