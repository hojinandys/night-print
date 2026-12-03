import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { radianceReading, magnitudeStrength, pairSummary } from '../dist/gallery-magnitude.mjs';

const height = radiance => 2.8 * Math.log1p(radiance) / Math.log(101);
const near = (a, b, tolerance = 1e-6) => assert.ok(Math.abs(a - b) <= tolerance, `${a} differs from ${b}`);
const motion = (a, b, observed = a.map(() => 1)) => ({
  compatible: true, count: a.length, observed: new Uint8Array(observed),
  from: { z: new Float32Array(a.map(height)), observed: new Uint8Array(observed) },
  to: { z: new Float32Array(b.map(height)), observed: new Uint8Array(observed) },
});

test('endpoint radiance inversion restores a fixed quantity independent of starting brightness', () => {
  const source = motion([0, 2, 50, 100, 10, 3], [2, 4, 52, 102, 7, 3]), before = structuredClone(source);
  const result = radianceReading(source);
  assert.ok(result.gain instanceof Float32Array); assert.ok(result.loss instanceof Float32Array);
  for (const i of [0, 1, 2, 3]) near(result.gain[i], 2, 5e-5);
  near(result.loss[4], 3, 1e-5); assert.equal(result.gain[4], 0); assert.equal(result.loss[5], 0);
  for (let i = 0; i < source.count; i++) assert.ok(result.gain[i] === 0 || result.loss[i] === 0);
  assert.deepEqual(source, before); result.gain[0] = 999; result.loss[4] = 999;
  assert.deepEqual(source, before, 'Output arrays never alias source heights or masks');
  near(radianceReading(source).gain[0], 2);
});

test('real zero is observed while missing vertices never produce a synthetic zero observation', () => {
  const source = motion([0, 0, NaN], [0, 2, NaN], [1, 1, 0]);
  const result = radianceReading(source);
  assert.deepEqual([...result.loss], [0, 0, 0]); near(result.gain[1], 2);
  assert.equal(result.gain[0], 0); assert.equal(result.gain[2], 0);
  assert.equal(radianceReading(motion([NaN], [NaN], [0])), null);
  assert.equal(radianceReading(motion([0], [0])).gain[0], 0);
});

test('invalid, incompatible or non-absolute height data fail without stale color arrays', () => {
  const bad = edit => { const source = motion([1, 2], [3, 4]); edit(source); assert.equal(radianceReading(source), null); };
  bad(source => { source.compatible = false; });
  bad(source => { source.count = 0; }); bad(source => { source.count = 2.5; });
  bad(source => { source.to.z = [1]; }); bad(source => { source.observed = [1]; });
  bad(source => { source.to.observed[0] = 0; }); bad(source => { source.observed[0] = 2; });
  for (const value of [NaN, Infinity, -1, null, '1', 1000]) bad(source => { source.from.z = [value, 1]; });
  assert.equal(radianceReading(null), null); assert.equal(radianceReading({}), null);
});

test('magnitude strength has a fixed symmetric neutral interval, quantitative ticks and explicit maximum', () => {
  for (const value of [0, .1, .5]) assert.equal(magnitudeStrength(value), 0);
  let last = -1;
  for (const value of [0, .5, 1, 2, 5, 10, 100]) {
    const actual = magnitudeStrength(value);
    assert.equal(actual, magnitudeStrength(-value)); assert.ok(actual >= last && actual >= 0 && actual <= 1); last = actual;
    if (value > .5 && value < 10) near(actual, (Math.asinh(value) - Math.asinh(.5)) / (Math.asinh(10) - Math.asinh(.5)), 1e-14);
  }
  assert.equal(magnitudeStrength(10), 1); assert.equal(magnitudeStrength(100), 1);
  assert.ok(magnitudeStrength(.500001) < 1e-6);
  for (const value of [NaN, Infinity, undefined, null, '2']) assert.equal(magnitudeStrength(value), 0);
});

const comparison = () => ({ from: 2022, to: 2023, from_mean: 10, to_mean: 12, mean_change: 2, percent_change: 20,
  lower_area_pct: 35, unchanged_area_pct: 5, higher_area_pct: 60,
  decrease_beyond_pct: { '0.1': 35, '0.5': 20, '1': 10 },
  small_change_area_pct: { '0.1': 5, '0.5': 35, '1': 60 },
  increase_beyond_pct: { '0.1': 60, '0.5': 45, '1': 30 } });

test('pair summary uses exact endpoint means and 0.5-threshold area shares, not strict signs or baseline', () => {
  const right = comparison(), source = { comparisons: [{ ...right, from: 2015, mean_change: 99 }, right] }, before = structuredClone(source);
  const summary = pairSummary(source, 2022, 2023);
  assert.deepEqual(summary, { from: 10, to: 12, delta: 2, percent: 20, lower: 20, small: 35, higher: 45 });
  summary.lower = 0; assert.deepEqual(source, before);
  assert.equal(pairSummary(source, 2023, 2022), null);
  assert.equal(pairSummary(source, '2022', 2023), null);
  assert.equal(pairSummary(source, 2022.5, 2023), null);
  const zero = { ...right, from_mean: 0, to_mean: 2, mean_change: 2, percent_change: null };
  assert.equal(pairSummary({ comparisons: [zero] }, 2022, 2023).percent, null);
});

