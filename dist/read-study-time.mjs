// Each interval includes the movement and a quiet, settled observation. Keeping
// the latter explicit prevents a slow transition from using up the reading time.
export const STORY_REVEAL_DELAY_MS = 900;
export function playbackTiming(intervalMs = 9000) {
  if (!Number.isFinite(intervalMs) || intervalMs < 2000) {
    throw new RangeError('An observation interval must be at least two seconds.');
  }
  const transitionMs = Math.round(intervalMs * .56);
  return Object.freeze({intervalMs, transitionMs, dwellMs: intervalMs-transitionMs,
    storyDelayMs: STORY_REVEAL_DELAY_MS});
}

/**
 * Keep measured descriptions on a real, settled observation while only the
 * drawing travels toward the next one. This module never interpolates data.
 * The caller owns timers and renders the returned from/to with progress.
 */
export function createObservationTransition(initial) {
  const checked = value => {
    if (!value || typeof value !== 'object' || !Number.isSafeInteger(value.year) ||
        !Number.isSafeInteger(value.baseline) || !Array.isArray(value.cells)) {
      throw new TypeError('An actual observation is required.');
    }
    return value;
  };
  let settled = checked(initial), from = settled, to = settled;
  let revision = 0, startedAt = 0, duration = 0, progress = 1, active = false;
  const snapshot = (arrived = false, extra = {}) => ({
    from, to, settled, progress, transitioning: active, arrived, revision,
    remainingMs: active ? duration*(1-progress) : 0, ...extra,
  });
  const stale = expected => expected !== undefined && expected !== revision;
  const commit = () => {
    const arrived = active;
    settled = to; progress = 1; active = false;
    return snapshot(arrived);
  };
  return {
    snapshot: () => snapshot(),
    start(target, {now, duration: milliseconds = 0, animate = true} = {}) {
      checked(target);
      if (!Number.isFinite(now) || !Number.isFinite(milliseconds) || milliseconds < 0) {
        throw new RangeError('Transition time and duration must be finite.');
      }
      // An interruption deliberately lands at a real endpoint first. Call
      // finish() before start() if the UI needs to announce that arrival.
      const interrupted = active;
      if (active) commit();
      from = settled; to = target; startedAt = now; duration = milliseconds;
      revision++;
      const changed = target !== settled;
      active = changed && animate && duration > 0;
      progress = active ? 0 : 1;
      if (!active) settled = target;
      return snapshot(changed && !active, {interrupted});
    },
    frame(now, {reduced = false, revision: expected} = {}) {
      // A frame queued before a city/edition reset may not advance or commit
      // the replacement scene. The caller can simply ignore this snapshot.
      if (stale(expected)) return snapshot(false, {ignored: true});
      if (!Number.isFinite(now)) throw new RangeError('Frame time must be finite.');
      if (!active) return snapshot();
      if (reduced) return commit();
      progress = Math.max(progress, Math.max(0, Math.min(1, (now - startedAt) / duration)));
      return progress === 1 ? commit() : snapshot();
    },
    retime({now, duration: milliseconds, revision: expected} = {}) {
      if (stale(expected)) return snapshot(false, {ignored: true});
      if (!Number.isFinite(now) || !Number.isFinite(milliseconds) || milliseconds < 0) {
        throw new RangeError('Transition time and duration must be finite.');
      }
      if (!active) return snapshot();
      // First account for real elapsed time, then change only the speed of the
      // remaining path. The eased drawing and measured text keep their place.
      progress = Math.max(progress, Math.max(0, Math.min(1, (now-startedAt)/duration)));
      if (progress === 1 || milliseconds === 0) return commit();
      duration = milliseconds;
      startedAt = now-progress*duration;
      return snapshot();
    },
    finish({revision: expected} = {}) {
      if (stale(expected)) return snapshot(false, {ignored: true});
      return active ? commit() : snapshot();
    },
    reset(actual) {
      settled = checked(actual); from = settled; to = settled;
      revision++; active = false; progress = 1; startedAt = 0; duration = 0;
      return snapshot(true);
    },
  };
}
