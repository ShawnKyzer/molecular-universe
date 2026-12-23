/** Columns by full tag, for example `_atom_site.id`. Items outside a loop have one value. */
export type Cif = Map<string, string[]>;

interface Token {
  text: string;
  /** Quoted and `;` values are never tags or keywords. */
  bare: boolean;
}

function* tokenize(source: string): Generator<Token> {
  const text = source.replaceAll('\r\n', '\n');
  let i = 0;
  while (i < text.length) {
    const c = text[i]!;
    if (c === '\n' || c === ' ' || c === '\t') {
      i++;
    } else if (c === '#') {
      const end = text.indexOf('\n', i);
      i = end < 0 ? text.length : end;
    } else if (c === ';' && (i === 0 || text[i - 1] === '\n')) {
      const end = text.indexOf('\n;', i);
      if (end < 0) throw new Error('CIF: unterminated text block');
      yield { text: text.slice(i + 1, end), bare: false };
      i = end + 2;
    } else if (c === "'" || c === '"') {
      // A quote closes only before white space, so 'O5'' and 5'-end stay intact.
      let end = i + 1;
      while (end < text.length && !(text[end] === c && /\s|^$/.test(text[end + 1] ?? ''))) {
        if (text[end] === '\n') throw new Error('CIF: unterminated quote');
        end++;
      }
      yield { text: text.slice(i + 1, end), bare: false };
      i = end + 1;
    } else {
      let end = i;
      while (end < text.length && !' \t\n'.includes(text[end]!)) end++;
      yield { text: text.slice(i, end), bare: true };
      i = end;
    }
  }
}

/** Reads the first data block of a CIF or mmCIF file. */
export function parseCif(text: string): Cif {
  const cif: Cif = new Map();
  let tags: string[] = [];
  let columns: string[][] = [];
  let state: 'none' | 'loop-tags' | 'loop-values' | 'item' = 'none';
  let count = 0;
  let blocks = 0;
  const endLoop = (): void => {
    if (state === 'loop-values' && count % tags.length !== 0) {
      throw new Error(`CIF: incomplete row in loop of ${tags[0]}`);
    }
  };

  for (const { text: value, bare } of tokenize(text)) {
    if (bare && value.toLowerCase().startsWith('data_')) {
      if (++blocks > 1) break;
    } else if (bare && value.toLowerCase() === 'loop_') {
      endLoop();
      state = 'loop-tags';
      tags = [];
      columns = [];
      count = 0;
    } else if (bare && value.startsWith('_')) {
      endLoop();
      if (state !== 'loop-tags') {
        state = 'item';
        tags = [];
        columns = [];
      }
      const values: string[] = [];
      tags.push(value);
      columns.push(values);
      cif.set(value, values);
    } else if (state === 'loop-tags' || state === 'loop-values') {
      state = 'loop-values';
      columns[count++ % columns.length]!.push(value);
    } else if (state === 'item') {
      columns[0]!.push(value);
      state = 'none';
    } else {
      throw new Error(`CIF: value without a tag: ${value.slice(0, 40)}`);
    }
  }
  endLoop();
  return cif;
}

export function column(cif: Cif, tag: string): string[] {
  const values = cif.get(tag);
  if (!values) throw new Error(`CIF: missing ${tag}`);
  return values;
}

/** Number without its standard uncertainty: `7.0939(6)` gives 7.0939. */
export function cifNumber(value: string): number {
  const n = Number(value.replace(/\(\d+\)$/, ''));
  if (value === '' || Number.isNaN(n)) throw new Error(`CIF: not a number: ${value}`);
  return n;
}

export interface CifAtom {
  element: string;
  name: string;
  comp: string;
  /** Unique chain or ligand copy. */
  asym: string;
  /** Position in the polymer; `NaN` for ligands. */
  seq: number;
  /** Chain name given by the authors. */
  chain: string;
  authSeq: number;
  position: [number, number, number];
}

/** Atoms of model 1 with one alternate location and no water. */
export function readAtoms(cif: Cif): CifAtom[] {
  const get = (name: string): string[] => column(cif, `_atom_site.${name}`);
  const model = get('pdbx_PDB_model_num');
  const alt = get('label_alt_id');
  const comp = get('label_comp_id');
  const symbol = get('type_symbol');
  const name = get('label_atom_id');
  const asym = get('label_asym_id');
  const seq = get('label_seq_id');
  const chain = get('auth_asym_id');
  const authSeq = get('auth_seq_id');
  const x = get('Cartn_x');
  const y = get('Cartn_y');
  const z = get('Cartn_z');
  const atoms: CifAtom[] = [];
  for (let i = 0; i < model.length; i++) {
    if (model[i] !== '1' || (alt[i] !== '.' && alt[i] !== 'A') || comp[i] === 'HOH') continue;
    atoms.push({
      element: symbol[i]!,
      name: name[i]!,
      comp: comp[i]!,
      asym: asym[i]!,
      seq: seq[i] === '.' ? NaN : Number(seq[i]),
      chain: chain[i]!,
      authSeq: Number(authSeq[i]),
      position: [cifNumber(x[i]!), cifNumber(y[i]!), cifNumber(z[i]!)],
    });
  }
  return atoms;
}

export interface ComponentBond {
  a: string;
  b: string;
  /** 1, 2 or 3; 4 when aromatic. */
  order: number;
}

/** Bonds of one chemical component by atom name, from the dictionary extract in PDB entries. */
export function componentBonds(cif: Cif, comp: string): ComponentBond[] {
  const a = column(cif, '_chem_comp_bond.atom_id_1');
  const b = column(cif, '_chem_comp_bond.atom_id_2');
  const order = column(cif, '_chem_comp_bond.value_order');
  const aromatic = column(cif, '_chem_comp_bond.pdbx_aromatic_flag');
  const orders: Record<string, number> = { sing: 1, doub: 2, trip: 3 };
  const bonds: ComponentBond[] = [];
  column(cif, '_chem_comp_bond.comp_id').forEach((id, i) => {
    if (id !== comp) return;
    const o = aromatic[i] === 'Y' ? 4 : orders[order[i]!.toLowerCase()];
    if (!o) throw new Error(`${comp}: unknown bond order ${order[i]}`);
    bonds.push({ a: a[i]!, b: b[i]!, order: o });
  });
  if (bonds.length === 0) throw new Error(`No bonds listed for ${comp}`);
  return bonds;
}
