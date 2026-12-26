// Scans a built package and refuses anything the platform would reject or that the content rules
// forbid. The rules come from the Toy publishing guide (entry file, suffix whitelist, no source
// maps or build leftovers, no off-platform links, external hosts limited to the approved list) and
// from this project's own red lines (the banned-term list shared with the unit tests).
//
//   pnpm check:package   → scans dist/
//
// `checkPackage` is also what `scripts/build-toy.mjs` runs before zipping.

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { BANNED_TERMS, BANNED_TERMS_LATIN } from '../tools/shared/banned.mjs';

/** The one external request the game makes: the platform's own SDK script. */
export const SDK_URL = 'https://s1.hdslb.com/bfs/seed/toy/app/sdk/toy-sdk.js';

/** URLs that appear in the package but are not network requests. */
const HARMLESS_URLS = new Set([SDK_URL, 'http://www.w3.org/2000/svg']);

/** What this game ships. A subset of the platform's own whitelist; anything else is a mistake. */
const ALLOWED_SUFFIXES = new Set([
  '.html',
  '.css',
  '.js',
  '.json',
  '.webmanifest',
  '.svg',
  '.png',
  '.ico',
  '.jpg',
  '.jpeg',
  '.webp',
  '.woff2',
  '.mp3',
]);
const TEXT_SUFFIXES = new Set([
  '.html',
  '.css',
  '.js',
  '.json',
  '.webmanifest',
  '.svg',
  '.txt',
  '.xml',
  '.md',
]);

/** Project guardrails. The platform's real quota is shown on the publish page and is larger. */
export const LIMITS = { files: 500, indexBytes: 1_000_000, totalBytes: 2_000_000 };

const FORBIDDEN_SEGMENTS = new Set(['node_modules', 'src', '.git', '.DS_Store']);

