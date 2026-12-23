# Molecular Universe Implementation Plan

> **For agentic workers:** use `superpowers:subagent-driven-development` (or `superpowers:executing-plans`) task by task, `superpowers:test-driven-development` for Tasks 1–4, 8 and 9, and `superpowers:verification-before-completion` before claiming any task done. Query Context7 (`/mrdoob/three.js` at `r188`, `/electron/electron` v45, `/vitejs/vite` v8, `/vitest-dev/vitest` v5, `/microsoft/playwright`) before using an API not named here.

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

## Review Focus

1. **WebGL context lost** (GPU reset, resume from suspend): preventDefault, show nothing but the background, rebuild the current scene on restore. Test in Task 3.
2. **Unplugged while playing**: the screensaver ends and GNOME blanks and locks. Test in Task 9.
3. **Corrupt or old settings in localStorage**: fall back per field to defaults, never a blank screen. Test in Task 3.
4. **Next pressed repeatedly during a transition**: latest request wins, no leaked scene. Test in Task 3.
5. **Video or call in progress**: another app's inhibitor means the screensaver never starts. Test in Task 9.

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

---

## Task 0: Repository, tooling, CI

**Files:** `package.json`, `tsconfig.json`, `vite.config.ts`, `vitest.config.ts`, `playwright.config.ts`, `.oxlintrc.json`, `.oxfmtrc.json`, `.gitignore`, `.github/workflows/ci.yml`, `index.html`, `src/main.ts`, `docs/design.md`, `docs/plan.md`.

- [ ] `git init -b main`. Copy this plan to `docs/plan.md`. Write `docs/design.md` holding this plan's Context, Global Constraints, Architecture and scene table. If `local://paste-1.md` still resolves, also save it verbatim as `docs/brief.md`.
- [ ] `package.json`: `"private": true`, `"license": "UNLICENSED"`, `"type": "module"`, name `molecular-universe`, `main: "dist-desktop/main.cjs"`. Scripts: `dev`, `build` (`vite build`), `build:desktop` (`vite build --config vite.desktop.config.ts`), `typecheck` (`tsc --noEmit`), `lint` (`oxlint`), `format` (`oxfmt`), `test` (`vitest run`), `e2e` (`playwright test`), `fetch-sources`, `bake`, `shots`, `soak`, `desktop`, `dist`.
- [ ] `tsconfig.json`: `strict`, `noUncheckedIndexedAccess`, `verbatimModuleSyntax`, `module: "esnext"`, `moduleResolution: "bundler"`, `target: "es2024"`, `types: ["vite/client","node"]`.
- [ ] `vite.config.ts`: `base: './'`, `build.target: 'chrome140'`.
- [ ] `playwright.config.ts`: `channel: 'chrome'` (no browser download), `headless: true`, launch args and env from the verified nvidia-egl line above; `webServer` runs `vite preview` on port 4173.
- [ ] CI on push and pull request: `npm ci`, typecheck, lint, unit tests, `build`. No GPU tests in CI.
- [ ] `gh repo create ShawnKyzer/molecular-universe --private --source . --remote origin --push`.

**Done when:** `gh repo view ShawnKyzer/molecular-universe --json visibility` prints `PRIVATE`, and the CI run is green.

## Task 1: Scientific data pipeline

**Files:** `scripts/fetch-sources.ts`, `scripts/bake/{cif,sdf,protein,surface,dna,crystal,molecules,index}.ts`, `src/data/format.ts`, `data/sources/SOURCES.md`, `tests/unit/{format,cif,surface,science,unfold}.test.ts`.

**Sources, all verified downloadable:**

| Use | Source |
|---|---|
| Ubiquitin, GFP, haemoglobin | PDB `1UBQ`, `1EMA`, `4HHB` |
| Intact human IgG1 (heavy A, B; light C, D) | PDB `1HZH` |
| Trastuzumab Fab (A, B) with HER2 (C) | PDB `1N8Z` |
| Abl kinase (author chain A) with imatinib (`STI`, author chain A) | PDB `2HYY` |
| B-DNA; nucleosome (147 bp) | PDB `1BNA`; `1KX5` |
| Molecules by PubChem CID, 3D SDF | caffeine 2519, aspirin 2244, paracetamol 1983, D-glucose 5793, dopamine 681, serotonin 5202, ATP 5957, cholesterol 5997, water 962, vitamin C 54670067, alanine 5950 |
| Paracetamol form I crystal | COD `2007205` (P2₁/n, a 7.0939, b 9.2625, c 11.657 Å, β 97.672°) |

