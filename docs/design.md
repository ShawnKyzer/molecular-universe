# Molecular Universe Design

## Context

Build **Molecular Universe**: a relaxing, documentary-quality, real-time 3D life-science screensaver with 12 scenes, for a Slimbook laptop (Slimbook OS 24 / Ubuntu 24.04 base, GNOME 46 on Wayland). It must start by itself when idle, run offline and indefinitely, and live in a new **private** GitHub repo `ShawnKyzer/molecular-universe`. Protein, DNA and Stem Cells are built and polished first; the other nine follow to the same standard. Do not stop after the flagship scenes: build, run, inspect rendered frames, fix, refine, then continue.

End state: `npm run dist` yields a `.deb`; once installed, two idle minutes on AC power start the screensaver on the RTX 5070, and any input ends it.

**Working directory:** `/home/shawnk/Documents/screensaver` (empty, not yet a git repo).

### Machine facts (verified)

- GPUs: NVIDIA RTX 5070 Laptop 8 GB (`renderD128`, drives external DP-1 at 3440×1440@60) and AMD Radeon 890M. PRIME mode `on-demand`, so apps get AMD unless directed.
- Chrome 159 headless WebGL2 landed on the RTX 5070 with `__NV_PRIME_RENDER_OFFLOAD=1 __GLX_VENDOR_LIBRARY_NAME=nvidia __EGL_VENDOR_LIBRARY_FILENAMES=/usr/share/glvnd/egl_vendor.d/10_nvidia.json` plus `--use-angle=gl-egl --ignore-gpu-blocklist`; also with `--use-angle=vulkan --enable-features=Vulkan --ignore-gpu-blocklist`. `EXT_color_buffer_float` and `EXT_disjoint_timer_query_webgl2` exist in both. Headless Chrome without these flags has no WebGL2.
- WebGPU adapter is `none` without Vulkan flags. Use `WebGLRenderer` and GLSL, as the brief asks.
- GNOME: `idle-delay` 300 s, `lock-enabled` true, `lock-delay` 0. GNOME dims the internal panel at half of `idle-delay` (150 s).
- Mutter 46: idle watches do not fire while an idle inhibitor is held; when it is released they re-arm from the last input, so GNOME blanks and locks at once if the user is still away. A crash therefore fails secure.
- `kernel.apparmor_restrict_unprivileged_userns=1`: Electron's sandbox needs the AppArmor profile that electron-builder's deb installs.
- Present: node 22.23.2, npm, gh (logged in as ShawnKyzer, `repo` and `workflow` scopes), google-chrome, gjs 1.80, ffmpeg. Absent: cargo, xscreensaver, swayidle.

## Global Constraints

- Exact versions (`npm install --save-exact`): `three@0.188.0`, `@types/three@0.188.0`, `vite@8.4.5`, `typescript@7.1.2`, `vitest@5.1.2`, `@playwright/test@1.66.1`, `playwright@1.66.1`, `electron@45.8.2`, `electron-builder@26.18.0`, `oxlint@1.99.0`, `oxfmt@0.84.0`, `tsx@4.23.16`, `@types/node@22`, `@fontsource-variable/inter@5.3.2`.
- `three` and the Inter font are the only runtime libraries. Do **not** add `postprocessing` (peer range excludes three 0.188) or `typescript-eslint` (no TypeScript 7 support); use r188's native effects and oxlint.
- three r188: `GTAOPass`, `SSAOPass`, `SSRPass`, `TAARenderPass`, `Refractor`, `SubsurfaceScatteringShader` are gone and `Clock` is deprecated. Use `Timer`, baked per-vertex AO, and custom shaders. Custom classes with `dispose()` that extend `Object3D` call `super.dispose()`.
- No network access at runtime. No telemetry.
- Palette, exact:

| Role key | Colour | Hex | Application |
|---|---|---|---|
| `background` | Midnight Navy | `#030812` | Background |
| `bond` | Molecular Cyan | `#00E5FF` | Molecular bonds |
| `protein` | Electric Blue | `#3478FF` | Proteins |
| `cell` | Bioluminescent Green | `#00F5A0` | Cellular activity |
| `genetic` | Deep Violet | `#9855FF` | DNA and genetics |
| `reaction` | Pharmaceutical Gold | `#FFC857` | Binding sites and reactions |
| `text` | Ice White | `#E8F4FF` | Scientific typography |

- Atom colours follow CPK convention, tuned to the palette: C `#4A586C`, H `#E8F4FF`, N `#3478FF`, O `#FF5A4F`, P `#FF9F43`, S `#FFC857`, Cl `#00F5A0`, Na `#9855FF`. Bonds glow `bond`.
- Motion: no cuts, no flashes. Mean frame luminance may change at most 10 % of full scale within any 0.5 s. Camera angular speed at most 6°/s, and 2°/s in reduced motion.
- Never colored spheres on black: every scene has a lit foreground subject, a midground, and a depth-faded background.
- Scene animation is a **pure function of scene time `t` and seed**. No accumulated state in `update`. Pause, speed, seeking and tests all rely on this.
- Commit at the end of every task with Conventional Commits and push to `origin main`. In omp, use the eval `commit` namespace.

