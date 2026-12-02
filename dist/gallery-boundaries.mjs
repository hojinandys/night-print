// Geographic lines use the original relief XY. Each rendered segment belongs
// to one observed triangle; gaps, islands and holes are never joined together.
const OFFSET = .04;
const EPSILON = 1e-10;
const finite = value => typeof value === 'number' && Number.isFinite(value);

function spacing(values) {
  const sorted = [...new Set(values)].sort((a, b) => a - b);
  let step = Infinity;
  for (let i = 1; i < sorted.length; i++) step = Math.min(step, sorted[i] - sorted[i - 1]);
  return step;
}

function barycentric(triangle, x, y) {
  const { ax, ay, bx, by, cx, cy, determinant } = triangle;
  const a = ((by - cy) * (x - cx) + (cx - bx) * (y - cy)) / determinant;
  const b = ((cy - ay) * (x - cx) + (ax - cx) * (y - cy)) / determinant;
  return [a, b, 1 - a - b];
}

function triangleInterval(triangle, a, b) {
  const from = barycentric(triangle, a[0], a[1]), to = barycentric(triangle, b[0], b[1]);
  let low = 0, high = 1;
  for (let i = 0; i < 3; i++) {
    const difference = to[i] - from[i];
    if (Math.abs(difference) < EPSILON) {
      if (from[i] < -EPSILON) return null;
    } else if (difference > 0) low = Math.max(low, -from[i] / difference);
    else high = Math.min(high, -from[i] / difference);
  }
  return high - low > EPSILON ? { low, high, triangle } : null;
}

function createSampler(base, snapshot) {
  if (!base?.xy?.length || base.xy.length % 2 || !snapshot?.positions || !snapshot.indices?.length || snapshot.indices.length % 3) return null;
  const count = base.xy.length / 2;
  if (snapshot.positions.length !== count * 3 || snapshot.observed?.length !== count) return null;
  const xs = [], ys = [], sourceXY = new Float32Array(count * 2);
  for (let i = 0; i < count; i++) {
    const x = base.xy[i * 2], y = base.xy[i * 2 + 1];
    if (!finite(x) || !finite(y) || Math.fround(x) !== snapshot.positions[i * 3] || Math.fround(y) !== snapshot.positions[i * 3 + 1]) return null;
    xs.push(x); ys.push(y); sourceXY[i * 2] = x; sourceXY[i * 2 + 1] = y;
  }
  const step = Math.min(spacing(xs), spacing(ys));
  if (!(step > 0) || !Number.isFinite(step)) return null;
  const minX = Math.min(...new Set(xs)), minY = Math.min(...new Set(ys)), cells = new Map(), triangles = [];
  const cell = (value, origin) => Math.floor((value - origin) / step);
  for (let i = 0; i < snapshot.indices.length; i += 3) {
    const indices = Array.from(snapshot.indices.slice(i, i + 3));
    if (new Set(indices).size !== 3 || indices.some(index => !Number.isSafeInteger(index) || index < 0 || index >= count || snapshot.observed[index] !== 1 || !finite(snapshot.positions[index * 3 + 2]))) return null;
    const [a, b, c] = indices;
    const triangle = { indices, ax: snapshot.positions[a * 3], ay: snapshot.positions[a * 3 + 1], bx: snapshot.positions[b * 3], by: snapshot.positions[b * 3 + 1], cx: snapshot.positions[c * 3], cy: snapshot.positions[c * 3 + 1] };
    triangle.determinant = (triangle.by - triangle.cy) * (triangle.ax - triangle.cx) + (triangle.cx - triangle.bx) * (triangle.ay - triangle.cy);
    if (Math.abs(triangle.determinant) < 1e-14 || !finite(triangle.determinant)) return null;
    const left = cell(Math.min(triangle.ax, triangle.bx, triangle.cx), minX), right = cell(Math.max(triangle.ax, triangle.bx, triangle.cx), minX);
    const bottom = cell(Math.min(triangle.ay, triangle.by, triangle.cy), minY), top = cell(Math.max(triangle.ay, triangle.by, triangle.cy), minY);
    if ((right - left + 1) * (top - bottom + 1) > 100000) return null;
    const id = triangles.push(triangle) - 1;
    for (let x = left; x <= right; x++) for (let y = bottom; y <= top; y++) {
      const key = `${x}/${y}`;
      if (!cells.has(key)) cells.set(key, []);
      cells.get(key).push(id);
    }
  }
  return {
    count, sourceXY, step,
    segments(a, b) {
      const ids = new Set();
      // The one-cell margin includes an exact grid-edge line on either side.
      const left = cell(Math.min(a[0], b[0]), minX) - 1, right = cell(Math.max(a[0], b[0]), minX) + 1;
      const bottom = cell(Math.min(a[1], b[1]), minY) - 1, top = cell(Math.max(a[1], b[1]), minY) + 1;
      for (let x = left; x <= right; x++) for (let y = bottom; y <= top; y++) for (const id of cells.get(`${x}/${y}`) || []) ids.add(id);
      const pieces = [];
      for (const id of ids) { const interval = triangleInterval(triangles[id], a, b); if (interval) pieces.push(interval); }
      pieces.sort((p, q) => p.low - q.low || p.high - q.high);
      return pieces;
    },
  };
}

