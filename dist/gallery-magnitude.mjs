const finite = value => typeof value === 'number' && Number.isFinite(value);
const vector = value => Array.isArray(value) || (ArrayBuffer.isView(value) && !(value instanceof DataView));
const INVERSE_HEIGHT_SCALE = Math.log(101) / 2.8;
const MINIMUM = .5, MAXIMUM = 10;
const LOW = Math.asinh(MINIMUM), SPAN = Math.asinh(MAXIMUM) - LOW;

/**
 * Recover the display-grid radiance of two ACTUAL observation endpoints from
 * their common absolute-height mapping: z = 2.8 * log1p(R) / log(101).
 * These are spatially interpolated radiances, not additional 500 m observations.
 * Invert each vertex before interpolating its signed change for display; inverse
 * interpolation of heights inside a triangle would introduce a nonlinear bias.
 * Never use these vertices to calculate district means or area percentages.
 * Fresh arrays preserve every source buffer; missing vertices have no change.
 */
export function radianceReading(motion) {
  const count = motion?.count;
  if (motion?.compatible !== true || !Number.isSafeInteger(count) || count <= 0) return null;
  const from = motion.from, to = motion.to;
  const arrays = [from?.z, to?.z, from?.observed, to?.observed, motion.observed];
  if (arrays.some(array => !vector(array) || array.length !== count)) return null;
  const gain = new Float32Array(count), loss = new Float32Array(count);
  let observedCount = 0;
  for (let i = 0; i < count; i++) {
    const observed = motion.observed[i];
    if ((observed !== 0 && observed !== 1) || from.observed[i] !== observed || to.observed[i] !== observed) return null;
    if (!observed) continue;
    observedCount++;
    if (!finite(from.z[i]) || !finite(to.z[i]) || from.z[i] < 0 || to.z[i] < 0) return null;
    const previous = Math.expm1(from.z[i] * INVERSE_HEIGHT_SCALE), current = Math.expm1(to.z[i] * INVERSE_HEIGHT_SCALE);
    const delta = current - previous;
    if (![previous, current, delta, Math.fround(delta)].every(finite)) return null;
    gain[i] = Math.max(0, delta); loss[i] = Math.max(0, -delta);
  }
  return observedCount ? { gain, loss } : null;
}

/**
 * One symmetric radiance-difference scale for all cities and observation pairs.
 * Legend ticks: ±0.5, ±1, ±2, ±5, ±10 nW/cm²/sr. Values of 0.5 or less are
 * visually neutral; values of 10 or more use the maximum color strength.
 * This display threshold is a reading aid, not statistical significance.
 * Invalid input produces no color emphasis and never a synthetic measurement.
 */
export function magnitudeStrength(delta) {
  if (!finite(delta)) return 0;
  const amount = Math.abs(delta);
  if (amount <= MINIMUM) return 0;
  if (amount >= MAXIMUM) return 1;
  return (Math.asinh(amount) - LOW) / SPAN;
}

/**
 * Read the exact stored area-weighted comparison for two actual observations.
 * `from` / `to` are source means and `delta` is source mean_change, in radiance
 * units. lower/small/higher are common-observed-area shares at threshold 0.5:
 * delta < -0.5, |delta| <= 0.5, delta > +0.5. They never come from the mesh.
 * No fallback to strict-sign shares, first-year changes or another year pair.
 */
export function pairSummary(interaction, fromYear, toYear) {
  if (!Array.isArray(interaction?.comparisons) || !Number.isSafeInteger(fromYear) || !Number.isSafeInteger(toYear)) return null;
  const matches = interaction.comparisons.filter(entry => entry?.from === fromYear && entry?.to === toYear);
  if (matches.length !== 1) return null;
  const entry = matches[0], from = entry.from_mean, to = entry.to_mean;
  const delta = entry.mean_change, percent = entry.percent_change;
  const lower = entry.decrease_beyond_pct?.['0.5'], small = entry.small_change_area_pct?.['0.5'], higher = entry.increase_beyond_pct?.['0.5'];
  if (![from, to, delta, lower, small, higher].every(finite) || from < 0 || to < 0 ||
      (percent !== null && !finite(percent)) || [lower, small, higher].some(value => value < 0 || value > 100) ||
      Math.abs(lower + small + higher - 100) > 1e-5 || Math.abs(delta - (to - from)) > 1e-7) return null;
  if ((from === 0 && percent !== null) || (from !== 0 && percent === null)) return null;
  return { from, to, delta, percent, lower, small, higher };
}
