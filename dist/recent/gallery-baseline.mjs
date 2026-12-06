const finite = value => typeof value === 'number' && Number.isFinite(value);
const finite32 = value => finite(value) && Number.isFinite(Math.fround(value));
const vector = value => Array.isArray(value) || (ArrayBuffer.isView(value) && !(value instanceof DataView));
const RADIANCE_PER_HEIGHT = Math.log(101) / 2.8;
const DEFAULT_HEIGHT_SCALE = 1.6 / Math.asinh(10);
const ease = t => t * t * t * (t * (t * 6 - 15) + 10);

/**
 * Independent prototype: fixed FIRST observation -> signed radiance difference.
 * The source must be createSurfaceSequence's ABSOLUTE-height output. Its original
 * XY, triangle indices and observed mask are copied, never rewritten or filled.
 * z = heightScale * asinh(deltaRadiance); default +/-10 maps to +/-1.6.
 * No per-city normalization, clipping, new observations or accumulated memory.
 *
 * Coverage must already be the edition's common footprint. A changed mask or an
 * incompatible source motion fails closed: constructing a new geometric
 * intersection here would alter source XY/indices or bridge missing triangles.
 * Endpoint radiances recovered from source heights are spatially interpolated
 * display values. They must not be used to calculate source-area statistics.
 */
export function createBaselineSequence(source, options = {}) {
  if (!options || typeof options !== 'object') return null;
  const heightScale = options.heightScale ?? DEFAULT_HEIGHT_SCALE, count = source?.count;
  if (!finite(heightScale) || heightScale <= 0 || !Number.isSafeInteger(count) || count <= 0 ||
      !Array.isArray(source.snapshots) || !source.snapshots.length || !Array.isArray(source.motions) ||
      source.motions.length !== source.snapshots.length - 1) return null;
  const original = source.snapshots, first = original[0];
  if (!vector(first?.positions) || first.positions.length !== count * 3 || !vector(first.observed) || first.observed.length !== count) return null;
  for (let i = 0; i < source.motions.length; i++) {
    const motion = source.motions[i];
    if (motion?.compatible !== true || motion.count !== count || motion.from !== original[i] || motion.to !== original[i + 1]) return null;
  }
  const baseline = new Float64Array(count), snapshots = [];
  for (let index = 0; index < original.length; index++) {
    const observation = original[index];
    if (!vector(observation?.z) || observation.z.length !== count || !vector(observation.positions) || observation.positions.length !== count * 3 ||
        !vector(observation.observed) || observation.observed.length !== count || !vector(observation.indices) || !observation.indices.length || observation.indices.length % 3) return null;
    const referenced = new Uint8Array(count);
    for (let j = 0; j < observation.indices.length; j += 3) {
      const a = observation.indices[j], b = observation.indices[j + 1], c = observation.indices[j + 2];
      if (![a, b, c].every(value => Number.isSafeInteger(value) && value >= 0 && value < count) || a === b || b === c || a === c) return null;
      const xy = observation.positions;
      const area = (xy[b * 3] - xy[a * 3]) * (xy[c * 3 + 1] - xy[a * 3 + 1]) - (xy[b * 3 + 1] - xy[a * 3 + 1]) * (xy[c * 3] - xy[a * 3]);
      if (!finite(area) || Math.abs(area) < 1e-14) return null;
      referenced[a] = referenced[b] = referenced[c] = 1;
    }
    const positions = new Float32Array(count * 3), z = new Float32Array(count), deltaRadiance = new Float32Array(count);
    const gain = new Float32Array(count), loss = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      const observed = observation.observed[i], x = observation.positions[i * 3], y = observation.positions[i * 3 + 1];
      if ((observed !== 0 && observed !== 1) || observed !== first.observed[i] || observed !== referenced[i] ||
          !finite32(x) || !finite32(y) || x !== first.positions[i * 3] || y !== first.positions[i * 3 + 1]) return null;
      positions[i * 3] = x; positions[i * 3 + 1] = y;
      if (!observed) continue;
      const height = observation.z[i];
      if (!finite32(height) || height < 0 || observation.positions[i * 3 + 2] !== height) return null;
      const radiance = Math.expm1(height * RADIANCE_PER_HEIGHT);
      if (!finite(radiance)) return null;
      if (index === 0) baseline[i] = radiance;
      const delta = index === 0 ? 0 : Math.fround(radiance - baseline[i]);
      const signedHeight = Math.fround(heightScale * Math.asinh(delta));
      if (!finite32(delta) || !finite32(signedHeight)) return null;
      deltaRadiance[i] = delta; positions[i * 3 + 2] = z[i] = signedHeight;
      gain[i] = Math.max(0, delta); loss[i] = Math.max(0, -delta);
    }
    snapshots.push({ index, positions, z, deltaRadiance, gain, loss,
      indices: new Uint32Array(observation.indices), observed: new Uint8Array(observation.observed) });
  }
  const motions = snapshots.slice(1).map((to, i) => ({ kind: 'baseline-radiance-motion', compatible: true,
    count, heightScale, from: snapshots[i], to }));
  return { kind: 'fixed-baseline-radiance', count, baselineIndex: 0, heightScale, snapshots, motions };
}

