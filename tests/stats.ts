/** Shared test helpers for the statistical assertions: chi-square, and its own quantiles. */

/** Pearson's chi-square of observed counts against equal expectation. */
export function chiSquare(counts: readonly number[]): number {
  const expected = counts.reduce((a, b) => a + b, 0) / counts.length;
  return counts.reduce((sum, c) => sum + ((c - expected) * (c - expected)) / expected, 0);
}

/** ln Γ(x) for x > 0, Lanczos approximation (g = 7, n = 9). */
function logGamma(x: number): number {
  // The published coefficients, each written as the nearest double it rounds to.
  const c = [
    76.18009172947146, -86.50532032941678, 24.01409824083091, -1.231739572450155, 0.1208650973866179e-2,
    -0.5395239384953e-5,
  ];
  let y = x;
  let t = x + 5.5;
  t -= (x + 0.5) * Math.log(t);
  let ser = 1.000000000190015;
  for (const coefficient of c) ser += coefficient / ++y;
  return -t + Math.log((2.5066282746310007 * ser) / x);
}

/** The regularised lower incomplete gamma P(a, x): series below a + 1, Lentz's fraction above. */
function gammaP(a: number, x: number): number {
  const logTerm = -x + a * Math.log(x) - logGamma(a);
  if (x < a + 1) {
    let ap = a;
    let sum = 1 / a;
    let del = sum;
    for (let n = 0; n < 500; n++) {
      ap += 1;
      del *= x / ap;
      sum += del;
      if (Math.abs(del) < Math.abs(sum) * 1e-15) break;
    }
    return sum * Math.exp(logTerm);
  }
  let b = x + 1 - a;
  let c = 1e300;
  let d = 1 / b;
  let h = d;
  for (let i = 1; i <= 500; i++) {
    const an = -i * (i - a);
    b += 2;
    d = an * d + b;
    if (Math.abs(d) < 1e-300) d = 1e-300;
    c = b + an / c;
    if (Math.abs(c) < 1e-300) c = 1e-300;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < 1e-15) break;
  }
  return 1 - Math.exp(logTerm) * h;
}

/**
 * The value a chi-square variable with `df` degrees of freedom exceeds with probability `1 - p`.
 * Solved by bisection on the distribution function; the result is checked against published
 * critical values in `tests/rng.test.ts`.
 */
export function chiSquareQuantile(p: number, df: number): number {
  const half = df / 2;
  let low = 0;
  let high = Math.max(df * 10, 100);
  for (let i = 0; i < 200; i++) {
    const mid = (low + high) / 2;
    if (gammaP(half, mid / 2) < p) low = mid;
    else high = mid;
  }
  return (low + high) / 2;
}

/** Largest accepted chi-square for `bins` equal-probability bins: the 99.9th percentile, rounded up to 0.1. */
export function chiSquareLimit(bins: number): number {
  return Math.ceil(chiSquareQuantile(0.999, bins - 1) * 10) / 10;
}
