# Molecular Universe

A real-time 3D life-science screensaver. Twelve scenes, from a single atom to a network of neurons, are drawn
live on the graphics card from real molecular structures, and they dissolve into each other without a cut. It
runs offline and sends nothing anywhere.

| | |
|---|---|
| Protein Architecture | Ribbon, atoms and surface of ubiquitin, GFP or haemoglobin |
| The Chemistry of Life | Caffeine, ATP, vitamin C and seven other molecules |
| Chemical Reactions | Acid and base, oxidation, and a redox reaction, atom by atom |
| DNA and Genetics | Along the major groove, then out to nucleosomes |
| Stem Cells | Division, then a neuron, a muscle fibre or a red blood cell |
| Antibodies | A whole IgG, then trastuzumab binding HER2 |
| Inside the Cell | Membrane, cytoskeleton, mitochondrion, ER, Golgi, nucleus |
| Drug Discovery | Imatinib finds its pocket in the Abl kinase |
| Neural Universe | Impulses crossing a grown network |
| The Atomic World | Hydrogen orbitals, water, a crystal lattice |
| Crystallization | Paracetamol from solution to crystal |
| From Atoms to Life | Nine scales in one zoom |

The line at the bottom of each caption says whether you see an experimental structure, a computed model or an
artistic interpretation.

## Install (macOS)

Two downloads are provided for macOS: a native `.saver` screensaver bundle and a standalone
`Molecular Universe.app`.

### Native screensaver (`MolecularUniverse.saver`)

Download `MolecularUniverse.saver.zip` from the latest release, unzip it, and double-click
`MolecularUniverse.saver` (or move it into `~/Library/Screen Savers`). Then open
**System Settings → Screen Saver**, choose **Molecular Universe**, and use **Options…** to adjust scenes,
quality and sound.

### Standalone app (`.dmg`)

Download the `.dmg` for Apple Silicon (`arm64`) or Intel (`x64`), drag **Molecular Universe.app** to
`Applications`, and open it like any other program.

If you prefer the app's own idle launcher instead of the system `.saver` module, register the user
`LaunchAgent`:

```sh
"/Applications/Molecular Universe.app/Contents/MacOS/Molecular Universe" --enable-autostart
```

To change the idle delay or time limit for the `LaunchAgent`, create
`~/Library/Application Support/Molecular Universe/idle.json` (or `~/.config/molecular-universe/idle.json`)
with the same fields shown under Ubuntu below.

To remove it:

```sh
"/Applications/Molecular Universe.app/Contents/MacOS/Molecular Universe" --disable-autostart
rm -rf "/Applications/Molecular Universe.app" ~/Library/Screen\ Savers/MolecularUniverse.saver
```

## Install (Windows 10 and 11)

Windows releases include a single-file `.scr` screensaver, an unpacked screensaver archive, and a desktop
installer `.exe`.

### Windows screensaver (`.scr`)

Download `MolecularUniverse.scr` from the latest release, place it in a permanent folder, right-click
`MolecularUniverse.scr` and choose **Install**. Windows opens **Screen Saver Settings** with
**Molecular Universe** selected; click **Settings…** there to configure scenes and graphics quality, or set
the wait time and check **On resume, display logon screen**.

An unpacked archive (`molecular-universe_<version>_x64_win-screensaver.zip`) is also available for faster cold
starts without single-file extraction: extract the folder and run `install-screensaver.cmd`, which copies the
bundle to `%LOCALAPPDATA%\MolecularUniverse\screensaver` and opens **Screen Saver Settings**.

### Desktop app (`.exe`)

Run `molecular-universe_1.0.1_x64.exe` to install **Molecular Universe** in the Start Menu and on the Desktop.
To have the installed app watch for idle time in the background via the user `Run` registry entry:

```powershell
& "$env:LOCALAPPDATA\Programs\molecular-universe\Molecular Universe.exe" --enable-autostart
```

Idle thresholds for the background helper can be set in `%APPDATA%\Molecular Universe\idle.json` (or
`%USERPROFILE%\.config\molecular-universe\idle.json`):

```json
{ "startAfterSeconds": 120, "stopAfterMinutes": 15, "runOnBattery": false }
```

To remove the background helper and uninstall:

```powershell
& "$env:LOCALAPPDATA\Programs\molecular-universe\Molecular Universe.exe" --disable-autostart
```

Then uninstall **Molecular Universe** from **Settings → Apps → Installed apps** (and set **Screen Saver** back
to **None** in **Screen Saver Settings** if you installed the `.scr`).

