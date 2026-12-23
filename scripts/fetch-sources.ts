import { existsSync } from 'node:fs';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { MOLECULES } from './bake/molecules';

const DIR = join(import.meta.dirname, '../data/sources');
const PDB_IDS = ['1UBQ', '1EMA', '4HHB', '1HZH', '1N8Z', '2HYY', '1BNA', '1KX5'];

const sources: { file: string; url: string; marker: string }[] = [
  ...PDB_IDS.map((id) => ({
    file: `${id}.cif`,
    url: `https://files.rcsb.org/download/${id}.cif`,
    marker: '_atom_site.',
  })),
  ...Object.entries(MOLECULES).map(([key, { cid }]) => ({
    file: `${key}.sdf`,
    url: `https://pubchem.ncbi.nlm.nih.gov/rest/pug/compound/cid/${cid}/SDF?record_type=3d`,
    marker: 'V2000',
  })),
  {
    file: '2007205.cif',
    url: 'https://www.crystallography.net/cod/2007205.cif',
    marker: '_atom_site_fract_x',
  },
];

await mkdir(DIR, { recursive: true });
for (const { file, url, marker } of sources) {
  const path = join(DIR, file);
  if (existsSync(path)) continue;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: ${response.status}`);
  const text = await response.text();
  if (!text.includes(marker)) throw new Error(`${url}: unexpected content`);
  // Rename last, so an interrupted run never leaves a partial file that later runs would skip.
  await writeFile(`${path}.part`, text);
  await rename(`${path}.part`, path);
  console.log(`fetched ${file} (${Math.round(text.length / 1024)} kB)`);
}
