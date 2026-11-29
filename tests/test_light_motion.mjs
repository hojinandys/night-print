import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import {
  observedLightField, lightDeltaStrength, lightEnvelope,
} from '../dist/surface-transition.mjs';

const base = {
  xy: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1, 5, 5]),
  faces: new Uint32Array([0, 1, 2, 3]),
};
const frame = (z, triangles = [0, 1, 2, 0, 2, 3]) => ({
  z: new Float32Array(z), triangles: new Uint32Array(triangles),
});

test('light accents preserve both observations and use signed endpoint differences only', () => {
  const from = frame([2, 4, 3, 1, 10]), to = frame([2.125, 3.75, 3, 1.5, 1000]);
  const before = { from: structuredClone(from), to: structuredClone(to), base: structuredClone(base) };
  const field = observedLightField(from, to, base);
  assert.deepEqual(Array.from(field.delta), [.125, -.25, 0, .5, 0]);
  assert.deepEqual(field.samples, [0, 1, 3]);
  assert.deepEqual(from, before.from);
  assert.deepEqual(to, before.to);
  assert.deepEqual(base, before.base);
  // An unobserved, unused vertex must not gain an accent even if its stored
  // height changes dramatically. No thread can be created outside the mask.
  assert.ok(field.samples.every(i => from.triangles.includes(i)));
});

test('unchanged observations have no highlights and no sampled filaments', () => {
  const from = frame([1, 2, 3, 4, 5]);
  const field = observedLightField(from, structuredClone(from), base);
  assert.ok(field.delta.every(d => d === 0));
  assert.deepEqual(field.samples, []);
  assert.equal(lightDeltaStrength(0), 0);
});

test('a changed observation footprint cannot be bridged by light accents', () => {
  const from = frame([1, 2, 3, 4, 5]);
  assert.equal(observedLightField(from, frame([2, 3, 4, 5, 6], [0, 1, 2]), base), null);
  assert.equal(observedLightField(from, frame([2, 3, 4, 5, 6], [0, 1, 2, 0, 1, 3]), base), null);
  assert.equal(observedLightField(from, frame([2, 3, NaN, 5, 6]), base), null);
  assert.equal(observedLightField(from, frame([2, 3, 4, 5, Infinity]), base), null);
  assert.equal(observedLightField(from, frame([2, 3, 4, 5]), base), null);
  // Either diagonal of the same fully observed convex quad is permissible.
  assert.notEqual(observedLightField(from, frame([2, 3, 4, 5, 6], [0, 1, 3, 1, 2, 3]), base), null);
});

test('equal changes keep equal strength regardless of baseline or other changes', () => {
  const from = frame([1, 1, 1, 1, 0]);
  const modest = observedLightField(from, frame([1.125, .875, 1.25, .75, 0]), base);
  const mixed = observedLightField(frame([8, 8, 8, 8, 0]), frame([8.125, 7.875, 100, .5, 0]), base);
  assert.equal(lightDeltaStrength(modest.delta[0]), lightDeltaStrength(mixed.delta[0]));
  assert.equal(lightDeltaStrength(modest.delta[1]), lightDeltaStrength(mixed.delta[1]));
  assert.equal(lightDeltaStrength(.125), lightDeltaStrength(-.125));
  assert.ok(lightDeltaStrength(.25) > lightDeltaStrength(.125));
  assert.ok(lightDeltaStrength(10) <= 1);
  for (const invalid of [NaN, Infinity, -Infinity]) assert.equal(lightDeltaStrength(invalid), 0);
});

test('light envelope leaves exact endpoint observations unlit and fades continuously', () => {
  for (const t of [-2, 0, 1, 3]) assert.equal(lightEnvelope(t), 0);
  assert.equal(lightEnvelope(.5), 1);
  for (const t of [.001, .1, .25, .75, .9, .999]) {
    assert.ok(lightEnvelope(t) > 0 && lightEnvelope(t) <= 1);
    assert.ok(Math.abs(lightEnvelope(t) - lightEnvelope(1 - t)) < 1e-12);
  }
  assert.ok(lightEnvelope(.001) < lightEnvelope(.01));
  assert.ok(lightEnvelope(.999) < lightEnvelope(.99));
});

test('spatial filament sampling is deterministic, bounded and independent of change ranking', () => {
  const count = 6000;
  const triangles = new Uint32Array(Array.from({ length: count }, (_, i) => i));
  const first = { z: new Float32Array(count).fill(2), triangles };
  const second = { z: new Float32Array(count).fill(2.25), triangles };
  const differentlyRanked = { z: new Float32Array(Array.from({ length: count }, (_, i) => 2 + (i % 2 ? -.125 : .5))), triangles };
  for (const limit of [1, 7, 1800]) {
    const a = observedLightField(first, second, undefined, limit);
    const b = observedLightField(first, differentlyRanked, undefined, limit);
    assert.ok(a.samples.length <= limit);
    assert.equal(new Set(a.samples).size, a.samples.length);
    assert.deepEqual(a.samples, b.samples);
    assert.deepEqual(a.samples, observedLightField(first, second, undefined, limit).samples);
    assert.ok(a.samples.every(i => Number.isInteger(i) && i >= 0 && i < count));
  }
});

function packet(path) {
  let bytes = readFileSync(path);
  if (bytes[0] === 31 && bytes[1] === 139) bytes = gunzipSync(bytes);
  const size = bytes.readUInt32LE(8), start = bytes.readUInt32LE(12);
  const header = JSON.parse(bytes.subarray(16, 16 + size));
  const result = {};
  for (const [name, spec] of Object.entries(header.arrays)) {
    const Type = { float32: Float32Array, float64: Float64Array, uint32: Uint32Array }[spec.dtype];
    const copy = bytes.subarray(start + spec.byte_offset, start + spec.byte_offset + spec.byte_length);
    result[name] = new Type(Uint8Array.from(copy).buffer);
  }
  return result;
}

test('all shipped annual and monthly brightness pairs yield finite, correctly signed, mask-bound accents', () => {
  let pairs = 0, expectedPairs = 0, gains = 0, losses = 0;
  for (const edition of ['../dist/', '../dist/recent/']) {
    const root = new URL(edition, import.meta.url);
    const manifest = JSON.parse(readFileSync(new URL('data/manifest.json', root)));
    expectedPairs += manifest.regions.length * (manifest.years.length - 1);
    for (const region of manifest.regions) {
      const fixed = packet(new URL(region.webgl.static_url, root));
      const frames = region.webgl.frames.absolute.map(item => packet(new URL(item.url, root)));
      for (let f = 1; f < frames.length; f++) {
        const from = frames[f - 1], to = frames[f], field = observedLightField(from, to, fixed);
        const label = `${edition} ${region.id} ${f}`;
        assert.ok(field, label);
        assert.ok(field.samples.length <= 1800, label);
        const used = new Set(from.triangles || fixed.faces);
        for (let i = 0; i < field.delta.length; i++) {
          const d = field.delta[i], expected = used.has(i) ? Math.fround(to.z[i] - from.z[i]) : 0;
          assert.ok(Number.isFinite(d), label);
          assert.equal(d, expected, label);
          assert.ok(Number.isFinite(lightDeltaStrength(d)), label);
          if (d > 0) gains++; else if (d < 0) losses++;
        }
        assert.ok(field.samples.every(i => used.has(i)), label);
        pairs++;
      }
    }
  }
  assert.equal(pairs, expectedPairs, 'Every manifest observation interval is tested, including future updates');
  assert.ok(pairs > 0);
  assert.ok(gains > 0 && losses > 0, 'Shipped data exercises both accumulation and disappearance');
});
