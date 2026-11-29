// These offsets are an artistic motion accent in scene units, not a radiance
// transform. The measured body and its exact observation heights stay separate.
export const LIGHT_SKIN_DISPLAY = Object.freeze({ response: .04, opacityResponse: .012, gainLift: .60, lossLift: .48 });

const clamp = value => Math.max(0, Math.min(1, value));
const ease = t => t * t * t * (t * (t * 6 - 15) + 10);
const smoothstep = (a, b, value) => {
  const t = clamp((value - a) / (b - a));
  return t * t * (3 - 2 * t);
};
const keys = ['gainPositions', 'lossPositions', 'gainField', 'lossField'];

function clear(out) {
  out.mode = 'none'; out.count = 0; out.progress = 0;
  for (const key of keys) out[key] = null;
  return out;
}
function buffer(out, key, length) {
  if (!(out[key] instanceof Float32Array) || out[key].length !== length) out[key] = new Float32Array(length);
  return out[key];
}

/**
 * A visible skin grows or lifts monotonically, then dissolves before reset.
 * It never replaces bodySample, extends data coverage, or accumulates history.
 * Fields are [fixed change strength, local visibility, sign]; inactive entries
 * are all zero. Sign is +1 for gain and -1 for loss. Reuse `out` each frame.
 * Incompatible coverage clears stale buffers and returns { mode: 'none', ... }.
 */
export function sampleLightSkin(motion, progress, bodySample, out = {}) {
  const count = motion?.count;
  if (!motion?.compatible || bodySample?.mode !== 'surface' || !Number.isFinite(progress) ||
      !Number.isSafeInteger(count) || count < 1 || motion.from?.positions?.length !== count * 3 ||
      motion.from?.z?.length !== count || motion.gain?.length !== count || motion.loss?.length !== count ||
      bodySample.z?.length !== count || bodySample.observed?.length !== count) return clear(out);

  const t = clamp(progress), arrived = t === 0 || t === 1;
  const enter = ease(clamp(t / .12));
  const gainTravel = ease(clamp(t / .78)), lossTravel = ease(t);
  const gainVisibility = enter * (1 - ease(clamp((t - .68) / .32)));
  const lossVisibility = enter * (1 - ease(clamp((t - .85) / .15)));
  // The retreating footprint shrinks from weaker to stronger changes. This is
  // a presentation order, not an observed within-year sequence of events.
  const erosion = 1.15 * ease(clamp((t - .25) / .75));
  const gainPositions = buffer(out, 'gainPositions', count * 3);
  const lossPositions = buffer(out, 'lossPositions', count * 3);
  const gainField = buffer(out, 'gainField', count * 3);
  const lossField = buffer(out, 'lossField', count * 3);

  for (let i = 0; i < count; i++) {
    const at = i * 3, observed = Boolean(bodySample.observed[i]);
    const x = motion.from.positions[at], y = motion.from.positions[at + 1];
    const body = observed ? bodySample.z[i] : 0;
    const gain = observed ? Math.max(0, motion.gain[i]) : 0;
    const loss = observed ? Math.max(0, motion.loss[i]) : 0;
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(body) ||
        !Number.isFinite(gain) || !Number.isFinite(loss) ||
        (observed && !Number.isFinite(motion.from.z[i]))) return clear(out);
    const rising = gain > 0 ? -Math.expm1(-gain / LIGHT_SKIN_DISPLAY.response) : 0;
    const retreating = loss > 0 ? -Math.expm1(-loss / LIGHT_SKIN_DISPLAY.response) : 0;
    gainPositions[at] = lossPositions[at] = x;
    gainPositions[at + 1] = lossPositions[at + 1] = y;
    gainPositions[at + 2] = body + LIGHT_SKIN_DISPLAY.gainLift * rising * gainTravel;
    lossPositions[at + 2] = retreating > 0 ? motion.from.z[i] + LIGHT_SKIN_DISPLAY.lossLift * retreating * lossTravel : body;
    const gainPresence = gain > 0 ? -Math.expm1(-gain / LIGHT_SKIN_DISPLAY.opacityResponse) : 0;
    const lossPresence = loss > 0 ? -Math.expm1(-loss / LIGHT_SKIN_DISPLAY.opacityResponse) : 0;
    gainField[at] = rising;
    gainField[at + 1] = arrived ? 0 : gainVisibility * gainPresence;
    gainField[at + 2] = rising > 0 ? 1 : 0;
    lossField[at] = retreating;
    lossField[at + 1] = arrived ? 0 : lossVisibility * lossPresence * (1 - smoothstep(retreating, retreating + .15, erosion));
    lossField[at + 2] = retreating > 0 ? -1 : 0;
  }
  out.mode = 'skin'; out.count = count; out.progress = t;
  return out;
}
