import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { createSurfaceSequence, sampleSurfaceMotion } from '../dist/gallery-surface.mjs';

const base = { xy: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1, 5, 5]), faces: new Uint32Array([0, 1, 2, 3]) };
const triangles = [0, 1, 2, 0, 2, 3], alternate = [0, 1, 3, 1, 2, 3];
const frame = (z, indices = triangles) => ({ z: Array.isArray(z) ? z : [z, z, z, z, null], triangles: indices });
const near = (actual, expected, tolerance = 1e-6) => assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} differs from ${expected}`);
const quintic = t => t * t * t * (t * (t * 6 - 15) + 10);

test('exact observed endpoints, source coordinates and alternate destination triangles are preserved', () => {
  const frames = [frame([1, 4, 2, 3, null]), frame([3, 2, 2, 4, null], alternate)];
  const original = structuredClone({ base, frames });
  const sequence = createSurfaceSequence(base, frames), motion = sequence.motions[0];
  assert.equal(motion.compatible, true);
  for (const [t, snapshot] of [[0, sequence.snapshots[0]], [1, sequence.snapshots[1]]]) {
    const moment = sampleSurfaceMotion(motion, t);
    assert.deepEqual(moment.positions, snapshot.positions); assert.deepEqual(moment.z, snapshot.z);
    assert.deepEqual(moment.indices, snapshot.indices); assert.deepEqual(moment.retained, snapshot.retained);
    assert.deepEqual(moment.materialHeight, snapshot.z);
    assert.ok(moment.riseFront.every(v => v === 0)); assert.ok(moment.retreatFront.every(v => v === 0));
    assert.ok(moment.retreatGap.every(v => v === 0)); assert.ok(moment.retreatOpacity.every(v => v === 0));
  }
  sequence.snapshots[0].z[0] = 99; sequence.snapshots[0].positions[0] = 99;
  assert.deepEqual({ base, frames }, original, 'The render model never aliases source packets');
});

test('actual gains and losses stay spatially separate from unchanged and unobserved cells', () => {
  const sequence = createSurfaceSequence(base, [frame([1, 4, 2, 3, null]), frame([3, 2, 2, 4, null])]);
  const motion = sequence.motions[0], result = sampleSurfaceMotion(motion, .5);
  assert.deepEqual([...motion.gain], [2, 0, 0, 1, 0]); assert.deepEqual([...motion.loss], [0, 2, 0, 0, 0]);
  for (let i = 0; i < motion.count; i++) {
    const amount = quintic(result.localProgress[i]);
    near(result.z[i], motion.from.z[i] + motion.delta[i] * amount);
    near(result.deposited[i], motion.gain[i] * amount); near(result.withdrawn[i], motion.loss[i] * amount);
    assert.equal(result.riseFront[i] > 0, motion.gain[i] > 0);
    assert.equal(result.retreatFront[i] > 0, motion.loss[i] > 0);
  }
  near(result.retained[0], result.z[0] - 1); near(result.retained[3], result.z[3] - 3);
  for (const i of [1, 2, 4]) assert.equal(result.retained[i], 0);
  for (const i of [0, 2, 3, 4]) { assert.equal(result.retreatGap[i], 0); assert.equal(result.retreatOpacity[i], 0); }
  assert.ok(result.retreatGap[1] > 0 && result.retreatOpacity[1] > 0);
  assert.ok(result.retreatZ[1] >= result.z[1] && result.retreatZ[1] <= motion.from.z[1]);
  assert.ok(![...result.indices].includes(4)); assert.equal(result.observed[4], 0);
});

test('local surface movement and its attached material stay monotone, bounded and deterministic', () => {
  const sequence = createSurfaceSequence(base, [frame([1, 4, 2, 3, null]), frame([3, 2, 2, 4, null])]);
  const motion = sequence.motions[0];
  for (const t of [0, 1]) assert.equal(sampleSurfaceMotion(motion, t).activity, 0);
  for (const t of [.25, .5, .7]) {
    const result = sampleSurfaceMotion(motion, t);
    assert.equal(result.activity, 1, 'Visible change is sustained instead of compressed into a brief pulse');
    const rising = Array.from(result.gain, value => value * result.activity);
    const retreating = Array.from(result.loss, value => value * result.activity);
    assert.deepEqual(rising, [2, 0, 0, 1, 0]);
    assert.deepEqual(retreating, [0, 2, 0, 0, 0]);
    for (let i = 0; i < motion.count; i++) {
      assert.ok(rising[i] <= motion.gain[i] && retreating[i] <= motion.loss[i]);
      assert.ok(rising[i] === 0 || retreating[i] === 0);
    }
  }
  let previous = 0, previousState = sampleSurfaceMotion(motion, 0);
  for (let step = 0; step <= 1000; step++) {
    const t = step / 1000, result = sampleSurfaceMotion(motion, t);
    assert.ok(result.activity >= 0 && result.activity <= 1);
    assert.ok(Math.abs(result.activity - previous) < .012, 'Emphasis does not jump at phase boundaries');
    previous = result.activity;
    for (let i = 0; i < motion.count; i++) {
      near(result.z[i], motion.from.z[i] + motion.delta[i] * quintic(result.localProgress[i]));
      const sign = Math.sign(motion.delta[i]), lo = Math.min(motion.from.z[i], motion.to.z[i]), hi = Math.max(motion.from.z[i], motion.to.z[i]);
      assert.ok(result.z[i] >= lo && result.z[i] <= hi);
      assert.ok(result.materialHeight[i] >= lo && result.materialHeight[i] <= hi);
      assert.ok(sign * (result.z[i] - previousState.z[i]) >= 0);
      assert.ok(sign * (result.materialHeight[i] - previousState.materialHeight[i]) >= 0);
      assert.ok(sign * (result.z[i] - result.materialHeight[i]) >= 0, 'Engraving follows the deforming body and rejoins it');
      assert.ok(result.localProgress[i] >= previousState.localProgress[i]);
      assert.ok(Math.abs(result.materialHeight[i] - previousState.materialHeight[i]) < .012, 'Material does not snap to its final coordinate');
      assert.ok(result.riseFront[i] >= 0 && result.riseFront[i] <= motion.gain[i]);
      assert.ok(result.retreatFront[i] >= 0 && result.retreatFront[i] <= motion.loss[i]);
    }
    previousState = result;
  }
  assert.ok(sampleSurfaceMotion(motion, .0001).activity < 1e-6);
  assert.ok(sampleSurfaceMotion(motion, .9999).activity < 1e-6);
  const reused = {}, expected = structuredClone(sampleSurfaceMotion(motion, .83));
  sampleSurfaceMotion(motion, .83, reused);
  sampleSurfaceMotion(motion, .2, reused);
  assert.deepEqual(sampleSurfaceMotion(motion, .83, reused), expected,
    'Returning to a paused time does not depend on previously displayed motion');
});

test('the coherent filling and withdrawal order changes timing only and fully settles before the next observation', () => {
  const motion = createSurfaceSequence(base, [frame([1, 4, 2, 3, null]), frame([2, 3, 1, 4, null])]).motions[0];
  const early = sampleSurfaceMotion(motion, .1);
  assert.ok(early.localProgress[0] > 0 && early.localProgress[3] === 0, 'Lower areas fill before higher areas');
  assert.ok(early.localProgress[1] > 0 && early.localProgress[2] === 0, 'Higher areas withdraw before lower areas');
  assert.ok(motion.delay.every(value => value >= 0 && value <= .220001));
  const settled = sampleSurfaceMotion(motion, .861);
  assert.deepEqual(settled.z, motion.to.z); assert.deepEqual(settled.materialHeight, motion.to.z);
  assert.deepEqual(settled.retained, motion.to.retained);
  assert.ok(settled.riseFront.every(value => value === 0)); assert.ok(settled.retreatFront.every(value => value === 0));
  const constant = createSurfaceSequence(base, [frame(3), frame(3)]).motions[0];
  assert.ok(constant.delay.every(value => value === 0));
  assert.deepEqual(sampleSurfaceMotion(constant, .5).z, constant.from.z);
});

test('deprecated retreat outputs remain bounded and reusable while the surface API carries attached material', () => {
  const motion = createSurfaceSequence(base, [frame(4), frame(1)]).motions[0];
  const output = {}, buffers = [];
  let previous = 4, previousShell = 4;
  for (let step = 0; step <= 100; step++) {
    const t = step / 100, moment = sampleSurfaceMotion(motion, t, output);
    assert.equal(moment, output); buffers.push(moment.positions);
    assert.ok(moment.z[0] <= previous); previous = moment.z[0];
    assert.ok(moment.retreatZ[0] <= previousShell); previousShell = moment.retreatZ[0];
    assert.ok(moment.retreatZ[0] >= moment.z[0] && moment.retreatZ[0] <= 4);
    near(moment.retreatGap[0], moment.retreatZ[0] - moment.z[0]);
    assert.ok(moment.retreatOpacity[0] >= 0 && moment.retreatOpacity[0] <= 1);
    if (t === 0 || t === 1) assert.equal(moment.retreatGap[0], 0);
  }
  assert.ok(buffers.every(item => item === buffers[0]), 'Per-frame positions are reused');
  assert.ok(sampleSurfaceMotion(motion, .32).retreatGap[0] > motion.loss[0] * .3);
  assert.equal(sampleSurfaceMotion(motion, .5).eased, .5);
  assert.equal(sampleSurfaceMotion(motion, -2).eased, 0); assert.equal(sampleSurfaceMotion(motion, 5).eased, 1);
  assert.equal(sampleSurfaceMotion(motion, NaN), null);
});

test('retained rises peel from the top before the older base and a later rise creates new memory', () => {
  const sequence = createSurfaceSequence(base, [1, 2, 3, .5, 1.5].map(z => frame(z)));
  assert.deepEqual(sequence.snapshots.map(s => s.retained[0]), [0, 1, 2, 0, 1]);
  const loss = sequence.motions[2];
  for (const t of [.1, .25, .5, .8, .95]) {
    const result = sampleSurfaceMotion(loss, t);
    near(result.retained[0], Math.max(0, result.z[0] - 1));
  }
  assert.deepEqual(sequence.snapshots[4].layers.map(layer => [layer.fromIndex, layer.toIndex]), [[3, 4]]);
  const direct = sampleSurfaceMotion(sequence.motions[3], .6);
  sampleSurfaceMotion(sequence.motions[0], 1); sampleSurfaceMotion(sequence.motions[2], .8);
  assert.deepEqual(sampleSurfaceMotion(sequence.motions[3], .6), direct, 'No browsing history or wall time enters the model');
});

test('changed coverage crossfades actual meshes without retaining stale interpolation buffers or missing-cell history', () => {
  const sequence = createSurfaceSequence(base, [frame(1), frame(2), frame(3, [0, 1, 2]), frame(4, [0, 1, 2])]);
  const output = sampleSurfaceMotion(sequence.motions[0], .5);
  const changed = sequence.motions[1]; assert.equal(changed.compatible, false);
  const result = sampleSurfaceMotion(changed, .5, output);
  assert.equal(result.mode, 'crossfade'); assert.equal(result.positions, null); assert.equal(result.indices, null);
  for (const key of ['materialHeight', 'localProgress', 'riseFront', 'retreatFront']) assert.equal(result[key], null);
  assert.equal(result.activity, 0, 'Incompatible coverage cannot retain a prior frame\'s change emphasis');
  assert.equal(result.fromOpacity, .5); assert.equal(result.toOpacity, .5);
  assert.deepEqual([...changed.to.retained], [0, 0, 0, 0, 0]);
  assert.equal(changed.to.resetAt, 2); assert.equal(changed.to.observed[3], 0);
  assert.equal(sampleSurfaceMotion(changed, 1).toOpacity, 1);
  const restored = sampleSurfaceMotion(sequence.motions[2], .5, output);
  assert.equal(restored.mode, 'surface'); assert.ok(restored.positions instanceof Float32Array);
  assert.equal(restored.activity, 1);
  for (const key of ['materialHeight', 'localProgress', 'riseFront', 'retreatFront']) assert.ok(restored[key] instanceof Float32Array);
  assert.equal(restored.retained[3], 0); assert.equal(restored.retreatOpacity[3], 0);
});

test('null/NaN outside observation coverage never become a measured zero or a rendered triangle', () => {
  for (const missing of [null, undefined, NaN, Infinity]) {
    const sequence = createSurfaceSequence(base, [frame([1, 2, 3, 4, missing]), frame([2, 1, 4, 3, missing])]);
    assert.ok(sequence);
    const snapshot = sequence.snapshots[0], result = sampleSurfaceMotion(sequence.motions[0], .5);
    assert.equal(snapshot.observed[4], 0); assert.ok(![...snapshot.indices].includes(4));
    assert.equal(result.gain[4], 0); assert.equal(result.loss[4], 0); assert.equal(result.retained[4], 0);
    for (const key of ['materialHeight', 'localProgress', 'riseFront', 'retreatFront']) assert.equal(result[key][4], 0);
    assert.equal(createSurfaceSequence(base, [frame([missing, 2, 3, 4, 0])]), null,
      'A null referenced by a source triangle is rejected, never coerced to zero');
  }
});

test('invalid grids and broken source triangles fail before they can create geometry', () => {
  for (const bad of [[0, 0, 2], [0, 1, 99], [-1, 1, 2], [.5, 1, 2], [0, 1]]) assert.equal(createSurfaceSequence(base, [frame(1, bad)]), null);
  assert.equal(createSurfaceSequence(base, [frame([1e40, 1, 1, 1, 0])]), null);
  assert.equal(createSurfaceSequence({ ...base, xy: [0, 0, 1, 0, NaN, 1, 0, 1, 5, 5] }, [frame(1)]), null);
  assert.equal(createSurfaceSequence({ xy: [0, 0, 1, 0, 2, 0], faces: [] }, [{ z: [1, 1, 1], triangles: [0, 1, 2] }]), null);
  assert.equal(createSurfaceSequence(base, []), null); assert.equal(createSurfaceSequence(null, [frame(1)]), null);
});

function packet(path) {
  let bytes = readFileSync(path); if (bytes[0] === 31 && bytes[1] === 139) bytes = gunzipSync(bytes);
  const size = bytes.readUInt32LE(8), start = bytes.readUInt32LE(12), header = JSON.parse(bytes.subarray(16, 16 + size));
  const result = {};
  for (const [name, spec] of Object.entries(header.arrays)) {
    const Type = { float32: Float32Array, float64: Float64Array, uint32: Uint32Array }[spec.dtype];
    result[name] = new Type(Uint8Array.from(bytes.subarray(start + spec.byte_offset, start + spec.byte_offset + spec.byte_length)).buffer);
  }
  return result;
}

test('all 33 actual annual/monthly frames retain original indexed positions and bounded local rise/retreat motion', () => {
  let frameCount = 0, motionCount = 0, actualGains = 0, actualLosses = 0;
  for (const edition of ['../dist/', '../dist/recent/']) {
    const root = new URL(edition, import.meta.url), manifest = JSON.parse(readFileSync(new URL('data/manifest.json', root)));
    for (const region of manifest.regions) {
      const fixed = packet(new URL(region.webgl.static_url, root));
      const frames = region.webgl.frames.absolute.map(item => packet(new URL(item.url, root)));
      const original = frames.map(f => new Float32Array(f.z));
      const sequence = createSurfaceSequence(fixed, frames); assert.ok(sequence, `${edition} ${region.id}`);
      frameCount += frames.length;
      for (let k = 0; k < frames.length; k++) {
        const snapshot = sequence.snapshots[k];
        assert.deepEqual(snapshot.indices, frames[k].triangles);
        for (let i = 0; i < snapshot.z.length; i++) {
          if (!snapshot.observed[i]) { assert.equal(snapshot.retained[i], 0); continue; }
          assert.equal(snapshot.z[i], Math.fround(frames[k].z[i])); assert.equal(snapshot.positions[i * 3], Math.fround(fixed.xy[i * 2]));
          assert.equal(snapshot.positions[i * 3 + 1], Math.fround(fixed.xy[i * 2 + 1]));
          assert.ok(snapshot.retained[i] >= 0 && snapshot.retained[i] <= snapshot.z[i] + 1e-6);
        }
      }
      for (const motion of sequence.motions) {
        motionCount++; assert.equal(motion.compatible, true);
        let previousState = sampleSurfaceMotion(motion, 0);
        for (const t of [0, .1, .2, .35, .5, .65, .8, .861, 1]) {
          const state = sampleSurfaceMotion(motion, t);
          for (let i = 0; i < sequence.count; i++) {
            if (!state.observed[i]) continue;
            const lo = Math.min(motion.from.z[i], motion.to.z[i]), hi = Math.max(motion.from.z[i], motion.to.z[i]);
            assert.ok(state.z[i] >= lo && state.z[i] <= hi);
            assert.ok(state.materialHeight[i] >= lo && state.materialHeight[i] <= hi);
            assert.ok(state.localProgress[i] >= 0 && state.localProgress[i] <= 1);
            assert.ok(state.riseFront[i] >= 0 && state.riseFront[i] <= motion.gain[i]);
            assert.ok(state.retreatFront[i] >= 0 && state.retreatFront[i] <= motion.loss[i]);
            const sign = Math.sign(motion.delta[i]);
            assert.ok(sign * (state.z[i] - previousState.z[i]) >= 0);
            assert.ok(sign * (state.materialHeight[i] - previousState.materialHeight[i]) >= 0);
            assert.ok(sign * (state.z[i] - state.materialHeight[i]) >= 0);
            if (t === 0 || t >= .861) {
              assert.equal(state.materialHeight[i], state.z[i]);
              assert.equal(state.riseFront[i], 0); assert.equal(state.retreatFront[i], 0);
            }
            assert.ok(state.retained[i] >= 0 && state.retained[i] <= state.z[i] + 1e-6);
            assert.ok(state.retreatZ[i] >= state.z[i]);
            if (motion.loss[i] === 0) assert.equal(state.retreatGap[i], 0);
            else assert.ok(state.retreatZ[i] <= motion.from.z[i]);
            if (t === 0 || t === 1) assert.equal(state.retreatGap[i], 0);
            if (t === .5) { actualGains += motion.gain[i] > 0; actualLosses += state.retreatGap[i] > 0; }
          }
          previousState = state;
        }
      }
      frames.forEach((f, i) => assert.deepEqual(f.z, original[i]));
    }
  }
  assert.equal(frameCount, 33); assert.equal(motionCount, 27);
  assert.ok(actualGains > 0 && actualLosses > 0);
});