/** Web-page machinery that has no place in a Toy package: it only says "this is a website". */
const WEB_ONLY_MARKUP = [
  [/<a\b[^>]*target\s*=\s*["']?_blank/i, 'a link that opens a new tab'],
  [/window\.open\s*\(/, 'window.open'],
  [/sourceMappingURL\s*=/, 'a source-map reference'],
  [/<meta\s+property\s*=/i, 'social-card meta tags'],
  [/rel\s*=\s*["']canonical["']/i, 'a canonical link'],
  [/application\/ld\+json/i, 'structured data'],
  [/<meta\s+name\s*=\s*["'](keywords|author)["']/i, 'author or keyword meta tags'],
];

const URL_PATTERN = /https?:\/\/[^\s"'`<>)\\]+/g;
const PROTOCOL_RELATIVE = /["'(]\/\/[a-z0-9-]+(\.[a-z0-9-]+)+\//i;
const INLINE_BASE64 = /data:[a-z/+.-]+;base64,[A-Za-z0-9+/=]+/gi;

function walk(dir, base = dir) {
  const out = [];
  for (const name of readdirSync(dir).sort()) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...walk(path, base));
    else out.push({ path, rel: relative(base, path).split(sep).join('/') });
  }
  return out;
}

const around = (text, at, span = 24) => text.slice(Math.max(0, at - span), at + span).replace(/\s+/g, ' ');

/**
 * Checks the package rooted at `distDir`. Never throws for a bad package — returns
 * `{ ok, problems, stats }`; a missing directory is reported as a problem like any other.
 */
export function checkPackage(distDir) {
  const problems = [];
  const fail = (file, rule, detail) => problems.push({ file, rule, detail });
  const stats = { dir: distDir, files: 0, bytes: 0, gzipBytes: 0, bySuffix: {}, textFiles: 0, urls: [] };

  if (!existsSync(distDir) || !statSync(distDir).isDirectory()) {
    fail(distDir, 'package', 'no build output; run the build first');
    return { ok: false, problems, stats };
  }
  const files = walk(distDir);
  stats.files = files.length;
  if (files.length === 0) fail(distDir, 'package', 'the build output is empty');
  if (files.length > LIMITS.files)
    fail(distDir, 'file count', `${files.length} files, limit ${LIMITS.files}`);

  const index = files.find((file) => file.rel === 'index.html');
  if (index === undefined) fail(distDir, 'entry', 'no index.html at the root of the package');

  for (const file of files) {
    const { path, rel } = file;
    const data = readFileSync(path);
    const bytes = data.length;
    stats.bytes += bytes;
    const dot = rel.lastIndexOf('.');
    const suffix = dot < 0 ? '' : rel.slice(dot).toLowerCase();
    stats.bySuffix[suffix] = (stats.bySuffix[suffix] ?? 0) + 1;

    for (const segment of rel.split('/'))
      if (FORBIDDEN_SEGMENTS.has(segment)) fail(rel, 'build leftover', `"${segment}" must not be packaged`);
    if (suffix === '.map') fail(rel, 'source map', 'source maps embed the full source');
    if (!ALLOWED_SUFFIXES.has(suffix))
      fail(rel, 'file type', suffix === '' ? 'no suffix' : `"${suffix}" is not a shippable file type`);
    if (rel === 'index.html' && bytes > LIMITS.indexBytes)
      fail(rel, 'size', `${bytes} bytes, limit ${LIMITS.indexBytes}`);
    if (!TEXT_SUFFIXES.has(suffix)) continue;

    stats.textFiles += 1;
    const text = data.toString('utf8');

    // External addresses: every host the code names must be on the approved list.
    for (const match of text.match(URL_PATTERN) ?? []) {
      const url = match.replace(/[.,;:]+$/, '');
      if (url === SDK_URL) {
        stats.urls.push(url);
        continue;
      }
      // Anything else allowed is not a request at all (an XML namespace string), so it is not listed.
      if (HARMLESS_URLS.has(url)) continue;
      fail(rel, 'off-platform address', url);
    }
    if (PROTOCOL_RELATIVE.test(text)) fail(rel, 'off-platform address', 'a protocol-relative URL');

    for (const [pattern, what] of WEB_ONLY_MARKUP)
      if (pattern.test(text)) fail(rel, 'web-page machinery', what);

    // The game's own strings, with inline resources blanked so their base64 cannot read as words.
    // In a stylesheet every percentage is a length: `width:100%` is not the claim "100%".
    const scannable = text
      .replace(INLINE_BASE64, '')
      .replace(suffix === '.css' ? /(\d)%/g : /$^/g, '$1')
      .toLowerCase();
    for (const term of BANNED_TERMS) {
      const at = scannable.indexOf(term.toLowerCase());
      if (at >= 0) fail(rel, 'banned term', `"${term}" in: …${around(scannable, at)}…`);
    }
    for (const term of BANNED_TERMS_LATIN) {
      // Bare "http://" is the URL rule's job; here it would only repeat that finding.
      if (term === 'http://') continue;
      const at = scannable.indexOf(term.toLowerCase());
      if (at >= 0) fail(rel, 'banned term', `"${term}" in: …${around(scannable, at)}…`);
    }

    // The entry page may only reference files inside the package, by relative path.
    if (rel === 'index.html') {
      for (const [, attribute, ref] of text.matchAll(/\b(src|href)\s*=\s*["']([^"']+)["']/gi)) {
        if (/^(data:|blob:|#)/i.test(ref) || HARMLESS_URLS.has(ref)) continue;
        if (/^https?:?\/\//i.test(ref) || ref.startsWith('//')) {
          fail(rel, 'off-platform address', `${attribute}="${ref}"`);
          continue;
        }
        if (ref.startsWith('/')) {
          fail(
            rel,
            'absolute path',
            `${attribute}="${ref}" breaks when the package is served under /toy/<name>/`,
          );
          continue;
        }
        const target = resolve(distDir, ref.replace(/[?#].*$/, ''));
        if (!target.startsWith(resolve(distDir) + sep) || !existsSync(target))
          fail(rel, 'missing file', `${attribute}="${ref}"`);
      }
    }
  }

  if (stats.bytes > LIMITS.totalBytes)
    fail(distDir, 'size', `${stats.bytes} bytes, limit ${LIMITS.totalBytes}`);
  return { ok: problems.length === 0, problems, stats };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const distDir = resolve(process.argv[2] ?? 'dist');
  const { ok, problems, stats } = checkPackage(distDir);
  const kb = (n) => `${(n / 1024).toFixed(1)} kB`;
  process.stdout.write(`${stats.dir}: ${stats.files} files, ${kb(stats.bytes)}\n`);
  for (const [suffix, count] of Object.entries(stats.bySuffix).sort())
    process.stdout.write(`  ${suffix || '(none)'} ×${count}\n`);
  if (stats.urls.length > 0)
    process.stdout.write(`  external host: ${[...new Set(stats.urls)].join(', ')}\n`);
  if (ok) {
    process.stdout.write('package check passed\n');
  } else {
    for (const { file, rule, detail } of problems) process.stdout.write(`  ✗ ${file} — ${rule}: ${detail}\n`);
    process.stdout.write(
      `package check failed (${problems.length} problem${problems.length === 1 ? '' : 's'})\n`,
    );
    process.exitCode = 1;
  }
}
