# Baked data

Files in `public/data/`, written by `npm run bake`. All coordinates are in ångström, y-up right-handed.
Every file's `meta` has `center` (subtracted from the source coordinates) and `radius` (largest distance
from the origin after centring). Complexes that belong together share one centre.

| File | Arrays (type × itemSize) |
|---|---|
| `1ubq`, `1ema`, `4hhb`, `2hyy`, `1n8z-fab`, `1n8z-her2`, `1hzh`, `1kx5` | `ca` f32×3, `normal` f32×3 (unit guide), `ss` u8 (0 coil, 1 helix, 2 sheet), `chain` u8, `hydropathy` f32 (one per residue); `atomPos` f32×3, `atomElement` u8 (atomic number), `atomResidue` u16; `bonds` u16×2 (u32×2 above 65 535 atoms) |
| `<same>-surface` | `position` i16×3 normalized, multiply by `meta.extent`; `normal` i8×3 normalized; `residue` u16; `ao` u8 (255 open); `tag` u8 (1 for interface or pocket); `index` u32 |
| `1ubq-unfold` | `ca` f32×3 and `normal` f32×3, 32 frames × 76 residues, frame-major; frame 0 native |
| `molecules` | For each key `caffeine aspirin paracetamol glucose dopamine serotonin atp cholesterol water vitamin-c alanine`: `<key>.position` f32×3, `<key>.element` u8, `<key>.bonds` u8×2, `<key>.order` u8 (1, 2, 3; 4 aromatic). `meta.molecules[key]` = `{ cid, formula, mass, radius }`, each centred on its own centroid |
| `imatinib` | Same four arrays without prefix, heavy atoms, in the `2hyy` frame; `contacts` f32×6 (ligand xyz, protein xyz), `meta.contacts` names |
| `dna` | For `AT TA GC CG`: `<pair>.position` f32×3 in the helix frame (axis +y through the origin, pair at y = 0), `.element` u8, `.bonds` u8×2, `.strand` u8 (0, 1), `.part` u8 (0 phosphate, 1 sugar, 2 base). `meta.rise`, `meta.twist` (degrees) |
| `1kx5-dna` | `pairs` f32×3 base-pair centres along the 147 bp superhelix, `normal` f32×3 pair direction strand 0→1, `tangent` f32×3; same frame as `1kx5` (`1kx5` holds the histones; `1kx5-surface` the histone core) |
| `paracetamol-crystal` | `position` f32×3 Cartesian atoms of one unit cell of whole molecules, `element` u8, `molecule` u8, `bonds` u16×2, `order` u8; `faces` f32×4 (outward unit normal, relative growth distance) with symmetry-equivalent faces expanded; `meta.cell` = three Cartesian lattice vectors |
