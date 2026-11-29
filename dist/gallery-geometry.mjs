// A contour is an observed line, not a bridge to another year or another
// contour. The renderer supplies each year's separate temporal placement.
const sequence = value => Array.isArray(value) || (ArrayBuffer.isView(value) && !(value instanceof DataView));

export function buildContourRibbons(frame, options = {}) {
  if (!options || typeof options !== 'object') return null;
  const { step = .22, width = .025, depth = .025, heightScale = .55 } = options;
  if (![step, width, depth, heightScale].every(value => Number.isFinite(value) && value > 0)) return null;
  const { p, n, levels } = frame || {};
  if (![p, n, levels].every(sequence) || p.length % 3 || n.length !== levels.length) return null;
  let count = 0;
  for (const size of n) {
    if (!Number.isSafeInteger(size) || size < 1) return null;
    count += size;
  }
  if (!Number.isSafeInteger(count) || count * 3 !== p.length) return null;
  for (const value of p) if (!Number.isFinite(value) || !Number.isFinite(Math.fround(value))) return null;
  // A change-mode packet cannot silently masquerade as an absolute sculpture.
  for (const level of levels) if (!Number.isFinite(level) || level < 0) return null;

  const selected = [];
  let pointStart = 0, vertexCount = 0, segmentLimit = 0, capLimit = 0;
  for (let curve = 0; curve < n.length; curve++) {
    const size = n[curve], ratio = levels[curve] / step;
    if (size >= 3 && Number.isFinite(ratio) && Math.abs(ratio - Math.round(ratio)) < 1e-4) {
      const directions = new Float64Array((size - 1) * 2);
      let firstDirection = -1, lastDirection = -1;
      for (let i = 0; i < size - 1; i++) {
        const a = (pointStart + i) * 3, b = a + 3;
        const dx = p[b] - p[a], dy = p[b + 1] - p[a + 1], length = Math.hypot(dx, dy);
        if (length > 0) {
          directions[i * 2] = dx / length; directions[i * 2 + 1] = dy / length;
          if (firstDirection < 0) firstDirection = i;
          lastDirection = i;
        }
      }
      // Coincident points have no drawable segment. Do not manufacture one.
      if (firstDirection >= 0) {
        const a = pointStart * 3, b = (pointStart + size - 1) * 3;
        const closed = p[a] === p[b] && p[a + 1] === p[b + 1] && p[a + 2] === p[b + 2];
        selected.push({ pointStart, size, closed, directions, firstDirection, lastDirection });
        vertexCount += size * 4; segmentLimit += size - 1;
        if (!closed) capLimit += 12;
      }
    }
    pointStart += size;
  }
  const positions = new Float32Array(vertexCount * 3);
  const indices = new Uint32Array(segmentLimit * 24 + capLimit);
  const edges = new Float32Array(segmentLimit * 12);
  let vertexStart = 0, indexAt = 0, edgeAt = 0, segments = 0;
  const quad = (a, b, c, d) => {
    indices[indexAt++] = a; indices[indexAt++] = b; indices[indexAt++] = c;
    indices[indexAt++] = a; indices[indexAt++] = c; indices[indexAt++] = d;
  };
  const edge = (a, b) => {
    for (let c = 0; c < 3; c++) edges[edgeAt++] = positions[a * 3 + c];
    for (let c = 0; c < 3; c++) edges[edgeAt++] = positions[b * 3 + c];
  };
  for (const contour of selected) {
    const { pointStart: start, size, closed, directions, firstDirection, lastDirection } = contour;
    const previous = new Float64Array(size * 2), next = new Float64Array(size * 2);
    let dx = closed ? directions[lastDirection * 2] : 0, dy = closed ? directions[lastDirection * 2 + 1] : 0;
    for (let i = 0; i < size; i++) {
      previous[i * 2] = dx; previous[i * 2 + 1] = dy;
      if (i < size - 1 && (directions[i * 2] || directions[i * 2 + 1])) {
        dx = directions[i * 2]; dy = directions[i * 2 + 1];
      }
    }
    dx = closed ? directions[firstDirection * 2] : 0; dy = closed ? directions[firstDirection * 2 + 1] : 0;
    for (let i = size - 1; i >= 0; i--) {
      next[i * 2] = dx; next[i * 2 + 1] = dy;
      if (i > 0 && (directions[(i - 1) * 2] || directions[(i - 1) * 2 + 1])) {
        dx = directions[(i - 1) * 2]; dy = directions[(i - 1) * 2 + 1];
      }
    }
    for (let i = 0; i < size; i++) {
      let tx = previous[i * 2] + next[i * 2], ty = previous[i * 2 + 1] + next[i * 2 + 1];
      let length = Math.hypot(tx, ty);
      if (length < 1e-12) {
        const forward = next[i * 2] || next[i * 2 + 1];
        tx = forward ? next[i * 2] : previous[i * 2]; ty = forward ? next[i * 2 + 1] : previous[i * 2 + 1];
        length = Math.hypot(tx, ty);
      }
      // A bounded perpendicular join retains the original centreline without
      // long miter spikes at acute bends. No source vertex is simplified away.
      const nx = -ty / length * width / 2, ny = tx / length * width / 2;
      const source = (start + i) * 3, x = p[source], y = p[source + 1], z = p[source + 2] * heightScale;
      const at = (vertexStart + i * 4) * 3;
      positions.set([x + nx, y + ny, z + depth / 2, x - nx, y - ny, z + depth / 2,
        x + nx, y + ny, z - depth / 2, x - nx, y - ny, z - depth / 2], at);
    }
    for (let i = 0; i < size - 1; i++) {
      if (!directions[i * 2] && !directions[i * 2 + 1]) continue;
      const a = vertexStart + i * 4, b = a + 4;
      quad(a, a + 1, b + 1, b);             // top
      quad(a + 2, b + 2, b + 3, a + 3);     // bottom
      quad(a, b, b + 2, a + 2);             // left
      quad(a + 1, a + 3, b + 3, b + 1);     // right
      edge(a, b); edge(a + 1, b + 1);
      segments++;
    }
    if (!closed) {
      const a = vertexStart, b = vertexStart + (size - 1) * 4;
      quad(a, a + 2, a + 3, a + 1);
      quad(b, b + 1, b + 3, b + 2);
    }
    vertexStart += size * 4;
  }
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i++) {
    const value = positions[i];
    if (!Number.isFinite(value)) return null;
    min[i % 3] = Math.min(min[i % 3], value); max[i % 3] = Math.max(max[i % 3], value);
  }
  if (!positions.length) min.fill(0), max.fill(0);
  return { positions, indices: indices.subarray(0, indexAt), edges: edges.subarray(0, edgeAt),
    bounds: { min, max }, contours: selected.length, segments };
}
