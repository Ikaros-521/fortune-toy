import { afterAll, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { crc32, readZip, writeZip } from '../tools/shared/zip.mjs';
import { checkPackage, LIMITS, SDK_URL } from '../scripts/check-package.mjs';

/** A throwaway package directory, removed after the test. */
function packageDir(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'pf-pkg-'));
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(join(dir, rel, '..'), { recursive: true });
    writeFileSync(join(dir, rel), text);
  }
  return dir;
}

const CLEAN = {
  'index.html': `<!doctype html><html lang="zh-CN"><head><title>选牌</title>
    <link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'/%3E">
    <link rel="stylesheet" href="./assets/a.css"><script type="module" src="./assets/a.js"></script></head>
    <body><div id="app"></div></body></html>`,
  'assets/a.js': `"use strict";const s="https://s1.hdslb.com/bfs/seed/toy/app/sdk/toy-sdk.js";const ns="http://www.w3.org/2000/svg";export{};`,
  'assets/a.css': `html{line-height:1.5;-webkit-text-size-adjust:100%}.a{width:100%}`,
};

describe('zip: the package writer', () => {
  const entries = [
    { name: 'index.html', data: '<!doctype html><title>选牌</title>' },
    { name: 'assets/牌册-日本語.bin', data: Buffer.from([0, 1, 2, 255, 254, 0, 0, 0, 7]) },
    { name: 'assets/big.js', data: Buffer.from('const x=1;\n'.repeat(4000)) },
  ];

  it('round-trips every entry byte for byte, names included', () => {
    const back = readZip(writeZip(entries));
    expect(back.map((e) => e.name)).toEqual(entries.map((e) => e.name));
    entries.forEach((entry, i) =>
      expect(Buffer.from(back[i]!.data).equals(Buffer.from(entry.data))).toBe(true),
    );
  });

  it('produces the standard signatures and a record count an unzip tool reads', () => {
    const zip = writeZip(entries);
    expect(zip.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]))).toBe(true);
    const end = zip.length - 22;
    expect(zip.readUInt32LE(end)).toBe(0x06054b50);
    expect(zip.readUInt16LE(end + 10)).toBe(entries.length);
    expect(zip.readUInt32LE(end + 16)).toBeLessThan(zip.length);
  });

  it('compresses what compresses', () => {
    const zip = writeZip(entries);
    expect(readZip(zip)[2]!.data.length).toBe(entries[2]!.data.length);
    // The repeated source is far smaller inside the archive than outside it. Its local header is
    // found by its name, which starts 30 bytes in: packed size sits 12 bytes before it, raw size 8.
    const nameAt = zip.indexOf(Buffer.from('assets/big.js'));
    expect(zip.readUInt32LE(nameAt - 8)).toBe((entries[2]!.data as Buffer).length);
    expect(zip.readUInt32LE(nameAt - 12)).toBeLessThan(zip.readUInt32LE(nameAt - 8) / 4);
  });

  it('is deterministic: the same entries give the same bytes', () => {
    expect(writeZip(entries).equals(writeZip(entries))).toBe(true);
  });

  it('a flipped byte is caught as a checksum mismatch, not silently unpacked', () => {
    const zip = Buffer.from(writeZip(entries));
    // The payload of the first entry starts after its 30-byte header and 10-byte name.
    const byte = 30 + 'index.html'.length + 3;
    zip[byte] = (zip[byte] ?? 0) ^ 0xff;
    expect(() => readZip(zip)).toThrow(/checksum|expected/);
  });

  it('crc32 agrees with the standard test vector', () => {
    expect(crc32(Buffer.from('123456789'))).toBe(0xcbf43926);
    expect(crc32(Buffer.alloc(0))).toBe(0);
  });

  it('deflated entries inflate with the platform zlib', () => {
    // Cross-check against the tool Node itself ships: the stored stream must be a raw deflate.
    const zip = writeZip([{ name: 'x', data: Buffer.from('abcabcabc'.repeat(50)) }]);
    const packedSize = zip.readUInt32LE(18);
    const packed = zip.subarray(30 + 1, 30 + 1 + packedSize);
    expect(
      Buffer.from(deflateRawSync(Buffer.from('abcabcabc'.repeat(50)), { level: 9 })).equals(packed),
    ).toBe(true);
  });
});

