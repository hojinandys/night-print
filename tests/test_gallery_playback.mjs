import test from 'node:test';
import assert from 'node:assert/strict';
import { createGalleryPlayback, tickGalleryPlayback, toggleGalleryPlayback } from '../dist/gallery-playback.mjs';

test('each observation holds before a continuous transition and carries time into the next observation', () => {
  const state = createGalleryPlayback(3);
  tickGalleryPlayback(state, 1400);
  assert.deepEqual([state.index, state.phase, state.progress, state.elapsed], [0, 'transition', 0, 0]);
  tickGalleryPlayback(state, 3000);
  assert.equal(state.progress, .5);
  tickGalleryPlayback(state, 3800);
  assert.deepEqual([state.index, state.phase, state.progress, state.elapsed], [1, 'hold', 0, 800]);
  tickGalleryPlayback(state, 1600);
  assert.deepEqual([state.index, state.phase, state.elapsed], [1, 'transition', 1000]);
  assert.equal(state.progress, 1 / 6);
});

test('slower playback spends proportionately longer on the same observed transition', () => {
  const slow = createGalleryPlayback(2), normal = createGalleryPlayback(2), fast = createGalleryPlayback(2);
  tickGalleryPlayback(slow, 4000, .5);
  tickGalleryPlayback(normal, 4000, 1);
  tickGalleryPlayback(fast, 2000, 2);
  assert.equal(slow.progress, .1);
  assert.equal(normal.progress, 2600 / 6000);
  assert.equal(fast.progress, normal.progress);
});

test('a speed change keeps accumulated phase progress rather than rescaling past time', () => {
  const state = createGalleryPlayback(2);
  tickGalleryPlayback(state, 2900);
  assert.equal(state.progress, .25);
  tickGalleryPlayback(state, 1000, .5);
  assert.equal(state.progress, 1 / 3);
  tickGalleryPlayback(state, 1000, 2);
  assert.equal(state.progress, 2 / 3);
  tickGalleryPlayback(state, 0, .5);
  assert.equal(state.progress, 2 / 3);
});

test('pausing does not consume time or lose the partial surface on resume', () => {
  const state = createGalleryPlayback(3);
  tickGalleryPlayback(state, 3400);
  toggleGalleryPlayback(state);
  const paused = { ...state };
  assert.equal(state.playing, false);
  assert.equal(tickGalleryPlayback(state, 90000, 2), state);
  assert.deepEqual(state, paused);
  toggleGalleryPlayback(state);
  tickGalleryPlayback(state, 1000);
  assert.equal(state.index, 0);
  assert.equal(state.progress, .5);
});

test('a long interval crosses multiple boundaries and stops exactly at the last observation', () => {
  const state = createGalleryPlayback(9);
  tickGalleryPlayback(state, 7400 * 3 + 1400 + 1500);
  assert.deepEqual([state.index, state.phase, state.progress], [3, 'transition', .25]);
  tickGalleryPlayback(state, 1e9);
  assert.deepEqual([state.index, state.phase, state.progress, state.elapsed, state.playing], [8, 'complete', 0, 0, false]);
  const complete = { ...state };
  tickGalleryPlayback(state, 1e9);
  assert.deepEqual(state, complete);
  toggleGalleryPlayback(state);
  assert.deepEqual(state, createGalleryPlayback(9));
});

test('an exact end and single-observation edition never create a nonexistent transition', () => {
  const two = createGalleryPlayback(2);
  tickGalleryPlayback(two, 7400);
  assert.deepEqual([two.index, two.phase, two.playing], [1, 'complete', false]);
  const one = createGalleryPlayback(1);
  assert.deepEqual([one.index, one.phase, one.playing], [0, 'complete', false]);
  tickGalleryPlayback(one, 100000);
  toggleGalleryPlayback(one);
  assert.deepEqual(one, createGalleryPlayback(1));
});

