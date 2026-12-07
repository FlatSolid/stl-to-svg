import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const distDir = path.join(rootDir, 'dist');

fs.rmSync(distDir, { recursive: true, force: true });
fs.mkdirSync(distDir, { recursive: true });

// 1. Emit modular TypeScript declarations (.d.ts)
const tscBin = path.join(
  rootDir,
  'node_modules',
  '.bin',
  process.platform === 'win32' ? 'tsc.cmd' : 'tsc'
);
execFileSync(tscBin, ['-p', 'tsconfig.build.json', '--emitDeclarationOnly'], {
  cwd: rootDir,
  stdio: 'inherit',
});

// 2. ESM main bundle (keeps clipper2-js & earcut external for clean tree-shaking & bundler dedup)
await esbuild.build({
  entryPoints: [path.join(rootDir, 'src/index.ts')],
  outfile: path.join(distDir, 'index.mjs'),
  bundle: true,
  format: 'esm',
  platform: 'neutral',
  mainFields: ['module', 'main'],
  target: ['es2022'],
  sourcemap: true,
  external: ['clipper2-js', 'earcut'],
});

// 3. CommonJS main bundle
//    - Bundles both ESM-only `earcut` (ISC) and ESM-only `clipper2-js` (BSL-1.0) directly
//      so Node 18/20/22 `require('@flatsolid/stl-to-svg')` never hits `ERR_REQUIRE_ESM`.
//    - Defines `import.meta.url` as `""` so CJS emits zero warnings and fails clearly if default Worker URL is requested.
await esbuild.build({
  entryPoints: [path.join(rootDir, 'src/index.ts')],
  outfile: path.join(distDir, 'index.cjs'),
  bundle: true,
  format: 'cjs',
  platform: 'node',
  target: ['node18'],
  sourcemap: true,
  define: {
    'import.meta.url': '""',
  },
});

// 4. Self-contained browser Web Worker bundle (dist/worker.mjs)
await esbuild.build({
  entryPoints: [path.join(rootDir, 'src/stlProjection.worker.ts')],
  outfile: path.join(distDir, 'worker.mjs'),
  bundle: true,
  minify: true,
  format: 'esm',
  platform: 'browser',
  target: ['es2022'],
  sourcemap: true,
});

const formatKb = (bytes) => `${(bytes / 1024).toFixed(2)} KiB (${bytes.toLocaleString()} B)`;
const artifacts = ['index.mjs', 'index.cjs', 'worker.mjs'];
const dtsFiles = fs.readdirSync(distDir).filter((f) => f.endsWith('.d.ts'));

console.log('Built @flatsolid/stl-to-svg:');
for (const file of artifacts) {
  const full = path.join(distDir, file);
  const stat = fs.statSync(full);
  console.log(`  dist/${file.padEnd(12)} ${formatKb(stat.size)}`);
}
console.log(`  declarations     ${dtsFiles.length} .d.ts files`);
