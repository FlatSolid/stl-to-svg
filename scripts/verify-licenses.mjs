import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

const errors = [];

function fail(msg) {
  errors.push(msg);
}

// 1. Audit LICENSE
const licensePath = path.join(rootDir, 'LICENSE');
if (!fs.existsSync(licensePath)) {
  fail('Missing LICENSE file.');
} else {
  const licenseText = fs.readFileSync(licensePath, 'utf8');
  if (!licenseText.includes('MIT License')) {
    fail('LICENSE must be the MIT License.');
  }
  if (!licenseText.includes('Copyright (c) 2026 FlatSolid')) {
    fail('LICENSE must include "Copyright (c) 2026 FlatSolid".');
  }
}

// 2. Audit package.json
const pkgPath = path.join(rootDir, 'package.json');
const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));

if (pkg.license !== 'MIT') {
  fail(`package.json license must be "MIT", got "${pkg.license}".`);
}

for (const field of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
  const deps = pkg[field] ?? {};
  if ('three' in deps || '@types/three' in deps) {
    fail(`Forbidden Three.js dependency found in package.json ${field}.`);
  }
}

// 3. Audit THIRD_PARTY_NOTICES.md
const noticesPath = path.join(rootDir, 'THIRD_PARTY_NOTICES.md');
if (!fs.existsSync(noticesPath)) {
  fail('Missing THIRD_PARTY_NOTICES.md file.');
} else {
  const noticesText = fs.readFileSync(noticesPath, 'utf8');
  for (const depName of Object.keys(pkg.dependencies ?? {})) {
    if (!noticesText.toLowerCase().includes(depName.toLowerCase())) {
      fail(`THIRD_PARTY_NOTICES.md must credit runtime dependency "${depName}".`);
    }
  }
}

// 4. Audit package-lock.json licenses (strict permissive allow-list, zero copyleft / non-commercial / BSL-business)
const ALLOWED_LICENSES = new Set([
  'MIT',
  'MIT-0',
  'ISC',
  'Apache-2.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  '0BSD',
  'BSL-1.0',
  'Boost Software License',
  'Boost Software License 1.0',
  'Boost Software License - Version 1.0',
  'Unlicense',
  'CC0-1.0',
  'BlueOak-1.0.0',
  'Python-2.0',
  'Zlib',
  'WTFPL',
  'CC-BY-3.0',
  'CC-BY-4.0',
  'Artistic-2.0',
]);

const FORBIDDEN_LICENSE_RE =
  /\b(AGPL|GPL|LGPL|CC-BY-NC|SSPL|BUSL|Business Source License|EUPL|MPL|EPL|CPL|CDDL|OSL|CPAL|RPL|QPL|SLEEPYCAT)\b/i;

function isPermissiveLicenseExpr(expr) {
  if (!expr || typeof expr !== 'string') return false;
  const trimmed = expr.trim().replace(/^\(+|\)+$/g, '').trim();
  if (ALLOWED_LICENSES.has(trimmed)) return true;
  const orBranches = trimmed.split(/\s+OR\s+/i);
  for (const branch of orBranches) {
    const cleanBranch = branch.trim().replace(/^\(+|\)+$/g, '').trim();
    if (FORBIDDEN_LICENSE_RE.test(cleanBranch)) continue;
    if (ALLOWED_LICENSES.has(cleanBranch)) return true;
    const andParts = cleanBranch
      .split(/\s+AND\s+/i)
      .map((p) => p.trim().replace(/^\(+|\)+$/g, ''));
    if (andParts.length > 0 && andParts.every((p) => ALLOWED_LICENSES.has(p))) {
      return true;
    }
  }
  return false;
}