test('zero hold is supported and small ticks remain monotonic within each transition', () => {
  const state = createGalleryPlayback(2, { hold: 0, transition: 1000 });
  let previous = 0;
  for (let i = 0; i < 99; i++) {
    tickGalleryPlayback(state, 10);
    assert.equal(state.phase, 'transition');
    assert.ok(state.progress >= previous && state.progress < 1);
    previous = state.progress;
  }
  tickGalleryPlayback(state, 10);
  assert.equal(state.phase, 'complete');
  assert.equal(state.index, 1);
});

test('an extended first hold gives orientation time without lengthening later observation holds', () => {
  const state = createGalleryPlayback(3, { hold: 2400, firstHold: 4000 });
  tickGalleryPlayback(state, 2400);
  assert.deepEqual([state.index, state.phase, state.progress, state.elapsed], [0, 'hold', 0, 2400]);
  tickGalleryPlayback(state, 1600);
  assert.deepEqual([state.index, state.phase, state.progress, state.elapsed], [0, 'transition', 0, 0]);
  tickGalleryPlayback(state, 6000);
  assert.deepEqual([state.index, state.phase, state.elapsed], [1, 'hold', 0]);
  tickGalleryPlayback(state, 2400);
  assert.deepEqual([state.index, state.phase, state.elapsed], [1, 'transition', 0]);
});

test('replay restores the full first hold and pause does not consume its reading time', () => {
  const timing = { hold: 2400, firstHold: 4000 };
  const state = createGalleryPlayback(3, timing);
  tickGalleryPlayback(state, 100000);
  assert.equal(state.phase, 'complete');
  toggleGalleryPlayback(state);
  assert.deepEqual(state, createGalleryPlayback(3, timing));
  tickGalleryPlayback(state, 3000);
  toggleGalleryPlayback(state);
  const paused = { ...state };
  tickGalleryPlayback(state, 100000, 2);
  assert.deepEqual(state, paused);
  toggleGalleryPlayback(state);
  tickGalleryPlayback(state, 1000);
  assert.deepEqual([state.index, state.phase, state.elapsed], [0, 'transition', 0]);
});

test('speed-scaled excess time carries through distinct first and later holds', () => {
  const state = createGalleryPlayback(3, { hold: 2400, firstHold: 4000 });
  tickGalleryPlayback(state, 3500, 2);
  assert.deepEqual([state.index, state.phase, state.progress, state.elapsed], [0, 'transition', .5, 3000]);
  tickGalleryPlayback(state, 2500, 2);
  assert.deepEqual([state.index, state.phase, state.progress, state.elapsed], [1, 'hold', 0, 2000]);
  tickGalleryPlayback(state, 1000, .5);
  assert.deepEqual([state.index, state.phase, state.elapsed], [1, 'transition', 100]);
  assert.equal(state.progress, 100 / 6000);
  const noFirstHold = createGalleryPlayback(2, { hold: 2400, firstHold: 0 });
  tickGalleryPlayback(noFirstHold, 600, .5);
  assert.equal(noFirstHold.phase, 'transition');
  assert.equal(noFirstHold.progress, .05);
});

test('invalid timing is rejected before any playback state changes', () => {
  for (const count of [0, -1, 1.5, NaN, Infinity]) assert.throws(() => createGalleryPlayback(count), TypeError);
  for (const hold of [-1, NaN, Infinity]) assert.throws(() => createGalleryPlayback(2, { hold }), TypeError);
  for (const firstHold of [-1, NaN, Infinity]) assert.throws(() => createGalleryPlayback(2, { firstHold }), TypeError);
  for (const transition of [0, -1, NaN, Infinity]) assert.throws(() => createGalleryPlayback(2, { transition }), TypeError);
  const state = createGalleryPlayback(2), initial = { ...state };
  for (const dt of [-1, NaN, Infinity]) assert.throws(() => tickGalleryPlayback(state, dt), TypeError);
  for (const speed of [0, -1, NaN, Infinity]) assert.throws(() => tickGalleryPlayback(state, 10, speed), TypeError);
  assert.throws(() => tickGalleryPlayback(state, Number.MAX_VALUE, 2), TypeError);
  assert.deepEqual(state, initial);
});
