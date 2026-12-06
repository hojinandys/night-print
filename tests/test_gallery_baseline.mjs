import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { createSurfaceSequence } from '../dist/gallery-surface.mjs';
import { createBaselineSequence, sampleBaselineMotion } from '../dist/gallery-baseline.mjs';

const height = value => 2.8 * Math.log1p(value) / Math.log(101);
const near = (a, b, tolerance = 5e-5) => assert.ok(Math.abs(a - b) <= tolerance, `${a} differs from ${b}`);
const base = { xy: new Float64Array([0, 0, 1, 0, 1, 1, 0, 1, 7, 7]), faces: new Uint32Array([0, 1, 2, 3]) };
const triangles = [0, 1, 2, 0, 2, 3], alternate = [0, 1, 3, 1, 2, 3];
const frame = (values, indices = triangles) => ({ z: new Float32Array([...values.map(height), NaN]), triangles: new Uint32Array(indices) });
const source = () => createSurfaceSequence(base, [frame([20, 20, 20, 20]), frame([30, 15, 20, 30]), frame([32, 18, 20, 25], alternate)]);

test('a fixed first-observation baseline gives exact zero and preserves original XY, indices, masks and sources', () => {
  const original = source(), before = structuredClone(original), result = createBaselineSequence(original);
  assert.ok(result); assert.equal(result.baselineIndex, 0);
  assert.ok(result.snapshots[0].deltaRadiance.every(value => value === 0)); assert.ok(result.snapshots[0].z.every(value => value === 0));
  for (let k = 0; k < result.snapshots.length; k++) {
    const snapshot = result.snapshots[k], input = original.snapshots[k];
    assert.deepEqual(snapshot.indices, input.indices); assert.notEqual(snapshot.indices, input.indices);
    assert.deepEqual(snapshot.observed, input.observed); assert.notEqual(snapshot.observed, input.observed);
    for (let i = 0; i < result.count; i++) {
      assert.equal(snapshot.positions[i * 3], input.positions[i * 3]); assert.equal(snapshot.positions[i * 3 + 1], input.positions[i * 3 + 1]);
    }
  }
  near(result.snapshots[1].deltaRadiance[0], 10); near(result.snapshots[1].deltaRadiance[1], -5);
  near(result.snapshots[2].deltaRadiance[0], 12); near(result.snapshots[2].deltaRadiance[1], -2);
  assert.deepEqual(original, before); result.snapshots[1].positions[0] = 99; result.snapshots[1].indices[0] = 4;
  assert.deepEqual(original, before);
});

test('the shared signed asinh scale supports negative heights without clipping or city normalization', () => {
  const result = createBaselineSequence(createSurfaceSequence(base, [frame([20, 20, 20, 20]), frame([30, 10, 120, 20])]));
  near(result.snapshots[1].z[0], 1.6); near(result.snapshots[1].z[1], -1.6);
  assert.ok(result.snapshots[1].z[2] > 1.6); assert.equal(result.snapshots[1].z[3], 0);
  const doubled = createBaselineSequence(source(), { heightScale: 2 * result.heightScale });
  near(doubled.snapshots[1].z[0], 3.2);
});

test('both +10 to +12 and -5 to -2 rise monotonically because the reference observation does not move', () => {
  const result = createBaselineSequence(source()), motion = result.motions[1];
  let previous = sampleBaselineMotion(motion, 0), reusable = {};
  for (let step = 0; step <= 100; step++) {
    const sample = sampleBaselineMotion(motion, step / 100, reusable);
    for (const i of [0, 1]) { assert.ok(sample.z[i] >= previous.z[i]); assert.ok(sample.deltaRadiance[i] >= previous.deltaRadiance[i]); }
    for (let i = 0; i < result.count; i++) {
      const min = Math.min(motion.from.deltaRadiance[i], motion.to.deltaRadiance[i]), max = Math.max(motion.from.deltaRadiance[i], motion.to.deltaRadiance[i]);
      assert.ok(sample.deltaRadiance[i] >= min && sample.deltaRadiance[i] <= max);
      near(sample.z[i], result.heightScale * Math.asinh(sample.deltaRadiance[i]), 1e-6);
      assert.ok(sample.gain[i] === 0 || sample.loss[i] === 0);
    }
    previous = structuredClone(sample);
  }
  const buffer = reusable.positions; sampleBaselineMotion(motion, .2, reusable); assert.equal(reusable.positions, buffer);
  for (const [t, endpoint] of [[0, motion.from], [1, motion.to]]) {
    const sample = sampleBaselineMotion(motion, t);
    assert.deepEqual(sample.positions, endpoint.positions); assert.deepEqual(sample.z, endpoint.z);
    assert.deepEqual(sample.deltaRadiance, endpoint.deltaRadiance); assert.equal(sample.indices, endpoint.indices);
  }
});

