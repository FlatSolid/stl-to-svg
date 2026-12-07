import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  root: __dirname,
  base: './',
  resolve: {
    alias: {
      '@flatsolid/stl-to-svg/worker': path.resolve(__dirname, '../dist/worker.mjs'),
      '@flatsolid/stl-to-svg': path.resolve(__dirname, '../dist/index.mjs'),
    },
  },
  worker: {
    format: 'es',
  },
  build: {
    outDir: path.resolve(__dirname, 'dist'),
    emptyOutDir: true,
    target: 'es2022',
  },
});