/**
 * Prepare once for an observed triangle topology. Source polygons are
 * interaction.districts[].polygons = [{outer, holes}], in
 * original_relief_world_xy. Returned positions are ready for THREE.LineSegments.
 * The owner must hide/reprepare these lines when observation indices change.
 * Invalid surface/coordinate metadata returns null; absent polygons yield [] .
 */
export function prepareDistrictBoundaries(base, snapshot, interaction) {
  if (interaction?.coordinates?.system !== 'original_relief_world_xy' || !Array.isArray(interaction.districts)) return null;
  const sampler = createSampler(base, snapshot); if (!sampler) return null;
  const prepared = { districts: [], vertexCount: sampler.count, sourceXY: sampler.sourceXY, step: sampler.step, maxSegmentLength: sampler.step / 2, offset: OFFSET };
  const usedIds = new Set();
  for (const district of interaction.districts) {
    if (!district || !['string', 'number'].includes(typeof district.id) || typeof district.name !== 'string' || !Array.isArray(district.polygons)) continue;
    const id = String(district.id); if (usedIds.has(id)) return null; usedIds.add(id);
    const xy = [], vertices = [], weights = [];
    const append = (triangle, x, y) => {
      const w = barycentric(triangle, x, y).map(value => Math.max(0, value)), total = w[0] + w[1] + w[2];
      xy.push(x, y); vertices.push(...triangle.indices); weights.push(...w.map(value => value / total));
    };
    for (const polygon of district.polygons) {
      const rings = [polygon?.outer, ...(Array.isArray(polygon?.holes) ? polygon.holes : [])];
      for (const ring of rings) {
        // Do not filter individual bad points: that could bridge a missing edge.
        if (!Array.isArray(ring) || ring.length < 2 || ring.some(point => !Array.isArray(point) || point.length < 2 || !finite(point[0]) || !finite(point[1]))) continue;
        for (let i = 1; i < ring.length; i++) {
          const start = ring[i - 1], end = ring[i], length = Math.hypot(end[0] - start[0], end[1] - start[1]);
          const parts = Math.ceil(length / prepared.maxSegmentLength); if (!Number.isSafeInteger(parts) || parts > 1000000) return null;
          for (let part = 0; part < parts; part++) {
            const at = fraction => [start[0] + (end[0] - start[0]) * fraction, start[1] + (end[1] - start[1]) * fraction];
            const a = at(part / parts), b = at((part + 1) / parts);
            let covered = 0;
            for (const piece of sampler.segments(a, b)) {
              const low = Math.max(piece.low, covered), high = piece.high;
              if (high - low <= EPSILON) continue;
              append(piece.triangle, a[0] + (b[0] - a[0]) * low, a[1] + (b[1] - a[1]) * low);
              append(piece.triangle, a[0] + (b[0] - a[0]) * high, a[1] + (b[1] - a[1]) * high);
              covered = high;
            }
          }
        }
      }
    }
    const positions = new Float32Array(xy.length / 2 * 3);
    for (let i = 0; i < xy.length / 2; i++) { positions[i * 3] = xy[i * 2]; positions[i * 3 + 1] = xy[i * 2 + 1]; }
    prepared.districts.push({ id, name: district.name, positions, sourceXY: new Float64Array(xy), vertexIndices: new Uint32Array(vertices), weights: new Float64Array(weights), segmentCount: xy.length / 4 });
  }
  return updateDistrictBoundaries(prepared, snapshot.positions);
}

/** Reuse cached triangle weights each frame. Only the output Z slots change. */
export function updateDistrictBoundaries(prepared, currentPositions) {
  if (!prepared || currentPositions?.length !== prepared.vertexCount * 3) return null;
  // Validate before writing so a bad observation cannot partially update a line.
  for (const district of prepared.districts) for (const index of district.vertexIndices) {
    if (!finite(currentPositions[index * 3 + 2]) || currentPositions[index * 3] !== prepared.sourceXY[index * 2] || currentPositions[index * 3 + 1] !== prepared.sourceXY[index * 2 + 1]) return null;
  }
  for (const district of prepared.districts) for (let i = 0; i < district.positions.length / 3; i++) {
    const offset = i * 3;
    district.positions[offset + 2] = district.weights[offset] * currentPositions[district.vertexIndices[offset] * 3 + 2] + district.weights[offset + 1] * currentPositions[district.vertexIndices[offset + 1] * 3 + 2] + district.weights[offset + 2] * currentPositions[district.vertexIndices[offset + 2] * 3 + 2] + prepared.offset;
  }
  return prepared;
}