URLs: `https://files.rcsb.org/download/<ID>.cif`; `https://pubchem.ncbi.nlm.nih.gov/rest/pug/compound/cid/<CID>/SDF?record_type=3d`; `https://www.crystallography.net/cod/<ID>.cif`. `SOURCES.md` lists each with licence: PDB CC0 1.0, COD CC0, PubChem/NLM public-domain statement with acknowledgment.

- [ ] **Format.** `.mub` file: ASCII `MUB1`, uint32 LE header length, JSON header `{ meta, arrays: [{ name, type, itemSize, offset, length }] }`, then 4-byte-aligned payload. `readMub(buffer: ArrayBuffer): Baked` returns typed-array **views**, no copies; throws `MubError` on bad magic or a range outside the buffer. Tests: round trip, bad magic, truncated file.
- [ ] **Parsing.** mmCIF loop tokenizer that handles quotes and `;` blocks. Keep model 1 and alternate location `.` or `A`; drop water. Secondary structure from `_struct_conf` (`HELX_P`) and `_struct_sheet_range`. Every listed protein has these records; `4HHB` correctly has no sheets. SDF V2000 parser keeps bond order.
- [ ] **Protein bake.** Per residue: Cα position, unit guide normal (Cα→C=O, flipped when it opposes its neighbour), secondary-structure code, chain, hydropathy (Kyte–Doolittle). Per atom: position, element, residue index. Per bond: atom pair, from covalent radii + 0.45 Å.
- [ ] **Surface bake.** Density `Σ exp(-1.2·(d²/r² - 1))` with van der Waals radii, iso 1, meshed with **naive surface nets** (no lookup tables). Grid: 0.7 Å for 1UBQ; 0.9 Å for 1EMA, 4HHB, 2HYY; 1.2 Å for 1N8Z, 1HZH; 2.0 Å for 1KX5. Two Taubin smoothing passes. Per vertex: gradient normal, nearest residue, AO from 48 cosine-weighted rays marched 12 Å through the grid. Store positions Int16 normalized, normals Int8, AO Uint8. Bake `1N8Z` as Fab and HER2 separately, and tag vertices within 5 Å of the partner as `interface`. For `2HYY`, tag vertices within 5 Å of imatinib as `pocket`.
- [ ] **Unfolding bake (1UBQ).** 32 keyframes of backbone geometry rebuilt from internal coordinates. φ/ψ interpolate from native to a coil target, each residue starting `0.4·(1 - i/N)` later than the C-terminus. Pick the target from 500 seeded draws around (-75°,145°) and (-120°,130°): radius of gyration 22–28 Å with the largest minimum Cα–Cα distance. Superpose each frame on the previous (Kabsch). Store Cα and guide normal as a 76×32 float texture.
- [ ] **DNA bake.** Extract A·T, T·A, G·C, C·G base-pair atom templates with sugar-phosphate from 1BNA pairs 5–8, each expressed in its helix-axis frame; the axis comes from the Kabsch screw transform of consecutive pairs. Runtime helix parameters: rise 3.38 Å, twist 34.3°.
- [ ] **Crystal bake.** Expand COD 2007205 with its four symmetry operations into one unit cell of whole molecules, plus reciprocal-lattice face normals for {110}, {001}, {011}, {10-1}.
- [ ] **Binding contacts.** From 2HYY, list ligand–protein N/O pairs under 3.5 Å.

