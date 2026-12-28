# Data sources

Unmodified downloads, fetched by `npm run fetch-sources` on 2026-12-23. `npm run bake` turns them into
`public/data/`.

## Protein Data Bank (wwPDB)

`https://files.rcsb.org/download/<ID>.cif`. Licence: CC0 1.0 Universal (public domain dedication).

| File | Structure | Used for |
|---|---|---|
| `1UBQ.cif` | Human ubiquitin | Folding and unfolding |
| `1EMA.cif` | Green fluorescent protein (S65T, selenomethionine) | Protein scene |
| `4HHB.cif` | Human deoxyhaemoglobin | Protein scene |
| `1HZH.cif` | Intact human IgG1 b12 (heavy chains H and K, light chains L and M) | Antibody scene |
| `1N8Z.cif` | Trastuzumab Fab (chains A and B) bound to HER2 (chain C) | Antibody scene |
| `2HYY.cif` | Human Abl kinase domain with imatinib (chain A) | Drug scene |
| `1BNA.cif` | B-DNA dodecamer | Base-pair templates |
| `1KX5.cif` | Nucleosome core particle with 147 base pairs | DNA scene |

## PubChem

`https://pubchem.ncbi.nlm.nih.gov/rest/pug/compound/cid/<CID>/SDF?record_type=3d`. Computed 3D conformers
from PubChem, National Library of Medicine (NLM), National Institutes of Health. Works produced by the NLM
are in the public domain in the United States; NLM asks to be acknowledged as the source.

| File | CID |
|---|---|
| `caffeine.sdf` | 2519 |
| `aspirin.sdf` | 2244 |
| `paracetamol.sdf` | 1983 |
| `glucose.sdf` | 5793 |
| `dopamine.sdf` | 681 |
| `serotonin.sdf` | 5202 |
| `atp.sdf` | 5957 |
| `cholesterol.sdf` | 5997 |
| `water.sdf` | 962 |
| `vitamin-c.sdf` | 54670067 |
| `alanine.sdf` | 5950 |

## Crystallography Open Database

`https://www.crystallography.net/cod/2007205.cif`. Licence: CC0 1.0 (public domain).

| File | Structure |
|---|---|
| `2007205.cif` | Paracetamol form I at 150 K |

D. Yu. Naumov, M. A. Vasilchenko and J. A. K. Howard, [The Monoclinic Form of Acetaminophen at 150 K](https://doi.org/10.1107/S0108270197018386), *Acta Cryst.* C54, 653–655 (1998).
