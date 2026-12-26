/** Type surface of `check-package.mjs` for the TypeScript tests that import it. */
export interface PackageProblem {
  file: string;
  rule: string;
  detail: string;
}
export interface PackageReport {
  ok: boolean;
  problems: PackageProblem[];
  stats: {
    dir: string;
    files: number;
    bytes: number;
    gzipBytes: number;
    bySuffix: Record<string, number>;
    textFiles: number;
    urls: string[];
  };
}
export const SDK_URL: string;
export const LIMITS: { files: number; indexBytes: number; totalBytes: number };
export function checkPackage(distDir: string): PackageReport;