**Science tests (exact):**
- Formula computed from each SDF and its mass from IUPAC weights matches, ±0.05: C₈H₁₀N₄O₂ 194.19; C₉H₈O₄ 180.16; C₈H₉NO₂ 151.16; C₆H₁₂O₆ 180.16; C₈H₁₁NO₂ 153.18; C₁₀H₁₂N₂O 176.21; C₁₀H₁₆N₅O₁₃P₃ 507.18; C₂₇H₄₆O 386.7; H₂O 18.015; C₆H₈O₆ 176.12.
- 1UBQ has 76 residues. Imatinib in 2HYY has 37 heavy atoms and its contacts include Met318 N, Thr315 OG1, Glu286 OE2, Asp381 N.
- Surface meshes have no open edges. Unfolding frame 0 is within 0.3 Å RMSD of the crystal Cα trace, and every frame keeps consecutive Cα distances in 3.6–4.0 Å (allow 2.8–4.0 Å before cis-proline).

**Done when:** `npm run bake && npm test` passes and `du -sm public/data` prints 25 or less.

## Task 2: Render engine

**Files:** `src/engine/*`, `src/shaders/*`, `tests/unit/{rng,governor,track,camera-rig}.test.ts`.

- [ ] **Stage.** `new WebGLRenderer({ antialias: true, outputBufferType: HalfFloatType, powerPreference: 'high-performance' })`; `toneMapping = NeutralToneMapping` (keeps brand hues), sRGB output, `setEffects([dof, bloom, grade])`, clear colour `background`. r188 renders the scene to a 4× MSAA half-float target, runs effects, then tone-maps; do not add `OutputPass`. Drive with `setAnimationLoop` and `Timer`, with `timer.connect(document)`; clamp delta to 50 ms.
- [ ] **Effects.**
  - `DepthOfFieldPass` (custom): set `needsDepthTexture = true` and implement `setDepthTexture(depth)`, the r188 contract. Half-resolution golden-angle gather, 32 taps (16 at medium, off at low), circle of confusion from `focus` and `aperture`. Do not use `BokehPass`: it re-renders the scene with an override material, which breaks vertex-shader animation.
  - `UnrealBloomPass` from `three/addons/postprocessing/UnrealBloomPass.js`: strength 0.35, radius 0.7, threshold 0.9.
  - `GradePass` (custom, `ShaderPass`-style): lift shadows toward navy, vignette 0.25, film grain 0.012, and triangular dither of ±1 output code to stop banding in near-black gradients.
- [ ] **Environment.** One procedural softbox studio (three large emissive panels: `text`, `bond`, `genetic`, on near-black) through `PMREMGenerator.fromScene`. Do not add Ambient or Hemisphere lights: in r188 they add specular on top of the environment.
- [ ] **LightRig.** Key directional with 2048 px `PCFShadowMap`, fill and rim directional, exponential fog tinted navy, and three additive light-shaft cones with scrolling noise and soft depth fade. `lerp(a: LightPreset, b: LightPreset, k: number)`.
- [ ] **CameraRig.** Takes a `CameraPose`, adds low-frequency drift (sum of three incommensurate sines, 0.15 units), critically damped smoothing, `fitDistance`, and the angular speed limit.
- [ ] **Presence chunk `mu_presence`.** Injected into every material (custom and built-in through `onBeforeCompile` by one helper, `withPresence(material, uniforms)`). Object-space 3D noise against `uPresence`: discard above the threshold, with a `bond`-coloured 0.06-wide edge glow. Presence 1 costs no discard (compile-time define toggled only during transitions).
- [ ] **Governor.** `class Governor { sample(gpuMs: number|null, frameMs: number, now: number): QualityChange|null }`. GPU time from `EXT_disjoint_timer_query_webgl2`, frame time as fallback. Lower when the median of 60 samples exceeds 14.5 ms in two consecutive windows; raise when below 8 ms for ten windows; 20 s cooldown; ignore samples during transitions. Step render scale first (1, 0.85, 0.7, 0.6), then tier.

| Tier | Particle factor | DoF taps | Ray steps | `transmissionResolutionScale` | Shadows |
|---|---|---|---|---|---|
| low | 0.3 | 0 | 32 | 0.35 | off |
| medium | 0.6 | 16 | 48 | 0.5 | 1024 |
| high | 1.0 | 32 | 72 | 0.75 | 2048 |
| ultra | 1.5 | 32 | 96 | 1.0 | 2048 |

  Device pixels are capped at 8.3 M (4K). `auto` starts at high.