## Architecture

One `WebGLRenderer`, one root `Scene`, one camera, one render per frame. Each life-science scene is a `Group` added to the root, so transitions need no second render: the outgoing group dissolves, a bridge particle field flies from its surface to the incoming surface, and lights and camera interpolate between presets.

```mermaid
flowchart TD
  I[gjs idle helper] --> L[launch.sh picks GPU]
  L --> E[Electron main]
  E --> A[App]
  A --> D[Director]
  D --> S[Active LifeScene]
  D --> T[Transition and bridge particles]
  A --> R[Stage: renderer, lights, effects]
  A --> U[Overlay, settings, input]
  B[Baked data] --> S
```

### File map

| Path | Responsibility |
|---|---|
| `data/sources/` | Committed raw PDB mmCIF, PubChem SDF, COD CIF, and `SOURCES.md` |
| `scripts/fetch-sources.ts`, `scripts/bake/*.ts` | Download once; bake to `public/data/` (committed, ≤25 MB total) |
| `src/data/` | `format.ts` (binary reader), `cards.ts`, `palettes.ts`, `elements.ts`, `reactions.ts` |
| `src/engine/` | `stage.ts`, `effects/*`, `governor.ts`, `light-rig.ts`, `environment.ts`, `camera-rig.ts`, `rng.ts`, `track.ts` (disposal) |
| `src/show/` | `director.ts`, `shuffle.ts`, `transition.ts`, `bridge.ts` |
| `src/components/` | Reusable molecule, ribbon, surface, membrane, tube, particle, crystal, orbital builders |
| `src/shaders/` | GLSL chunks as `.glsl`, imported with `?raw` and registered on `THREE.ShaderChunk` under an `mu_` prefix |
| `src/scenes/<id>.ts` | One file per scene |
| `src/ui/` | `overlay.ts`, `settings-panel.ts`, `input.ts`, `styles.css` |
| `src/settings.ts`, `src/audio.ts`, `src/app.ts`, `src/main.ts` | Preferences, sound, wiring, entry |
| `desktop/` | `main.ts`, `preload.ts`, `launch.sh`, `idle/molecular-universe-idle.js` |
| `tests/unit/`, `tests/e2e/` | Vitest, Playwright |

### Shared contracts (every task uses these names)

```ts
type SceneId = 'protein'|'chemistry'|'reactions'|'dna'|'stem-cells'|'antibody'
  |'cell'|'drug'|'neural'|'atomic'|'crystal'|'atoms-to-life';
interface CameraPose { position: Vector3; target: Vector3; fov: number; focus: number; aperture: number }
interface LightPreset { key: Color; fill: Color; rim: Color; keyDir: Vector3; intensity: number;
  env: number; fogDensity: number; shaft: number }
interface SceneFrame { t: number; beat: number; presence: number; motion: number } // beat 0..1..0 ping-pong; motion 1 or 0.35 (reduced)
interface SceneContext { rng: Rng; quality: QualityTier; density: number; palette: Palette;
  assets: AssetStore; track: Track; yield(): Promise<void>; signal: AbortSignal }
interface LifeScene { root: Group; update(f: SceneFrame): void; pose(t: number, out: CameraPose): void;
  surfacePoints(n: number): Float32Array; card(t: number): CardId; dispose(): void }
interface SceneModule { id: SceneId; title: string; seconds: number; lighting: LightPreset;
  create(ctx: SceneContext): Promise<LifeScene> }
```

- `seconds` is the natural length (30–60). A settings duration overrides it. `beat = pingpong(t / seconds)`, so a scene stays valid when automatic rotation is off.
- World scale: the hero subject fits a sphere of radius 10 at the origin. Base FOV 35°. `fitDistance(radius, aspect)` keeps it framed in portrait and ultrawide.
- Builders call `await ctx.yield()` at least every 6 ms of work and stop when `signal` aborts.

## Scene specifications

Every scene also has: ambient particles, dust in the light shafts, a depth-faded background layer, and at least three things varied by seed.

