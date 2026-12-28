# Molecular Universe

[![Latest release](https://img.shields.io/github/v/release/ShawnKyzer/molecular-universe)](https://github.com/ShawnKyzer/molecular-universe/releases/latest)
[![Build and tests](https://github.com/ShawnKyzer/molecular-universe/actions/workflows/ci.yml/badge.svg)](https://github.com/ShawnKyzer/molecular-universe/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

A **real-time 3D screensaver and desktop app** for Windows, macOS and Ubuntu. Follow a strand of DNA into a nucleosome, watch a crystal grow, or trace a signal across a network of neurons.

![Animated highlights from Molecular Universe, moving between molecular structures, cells and branching neurons](docs/media/highlights.gif)

**[Download](#download)** · [Install or uninstall](#install-or-uninstall) · [Controls](#controls) · [Scene gallery](#scene-gallery) · [Contribute](CONTRIBUTING.md)

## Download

Choose the **screensaver** to start automatically when you step away, or the **desktop app** to explore at your own pace. On Ubuntu, one package does both. You need graphics support for WebGL 2.

| Platform | Screensaver | Desktop app |
| --- | --- | --- |
| Windows 10 or 11 (x64) | [Single file (.scr)](https://github.com/ShawnKyzer/molecular-universe/releases/latest/download/MolecularUniverse.scr) | [Installer (.exe)](https://github.com/ShawnKyzer/molecular-universe/releases/latest/download/molecular-universe_1.1.0_x64.exe) · [Portable (.exe)](https://github.com/ShawnKyzer/molecular-universe/releases/latest/download/molecular-universe_1.1.0_x64_portable.exe) |
| macOS | [Universal saver (.zip), macOS 13+](https://github.com/ShawnKyzer/molecular-universe/releases/latest/download/MolecularUniverse.saver.zip) | [Apple silicon (.dmg)](https://github.com/ShawnKyzer/molecular-universe/releases/latest/download/molecular-universe_1.1.0_mac_arm64.dmg) · [Intel (.dmg)](https://github.com/ShawnKyzer/molecular-universe/releases/latest/download/molecular-universe_1.1.0_mac_x64.dmg) |
| Ubuntu 24.04 (GNOME, x86-64) | Optional idle service in the app | [Ubuntu package (.deb)](https://github.com/ShawnKyzer/molecular-universe/releases/latest/download/molecular-universe_1.1.0_amd64.deb) |

[All downloads and release notes](https://github.com/ShawnKyzer/molecular-universe/releases/latest) include ZIP alternatives. On a Mac, check **Apple menu → About This Mac**: an Apple M-series chip means Apple silicon.

> **Before opening a download:** These builds have no verified publisher signature. Windows SmartScreen or macOS Gatekeeper may warn you or block them. A `.scr` is executable software, too. Download only from this project's releases. If blocked or unsure, cancel rather than disabling protections. You can also [review and build the source](CONTRIBUTING.md).

## Install or uninstall

### Windows

- **Screensaver:** Save `MolecularUniverse.scr` in a folder where you'll keep it. Right-click it and choose **Install** (on Windows 11, look under **Show more options**). In **Screen Saver Settings**, choose **Settings…** to customize the show, set **Wait**, then click **Apply**. The small monitor preview stays blank; use **Preview** for the full-screen show.
- **App:** Run the installer and open **Molecular Universe** from Start. For the portable edition, just open the downloaded `.exe`.
- **Remove:** Search Start for **Change screen saver**, choose **(None)** and click **Apply** before deleting the `.scr`. Uninstall the app under **Settings → Apps**, or delete the portable file.

For faster screensaver startup, [download the unpacked screensaver ZIP](https://github.com/ShawnKyzer/molecular-universe/releases/latest/download/molecular-universe_1.1.0_x64_win-screensaver.zip), extract it and run `install-screensaver.cmd`. Keep the installed files together. To remove them, deselect the saver as above, then delete `%LOCALAPPDATA%\MolecularUniverse\screensaver`.

### macOS

- **Screensaver:** Double-click the ZIP, then `MolecularUniverse.saver`. Install for your account. Search **System Settings** for **Screen Saver**, choose **Molecular Universe** and open **Options** for palette, graphics quality, captions and audio. Set the start delay under **Lock Screen**.
- **App:** Open the `.dmg`, drag **Molecular Universe** to **Applications**, then open it there. The native saver has its own settings, separate from the app.
- **Remove:** Select another saver. In Finder, choose **Go → Go to Folder…**, enter `~/Library/Screen Savers` and move `MolecularUniverse.saver` to the Trash. For an all-users install, use `/Library/Screen Savers` instead. Quit the app and move it from **Applications** to the Trash.

### Ubuntu

Save the `.deb` to **Downloads**. Open Terminal and run:

```sh
cd ~/Downloads
sudo apt install ./molecular-universe_1.1.0_amd64.deb
```

Open **Molecular Universe** from the app grid. For automatic playback when idle, close the app and install the GNOME JavaScript runtime (`gjs`) required by the optional service. Enable the service as your normal user:

```sh
sudo apt install gjs
molecular-universe --enable-autostart
```

**Remove:** Run `molecular-universe --disable-autostart` to stop the service, then `sudo apt remove molecular-universe` to uninstall the app.

## Controls

In **screensaver mode**, move the mouse or press a key to dismiss the show. For shortcuts, open the **desktop app** instead.

| Key | Action |
| --- | --- |
| **S** | Open or close settings |
| **Space** | Pause or resume |
| **←** / **→** / **R** | Previous, next or random scene |
| **I** / **M** | Toggle scientific captions or ambient sound |
| **F** | Toggle fullscreen |
| **Esc** | Close settings or leave fullscreen |

Pick your favorite scenes, adjust their duration, slow the camera, enable reduced motion or add your own logo. **Auto** graphics quality adapts to your GPU. The show targets about 30 frames per second and runs offline.

## Idle time and locking

**A screensaver is not a lock.** Fullscreen playback can keep the display awake. Use your system's password-on-resume settings or lock manually before leaving. On Windows, check **On resume, display logon screen** in Screen Saver Settings.

The app's optional idle helper starts after **2 minutes** of inactivity on mains power and stops after **15 minutes** or when you unplug. These defaults don't control the native macOS or Windows screensavers.

On GNOME, the helper starts earlier if needed to beat screen blanking by 10 seconds. Videos, calls or a locked session can prevent startup. If automatic locking is due when you return, the helper requests a GNOME lock and waits up to 1.5 seconds. **If locking fails or times out, your desktop may be visible.** Check the service with `systemctl --user status molecular-universe-idle`.

<details>
<summary>Use the app's idle helper on macOS or Windows, or change its timing</summary>

Use this **instead of** a system screensaver. Run the command for your installed app, adjusting the path if necessary. Before uninstalling, run it again with `--disable-autostart` in place of `--enable-autostart`.

**macOS Terminal** (per-user LaunchAgent):

```sh
"/Applications/Molecular Universe.app/Contents/MacOS/Molecular Universe" --enable-autostart
```

**Windows PowerShell** (per-user Run entry; sign out and back in after disabling to end the current helper):

```powershell
& "$env:LOCALAPPDATA\Programs\molecular-universe\Molecular Universe.exe" --enable-autostart
```

To customize the helper, create `idle.json` in the folder below, creating the folder if needed:

- Ubuntu: `~/.config/molecular-universe/`
- macOS: `~/Library/Application Support/Molecular Universe/`
- Windows: `%APPDATA%\Molecular Universe\`

```json
{ "startAfterSeconds": 120, "stopAfterMinutes": 15, "runOnBattery": false }
```

Set `stopAfterMinutes` to `0` for no time limit. On macOS and Windows, `~/.config/molecular-universe/idle.json` takes precedence over the app folder if present.

</details>

## Scene gallery

Twelve scenes dissolve into one another in real time. Captions distinguish experimental structures from computed models and artistic interpretations.

| Protein Architecture | DNA and Genetics | Inside the Human Cell |
| --- | --- | --- |
| ![A folded protein shown as a multicolored ribbon](docs/media/protein.jpg) | ![Two strands of DNA twisting into a double helix](docs/media/dna.jpg) | ![Cutaway of a mitochondrion showing its folded inner membrane](docs/media/cell.jpg) |
| **Neural Universe** | **Antibodies and Biologics** | **Pharmaceutical Crystallization** |
| ![Branching neurons connected in a network](docs/media/neurons.jpg) | ![The Y-shaped molecular surface of an antibody](docs/media/antibodies.jpg) | ![Light reflecting from the facets of growing paracetamol crystals](docs/media/crystal.jpg) |

The other six scenes explore everyday molecules, chemical reactions, stem cells, drug discovery, atomic orbitals and a continuous zoom from atoms to life.

## Credits and license

Molecular Universe is open source under the [MIT License](LICENSE). See [Contributing](CONTRIBUTING.md) to run it from source, set up a kiosk display or suggest a change.

- **Structures:** Protein Data Bank via RCSB PDB (CC0) and paracetamol crystal data from the Crystallography Open Database, entry 2007205 (CC0).
- **Small molecules:** PubChem, National Library of Medicine, National Institutes of Health. See the [data sources and terms](data/sources/SOURCES.md) and [scientific caption references](src/data/cards.ts).
- **Typeface:** [Inter](https://rsms.me/inter/) by The Inter Project Authors, [SIL Open Font License 1.1](https://openfontlicense.org/open-font-license-official-text/).