- [ ] **Track.** `Track.add<T extends { dispose(): void }>(x: T): T` and `disposeAll()`, idempotent, newest first.

**Tests:** the RNG is deterministic per seed; the governor lowers after two slow windows, not one, never changes inside the cooldown, and never oscillates on a 13 ms load; `disposeAll` twice disposes once; `fitDistance` frames a radius-10 sphere at aspects 0.5, 1.78 and 2.39.

## Task 3: Show control, settings, interface

**Files:** `src/show/*`, `src/settings.ts`, `src/ui/*`, `src/audio.ts`, `src/app.ts`, `src/data/{cards,palettes}.ts`, `tests/unit/{shuffle,director,settings,cards}.test.ts`, `tests/e2e/controls.spec.ts`.

- [ ] **Shuffle.** Seeded bag of all enabled scenes; when refilled, the first item never equals the last played. History of 24 for the Left arrow.
- [ ] **Director.** States `loading → playing → transitioning → playing`. Prebuilds the next scene 12 s before the current one ends, then `renderer.compileAsync(root, camera, stage.scene)` before it appears. A request during a transition replaces the pending one and aborts its build. A scene that throws while building is logged, skipped, and left out for the session; if all fail, show a plain error card. On `webglcontextlost` call `preventDefault()`; on restore, rebuild the current scene at the same `t`.
- [ ] **Transition, 5 s.** Outgoing presence 1→0 over 0–2.6 s; 40 000 bridge particles (× particle factor) travel from outgoing `surfacePoints` to incoming ones along curl noise over 0.4–4.4 s; incoming presence 0→1 over 2.2–5 s. Camera pose and lights ease with smootherstep. One of three bridge styles by seed: molecular dissolve, helical stream, scale plunge (particles rush past while field scale changes ×8).
- [ ] **Settings.** Key `molecular-universe.settings.v1`. `loadSettings(storage: Storage): Settings` validates each field on its own; writes are debounced 300 ms.

| Setting | Values | Default |
|---|---|---|
| Scenes enabled | any of 12, at least 1 | all |
| Scene duration | natural, or 30–60 s | natural |
| Animation speed / Camera speed | 0.25–2 | 1 / 1 |
| Particle density | 0.25–2 | 1 |
| Graphics quality | auto, low, medium, high, ultra | auto |
| Bloom / Depth of field | 0–2 / 0–2 | 1 / 1 |
| Palette | `signature`, `arctic`, `ember` | `signature` |
| Scientific information | on, off | on |
| Automatic rotation | on, off | on |
| Ambient sound / volume | on, off / 0–1 | off / 0.4 |
| Company logo | PNG, SVG or WebP, ≤512 KB, shown only through `<img>` | none |
| Reduced motion | system, on, off | system |

  `signature` is the table in Global Constraints. `arctic` replaces protein, cell, genetic, reaction with `#5AA9FF`, `#8CF5E4`, `#A9B8FF`, `#E8F4FF`. `ember` replaces them with `#FF8A5B`, `#FFC857`, `#C76BFF`, `#FFE2A8`. Other roles stay.
- [ ] **Controls.** F fullscreen; Space pause or resume; Right next; Left previous; I information; S settings; R random scene; M sound; Esc closes settings if open, otherwise exits fullscreen. Ignore shortcuts while a form control has focus, and ignore key repeat except for the arrows. The cursor hides after 2.5 s without movement.
- [ ] **Overlay.** Bottom-left. Inter Variable, `text` colour, 1 px rule 48 px wide. Title 22 px, weight 500, tracking 0.14em, uppercase; other lines 14 px at 72 % opacity. Fades in at 3 s over 1.2 s, holds 14 s, fades out. The overlay and logo drift on a 24 px Lissajous path with an 11-minute period, against OLED burn-in. The last line states fidelity: `Experimental structure · PDB 1UBQ`, `Computed 3D model · PubChem CID 2519`, or `Artistic interpretation`.
- [ ] **Cards.** `cards.ts` exports typed records `{ id, title, subtitle?, formula?, mass?, function?, discipline, scale?, fact, fidelity, source }`. `source` is a URL. **Open every source and confirm the fact before committing; if a source does not support it, replace the fact, not the source.** Seed facts:

