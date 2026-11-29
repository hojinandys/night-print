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
  // The common observed range affects the order of presentation only. Heights
  // and change magnitudes keep the packet's original scale in every frame.
  let minHeight = Infinity, maxHeight = -Infinity;
  for (const snapshot of snapshots) for (let i = 0; i < count; i++) if (snapshot.observed[i]) {
    minHeight = Math.min(minHeight, snapshot.z[i]); maxHeight = Math.max(maxHeight, snapshot.z[i]);
  }
  const heightSpan = maxHeight - minHeight, motions = [];
  for (let i = 1; i < snapshots.length; i++) {
    const from = snapshots[i - 1], to = snapshots[i];
    const compatible = compatibleSurface(cleaned[i - 1], cleaned[i], base);
    const delta = new Float32Array(count), gain = new Float32Array(count), loss = new Float32Array(count), delay = new Float32Array(count);
    if (compatible) for (let j = 0; j < count; j++) if (from.observed[j] && to.observed[j]) {
      delta[j] = to.z[j] - from.z[j]; gain[j] = Math.max(0, delta[j]); loss[j] = Math.max(0, -delta[j]);
      const level = heightSpan > 0 ? clamp((from.z[j] - minHeight) / heightSpan) : 0;
      // A spatially coherent filling/withdrawing sequence, not a claim about
      // the order in which events occurred between the two observations.
      delay[j] = gain[j] > 0 ? .22 * level : loss[j] > 0 ? .22 * (1 - level) : 0;
    }
    motions.push({ from, to, compatible, delta, gain, loss, delay, count, observed: from.observed, indices: from.indices });
  }
  return { count, snapshots, motions };
}

function buffer(out, key, size) {
  if (!(out[key] instanceof Float32Array) || out[key].length !== size) out[key] = new Float32Array(size);
  return out[key];
}

/**
 * Supply raw progress in [0,1]. Every point moves monotonically between its
 * measured endpoints. Lower gains begin first; higher losses withdraw first.
 * Reuse `out` to avoid per-frame allocations. `gain` / `loss` are fixed endpoint
 * changes; `deposited` / `withdrawn` are their displayed portions at this t.
 * Retained material is peeled from its upper surface, not faded by wall time.
 * `materialHeight` is a lagging engraving coordinate on this SAME surface,
 * never a second mesh height. It rejoins the exact observation at local t=1.
 * `riseFront` / `retreatFront` carry change magnitude during local movement.
 * Deprecated retreatZ/Gap/Opacity remain bounded compatibility outputs only.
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
    out.materialHeight = null; out.localProgress = null; out.riseFront = null; out.retreatFront = null;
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
  const materialHeight = buffer(out, 'materialHeight', count), localProgress = buffer(out, 'localProgress', count);
  const riseFront = buffer(out, 'riseFront', count), retreatFront = buffer(out, 'retreatFront', count);
  for (let i = 0; i < count; i++) {
    positions[i * 3] = from.positions[i * 3]; positions[i * 3 + 1] = from.positions[i * 3 + 1];
    if (!from.observed[i]) {
      positions[i * 3 + 2] = z[i] = retained[i] = retreatZ[i] = retreatGap[i] = retreatOpacity[i] = deposited[i] = withdrawn[i] = 0;
      materialHeight[i] = localProgress[i] = riseFront[i] = retreatFront[i] = 0;
      continue;
    }
    const q = clamp((t - motion.delay[i]) / .64), localEase = ease(q);
    const materialEase = ease(clamp((q - .18) / .82));
    const front = 16 * q * q * (1 - q) * (1 - q);
    localProgress[i] = q;
    riseFront[i] = motion.gain[i] * front; retreatFront[i] = motion.loss[i] * front;
    // Assign exact Float32 endpoints, including the resting intervals before
    // and after each local movement. No added height, pulse or overshoot.
    const height = q === 0 ? from.z[i] : q === 1 ? to.z[i] : from.z[i] + (to.z[i] - from.z[i]) * localEase;
    positions[i * 3 + 2] = z[i] = height;
    materialHeight[i] = q === 0 ? from.z[i] : q === 1 ? to.z[i] : from.z[i] + (to.z[i] - from.z[i]) * materialEase;
    retained[i] = q === 0 ? from.retained[i] : q === 1 ? to.retained[i] : Math.max(0, z[i] - Math.min(from.floor[i], z[i]));
    deposited[i] = motion.gain[i] * localEase; withdrawn[i] = motion.loss[i] * localEase;
    const delayed = ease(clamp((q - .30) / .70));
    const shell = motion.loss[i] > 0 ? from.z[i] + (to.z[i] - from.z[i]) * delayed : height;
    retreatZ[i] = q === 0 || q === 1 ? height : Math.max(height, Math.min(from.z[i], shell));
    retreatGap[i] = Math.max(0, retreatZ[i] - z[i]);
    // Same fixed response for every city/year; no per-frame normalization.
    retreatOpacity[i] = 1 - Math.exp(-retreatGap[i] / .065);
  }
  return out;
}
