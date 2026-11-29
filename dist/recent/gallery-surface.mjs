import { buildLightMemory } from './light-memory.mjs?v=1dea91f9468b';
import { compatibleSurface } from './surface-transition.mjs?v=e26b07f02b1d';

// Heights here are the source packet's common DISPLAY HEIGHT transformation,
// never summed radiance. Only existing observed triangles become geometry.
const clamp = value => Math.max(0, Math.min(1, value));
const ease = t => t * t * t * (t * (t * 6 - 15) + 10);
const finite32 = value => typeof value === 'number' && Number.isFinite(value) && Number.isFinite(Math.fround(value));

function observedFrame(base, frame, count) {
  if (!frame?.z || frame.z.length !== count) return null;
  let source = frame.triangles;
  if (!source) {
    if (!base.faces || base.faces.length % 4) return null;
    source = [];
    for (let i = 0; i < base.faces.length; i += 4) {
      const [a, b, c, d] = Array.from(base.faces.slice(i, i + 4));
      if (new Set([a, b, c, d]).size !== 4) return null;
      source.push(a, b, c, a, c, d);
    }
  }
  if (!source.length || source.length % 3) return null;
  const indices = new Uint32Array(source.length), observed = new Uint8Array(count);
  for (let i = 0; i < source.length; i += 3) {
    const a = source[i], b = source[i + 1], c = source[i + 2];
    if ([a, b, c].some(index => !Number.isSafeInteger(index) || index < 0 || index >= count) || a === b || b === c || a === c) return null;
    const area = (base.xy[b * 2] - base.xy[a * 2]) * (base.xy[c * 2 + 1] - base.xy[a * 2 + 1]) -
      (base.xy[c * 2] - base.xy[a * 2]) * (base.xy[b * 2 + 1] - base.xy[a * 2 + 1]);
    if (!Number.isFinite(area) || Math.abs(area) < 1e-14) return null;
    for (let j = 0; j < 3; j++) {
      const index = source[i + j];
      if (!finite32(frame.z[index])) return null;
      indices[i + j] = index; observed[index] = 1;
    }
  }
  const z = new Float32Array(count), positions = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    // A masked slot may contain null/NaN in a future packet. Its GPU buffer is
    // finite, but it has no index, normal, light amount, or rendered surface.
    z[i] = observed[i] ? frame.z[i] : 0;
    positions[i * 3] = base.xy[i * 2]; positions[i * 3 + 1] = base.xy[i * 2 + 1]; positions[i * 3 + 2] = z[i];
  }
  return { z, positions, indices, observed };
}

/**
 * Prepare immutable-by-convention observation snapshots and adjacent motions.
 * `motions[i]` goes from snapshots[i] to snapshots[i + 1]. A changed observed
 * footprint is incompatible: crossfade the two real meshes, never grow a zero
 * height through missing cells. Different diagonals of the same quads are OK.
 * All returned buffers are owned here and never alias the original packets.
 */
export function createSurfaceSequence(base, frames) {
  if (!base?.xy?.length || base.xy.length % 2 || !Array.isArray(frames) || !frames.length) return null;
  if (!Array.from(base.xy).every(finite32)) return null;
  const count = base.xy.length / 2, snapshots = [], cleaned = [];
  for (let i = 0; i < frames.length; i++) {
    const snapshot = observedFrame(base, frames[i], count); if (!snapshot) return null;
    cleaned.push({ z: snapshot.z, triangles: snapshot.indices });
    const memory = buildLightMemory(cleaned, base); if (!memory) return null;
    snapshots.push({ ...snapshot, index: i, retained: memory.total, floor: memory.floor, layers: memory.layers, resetAt: memory.resetAt });
  }
  const motions = [];
  for (let i = 1; i < snapshots.length; i++) {
    const from = snapshots[i - 1], to = snapshots[i];
    const compatible = compatibleSurface(cleaned[i - 1], cleaned[i], base);
    const delta = new Float32Array(count), gain = new Float32Array(count), loss = new Float32Array(count);
    if (compatible) for (let j = 0; j < count; j++) if (from.observed[j] && to.observed[j]) {
      delta[j] = to.z[j] - from.z[j]; gain[j] = Math.max(0, delta[j]); loss[j] = Math.max(0, -delta[j]);
    }
    motions.push({ from, to, compatible, delta, gain, loss, count, observed: from.observed, indices: from.indices });
  }
  return { count, snapshots, motions };
}

