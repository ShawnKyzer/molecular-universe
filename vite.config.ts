import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  // The web app, Electron packages and native saver all ship this directory.
  plugins: [
    {
      name: 'distribution-notices',
      generateBundle() {
        const notices = {
          'Molecular-Universe.txt': 'LICENSE',
          'Three.js.txt': 'node_modules/three/LICENSE',
          'Inter.txt': 'node_modules/@fontsource-variable/inter/LICENSE',
          'Data.md': 'data/sources/SOURCES.md',
        };
        for (const [name, path] of Object.entries(notices)) {
          this.emitFile({ type: 'asset', fileName: `licenses/${name}`, source: readFileSync(path) });
        }
      },
    },
  ],
  build: { target: 'chrome140', chunkSizeWarningLimit: 1500 },
});
