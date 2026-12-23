import { expect, test } from 'vitest';
import { cifNumber, column, parseCif, readAtoms } from '../../scripts/bake/cif';
import { parseOperation } from '../../scripts/bake/crystal';

test('reads items, quotes, text blocks and comments', () => {
  const cif = parseCif(`data_TEST
# comment with loop_ and 'quotes
_entry.id   TEST
_a.title 'It''s 5'-end DNA'
_a.text
;first line
_not.a_tag loop_
;
loop_
_l.name
_l.value
"O5'" 1 # trailing
'loop_' '_x.y'
H1' ;no
`);
  expect(column(cif, '_entry.id')).toEqual(['TEST']);
  expect(column(cif, '_a.title')).toEqual(["It''s 5'-end DNA"]);
  expect(column(cif, '_a.text')).toEqual(['first line\n_not.a_tag loop_']);
  expect(column(cif, '_l.name')).toEqual(["O5'", 'loop_', "H1'"]);
  expect(column(cif, '_l.value')).toEqual(['1', '_x.y', ';no']);
});

test('a row with missing values is an error, not a shifted table', () => {
  expect(() => parseCif('data_x\nloop_\n_a.x\n_a.y\n1 2 3\n')).toThrow(/incomplete row/);
});

test('numbers lose their uncertainty', () => {
  expect(cifNumber('7.0939(6)')).toBe(7.0939);
  expect(cifNumber('-.0365(2)')).toBe(-0.0365);
  expect(() => cifNumber('?')).toThrow();
});

test('keeps model 1, alternate location A, and no water', () => {
  const row = (alt: string, comp: string, seq: string, model: number, x: number): string =>
    `C CA ${alt} ${comp} A ${seq} H 9 ${x} 0 0 ${model}`;
  const cif = parseCif(`data_x
loop_
_atom_site.type_symbol
_atom_site.label_atom_id
_atom_site.label_alt_id
_atom_site.label_comp_id
_atom_site.label_asym_id
_atom_site.label_seq_id
_atom_site.auth_asym_id
_atom_site.auth_seq_id
_atom_site.Cartn_x
_atom_site.Cartn_y
_atom_site.Cartn_z
_atom_site.pdbx_PDB_model_num
${[
  row('.', 'ALA', '1', 1, 1),
  row('A', 'ALA', '2', 1, 2),
  row('B', 'ALA', '2', 1, 3),
  row('.', 'HOH', '.', 1, 4),
  row('.', 'HEM', '.', 1, 5),
  row('.', 'ALA', '1', 2, 6),
].join('\n')}
`);
  const atoms = readAtoms(cif);
  expect(atoms.map((a) => a.position[0])).toEqual([1, 2, 5]);
  expect(atoms.map((a) => a.seq)).toEqual([1, 2, NaN]);
  expect(atoms[0]).toMatchObject({ chain: 'H', asym: 'A', authSeq: 9 });
});

test('symmetry operations', () => {
  expect(parseOperation('-x+1/2, y+1/2, -z+1/2')).toEqual({
    rows: [
      [-1, 0, 0],
      [0, 1, 0],
      [0, 0, -1],
    ],
    shift: [0.5, 0.5, 0.5],
  });
});
