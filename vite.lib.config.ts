import { defineConfig } from 'vite';

// Node-side bundle of the pure core (no DOM), so the simulation report and the browser e2e can
// import the very same code the game runs and use it as an oracle.
export default defineConfig({
  build: {
    outDir: '.tmp/lib',
    emptyOutDir: true,
    sourcemap: false,
    target: 'es2022',
    minify: false,
    lib: { entry: 'src/core/index.ts', formats: ['es'], fileName: 'core' },
  },
});