const lockPath = path.join(rootDir, 'package-lock.json');
let auditedPackages = 0;
if (!fs.existsSync(lockPath)) {
  fail('Missing package-lock.json (run npm install first).');
} else {
  const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
  const packages = lock.packages ?? {};
  for (const [pkgKey, meta] of Object.entries(packages)) {
    if (pkgKey === '') continue;
    auditedPackages++;
    if (/(?:^|\/)node_modules\/(?:three|@types\/three)$/.test(pkgKey)) {
      fail(`Forbidden Three.js package found in package-lock.json: "${pkgKey}".`);
    }
    const lic = typeof meta.license === 'string' ? meta.license : '';
    if (!lic) {
      const diskPkgPath = path.join(rootDir, pkgKey, 'package.json');
      let diskLic = '';
      if (fs.existsSync(diskPkgPath)) {
        const diskPkg = JSON.parse(fs.readFileSync(diskPkgPath, 'utf8'));
        diskLic =
          typeof diskPkg.license === 'string'
            ? diskPkg.license
            : typeof diskPkg.license?.type === 'string'
              ? diskPkg.license.type
              : '';
      }
      if (!diskLic || !isPermissiveLicenseExpr(diskLic)) {
        fail(`Disallowed or missing license for "${pkgKey}": "${diskLic || 'UNKNOWN'}"`);
      }
      continue;
    }
    if (!isPermissiveLicenseExpr(lic)) {
      fail(`Disallowed or copyleft license for "${pkgKey}": "${lic}"`);
    }
  }
}

// 5. Scan repository source, docs, configs, and built outputs for leaks & competitor names
//    Note: live demo link `https://svgtostl.org/stl-to-svg` is permitted.
const LEAK_RULES = [
  { label: 'gefeisites', re: /gefeisites/i },
  { label: 'pvuv', re: /pvuv/i },
  { label: 'adblock', re: /adblock/i },
  { label: 'bllli', re: /bllli/i },
  { label: '/Users/', re: /\/Users\// },
  { label: 'SvgToSTL', re: /SvgToSTL/ }, // case-sensitive so https://svgtostl.org/stl-to-svg is permitted
  { label: '@svgtostl', re: /@svgtostl/i },
  { label: '@svg-stl', re: /@svg-stl/i },
  { label: 'svg-stl-studio', re: /svg-stl-studio/i },
  { label: 'ai.svgtostl.org', re: /ai\.svgtostl\.org/i },
  { label: 'bakecad', re: /bakecad/i },
  { label: 'cuttermint', re: /cuttermint/i },
  { label: 'orca', re: /\borca\b/i },
  { label: 'vextrude', re: /vextrude/i },
  { label: 'flip3d', re: /flip3d/i },
  { label: 'imagetostl', re: /imagetostl/i },
  { label: 'convert3d', re: /convert3d/i },
  { label: 'meshcast', re: /meshcast/i },
  { label: 'cookiecad', re: /cookiecad/i },
  { label: 'svg2stl', re: /svg2stl/i },
  { label: 'cuttle', re: /cuttle/i },
  { label: 'meshy', re: /meshy/i },
  { label: 'tripo', re: /tripo/i },
  { label: 'omnvert', re: /omnvert/i },
  { label: 'ur-team', re: /ur-team/i },
  { label: 'open3d.app', re: /open3d\.app/i },
];

const IGNORE_DIRS = new Set(['node_modules', '.git', '.vite', 'coverage']);
const IGNORE_FILES = new Set(['package-lock.json', 'scripts/verify-licenses.mjs']);
const TEXT_EXTS = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.mjs',
  '.cjs',
  '.json',
  '.md',
  '.html',
  '.css',
  '.yml',
  '.yaml',
  '.txt',
  '',
]);

let scannedFiles = 0;

function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (IGNORE_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    const rel = path.relative(rootDir, full).split(path.sep).join('/');
    if (entry.isDirectory()) {
      walk(full);
      continue;
    }
    if (IGNORE_FILES.has(rel)) continue;
    const ext = path.extname(entry.name).toLowerCase();
    if (!TEXT_EXTS.has(ext) && entry.name !== 'LICENSE') continue;
    if (entry.name.endsWith('.map')) continue;

    scannedFiles++;
    const content = fs.readFileSync(full, 'utf8');
    for (const rule of LEAK_RULES) {
      if (rule.re.test(content)) {
        fail(`Leak pattern "${rule.label}" found in ${rel}`);
      }
    }
  }
}

walk(rootDir);

if (errors.length > 0) {
  console.error(`verify:licenses FAILED (${errors.length} issue${errors.length === 1 ? '' : 's'}):`);
  for (const err of errors) {
    console.error(`  - ${err}`);
  }
  process.exit(1);
}

console.log(
  `verify:licenses PASSED — MIT verified, ${auditedPackages} lockfile packages audited (0 copyleft), ${scannedFiles} files scanned (0 leaks).`
);
