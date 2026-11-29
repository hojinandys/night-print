// Choose only original neighbouring vertices. Sampling changes which short
// runs are drawn, never joins disconnected contours or shortcuts a curve.
export function selectTraceSegments(points, lengths, budget = 4200) {
  if (!points || !lengths || points.length % 3 || !Number.isFinite(budget) || budget <= 0) return [];
  budget = Math.floor(budget);
  if (!budget) return [];
  for (const value of points) if (!Number.isFinite(value)) return [];
  let totalPoints = 0;
  for (const count of lengths) {
    if (!Number.isInteger(count) || count < 1) return [];
    totalPoints += count;
  }
  if (totalPoints * 3 !== points.length) return [];

  const spans = [];
  let cursor = 0, curve = 0;
  const priority = (index) => {
    let h = (index + 1) | 0;
    h = Math.imul(h ^ (h >>> 16), 0x45d9f3b);
    h = Math.imul(h ^ (h >>> 16), 0x45d9f3b);
    return (h ^ (h >>> 16)) >>> 0;
  };
  for (const count of lengths) {
    const cumulative = new Float64Array(count);
    for (let i = 1; i < count; i++) {
      const a = (cursor + i - 1) * 3, b = (cursor + i) * 3;
      cumulative[i] = cumulative[i - 1] + Math.hypot(points[b] - points[a], points[b + 1] - points[a + 1], points[b + 2] - points[a + 2]);
    }
    const length = cumulative[count - 1];
    if (length > 0 && Number.isFinite(length)) {
      let offset = 0;
      while (offset < count - 1) {
        const remaining = count - 1 - offset;
        // Keep a small final tail attached instead of creating isolated dots.
        const size = remaining < 32 ? remaining : 24;
        spans.push({ cursor, curve, offset, size, cumulative, length, priority: priority(spans.length) });
        offset += size;
      }
    }
    cursor += count; curve++;
  }
  // A stable spread of whole runs avoids a bias towards the first contour
  // levels. At most one final run (31 segments) exceeds the requested budget.
  spans.sort((a, b) => a.priority - b.priority || a.cursor - b.cursor || a.offset - b.offset);
  const chosen = [];
  let used = 0;
  for (const span of spans) {
    if (used >= budget) break;
    chosen.push(span); used += span.size;
  }
  chosen.sort((a, b) => a.cursor - b.cursor || a.offset - b.offset);
  const result = [];
  for (const span of chosen) {
    for (let i = span.offset; i < span.offset + span.size; i++) {
      const a = span.cursor + i, b = a + 1;
      if (!(span.cumulative[i + 1] > span.cumulative[i])) continue;
      const phase = (span.cumulative[i] + span.cumulative[i + 1]) / (2 * span.length);
      result.push({ a, b, phase });
    }
  }
  return result;
}

// Reveal/erase only the amount that changes. Existing retained light does not
// restart each year. This stagger is an artistic stroke, not event timing.
export function traceFlow(a, b, phase, t, out = {}) {
  a = Number.isFinite(a) ? Math.max(0, a) : 0;
  b = Number.isFinite(b) ? Math.max(0, b) : a;
  phase = Number.isFinite(phase) ? Math.max(0, Math.min(1, phase)) : .5;
  t = Number.isFinite(t) ? Math.max(0, Math.min(1, t)) : 0;
  const direction = Math.sign(b - a);
  out.direction = direction;
  if (!direction || t === 0 || t === 1) {
    out.amount = t === 1 ? b : a;
    out.edge = 0;
    return out;
  }
  const start = .30 * (direction < 0 ? 1 - phase : phase);
  const u = Math.max(0, Math.min(1, (t - start) / .70));
  const changedFraction = Math.abs(b - a) / Math.max(a, b);
  // The viewer already eases the shared transition clock; keep this local
  // progress linear so the stroke does not accelerate twice in the middle.
  out.amount = a + (b - a) * u;
  out.edge = 4 * u * (1 - u) * changedFraction;
  return out;
}