| Card | Fact |
|---|---|
| Ubiquitin | 76 amino acids that tag other proteins for recycling |
| GFP | Its glowing core forms from three of its own amino acids |
| Haemoglobin | Four subunits; binding one oxygen makes the next bind more easily |
| Caffeine | Blocks adenosine receptors, which signal tiredness |
| Aspirin | Permanently blocks the enzyme cyclooxygenase |
| Paracetamol | Known as acetaminophen in the United States |
| Glucose | Cells break it down to make ATP |
| Dopamine / Serotonin | Made from tyrosine / made from tryptophan |
| ATP | The body recycles roughly its own weight in ATP each day |
| Cholesterol | Tunes the fluidity of animal cell membranes |
| Water | Bent at about 104.5°, which makes it polar |
| Vitamin C | Humans cannot make it; most mammals can |
| DNA | About 10.5 base pairs per turn, 0.34 nm apart |
| Nucleosome | 147 base pairs wrap about 1.7 times around eight histones |
| Stem cell | Can renew itself or become a specialized cell |
| IgG antibody | About 150 kDa, with two identical binding sites |
| Trastuzumab and HER2 | Binds a receptor overproduced in some breast cancers |
| Imatinib and Abl | Approved in 2001; holds the kinase in an inactive shape |
| Mitochondrion | Carries its own small circular genome |
| Neuron | Fast myelinated axons conduct at up to about 120 m/s |
| Orbital | Shows where an electron is likely to be found, not a path |
| Paracetamol crystal | The same molecule can pack into different crystals: polymorphs |

- [ ] **Sound.** Web Audio only, no files: three detuned sine pads through a low-pass filter and a generated impulse reverb, chord changing with each scene. The `AudioContext` is created only when sound is first enabled.
- [ ] **Test hook.** With `?debug` in the URL only, expose `window.__mu = { goTo(id), seek(t), state(), info() }`. Also honour `?scene=`, `?seed=`, `?t=`, and `?freeze` to hold time.

**Tests:** 10 000 shuffle draws have no immediate repeat and each scene appears once per bag; five rapid `next()` calls create and dispose equal numbers of scenes except the live one; corrupt JSON, an unknown palette and `NaN` speed each fall back alone; every card has a source, and its mass equals the baked mass. Playwright: every shortcut has its visible effect; settings survive reload; forced `WEBGL_lose_context` loss and restore resumes the same scene.

## Task 4: Reusable scene components

**Files:** `src/components/{molecule,ribbon,surface,membrane,tubes,particles,crystal,orbital}.ts`, `tests/unit/components.test.ts`.

- [ ] `createMolecule(ctx, data, style)`: instanced icosphere atoms and capsule bonds (double bonds as two, aromatic as one plus a translucent inner ring). Styles `glass` (`MeshPhysicalMaterial`, transmission 1, ior 1.35, thickness 0.6, CPK attenuation colour, small luminous core), `ball-stick`, `space-fill`. `morph(a, b, k)` interpolates atom radius and bond radius between styles. Vibration is a vertex-shader sum of three small sinusoids per atom, amplitude 0.04 Å-equivalent.
- [ ] `createRibbon(ctx, protein)`: static strip mesh of (residue parameter, cross-section angle), 8 segments per residue × 12 sides. The vertex shader reads Cα and guide normals from a data texture, applies Catmull–Rom, and shapes the section by secondary structure: helix 2.6×0.45 Å, sheet 2.2×0.4 Å with 3.4 Å arrowheads, coil 0.35 Å round. `unfold: 0..1` samples the keyframes. A colour gradient flows along the chain at 0.05 chain lengths per second.
- [ ] `createSurface(ctx, mesh)`: custom material with baked AO, wrap diffuse, view-dependent rim, `opacity`, and `reveal: 0..1`, a soft plane wipe with a glowing edge. Depth prepass so transparency shows only the front layer.
- [ ] `createMembrane(ctx, opts)`: icosphere displaced by two octaves of 3D simplex noise in the vertex shader with analytic normals. Fragment: Fresnel edge, thickness-based inner scattering tint, fine speckle. Renders after organelles and writes depth so DoF is correct.
- [ ] `createTubes(ctx, paths)`: one merged tapered tube mesh with attributes `distanceFromRoot` and `branchId`, for neurons, cytoskeleton and ER.
- [ ] `createParticles(ctx, opts)`: GPU points and instanced quads; position is a closed-form function of seed and time (curl-like flow, wrapped in a box), with soft size falloff and depth fade. Never per-frame CPU updates.
- [ ] `createCrystal(ctx, planes)`: convex polyhedron from up to 16 half-spaces. Fragment shader intersects the internal ray with those planes analytically for up to 5 bounces, with Fresnel, total internal reflection, and three-wavelength dispersion (ior 1.62, 1.64, 1.66), sampling the studio environment.
- [ ] `createOrbital(ctx, n, l, m)`: ray-marched real hydrogenic |ψ|² in a box, with the two phases in different palette colours, jittered start, step count from the tier.