| # | Scene (id, s) | Subject and staging | Beat timeline (0→1) | Camera | Seed varies |
|---|---|---|---|---|---|
| 1 | Protein Architecture (`protein`, 55) | One of 1UBQ, 1EMA, 4HHB. Ribbon in electric blue flowing to cyan and violet; waters and small ions drift | 0–.25 ribbon; .25–.45 ball-and-stick grows out of it; .45–.65 glass surface wipes over; .65–1 surface dissolves, and 1UBQ unfolds to 1 and refolds (others: breathing motion) | Slow orbit, dolly from 34 to 22 | Protein, axis, gradient, orbit direction |
| 2 | Chemistry of Life (`chemistry`, 60) | One hero glass molecule; three others large and defocused behind | Three heroes, 20 s each, linked by style morph and atom-to-atom particle handover | Orbital, focus pulls | Which 6 of 10 molecules, order, styles |
| 3 | Chemical Reactions (`reactions`, 50) | Atom-mapped reactions from `reactions.ts`: acid–base HCl + NH₃ → NH₄⁺ + Cl⁻; oxidation of ethanol to acetaldehyde with NAD⁺ shown as a stylized partner; redox 2 Na + Cl₂ → 2 NaCl | Approach .3; bonds glow gold and thin .3–.45; atoms take transition positions .45–.55; new bonds form .55–.7; light wave expands; products drift | Slow push in, then release | Reaction, approach angles |
| 4 | DNA and Genetics (`dna`, 60) | 400-pair helix running into fog; atomic detail within 25 units, smooth backbone and base slabs beyond. A `#00F5A0`, T `#FFC857`, G `#00E5FF`, C `#9855FF` | 0–.35 fly along the groove; .35–.6 strands separate over 14 pairs and re-pair; .6–1 pull back until the helix wraps onto 1KX5 nucleosomes in a chromatin fibre | Spline through the major groove, then a scale pull-out | Sequence, fork position, fibre curl |
| 5 | Stem Cells (`stem-cells`, 60) | Three translucent cells: membrane, nucleus with nucleolus and chromatin threads, about 60 organelles | 0–.45 hero divides; .45–.6 daughters drift; .6–1 one becomes a neuron, a striated muscle fibre, or a red blood cell by shape morph and tint | Drifting orbit, macro focus | Fate, cell count, fluid flow |
| 6 | Antibodies (`antibody`, 55) | 1HZH surface, light and heavy chains in two blues; then trastuzumab Fab meets HER2 from 1N8Z | 0–.4 whole IgG turns; .4–.75 Fab docks along the interface normal into its crystal pose; .75–1 the `interface` patch glows gold on both sides | Orbit, then side-on for docking | Orientation, approach path, background proteins |
| 7 | Inside the Cell (`cell`, 60) | Six stations: phospholipid bilayer (instanced), microtubules and actin, mitochondrion cut open to show cristae, rough ER with ribosomes, Golgi with budding vesicles, nucleus with pores | Continuous journey; vesicles travel on microtubules | One closed Catmull–Rom spline, constant arc speed | Start station, direction, layout |
| 8 | Drug Discovery (`drug`, 55) | 2HYY chain A with gold `pocket` | 0–.25 surface turns; .25–.6 imatinib drifts in, tries two wrong poses, then docks in its crystal pose; .6–.8 surface turns transparent to ribbon; .8–1 dashed lines on the baked contacts pulse softly | Orbit, then dolly to the pocket | Entry path, decoy molecules |
| 9 | Neural Universe (`neural`, 60) | 24 near and 120 far neurons grown by space colonization; spines and synaptic boutons | Pulses run by `distanceFromRoot`; synapses flash gently on arrival; at .5–.8 a slow activity wave crosses the field | Glide between somas | Growth, firing pattern, path |
| 10 | Atomic World (`atomic`, 55) | Orbital clouds 1s → 2p → 3d z² → 4f around a glowing nucleus | 0–.55 orbitals cross-fade; .55–.75 atoms combine into water with shared density; .75–1 atoms settle into NaCl (a 5.640 Å) or diamond (a 3.567 Å) | Slow orbit, then pull out of the lattice | Orbital set, lattice |
| 11 | Crystallization (`crystal`, 55) | Paracetamol form I crystals on a dark reflective floor under studio light | 0–.35 molecules gather into the real packing; .35–.75 faces grow outward by half-space offsets; .75–1 macro view, then zoom through a face back to the lattice | Product-shot orbit | Face growth rates, cluster count |
| 12 | From Atoms to Life (`atoms-to-life`, 60) | Atom → water → alanine → ubiquitin → mitochondrion → cell → tissue → neuron network → molecular universe | Nine nested stages on one exponential zoom; each shrinks into the next stage's fine detail, two visible at a time | Straight zoom with slow roll | Roll, stage tints |

Scene-specific mathematics:

- **Cell division (5):** surface of revolution of a Cassini oval, `y² = -x² - a² + √(4a²x² + b⁴)`. Each daughter is the half `x ≥ x₀`, where `x₀ = 0` if `b ≥ a`, otherwise `√(a² - b²)`; it extends to `√(a² + b²)`. Move `a/b` from 0 to 1.25 and rescale to constant volume. It passes smoothly through separation. Membrane noise is added after.
- **Scale zoom (12):** stage `k` (0–8) has scale `3^(k - p)`, with `p` running 0→8 in eased plateaus, so each new stage arrives from larger than the frame while the old one shrinks into it. Presence is 1 while `|k - p| < 0.1` and falls to 0 by 0.9, slow enough for the flash limit.
- **Bilayer (7):** 6 000 lipids × particle factor, two leaflets, tails wobbling in the vertex shader.
