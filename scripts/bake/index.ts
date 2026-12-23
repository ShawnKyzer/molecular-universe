import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Rng } from '../../src/engine/rng';
import { type Cif, parseCif } from './cif';
import { buildCrystal, crystalFields } from './crystal';
import {
  longestLink,
  pairTemplates,
  readSuperhelix,
  RISE,
  superhelixPlacement,
  templateFields,
  TWIST,
} from './dna';
import { centroid, rotate, type V3 } from './math';
import { bakeMolecules, moleculeFields, type MoleculeKey, MOLECULES } from './molecules';
import { DATA_DIR, type Fields, writeMub } from './mub';
import {
  place,
  type Placement,
  placeProtein,
  polarContacts,
  principalPlacement,
  type Protein,
  proteinFields,
  radiusOf,
  readLigand,
  readProtein,
} from './protein';
import { buildSurface, openEdges, signedVolume, surfaceFields } from './surface';
import { bakeUnfolding, unfoldingRadius } from './unfold';

const SOURCES = join(import.meta.dirname, '../../data/sources');
/** Picked from 300 seeds for a path with much room and no fast swings. */
const UNFOLD_SEED = 198;
const UNFOLD_FRAMES = 32;
/** Sugars attached to antibodies and receptors. */
const GLYCANS = ['NAG', 'MAN', 'BMA', 'GAL', 'FUC'];

let total = 0;

const source = (file: string): Promise<string> => readFile(join(SOURCES, file), 'utf8');
const cif = async (id: string): Promise<Cif> => parseCif(await source(`${id}.cif`));

async function emit(name: string, meta: Record<string, unknown>, fields: Fields): Promise<void> {
  const buffer = writeMub(meta, fields);
  await writeFile(join(DATA_DIR, `${name}.mub`), new Uint8Array(buffer));
  total += buffer.byteLength;
  console.log(`${name.padEnd(22)} ${(buffer.byteLength / 1024).toFixed(0).padStart(6)} kB`);
}

interface Options {
  pdb: string;
  spacing: number;
  partner?: V3[];
}

/** Writes a placed protein and its surface. */
async function emitProtein(
  name: string,
  protein: Protein,
  { center, rotation }: Placement,
  { pdb, spacing, partner }: Options,
): Promise<void> {
  const common = { pdb, center, rotation };
  await emit(
    name,
    { ...common, radius: radiusOf(protein.positions), chains: protein.chains, chainBreaks: protein.breaks },
    proteinFields(protein),
  );
  const surface = buildSurface({
    positions: protein.positions,
    elements: protein.elements,
    residues: protein.atomResidue,
    spacing,
    partner,
  });
  if (openEdges(surface) > 0 || signedVolume(surface) <= 0) throw new Error(`${name}: surface is not closed`);
  const { extent, fields } = surfaceFields(surface);
  await emit(`${name}-surface`, { ...common, radius: radiusOf(surface.positions), extent }, fields);
}

async function bakeSingle(
  name: string,
  chains: string[],
  spacing: number,
  ligands: string[] = [],
): Promise<void> {
  const pdb = name.toUpperCase();
  const native = readProtein(await cif(pdb), { chains, ligands });
  const placement = principalPlacement(native);
  await emitProtein(name, placeProtein(native, placement), placement, { pdb, spacing });
}

async function bakeUbiquitin(): Promise<void> {
  const native = readProtein(await cif('1UBQ'), { chains: ['A'] });
  const placement = principalPlacement(native);
  const protein = placeProtein(native, placement);
  await emitProtein('1ubq', protein, placement, { pdb: '1UBQ', spacing: 0.7 });
  const unfolding = bakeUnfolding(protein.residues, UNFOLD_FRAMES, new Rng(UNFOLD_SEED));
  await emit(
    '1ubq-unfold',
    { pdb: '1UBQ', ...placement, radius: unfoldingRadius(unfolding), frames: UNFOLD_FRAMES, residues: 76 },
    {
      ca: { data: new Float32Array(unfolding.ca.flat(2)), itemSize: 3 },
      normal: { data: new Float32Array(unfolding.normals.flat(2)), itemSize: 3 },
    },
  );
}