**Tests:** half-space clipping of a cube yields 8 vertices and 6 faces; orbital density integrates to 1 ± 0.03 for 1s, 2p, 3d on the bake grid; ribbon geometry has no NaN for every protein; each component returns `renderer.info.memory` to its prior value after dispose (Playwright).

**Gate:** render each component on a turntable page `dev/turntable.html`, look at the images, and fix faults before any scene uses it.

---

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

### Visual acceptance, applied to every scene

Capture at 3440×1440 at five times across the scene (`npm run shots -- --scene=<id>`, output in git-ignored `artifacts/`), **open the images**, and revise until all hold:

1. The subject reads immediately and has visible material: refraction, AO, rim or scattering.
2. Three depth layers are distinguishable, and the background is close to `#030812`, not grey.
3. No clipping, intersecting geometry, banding, aliasing on thin bonds, or popping between adjacent frames.
4. Colours follow the role table. Fewer than 2 % of pixels are fully saturated white.
5. The same scene with three seeds looks clearly different.
6. Portrait 1440×2560 and 3440×1440 are both well composed.
7. Median GPU time is at most 12 ms at 3440×1440, high tier, on the RTX 5070.

---

## Task 5: Protein Architecture, with `scripts/shots.ts`
## Task 6: DNA and Genetics
## Task 7: Stem Cells and Regenerative Medicine

For each: create `src/scenes/<id>.ts` to its row above, register it in `src/scenes/index.ts`, and pass visual acceptance. Add the scene to `tests/e2e/scenes.spec.ts`, which checks: it loads with no console error; two frames 2 s apart differ; the frame is not blank; `seek(t)` twice gives identical `state()`; `renderer.info.memory` returns to baseline after leaving it.

After Task 7, play all three in rotation for five minutes, refine the transitions, and tag `v0.1.0`. Then continue without waiting.

## Task 8: Desktop app

**Files:** `desktop/main.ts`, `desktop/preload.ts`, `desktop/launch.sh`, `vite.desktop.config.ts`, `electron-builder.yml`, `tests/unit/launch.test.ts`, `tests/e2e/desktop.spec.ts`.

