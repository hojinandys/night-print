// The clock moves between already observed surfaces. It neither creates a new
// observation nor changes progress when the viewer pauses or changes speed.
export function createGalleryPlayback(count, { hold = 1400, firstHold = hold, transition = 6000 } = {}) {
  if (!Number.isSafeInteger(count) || count < 1) throw new TypeError('At least one observed frame is required');
  if (!Number.isFinite(hold) || hold < 0) throw new TypeError('Hold duration must be finite and nonnegative');
  if (!Number.isFinite(firstHold) || firstHold < 0) throw new TypeError('First hold duration must be finite and nonnegative');
  if (!Number.isFinite(transition) || transition <= 0) throw new TypeError('Transition duration must be finite and positive');
  return {
    count, holdMs: hold, firstHoldMs: firstHold, transitionMs: transition,
    index: 0, progress: 0, phase: count === 1 ? 'complete' : 'hold',
    playing: count > 1, elapsed: 0,
  };
}

export function tickGalleryPlayback(state, dt, speed = 1) {
  if (!Number.isFinite(dt) || dt < 0) throw new TypeError('Elapsed time must be finite and nonnegative');
  if (!Number.isFinite(speed) || speed <= 0) throw new TypeError('Playback speed must be finite and positive');
  const advance = dt * speed;
  if (!Number.isFinite(advance)) throw new TypeError('Scaled elapsed time must be finite');
  if (!state.playing || state.phase === 'complete' || advance === 0) return state;
  let remaining = advance;
  // Carry excess time through phase boundaries. The finite observed sequence
  // ends at its last frame and never silently wraps back to the first.
  while (state.phase !== 'complete') {
    const duration = state.phase === 'hold'
      ? (state.index === 0 ? state.firstHoldMs : state.holdMs)
      : state.transitionMs;
    const available = Math.max(0, duration - state.elapsed);
    if (remaining < available) {
      state.elapsed += remaining;
      state.progress = state.phase === 'transition' ? state.elapsed / duration : 0;
      break;
    }
    remaining -= available;
    state.elapsed = 0;
    state.progress = 0;
    if (state.phase === 'hold') {
      state.phase = 'transition';
    } else {
      state.index++;
      state.phase = state.index === state.count - 1 ? 'complete' : 'hold';
      if (state.phase === 'complete') state.playing = false;
    }
    if (remaining === 0) break;
  }
  return state;
}

export function toggleGalleryPlayback(state) {
  if (state.phase === 'complete') {
    state.index = 0;
    state.progress = 0;
    state.elapsed = 0;
    state.phase = state.count === 1 ? 'complete' : 'hold';
    state.playing = state.count > 1;
  } else {
    state.playing = !state.playing;
  }
  return state;
}