describe('check-package: what may go into a Toy package', () => {
  const made: string[] = [];
  /** Every rule a package breaks, each named once. */
  const rulesOf = (dir: string): string[] => [...new Set(checkPackage(dir).problems.map((p) => p.rule))];
  const clean = (): Record<string, string> => JSON.parse(JSON.stringify(CLEAN));
  const make = (files: Record<string, string>): string => {
    const dir = packageDir(files);
    made.push(dir);
    return dir;
  };
  afterAll(() => {
    for (const dir of made) rmSync(dir, { recursive: true, force: true });
  });

  it('passes a package built the way the platform asks', () => {
    const report = checkPackage(make(clean()));
    expect(report.problems).toEqual([]);
    expect(report.ok).toBe(true);
    expect([report.stats.files, report.stats.textFiles]).toEqual([3, 3]);
    expect(report.stats.urls).toEqual([SDK_URL]);
  });

  it('needs an index.html at the root', () => {
    const files = clean();
    delete files['index.html'];
    expect(rulesOf(make(files))).toContain('entry');
    expect(rulesOf(make({ 'deep/index.html': '<html></html>' }))).toContain('entry');
    expect(checkPackage(join(tmpdir(), 'pf-does-not-exist')).problems.map((p) => p.rule)).toEqual([
      'package',
    ]);
  });

  it('refuses source maps, source folders and file types the platform filters out', () => {
    expect(rulesOf(make({ ...clean(), 'assets/a.js.map': '{"version":3}' }))).toContain('source map');
    expect(rulesOf(make({ ...clean(), 'src/main.ts': 'export {};' }))).toEqual(
      expect.arrayContaining(['build leftover', 'file type']),
    );
    expect(rulesOf(make({ ...clean(), 'assets/data.bin': 'x' }))).toContain('file type');
    expect(rulesOf(make({ ...clean(), LICENSE: 'x' }))).toContain('file type');
    expect(rulesOf(make({ ...clean(), 'assets/b.js': '//# sourceMappingURL=b.js.map' }))).toContain(
      'web-page machinery',
    );
  });

  it('refuses the web-page machinery a Toy package must not carry', () => {
    const cases: [string, string][] = [
      ['<a href="x" target="_blank">x</a>', 'new tab'],
      ['<a target=_blank href="x">x</a>', 'new tab'],
      ['window.open("x")', 'window.open'],
      ['<meta property="og:title" content="x">', 'social-card'],
      ['<link rel="canonical" href="x">', 'canonical'],
      ['<script type="application/ld+json">{}</script>', 'structured data'],
      ['<meta name="keywords" content="x">', 'keyword'],
      ['<meta name="author" content="x">', 'author'],
    ];
    for (const [markup, what] of cases) {
      const problems = checkPackage(
        make({ ...clean(), 'index.html': `${CLEAN['index.html']}${markup}` }),
      ).problems;
      expect(
        problems.some((p) => p.rule === 'web-page machinery' && p.detail.includes(what)),
        markup,
      ).toBe(true);
    }
  });

  it('allows exactly one external address — the SDK — and nothing protocol-relative', () => {
    const files = clean();
    files['assets/a.js'] = `const sdk="${SDK_URL}";const ns="http://www.w3.org/2000/svg";`;
    const ok = checkPackage(make(files));
    expect(ok.problems).toEqual([]);
    expect(ok.stats.urls).toEqual([SDK_URL]);
    for (const url of [
      'https://example.com/app.js',
      'https://cdn.jsdelivr.net/npm/x.js',
      'https://ikaros-521.github.io/x/',
      'http://example.com',
    ]) {
      const bad = clean();
      bad['assets/a.js'] = `load("${url}");`;
      // A github address also trips the off-platform-promotion term; every other one breaks
      // exactly the one rule.
      expect(rulesOf(make(bad))).toEqual(
        url.includes('github') ? ['off-platform address', 'banned term'] : ['off-platform address'],
      );
      // Named from the entry page, the same address is caught twice over: as a URL and as a
      // script source. (A github address also trips the off-platform-promotion term.)
      expect(
        rulesOf(make({ ...clean(), 'index.html': `<script src="${url}"></script>` })).filter(
          (rule) => rule === 'off-platform address',
        ),
      ).toEqual(['off-platform address']);
    }
    const relative = clean();
    relative['assets/a.js'] = 'load("//cdn.example.com/x.js");';
    expect(rulesOf(make(relative))).toEqual(['off-platform address']);
  });

  it('refuses banned terms in shipped text, but not lengths or base64 noise', () => {
    const fortune = clean();
    fortune['assets/a.js'] = 'const s="来算命吧";';
    const problems = checkPackage(make(fortune)).problems;
    expect(problems.map((p) => p.rule)).toEqual(['banned term']);
    expect(problems[0]!.detail).toContain('算命');

    expect(rulesOf(make({ ...clean(), 'assets/a.js': 'const s="号称100%准确";' }))).toContain('banned term');
    expect(rulesOf(make({ ...clean(), 'assets/a.js': 'const s="First place!";' }))).not.toContain(
      'banned term',
    );
    // A stylesheet percentage is a length, and an inline image is not words.
    expect(checkPackage(make({ ...clean(), 'assets/a.css': '.a{width:100%;height:50%}' })).ok).toBe(true);
    expect(
      checkPackage(
        make({ ...clean(), 'assets/a.js': `const img="data:image/png;base64,${'ZGVhZA=='.repeat(3)}";` }),
      ).ok,
    ).toBe(true);
  });

  it('the entry page references only files inside the package, by relative path', () => {
    const page = (ref: string): string => CLEAN['index.html']!.replace('./assets/a.css', ref);
    expect(checkPackage(make({ ...clean(), 'index.html': page('assets/a.css') })).ok).toBe(true);
    expect(checkPackage(make({ ...clean(), 'index.html': page('./assets/a.css?v=2#x') })).ok).toBe(true);
    const absolute = make({ ...clean(), 'index.html': page('/assets/a.css') });
    expect(rulesOf(absolute)).toEqual(['absolute path']);
    expect(rulesOf(make({ ...clean(), 'index.html': page('./assets/missing.css') }))).toEqual([
      'missing file',
    ]);
    expect(rulesOf(make({ ...clean(), 'index.html': page('../outside.css') }))).toEqual(['missing file']);
  });

  it('the limits are what the README states', () => {
    expect(LIMITS).toEqual({ files: 500, indexBytes: 1_000_000, totalBytes: 2_000_000 });
    const big = make({ ...clean(), 'index.html': `${CLEAN['index.html']}${' '.repeat(LIMITS.indexBytes)}` });
    expect(rulesOf(big)).toEqual(['size']);
  });
});