test('holes remain absent and coverage changes fail closed rather than becoming zero-valued surface', () => {
  const result = createBaselineSequence(source());
  for (const snapshot of result.snapshots) { assert.equal(snapshot.observed[4], 0); assert.ok(!snapshot.indices.includes(4)); assert.equal(snapshot.deltaRadiance[4], 0); }
  const changed = createSurfaceSequence(base, [frame([20, 20, 20, 20]), frame([30, 15, 20, 30], [0, 1, 2])]);
  assert.equal(createBaselineSequence(changed), null);
  const invalid = source(); invalid.snapshots[1].positions[0] += .1;
  assert.equal(createBaselineSequence(invalid), null);
  for (const value of [null, {}, { count: 1, snapshots: [], motions: [] }]) assert.equal(createBaselineSequence(value), null);
  for (const scale of [0, -1, NaN, Infinity]) assert.equal(createBaselineSequence(source(), { heightScale: scale }), null);
  assert.equal(sampleBaselineMotion(null, .5), null); assert.equal(sampleBaselineMotion(result.motions[0], NaN), null);
});

function packet(path) {
  const bytes = gunzipSync(readFileSync(path)), length = bytes.readUInt32LE(8), start = bytes.readUInt32LE(12);
  const header = JSON.parse(bytes.subarray(16, 16 + length)), result = {};
  for (const [name, spec] of Object.entries(header.arrays)) {
    const Type = { float32: Float32Array, float64: Float64Array, uint32: Uint32Array }[spec.dtype];
    result[name] = new Type(Uint8Array.from(bytes.subarray(start + spec.byte_offset, start + spec.byte_offset + spec.byte_length)).buffer);
  }
  return result;
}

test('all six published editions preserve actual first/latest endpoint differences in the standalone prototype', () => {
  let checked = 0;
  for (const edition of ['../dist/', '../dist/recent/']) {
    const root = new URL(edition, import.meta.url), manifest = JSON.parse(readFileSync(new URL('data/manifest.json', root)));
    for (const region of manifest.regions) {
      const fixed = packet(new URL(region.webgl.static_url, root));
      const list = region.webgl.frames.absolute, frames = [list[0], list.at(-1)].map(item => packet(new URL(item.url, root)));
      const original = createSurfaceSequence(fixed, frames), before = structuredClone(original), result = createBaselineSequence(original);
      assert.ok(result, `${edition} ${region.id}`); const end = result.snapshots[1];
      assert.deepEqual(end.indices, frames[1].triangles);
      for (let i = 0; i < result.count; i++) {
        assert.equal(result.snapshots[0].deltaRadiance[i], 0); assert.equal(result.snapshots[0].z[i], 0);
        if (!end.observed[i]) continue;
        const expected = Math.expm1(frames[1].z[i] * Math.log(101) / 2.8) - Math.expm1(frames[0].z[i] * Math.log(101) / 2.8);
        near(end.deltaRadiance[i], expected, Math.max(1e-5, Math.abs(expected) * 1e-6));
        near(end.z[i], result.heightScale * Math.asinh(end.deltaRadiance[i]), 1e-6);
      }
      assert.deepEqual(sampleBaselineMotion(result.motions[0], 1).positions, end.positions);
      assert.deepEqual(original, before); checked++;
    }
  }
  assert.equal(checked, 6);
});
