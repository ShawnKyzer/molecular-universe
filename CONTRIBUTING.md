# Contributing to Molecular Universe

[Report a bug or propose a change](https://github.com/ShawnKyzer/molecular-universe/issues). For a display problem, include your OS, GPU, app version, launch mode (desktop, screensaver or browser), scene and graphics quality. A screenshot or reproducible scene URL helps. For a scientific correction, include a source.

## Run locally

Use Node.js 22.12 or later and npm. From the repository root:

```sh
npm ci
npm run dev
```

Open the local URL printed by the server (usually `http://localhost:5173`). Use a browser with hardware acceleration and WebGL 2. The [desktop shortcuts](README.md#controls) also work here.

For the unpackaged Linux desktop app, run `npx install-electron` once after `npm ci` to download the Electron binary, then `npm run desktop` to build and launch the app.

The [design notes](docs/design.md) describe the renderer and show. Start with the [scene registry](src/scenes/index.ts) to find a scene or the [caption cards](src/data/cards.ts) for its scientific sources.

### Reproduce a frame

Append `/?debug&scene=dna&seed=1&t=10&freeze&quality=high` to the server origin to hold the DNA scene at ten seconds. `?debug` enables the `window.__mu` test hook. Use `seconds` to override scene duration. To inspect one component, open `/dev/turntable.html?specimen=molecule`.

### Work with scientific data

The app ships with precomputed data in `public/data/`; normal development needs no downloads beyond the dependencies. For a data change, check the [source manifest and licenses](data/sources/SOURCES.md) and [binary format](docs/data-format.md), then run:

```sh
npm run fetch-sources   # fetch missing originals into data/sources/
npm run bake            # regenerate public/data/
```

Keep the original identifiers and attribution with each dataset. Update the relevant caption's source and distinguish experimental measurements, computed models and artistic interpretations.

## Check a change

[CI](.github/workflows/ci.yml) runs these checks on Linux, macOS and Windows:

```sh
npm run typecheck
npm run lint
npm test
npm run build
npm run build:desktop
```

For rendering changes, run the relevant visual checks after building. The GPU tools target Google Chrome on Linux with an NVIDIA GPU (see [launch settings](tests/support/gpu.ts)).

```sh
npm run e2e
npm run shots -- --scene=dna --seeds=1,2 --gpu
npm run soak
```

`shots` writes review frames to `artifacts/`. Use `--times=0.1,0.5,0.9` for fractions of a scene or `--seconds=1,5,10` for absolute times. The soak test checks 200 transitions for leaks, stalls and flashes.

For GNOME idle changes, run `sh tests/integration/idle.sh` on Linux with GJS and D-Bus tools installed. It uses an isolated bus, not the live desktop. For macOS screensaver changes, run `npm run dist:mac-saver` on a Mac with the Xcode command line tools.

Keep pull requests focused. Describe what changed, how to reproduce it and which checks you ran. For a visual change, include before and after frames with the same seed, time and quality.

## Build a package

Use the matching platform. These commands write to `release/` without publishing.

| Command | Output |
| --- | --- |
| `npm run dist:linux` (or `npm run dist`) | Ubuntu x86-64 `.deb` |
| `npm run dist:mac` | Apple silicon and Intel `.dmg` and `.zip` apps |
| `npm run dist:mac-saver` | Universal `MolecularUniverse.saver` and `MolecularUniverse.saver.zip` |
| `npm run dist:win` | x64 installer, portable app, app ZIP, `MolecularUniverse.scr` and unpacked screensaver ZIP |

`npm run icons` regenerates `desktop/icon.icns` and `desktop/icon.ico` from `desktop/icon.png`. See the [packaging configuration](electron-builder.yml) and [release workflow](.github/workflows/release.yml) for filenames. When changing the package version, update both version fields in [macos/Info.plist](macos/Info.plist), the versioned download links and the Ubuntu install example in the [README](README.md#download).

## Run a kiosk or reception display

`npm run build` writes a self-contained site to `dist/`. Serve that directory over HTTP. For a local preview:

```sh
npx vite preview --port 4173 --strictPort
```

In another terminal on Linux, launch Chrome in kiosk mode:

```sh
google-chrome --kiosk http://localhost:4173
```

This runs the interactive web app, not an idle service or a screen lock.
