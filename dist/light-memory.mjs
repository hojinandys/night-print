import { compatibleSurface } from './surface-transition.mjs?v=e26b07f02b1d';

// A memory of surviving rises in DISPLAY HEIGHT, not light energy accumulated
// over years. Call with the chronological observation prefix ending at the
// selected frame. No browsing history, elapsed time, or random decay enters it.
function observedVertices(frame, base, count) {
  const indices = frame.triangles ?? base.faces;
  const width = frame.triangles ? 3 : 4;
  if (!indices || indices.length % width) return null;
  const used = new Set();
  for (let i = 0; i < indices.length; i += width) {
    const face = new Set();
    for (let j = 0; j < width; j++) {
      const index = indices[i + j];
      if (!Number.isInteger(index) || index < 0 || index >= count) return null;
      face.add(index); used.add(index);
    }
    if (face.size !== width) return null;
  }
  return used;
}

export function buildLightMemory(frames, base) {
  if (!Array.isArray(frames) || !frames.length || !base?.xy?.length || base.xy.length % 2) return null;
  const count = base.xy.length / 2;
  for (const value of base.xy) if (!Number.isFinite(value)) return null;
  const masks = [];
  for (const frame of frames) {
    if (!frame?.z || frame.z.length !== count) return null;
    for (const height of frame.z) if (!Number.isFinite(height) || !Number.isFinite(Math.fround(height))) return null;
    const used = observedVertices(frame, base, count);
    if (!used) return null;
    masks.push(used);
  }

  let layers = [], resetAt = 0;
  const floor = new Float32Array(count), total = new Float32Array(count);
  for (const i of masks[0]) floor[i] = frames[0].z[i];
  for (let step = 1; step < frames.length; step++) {
    const from = frames[step - 1], to = frames[step], used = masks[step];
    // A different observed footprint is a new starting point. Even vertices
    // shared by both masks do not inherit a partial, potentially false history.
    if (!compatibleSurface(from, to, base)) {
      layers = []; resetAt = step; floor.fill(0); total.fill(0);
      for (const i of used) floor[i] = to.z[i];
      continue;
    }

    for (const layer of layers) {
      let surviving = false;
      for (const i of used) {
        if (!(layer.thickness[i] > 0)) continue;
        layer.upper[i] = Math.max(layer.lower[i], Math.min(layer.upper[i], to.z[i]));
        layer.thickness[i] = layer.upper[i] - layer.lower[i];
        surviving ||= layer.thickness[i] > 0;
      }
      layer.surviving = surviving;
    }
    layers = layers.filter(layer => layer.surviving);
    for (const layer of layers) delete layer.surviving;

    const lower = new Float32Array(count), upper = new Float32Array(count), thickness = new Float32Array(count);
    let deposited = false;
    for (const i of used) {
      floor[i] = Math.min(floor[i], to.z[i]);
      // Each rise contributes its own disjoint interval. A later rise cannot
      // resurrect a removed older layer; it creates a newly dated interval.
      if (to.z[i] > from.z[i]) {
        lower[i] = from.z[i]; upper[i] = to.z[i]; thickness[i] = to.z[i] - from.z[i];
        deposited = true;
      }
      total[i] = Math.max(0, to.z[i] - floor[i]);
    }
    if (deposited) layers.push({ fromIndex: step - 1, toIndex: step, lower, upper, thickness });
  }
  // A layer's inactive entries have thickness 0; its lower/upper coordinates
  // are meaningful only where thickness > 0. All output arrays are owned here.
  return { total, floor, layers, resetAt };
}