test('pair summary rejects duplicate, missing, malformed and non-partitioning records', () => {
  const bad = edit => { const entry = comparison(); edit(entry); assert.equal(pairSummary({ comparisons: [entry] }, 2022, 2023), null); };
  bad(entry => { delete entry.decrease_beyond_pct['0.5']; });
  bad(entry => { entry.small_change_area_pct['0.5'] = 99; });
  bad(entry => { entry.increase_beyond_pct['0.5'] = -1; });
  bad(entry => { entry.decrease_beyond_pct['0.5'] = 101; });
  bad(entry => { entry.to_mean = NaN; }); bad(entry => { entry.mean_change = 999; });
  bad(entry => { entry.percent_change = Infinity; }); bad(entry => { entry.percent_change = null; });
  bad(entry => { entry.from_mean = 0; entry.mean_change = 12; entry.percent_change = 0; });
  bad(entry => { delete entry.from_mean; entry.mean = 10; });
  bad(entry => { delete entry.mean_change; entry.change = 2; });
  bad(entry => { entry.small_change_area_pct['0.5'] = '35'; });
  assert.equal(pairSummary({ comparisons: [comparison(), comparison()] }, 2022, 2023), null);
  for (const source of [null, {}, { comparisons: [] }]) assert.equal(pairSummary(source, 2022, 2023), null);
});

function packet(path) {
  const bytes = gunzipSync(readFileSync(path)), size = bytes.readUInt32LE(8), start = bytes.readUInt32LE(12);
  const header = JSON.parse(bytes.subarray(16, 16 + size)), result = {};
  for (const [name, spec] of Object.entries(header.arrays)) {
    const Type = { float32: Float32Array, float64: Float64Array, uint32: Uint32Array }[spec.dtype];
    result[name] = new Type(Uint8Array.from(bytes.subarray(start + spec.byte_offset, start + spec.byte_offset + spec.byte_length)).buffer);
  }
  return result;
}

test('all published area comparisons retain their source numbers and observed frame pairs recover finite radiance deltas', () => {
  let summaries = 0, motions = 0;
  for (const edition of ['../dist/', '../dist/recent/']) {
    const root = new URL(edition, import.meta.url), manifest = JSON.parse(readFileSync(new URL('data/manifest.json', root)));
    for (const region of manifest.regions) {
      const interaction = JSON.parse(readFileSync(new URL(region.interaction_url, root)));
      for (const source of [interaction, ...interaction.districts]) for (const pair of source.comparisons) {
        const result = pairSummary(source, pair.from, pair.to); assert.ok(result, `${edition} ${region.id} ${source.id || 'region'} ${pair.from}→${pair.to}`);
        assert.equal(result.from, pair.from_mean); assert.equal(result.to, pair.to_mean); assert.equal(result.delta, pair.mean_change);
        assert.equal(result.percent, pair.percent_change); assert.equal(result.lower, pair.decrease_beyond_pct['0.5']);
        assert.equal(result.small, pair.small_change_area_pct['0.5']); assert.equal(result.higher, pair.increase_beyond_pct['0.5']);
        near(result.lower + result.small + result.higher, 100, 1e-5); summaries++;
      }
      const frames = region.webgl.frames.absolute.map(item => packet(new URL(item.url, root)));
      for (let i = 1; i < frames.length; i++) {
        const a = frames[i - 1], b = frames[i], count = a.z.length;
        const observed = new Uint8Array(count), targetObserved = new Uint8Array(count);
        for (const index of a.triangles) observed[index] = 1;
        for (const index of b.triangles) targetObserved[index] = 1;
        const from = { z: a.z, observed }, to = { z: b.z, observed: targetObserved };
        const source = { count, compatible: true, from, to, observed }, original = [new Float32Array(a.z), new Float32Array(b.z)];
        const result = radianceReading(source); assert.ok(result);
        for (let j = 0; j < count; j++) {
          if (!observed[j]) { assert.equal(result.gain[j], 0); assert.equal(result.loss[j], 0); continue; }
          const delta = Math.expm1(b.z[j] * Math.log(101) / 2.8) - Math.expm1(a.z[j] * Math.log(101) / 2.8);
          near(result.gain[j], Math.max(0, delta), Math.max(1e-6, Math.abs(delta) * 1e-6));
          near(result.loss[j], Math.max(0, -delta), Math.max(1e-6, Math.abs(delta) * 1e-6));
          assert.ok(result.gain[j] === 0 || result.loss[j] === 0);
        }
        assert.deepEqual(a.z, original[0]); assert.deepEqual(b.z, original[1]); motions++;
      }
    }
  }
  assert.equal(summaries, 3910); assert.equal(motions, 27);
});