function buffer(out, name, length) {
  if (!(out[name] instanceof Float32Array) || out[name].length !== length) out[name] = new Float32Array(length);
  return out[name];
}

/**
 * Interpolate baseline-relative DELTA with a monotone quintic easing, then apply
 * the SAME asinh height mapping. Shape and color therefore describe one field.
 * Intermediate states are animation, not additional dated observations.
 * Fixed XY, current source triangles and exact endpoint arrays are preserved.
 */
export function sampleBaselineMotion(motion, progress, out = {}) {
  if (motion?.kind !== 'baseline-radiance-motion' || motion.compatible !== true || !finite(progress) ||
      !Number.isSafeInteger(motion.count) || motion.count <= 0 || !finite(motion.heightScale) || motion.heightScale <= 0 || !out || typeof out !== 'object') return null;
  const { from, to, count, heightScale } = motion;
  if ([from?.deltaRadiance, to?.deltaRadiance, from?.observed, to?.observed, from?.z, to?.z].some(array => !vector(array) || array.length !== count) ||
      [from?.positions, to?.positions].some(array => !vector(array) || array.length !== count * 3)) return null;
  const t = Math.max(0, Math.min(1, progress)), e = ease(t);
  const positions = buffer(out, 'positions', count * 3), z = buffer(out, 'z', count), deltaRadiance = buffer(out, 'deltaRadiance', count);
  const gain = buffer(out, 'gain', count), loss = buffer(out, 'loss', count);
  for (let i = 0; i < count; i++) {
    if (from.observed[i] !== to.observed[i]) return null;
    positions[i * 3] = from.positions[i * 3]; positions[i * 3 + 1] = from.positions[i * 3 + 1];
    if (!from.observed[i]) { positions[i * 3 + 2] = z[i] = deltaRadiance[i] = gain[i] = loss[i] = 0; continue; }
    const delta = t === 0 ? from.deltaRadiance[i] : t === 1 ? to.deltaRadiance[i] : Math.fround(from.deltaRadiance[i] + (to.deltaRadiance[i] - from.deltaRadiance[i]) * e);
    const height = t === 0 ? from.z[i] : t === 1 ? to.z[i] : Math.fround(heightScale * Math.asinh(delta));
    if (!finite32(delta) || !finite32(height)) return null;
    positions[i * 3 + 2] = z[i] = height; deltaRadiance[i] = delta;
    gain[i] = Math.max(0, delta); loss[i] = Math.max(0, -delta);
  }
  out.mode = 'surface'; out.progress = t; out.eased = e; out.from = from; out.to = to;
  out.observed = t === 1 ? to.observed : from.observed; out.indices = t === 1 ? to.indices : from.indices;
  return out;
}
