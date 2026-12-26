// Builds the Bilibili Toy package: the production bundle, the package check, then a ZIP with
// index.html at its root — the layout the publish console takes as it is.
//
//   pnpm build:toy   → tsc --noEmit, then this script
//
// Output: release/pick-fortune-<version>.zip (ignored by git). The archive is read back and every
// entry is compared with the file it was made from, so a corrupt ZIP never gets as far as upload.

import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { build } from 'vite';
import { checkPackage } from './check-package.mjs';
import { readZip, writeZip } from '../tools/shared/zip.mjs';

const ROOT = resolve(import.meta.dirname, '..');
const DIST = join(ROOT, 'dist');
const RELEASE = join(ROOT, 'release');

const sha256 = (data) => createHash('sha256').update(data).digest('hex');
const kb = (n) => `${(n / 1024).toFixed(1)} kB`;

/** Every file under `dir`, deepest-last paths normalised to forward slashes. */
function collect(dir, base = dir) {
  const out = [];
  for (const name of readdirSync(dir).sort()) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...collect(path, base));
    else out.push({ rel: relative(base, path).split('\\').join('/'), path });
  }
  return out;
}

async function main() {
  await build({ root: ROOT, logLevel: 'warn' });

  const { ok, problems, stats } = checkPackage(DIST);
  for (const { file, rule, detail } of problems) process.stdout.write(`✗ ${file} — ${rule}: ${detail}\n`);
  if (!ok) {
    process.stdout.write(
      `package check failed (${problems.length} problem${problems.length === 1 ? '' : 's'}); nothing was packaged\n`,
    );
    process.exitCode = 1;
    return;
  }

  const { version } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  const files = collect(DIST).map((file) => ({ name: file.rel, data: readFileSync(file.path) }));
  const archive = writeZip(files);

  rmSync(RELEASE, { recursive: true, force: true });
  mkdirSync(RELEASE, { recursive: true });
  const zipPath = join(RELEASE, `pick-fortune-${version}.zip`);
  writeFileSync(zipPath, archive);

  // Read the archive back exactly as an unzip tool would, and compare it with the build.
  const entries = readZip(readFileSync(zipPath));
  const mismatches = files.filter((file, i) => {
    const entry = entries[i];
    return entry === undefined || entry.name !== file.name || sha256(entry.data) !== sha256(file.data);
  });
  if (entries.length !== files.length || mismatches.length > 0) {
    process.stdout.write(`archive does not read back as written (${mismatches.length} mismatched entries)\n`);
    process.exitCode = 1;
    return;
  }

  process.stdout.write(`Toy package ${version}: ${stats.files} files, ${kb(stats.bytes)} unpacked\n`);
  for (const file of files) process.stdout.write(`  ${kb(file.data.length).padStart(10)}  ${file.name}\n`);
  process.stdout.write(
    `  ${kb(archive.length).padStart(10)}  ${relative(ROOT, zipPath).split('\\').join('/')}\n`,
  );
  process.stdout.write(`  sha256 ${sha256(archive)}\n`);
  process.stdout.write(
    `Package check passed: entry file at the root, allowed file types only, no source maps, no off-platform addresses, no banned terms.\n`,
  );
}

main().catch((error) => {
  process.stderr.write(`${error.stack ?? error}\n`);
  process.exitCode = 1;
});