- [ ] `vite.desktop.config.ts`: library build of `main.ts` and `preload.ts` to `dist-desktop/*.cjs`, format `cjs`, `rolldownOptions.external: ['electron', /^node:/]`.
- [ ] `main.ts`: single-instance lock. Privileged `app` scheme (`standard`, `secure`, `supportFetchAPI`) with `protocol.handle` serving `dist/` from `app://bundle/`, rejecting any path that escapes it. `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`, `backgroundThrottling: false`, `autoplayPolicy: 'no-user-gesture-required'`. Deny all navigation, window opening and permission requests except fullscreen. CSP: `default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:`. Hold `powerSaveBlocker.start('prevent-display-sleep')` while playing in fullscreen.
- [ ] Modes. No flag: one fullscreen window on the current display; shortcuts work. `--screensaver`: fullscreen, `setAlwaysOnTop(true)`, skip the taskbar, scene on the primary display and a plain black window on every other display, shortcuts disabled, cursor hidden at once.
- [ ] `--enable-autostart` and `--disable-autostart`: write or remove `~/.config/systemd/user/molecular-universe-idle.service`, then `systemctl --user daemon-reload` and `enable --now` or `disable --now`; print one line and exit without opening a window.
- [ ] `launch.sh` (POSIX sh): exports `MU_LAUNCHED=1` and always passes `--ozone-platform=x11`, because Electron cannot position windows or keep them on top under native Wayland. Candidates in order: `nvidia-egl`, `nvidia-vulkan`, `default`. The two NVIDIA profiles use the exact environment and flags in Machine facts, and are tried only if `/proc/driver/nvidia/version` exists and AC is online. It runs the app as a child, forwards TERM and INT, and tries the next candidate only when the exit code is 75.
- [ ] The renderer reports its unmasked GL renderer over IPC. Main exits 75 if WebGL2 is missing, or if an NVIDIA profile did not land on NVIDIA. On `default` with no WebGL2, show an error window in manual mode and exit 1 in screensaver mode.
- [ ] Started without `MU_LAUNCHED` (the app-grid icon), main spawns `launch.sh` detached and exits.
- [ ] `electron-builder.yml`: `appId: com.shawnkyzer.molecularuniverse`, `productName: Molecular Universe`, `linux.executableName: molecular-universe`, `linux.category: Science`, target `deb` x64, maintainer `shawnkyzer <shawnkyzer@gmail.com>`, `extraResources` for `launch.sh` and `idle/`, `directories.output: release` (the default `dist` is Vite's output), `files: [dist/**, dist-desktop/**]`, `artifactName: molecular-universe_${version}_${arch}.${ext}`. Keep the default AppArmor profile and install scripts. Icon: a 512 px render from the protein scene.
- [ ] Development only: `npm run desktop` passes `--no-sandbox`, because the unpackaged binary has no AppArmor profile. The packaged app must never use it.

**Tests:** run `launch.sh` against a stub binary: exit 75 moves to the next profile, exit 0 stops, TERM reaches the child, and off AC only `default` is tried. Playwright `_electron`: the window loads from `app://bundle/`, `app://bundle/../package.json` is refused, and the reported renderer contains `NVIDIA`.

## Task 9: Idle helper

**Files:** `desktop/idle/molecular-universe-idle.js` (gjs, `Gio` and `GLib` only), `desktop/idle/logic.js` (pure ES module), `tests/unit/idle-logic.test.ts`, `tests/integration/idle.sh`.

- [ ] Configuration `~/.config/molecular-universe/idle.json`, default `{ "startAfterSeconds": 120, "runOnBattery": false }`. When GNOME's `idle-delay` is above 0, the effective start is `min(startAfterSeconds, idle-delay - 10)`.
- [ ] On start: `org.gnome.Mutter.IdleMonitor.AddIdleWatch(ms)` at `/org/gnome/Mutter/IdleMonitor/Core`. When it fires, start only if not on battery (`org.freedesktop.UPower` `OnBattery`) and `org.gnome.ScreenSaver.GetActive` is false. Then spawn `launch.sh --screensaver` and call `AddUserActiveWatch`.
- [ ] On user activity: `away = startAfter + playing time`. If `lock-enabled`, `idle-delay > 0` and `away ≥ idle-delay + lock-delay`, call `org.gnome.ScreenSaver.Lock`, wait for `ActiveChanged(true)` for at most 1.5 s, **then** end the app, so the desktop is never exposed. Otherwise end the app at once.
- [ ] Also end the app when the session locks by other means or power switches to battery. If the app exits by itself, do not restart it until the next idle period. End means TERM, then KILL after 3 s.
- [ ] Unit: `PartOf=graphical-session.target`, `After=graphical-session.target`, `Restart=on-failure`, `RestartSec=5`, `WantedBy=graphical-session.target`. The default control-group kill mode stays, so stopping the service also ends the screensaver.
- [ ] Decisions live in `logic.js`: `shouldStart(state)`, `effectiveStart(cfg, idleDelay)`, `shouldLock(state)`.

**Tests:** `shouldLock` is false at 299 s and true at 300 s with today's settings, and false when locking is disabled; `shouldStart` is false on battery, when locked, or when already running; `effectiveStart` is 120 with idle-delay 300, 50 with idle-delay 60, and 120 with idle-delay 0.

## Tasks 10–18: remaining scenes

In this order: Chemistry (10), Drug Discovery (11), Antibodies (12), Reactions (13), Neural Universe (14), Inside the Cell (15), Atomic World (16), Crystallization (17), From Atoms to Life (18). Tasks 10–17 are independent once Task 4 is done and may run in parallel, one file per scene; only `src/scenes/index.ts` is shared. Task 18 comes last because it reuses builders from 15 and 16: export those as `createMitochondrion` (`src/components/mitochondrion.ts`) and `growNeurons` (`src/components/neurons.ts`). Each follows the same steps and acceptance as Task 5.

## Task 19: Endurance, packaging, README

- [ ] `scripts/soak.ts`: Playwright, scene duration forced to 8 s, 200 transitions. Pass when geometries, textures and programs after transition 200 are within 5 % of those after transition 24, JS heap growth is under 30 MB, there are no console errors, and no frame exceeds 100 ms outside the first 10 s.
- [ ] A luminance check samples 20 frames per second across all 12 scenes and every transition style and enforces the flash limit in Global Constraints.
- [ ] Review the full 12-scene show as a sequence of captures and fix the weakest three scenes again.
- [ ] README: what it is, install, `--enable-autostart`, controls, settings, changing the start delay, running the web build in a browser or on a reception display, how to develop and bake, data credits, and how to uninstall. State that other apps' inhibitors (video, calls, the Caffeine extension) prevent it from starting.
- [ ] `npm run dist`, tag `v1.0.0`, and attach the `.deb` to a GitHub release in the private repo.

---

## Verification

Run from the repository root, on AC power.

1. `npm run typecheck && npm run lint && npm test && npm run build && npm run e2e`: all pass.
2. `npm run soak`: passes with the thresholds in Task 19.
3. **Install** (needs the user's sudo password, so ask them to run it): `sudo apt install ./release/molecular-universe_1.0.0_amd64.deb`, then `molecular-universe --enable-autostart`. Expect `systemctl --user is-active molecular-universe-idle` to print `active`.
4. **Start and wake.** Temporarily set `startAfterSeconds` to 15 and restart the service. Do not touch the machine: it starts within 20 s above all windows; `nvidia-smi` lists the process; `busctl --user get-property org.gnome.SessionManager /org/gnome/SessionManager org.gnome.SessionManager InhibitedActions` has bit 8 set; and `GetIdletime` keeps rising. Moving the mouse returns to the desktop with no password.
5. **Lock.** Leave it past 5 minutes, then press a key: the lock screen appears and the desktop is never visible.
6. **Fail secure.** After 5 minutes idle, `kill -9` the app over SSH or from a timer: GNOME blanks and locks.
7. **No start** while a fullscreen video plays, or on battery. Unplugging while playing ends it.
8. **Offline.** Repeat step 4 with networking off.
9. Restore `startAfterSeconds` to 120.

Steps 4–7 need the real session: do what can be scripted in `tests/integration/idle.sh`, and ask the user to confirm the physical ones.

## Assumptions and contingencies

- With several monitors, the show plays on the primary one and the others are black.
- Fidelity labels, not extra disclaimers, separate accurate structures from artistic interpretation.
- If `powerSaveBlocker` does not set bit 8 in step 4, the idle helper takes the inhibitor itself through `org.gnome.SessionManager.Inhibit` with flag 8 and releases it after the lock decision.
- If the XWayland window opens behind others, add `win.moveTop()` and `win.focus()` after `ready-to-show`; if it still does, drop `--ozone-platform=x11` for single-monitor setups.
- If neither NVIDIA profile works in Electron, ship with `default` on the AMD GPU, start `auto` at medium, and tell the user.
- If a scene misses 12 ms, cut in this order: ray steps, transmission scale, particle count. Never remove a beat.
- If baked data exceeds 25 MB, coarsen the 1HZH and 1KX5 grids by 0.3 Å steps.
