/** Type surface of `sim-report.mjs` for the TypeScript tests that import it. */
export interface SimResult {
  n: number;
  tiers: Record<string, number>;
  hits: number[];
  firstPosition: number[];
  picked: number[];
  aspectSum: Record<string, number>;
  scoreSum: number;
  scoreSq: number;
  min: number;
  max: number;
  variety: { tiers: number; span: number }[];
  luckySizeBad: number;
  triples: number;
}
export function simulate(core: unknown, n: number, seed?: string): SimResult;
export function closedFormHits(): number[];
export function formatReport(r: SimResult): string;
