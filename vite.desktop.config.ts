import { defineConfig } from 'vite';

export default defineConfig({
  publicDir: false,
  build: {
    outDir: 'dist-desktop',
    target: 'node22',
    minify: false,
    lib: {
      entry: { main: 'desktop/main.ts', preload: 'desktop/preload.ts' },
      formats: ['cjs'],
      fileName: (_format, name) => `${name}.cjs`,
    },
    rolldownOptions: { external: ['electron', /^node:/] },
  },
});
