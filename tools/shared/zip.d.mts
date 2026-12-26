/** Type surface of `zip.mjs` for the TypeScript tests that import it. */
export function crc32(buf: Uint8Array): number;
export function writeZip(entries: { name: string; data: Buffer | string }[]): Buffer;
export function readZip(buf: Uint8Array): { name: string; data: Buffer }[];