function buffer(out, key, size) {
  if (!(out[key] instanceof Float32Array) || out[key].length !== size) out[key] = new Float32Array(size);
  return out[key];
}

/**
 * Supply raw progress in [0,1]. Quintic easing is applied here exactly once.
 * Reuse `out` to avoid per-frame allocations. `gain` / `loss` are fixed endpoint
 * changes; `deposited` / `withdrawn` are their displayed portions at this t.
 * Retained material is peeled from its upper surface, not faded by wall time.
 * The delayed retreat shell is an explicitly artistic trace between the old
 * and current surfaces, confined to losses; its gap/opacity vanish at t=0,1.
 * Activity is a broad, smoothly settled emphasis for gain/loss lighting only;
 * it cannot change the observed geometry or accumulate additional history.
 */
export function sampleSurfaceMotion(motion, progress, out = {}) {
  if (!motion?.from || !motion?.to || !Number.isFinite(progress)) return null;
  const t = clamp(progress), e = ease(t), { from, to, count } = motion;
  out.progress = t; out.eased = e; out.from = from; out.to = to;
  out.gain = motion.gain; out.loss = motion.loss; out.delta = motion.delta;
  if (!motion.compatible) {
    out.mode = 'crossfade'; out.fromOpacity = 1 - e; out.toOpacity = e;
    out.activity = 0;
    // Remove stale reusable surface outputs so callers cannot accidentally
    // draw an invented interpolation after switching to incompatible coverage.
    out.positions = null; out.z = null; out.retained = null; out.retreatZ = null;
    out.retreatGap = null; out.retreatOpacity = null; out.deposited = null; out.withdrawn = null;
    out.observed = null; out.indices = null;
    return out;
  }
  out.mode = 'surface'; out.fromOpacity = 1; out.toOpacity = 1;
  out.activity = ease(clamp(t / .18)) * (1 - ease(clamp((t - .72) / .28)));
  out.observed = from.observed; out.indices = t === 1 ? to.indices : from.indices;
  const positions = buffer(out, 'positions', count * 3), z = buffer(out, 'z', count);
  const retained = buffer(out, 'retained', count), retreatZ = buffer(out, 'retreatZ', count);
  const retreatGap = buffer(out, 'retreatGap', count), retreatOpacity = buffer(out, 'retreatOpacity', count);
  const deposited = buffer(out, 'deposited', count), withdrawn = buffer(out, 'withdrawn', count);
  const delayed = ease(clamp((t - .30) / .70));
  for (let i = 0; i < count; i++) {
    positions[i * 3] = from.positions[i * 3]; positions[i * 3 + 1] = from.positions[i * 3 + 1];
    if (!from.observed[i]) {
      positions[i * 3 + 2] = z[i] = retained[i] = retreatZ[i] = retreatGap[i] = retreatOpacity[i] = deposited[i] = withdrawn[i] = 0;
      continue;
    }
    // Assign exact source/destination Float32 heights at the endpoints.
    const height = t === 0 ? from.z[i] : t === 1 ? to.z[i] : from.z[i] + (to.z[i] - from.z[i]) * e;
    positions[i * 3 + 2] = z[i] = height;
    retained[i] = t === 0 ? from.retained[i] : t === 1 ? to.retained[i] : Math.max(0, height - Math.min(from.floor[i], height));
    deposited[i] = motion.gain[i] * e; withdrawn[i] = motion.loss[i] * e;
    const shell = motion.loss[i] > 0 ? from.z[i] + (to.z[i] - from.z[i]) * delayed : height;
    retreatZ[i] = t === 0 || t === 1 ? height : Math.max(height, Math.min(from.z[i], shell));
    retreatGap[i] = Math.max(0, retreatZ[i] - z[i]);
    // Same fixed response for every city/year; no per-frame normalization.
    retreatOpacity[i] = 1 - Math.exp(-retreatGap[i] / .065);
  }
  return out;
}