async function bakeTrastuzumab(): Promise<void> {
  const file = await cif('1N8Z');
  const fab = readProtein(file, { chains: ['A', 'B'] });
  const her2 = readProtein(file, { chains: ['C'], ligands: GLYCANS });
  const placement = principalPlacement(fab, centroid([...fab.positions, ...her2.positions]));
  const [a, b] = [placeProtein(fab, placement), placeProtein(her2, placement)];
  await emitProtein('1n8z-fab', a, placement, { pdb: '1N8Z', spacing: 1.2, partner: b.positions });
  await emitProtein('1n8z-her2', b, placement, { pdb: '1N8Z', spacing: 1.2, partner: a.positions });
}

async function bakeKinase(): Promise<void> {
  const file = await cif('2HYY');
  const native = readProtein(file, { chains: ['A'] });
  const placement = principalPlacement(native);
  const protein = placeProtein(native, placement);
  const raw = readLigand(file, 'STI', 'A');
  const imatinib = { ...raw, positions: raw.positions.map((p) => place(placement, p)) };
  const contacts = polarContacts(imatinib, protein);
  await emitProtein('2hyy', protein, placement, { pdb: '2HYY', spacing: 0.9, partner: imatinib.positions });
  await emit(
    'imatinib',
    {
      pdb: '2HYY',
      ...placement,
      radius: radiusOf(imatinib.positions),
      contacts: contacts.map((c) => c.name),
    },
    {
      ...moleculeFields('', imatinib),
      contacts: {
        data: new Float32Array(contacts.flatMap((c) => [...c.ligand, ...c.protein])),
        itemSize: 6,
      },
    },
  );
}

async function bakeNucleosome(): Promise<void> {
  const file = await cif('1KX5');
  const helix = readSuperhelix(file);
  const placement = superhelixPlacement(helix);
  const histones = readProtein(file, { chains: ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'] });
  await emitProtein('1kx5', placeProtein(histones, placement), placement, { pdb: '1KX5', spacing: 2 });
  const pairs = helix.pairs.map((p) => place(placement, p));
  const turn = (v: V3): V3 => rotate(placement.rotation, v);
  await emit(
    '1kx5-dna',
    { pdb: '1KX5', ...placement, radius: radiusOf(pairs) },
    {
      pairs: { data: new Float32Array(pairs.flat()), itemSize: 3 },
      normal: { data: new Float32Array(helix.normals.flatMap(turn)), itemSize: 3 },
      tangent: { data: new Float32Array(helix.tangents.flatMap(turn)), itemSize: 3 },
    },
  );
}

async function bakeDna(): Promise<void> {
  const templates = pairTemplates(await cif('1BNA'));
  const links = Object.fromEntries(Object.entries(templates).map(([key, t]) => [key, t.links]));
  const radius = Math.max(...Object.values(templates).map((t) => radiusOf(t.positions)));
  await emit(
    'dna',
    { pdb: '1BNA', center: [0, 0, 0], radius, rise: RISE, twist: TWIST, links },
    templateFields(templates),
  );
  console.log(`  longest O3'–P gap between ideal pairs: ${longestLink(templates).toFixed(2)} Å`);
}

async function bakeCrystal(): Promise<void> {
  const crystal = buildCrystal(await cif('2007205'));
  const { cell, faces } = crystal;
  await emit(
    'paracetamol-crystal',
    {
      cod: '2007205',
      center: [0, 1, 2].map((k) => (cell[0][k]! + cell[1][k]! + cell[2][k]!) / 2),
      radius: radiusOf(crystal.positions),
      cell,
      hkl: faces.map((f) => f.hkl),
    },
    crystalFields(crystal),
  );
}

await mkdir(DATA_DIR, { recursive: true });
await bakeUbiquitin();
await bakeSingle('1ema', ['A'], 0.9);
await bakeSingle('4hhb', ['A', 'B', 'C', 'D'], 0.9, ['HEM']);
await bakeSingle('1hzh', ['H', 'K', 'L', 'M'], 1.2, GLYCANS);
await bakeTrastuzumab();
await bakeKinase();
await bakeNucleosome();
await bakeDna();
await bakeCrystal();
const sdf = new Map<string, string>();
for (const key of Object.keys(MOLECULES) as MoleculeKey[]) sdf.set(key, await source(`${key}.sdf`));
const { meta, fields } = bakeMolecules((key) => sdf.get(key)!);
await emit('molecules', meta, fields);
console.log(`total ${(total / 2 ** 20).toFixed(1)} MB`);
