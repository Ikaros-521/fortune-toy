import { defineConfig } from 'vite';

// One build serves the web demo and the Bilibili Toy package: the app detects the Toy
// environment at runtime, so no compile-time flag is needed. The packaging rules here are the
// platform's own (relative base, no source map, inline tiny assets).
export default defineConfig({
  base: './',
  server: { host: '127.0.0.1', port: 5178, strictPort: true },
  build: { target: 'es2020', sourcemap: false, assetsInlineLimit: 4096 },
});
