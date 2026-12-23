import { Group, Mesh, Vector3 } from 'three';
import { addAmbience } from '../components/background';
import { createMembrane } from '../components/membrane';
import { createMitochondrion } from '../components/mitochondrion';
import { createMolecule, loadMolecule, randomDirection, type Molecule } from '../components/molecule';
import { growNeurons, scatterSites } from '../components/neurons';
import { createOrbital } from '../components/orbital';
import { createParticles } from '../components/particles';
import { createRibbon } from '../components/ribbon';
import { pingpong, ramp } from '../engine/ease';
import { lighting } from '../engine/light-presets';
import type { CardId, SceneContext, SceneModule } from '../types';

const cards = [
  'orbital',
  'water',
  'alanine',
  'ubiquitin',
  'mitochondrion',
  'cell',
  'tissue',
  'neuron',
  'molecular-universe',
] as const satisfies CardId[];
/** Growth per stage and the slow fade are set by the flash limit: a larger stage arrives over the whole frame. */
const ZOOM = 3;
const FADE = [0.1, 0.9] as const;

function progress(beat: number) {
  const x = beat * 8;
  return Math.floor(x) + ramp(x % 1, 0, 1);
}

export const atomsToLife: SceneModule = {
  id: 'atoms-to-life',
  title: 'From Atoms to Life',
  seconds: 60,
  lighting: lighting({ key: '#e6f4ff', fill: '#395dff', rim: '#25e0ff', keyDir: [-0.6, 0.7, 0.4] }),
  async create(ctx) {
    const { palette: p, rng } = ctx;
    const root = new Group();
    const roll = rng.sign() * rng.range(0.012, 0.026);
    const tint = rng.pick([p.genetic, p.protein, p.bond]);
    const layers = cards.map(() => {
      const group = new Group();
      root.add(group);
      const local: SceneContext = { ...ctx, uniforms: { ...ctx.uniforms, uPresence: { value: 0 } } };
      return { group, local };
    });
    const [atom, water, alanine, protein, mito, cell, tissue, network, universe] = layers as [
      (typeof layers)[number],
      ...(typeof layers)[number][],
    ];
    const cloud = createOrbital(atom.local, { from: { n: 3, l: 2, m: 0 }, positive: p.bond, negative: tint });
    cloud.mesh.rotation.x = 1.2;
    atom.group.add(cloud.mesh);
    const molecules: Molecule[] = [];
    for (const [key, layer, scale] of [
      ['water', water!, 5],
      ['alanine', alanine!, 2.35],
    ] as const) {
      const molecule = createMolecule(layer.local, await loadMolecule(ctx, key), {
        scale,
        style: 'ball-stick',
        detail: 14,
      });
      layer.group.add(molecule.root);
      molecules.push(molecule);
    }
    const data = await ctx.assets.load('1ubq');
    const ribbon = createRibbon(protein!.local, data, {
      scale: 9 / (data.meta.radius as number),
      gradient: [p.bond, p.protein, p.genetic],
      segments: 10,
    });
    protein!.group.add(ribbon.mesh);
    await ctx.yield();
    const organelle = await createMitochondrion(mito!.local, { detail: 0.055 });
    mito!.group.add(organelle.root);
    for (const layer of [cell!, tissue!]) {
      const single = layer === cell;
      const radius = single ? 7.2 : 1.55;
      const shell = createMembrane(layer.local, {
        radius,
        tint: p.cell,
        edge: p.bond,
        detail: single ? 24 : 6,
      });
      const nucleus = createMembrane(layer.local, {
        radius: radius * 0.46,
        tint: p.genetic,
        edge: tint,
        clarity: 0.55,
        detail: 10,
      });
      // Draw the interior before the outer wall writes its depth.
      nucleus.mesh.renderOrder = 10;
      shell.mesh.renderOrder = 45;
      const body = new Group();
      body.add(shell.mesh, nucleus.mesh);
      if (single) {
        body.add(
          createParticles(layer.local, {
            count: 1700,
            box: new Vector3(8, 8, 8),
            colors: [p.cell, p.reaction],
            size: [0.05, 0.28],
          }),
        );
        layer.group.add(body);
      } else {
        for (let y = -2; y <= 2; y++)
          for (let x = -3; x <= 3; x++) {
            const copy = body.clone();
            copy.position.set((x + 0.5 * (y % 2)) * 3.25, y * 2.85, 1.3 * Math.cos(x) + rng.range(-0.3, 0.3));
            copy.rotation.z = rng.range(-1, 1);
            layer.group.add(copy);
          }
      }
    }
    const field = await growNeurons(network!.local, {
      sites: scatterSites(rng, 12, { outer: 13, height: 7, gap: 5 }),
      extent: 7,
      somaRadius: 0.85,
      detail: 0.72,
    });
    network!.group.add(field.root);
    // Tilted, spiral arms of luminous molecular dust around a compact protein core.
    const dustBox = new Vector3(36, 24, 30);
    const dust = createParticles(universe!.local, {
      count: 24000,
      box: dustBox,
      colors: [tint, p.bond, p.text],
      size: [0.04, 0.23],
      brightness: 1.6,
      flow: new Vector3(),
      swirl: 0.25,
    });
    const positions = dust.geometry.getAttribute('position');
    for (let i = 0; i < positions.count; i++) {
      const r = 1 + 13 * Math.sqrt(rng.next());
      const angle = r * 0.38 + ((i % 3) * Math.PI * 2) / 3 + rng.gaussian() * 0.16;
      positions.setXYZ(
        i,
        (r * Math.cos(angle)) / 36,
        (r * Math.sin(angle) * 0.46 + rng.gaussian() * 0.6) / 24,
        (r * Math.sin(angle) * 0.7) / 30,
      );
    }
    universe!.group.add(dust);
    const core = createRibbon(universe!.local, data, {
      scale: 3 / (data.meta.radius as number),
      gradient: [p.reaction, p.text, p.bond],
      segments: 6,
    });
    universe!.group.add(core.mesh);
    for (const { group } of layers)
      group.traverse((object) => {
        if (object instanceof Mesh) object.material.defines = { ...object.material.defines, MU_STAGE: '' };
      });
    addAmbience(ctx, root, { colors: [p.bond, tint, p.text], bodies: 50 });
    let index = 0;
    return {
      root,
      update({ beat, t, motion, presence }) {
        const at = progress(beat);
        index = Math.round(at);
        for (let k = 0; k < layers.length; k++) {
          const { group, local } = layers[k]!;
          const distance = k - at;
          group.visible = Math.abs(distance) < FADE[1];
          if (!group.visible) continue;
          const framing = k >= 6 ? 0.73 : k === 1 ? 1.35 : 1;
          group.scale.setScalar(framing * ZOOM ** distance);
          group.rotation.z = roll * Math.min(t, ctx.seconds) * motion * (k >= 6 ? 0.24 : 1);
          local.uniforms.uPresence.value = presence * (1 - ramp(Math.abs(distance), ...FADE));
        }
      },
      pose(_t, out) {
        out.position.set(0, 0, 33);
        out.target.set(0, 0, 0);
        out.focus = 32;
        out.aperture = 0.18;
        out.fov = 35;
      },
      card: (t) => cards[Math.round(progress(pingpong(t / ctx.seconds)))]!,
      surfacePoints(n) {
        const group = layers[index]!.group;
        const random = rng.fork();
        const v = new Vector3();
        let points: Float32Array;
        if (index === 0) points = cloud.surfacePoints(n, random);
        else if (index === 1 || index === 2) points = molecules[index - 1]!.surfacePoints(n, random);
        else if (index === 3) points = ribbon.surfacePoints(n, random);
        else if (index === 4) points = organelle.points(n, () => random.next());
        else if (index === 7) points = field.surfacePoints(n, random);
        else {
          points = new Float32Array(n * 3);
          for (let i = 0; i < n; i++) {
            if (index === 8) v.fromBufferAttribute(positions, random.int(positions.count)).multiply(dustBox);
            else if (index === 6)
              randomDirection(random, v).multiplyScalar(1.55).add(random.pick(group.children).position);
            else randomDirection(random, v).multiplyScalar(7.2);
            v.toArray(points, 3 * i);
          }
        }
        group.updateMatrix();
        for (let i = 0; i < points.length; i += 3)
          v.fromArray(points, i).applyMatrix4(group.matrix).toArray(points, i);
        return points;
      },
      dispose() {},
    };
  },
};