## Install (Ubuntu 24.04, GNOME)

Download the `.deb` from the latest release, then:

```sh
sudo apt install ./molecular-universe_1.0.1_amd64.deb
molecular-universe --enable-autostart
```

`--enable-autostart` starts a small user service that opens the screensaver after two minutes without input, on
mains power only. Moving the mouse or pressing a key ends it. If you were away longer than your GNOME lock time,
the helper requests a GNOME lock before closing the screensaver. It waits up to 1.5 seconds for confirmation.
The screensaver is not a security boundary: if GNOME cannot lock, the desktop may be visible.
Unplugging the charger ends the screensaver.

You can also open **Molecular Universe** from the app grid and use it like any other program.

### Change the delay or the time limit

Create `~/.config/molecular-universe/idle.json` (create the directory first if needed):

```json
{ "startAfterSeconds": 120, "stopAfterMinutes": 15, "runOnBattery": false }
```

After `stopAfterMinutes` the screensaver ends and GNOME blanks and locks the screen as usual; `0` means no limit.
If GNOME's own "Screen Blank" time is shorter, the screensaver starts ten seconds before it.

### When it does not start

- Another program holds the screen awake: a video, a call, or the Caffeine extension. This is intended.
- The laptop runs on battery, or the session is locked.
- `systemctl --user status molecular-universe-idle` shows what the service is doing.

### Uninstall

```sh
molecular-universe --disable-autostart
sudo apt remove molecular-universe
rm -r ~/.config/molecular-universe
```

## Controls

| Key | Action |
|---|---|
| F | Fullscreen |
| Space | Pause or resume |
| → / ← | Next or previous scene |
| R | Random scene |
| I | Scientific information |
| M | Ambient sound |
| S | Settings |
| Esc | Close the settings, or leave fullscreen |

As a screensaver it takes no shortcuts: any input ends it. Open the app from the grid to change its settings;
both use the same ones. Settings cover the scenes and their length, animation and camera speed, particle density,
graphics quality, bloom, depth of field, palette, information, rotation, sound, a company logo and reduced motion.
With quality on "auto" the resolution and detail drop when the graphics card is too slow; "ultra" is only used when
chosen. The picture is drawn about 30 times a second to limit heat and power use.

## On a reception display or in a browser

`npm run build` writes a self-contained page to `dist/`. Serve that folder with any web server and open it in a
Chromium-based browser with hardware acceleration:

```sh
npx vite preview --port 4173
google-chrome --kiosk --autoplay-policy=no-user-gesture-required http://localhost:4173
```

## Development

Needs Node 22.12 or later. GPU tests need Google Chrome and an NVIDIA GPU.

```sh
npm install
npm run dev            # the app at http://localhost:5173
npm run typecheck && npm run lint && npm test
npm run build && npm run e2e
sh tests/integration/idle.sh  # isolated D-Bus tests, not the live desktop
npm run shots -- --scene=dna --seeds=1,2 --gpu   # frames for review in artifacts/
npm run soak           # 200 transitions: leaks, stalls, flashes
npm run icons          # desktop/icon.icns and desktop/icon.ico from desktop/icon.png
npm run desktop        # Electron, unpackaged
npm run dist:linux     # release/*.deb (same as npm run dist)
npm run dist:mac       # release/*.dmg and release/*.zip (macOS)
npm run dist:mac-saver # release/MolecularUniverse.saver and .saver.zip (macOS)
npm run dist:win       # release/*.exe, release/*.zip, and release/MolecularUniverse.scr
```

`?debug` adds a test hook and the parameters `scene`, `seed`, `t`, `freeze`, `seconds` and `quality`;
`dev/turntable.html?specimen=molecule` shows one component.

Scientific data is baked ahead of time. `npm run fetch-sources` downloads missing originals to `data/sources/`,
and `npm run bake` turns them into `public/data/`. The format is described in `docs/data-format.md`, the design in
`docs/design.md`.

## Data credits

Protein and nucleic acid structures: RCSB Protein Data Bank (1UBQ, 1EMA, 4HHB, 1HZH, 1N8Z, 2HYY, 1BNA, 1KX5; CC0).
Small molecules: PubChem, National Library of Medicine. Paracetamol crystal: Crystallography Open Database 2007205
(CC0). Details and licences are in `data/sources/SOURCES.md`; every caption's source is in `src/data/cards.ts`.
Typeface: Inter, SIL Open Font License.
