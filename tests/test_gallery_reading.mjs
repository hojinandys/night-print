import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { createSurfaceSequence } from '../dist/gallery-surface.mjs';
import { adjacentReading, locationGuide, districtReadings, strongestDistricts } from '../dist/gallery-reading.mjs';

const base = { xy: new Float64Array([0, 0, 1, 0, 1, 1, 0, 1, 9, 9]), faces: new Uint32Array([0, 1, 2, 3]) };
const frame = z => ({ z: new Float32Array([...z, NaN]), triangles: new Uint32Array([0, 1, 2, 0, 2, 3]) });
const sequence = () => createSurfaceSequence(base, [frame([1, 2, 3, 4]), frame([2, 1, 3, 5]), frame([1, 3, 2, 6])]);
const near = (a, b, tolerance = 1e-9) => assert.ok(Math.abs(a - b) <= tolerance, `${a} differs from ${b}`);

const district = (id, from, to) => ({ id, name: `지역 ${id}`,
  means: [999, 999, 999], change: 999, percent_change: 999,
  series: [{ year: 2023, mean: to, change: 999, percent_change: 999 },
    { year: 2015, mean: 100 }, { year: 2022, mean: from, change: 999, percent_change: 999 }] });

test('district readings match actual years and do not reuse the first-year baseline or array order', () => {
  const region = { districts: [district('a', 10, 12), district('b', 10, 7)] }, before = structuredClone(region);
  const readings = districtReadings(region, 2022, 2023);
  assert.deepEqual(readings, [
    { id: 'a', name: '지역 a', from: 10, to: 12, delta: 2, percent: 20 },
    { id: 'b', name: '지역 b', from: 10, to: 7, delta: -3, percent: -30 },
  ]);
  assert.deepEqual(districtReadings(region, 2023, 2022).map(d => d.delta), [-2, 3]);
  assert.deepEqual(districtReadings(region, 2022, 2022).map(d => [d.delta, d.percent]), [[0, 0], [0, 0]]);
  assert.deepEqual(region, before); readings[0].from = 999;
  assert.deepEqual(region, before, 'Returned records never alias manifest records');
});

test('district readings distinguish real zero from missing data and reject ambiguous or nonfinite observations', () => {
  const region = { districts: [district('zero', 0, 2), district('zero-both', 0, 0), district('valid', 3, 4)] };
  const readings = districtReadings(region, 2022, 2023);
  assert.deepEqual(readings.slice(0, 2).map(d => [d.from, d.to, d.delta, d.percent]), [[0, 2, 2, null], [0, 0, 0, null]]);
  for (const missing of [null, undefined, NaN, Infinity, '2']) {
    assert.deepEqual(districtReadings({ districts: [district('a', missing, 2)] }, 2022, 2023), []);
    assert.deepEqual(districtReadings({ districts: [district('a', 2, missing)] }, 2022, 2023), []);
  }
  for (const years of [[2021, 2023], [2022, 2024], ['2022', 2023], [2022.5, 2023]]) assert.deepEqual(districtReadings(region, ...years), []);
  const repeatedYear = district('year', 1, 2); repeatedYear.series.push({ year: 2022, mean: 8 });
  assert.deepEqual(districtReadings({ districts: [repeatedYear] }, 2022, 2023), []);
  assert.deepEqual(districtReadings({ districts: [district('a', 1, 2), district('a', 2, 3)] }, 2022, 2023), []);
  assert.deepEqual(districtReadings({ districts: [district('1', 1, 2), district(1, 2, 3)] }, 2022, 2023), []);
  assert.deepEqual(districtReadings({ districts: [district('overflow', -Number.MAX_VALUE, Number.MAX_VALUE)] }, 2022, 2023), []);
  for (const invalid of [null, {}, { districts: null }]) assert.deepEqual(districtReadings(invalid, 2022, 2023), []);
});

test('strongest districts use mean difference, retain both directions and break ties deterministically', () => {
  const input = districtReadings({ districts: [district('z', 10, 13), district('b', 20, 17), district('a', 10, 13),
    district('small-high-percent', .01, 1), district('y', 30, 27), district('zero', 10, 10)] }, 2022, 2023);
  const before = structuredClone(input), selected = strongestDistricts(input);
  assert.deepEqual(selected.map(d => d.id), ['a', 'b']);
  assert.deepEqual(strongestDistricts([...input].reverse()), selected);
  assert.deepEqual(strongestDistricts(input.filter(d => d.delta > 0)).map(d => d.id), ['a']);
  assert.deepEqual(strongestDistricts(input.filter(d => d.delta < 0)).map(d => d.id), ['b']);
  assert.deepEqual(strongestDistricts(input.filter(d => d.delta === 0)), []);
  assert.deepEqual(strongestDistricts([input[0], { ...input[0] }]), []);
  assert.deepEqual(strongestDistricts([{ ...input[0], delta: NaN }, { ...input[1], delta: 999 }]), []);
  assert.deepEqual(strongestDistricts(null), []);
  selected[0].name = 'changed'; assert.deepEqual(input, before);
});

test('all real district adjacent pairs agree with independently exported area-weighted comparisons', () => {
  let checked = 0;
  for (const edition of ['../dist/', '../dist/recent/']) {
    const root = new URL(edition, import.meta.url), manifest = JSON.parse(readFileSync(new URL('data/manifest.json', root)));
    for (const region of manifest.regions) {
      const interaction = JSON.parse(readFileSync(new URL(region.interaction_url, root)));
      for (let i = 1; i < manifest.years.length; i++) {
        const from = manifest.years[i - 1], to = manifest.years[i], readings = districtReadings(region, from, to);
        assert.equal(readings.length, region.districts.length);
        for (const reading of readings) {
          const expected = interaction.districts.find(d => d.id === reading.id).comparisons.find(c => c.from === from && c.to === to);
          near(reading.from, expected.from_mean, 1e-7); near(reading.to, expected.to_mean, 1e-7);
          near(reading.delta, expected.mean_change, 1e-7);
          if (expected.percent_change === null) assert.equal(reading.percent, null); else near(reading.percent, expected.percent_change, 1e-7);
          checked++;
        }
        for (const strongest of strongestDistricts(readings)) {
          assert.ok(readings.some(reading => reading.id === strongest.id));
          assert.ok(readings.every(reading => strongest.delta > 0 ? reading.delta <= strongest.delta : reading.delta >= strongest.delta));
        }
      }
    }
  }
  assert.equal(checked, 43 * 9);
});

test('adjacent reading preserves the same observed pair through transition, hold and completion', () => {
  const source = sequence(), before = structuredClone(source);
  assert.equal(adjacentReading(source, 0, 'hold'), null);
  assert.equal(adjacentReading(source, 0, 'transition'), source.motions[0]);
  assert.equal(adjacentReading(source, 1, 'hold'), source.motions[0]);
  assert.equal(adjacentReading(source, 1, 'transition'), source.motions[1]);
  assert.equal(adjacentReading(source, 2, 'complete'), source.motions[1]);
  assert.equal(adjacentReading(source, 2, 'hold'), source.motions[1]);
  assert.equal(adjacentReading(source, 2, 'transition'), null);
  assert.deepEqual([...adjacentReading(source, 1, 'hold').gain], [1, 0, 0, 1, 0]);
  assert.deepEqual([...adjacentReading(source, 1, 'hold').loss], [0, 1, 0, 0, 0]);
  assert.deepEqual(source, before, 'Selection neither edits nor accumulates the source data');
});

test('adjacent reading rejects incompatible coverage, malformed arrays and fabricated changes', () => {
  const mutate = change => { const source = sequence(); change(source); assert.equal(adjacentReading(source, 0, 'transition'), null); };
  mutate(source => { source.motions[0].compatible = false; });
  mutate(source => { source.count = 0; });
  mutate(source => { source.motions[0].count++; });
  mutate(source => { source.motions[0].gain = [1]; });
  mutate(source => { source.motions[0].delta[0] = NaN; });
  mutate(source => { source.motions[0].gain[0] = -1; });
  mutate(source => { source.motions[0].loss[0] = 1; });
  mutate(source => { source.motions[0].gain[4] = 1; });
  mutate(source => { source.motions[0].to.observed[3] = 0; });
  mutate(source => { source.motions[0].delta[0] = .5; source.motions[0].gain[0] = .5; });
  mutate(source => { source.motions[0].to.z[0] = Infinity; });
  mutate(source => { source.motions[0].from = structuredClone(source.snapshots[0]); });
  mutate(source => { source.motions.pop(); });
  for (const index of [-1, 3, .5, NaN, '1']) assert.equal(adjacentReading(sequence(), index, 'hold'), null);
  for (const phase of ['paused', undefined, null]) assert.equal(adjacentReading(sequence(), 1, phase), null);
  assert.equal(adjacentReading(null, 0, 'hold'), null);
  assert.equal(adjacentReading({}, 0, 'hold'), null);
});

const outline = () => ({
  outline_points: new Float64Array([-2, -1, 2, -1, 2, 1, -2, 1, -2, -1, -1, 0, 1, 0]),
  outline_lengths: new Uint32Array([5, 2]),
});
const anchors = () => [
  { id: '11500', name: '강서구', xyz: [-1, 0, 0] },
  { id: '11350', name: '노원구', xyz: [1, 1, 0] },
  { id: '11680', name: '강남구', xyz: [1, -1, 0] },
  { id: '11110', name: '종로구', xyz: [0, 0, 0] },
];

test('guide maps original XY north up at a fixed aspect and never closes an open source line', () => {
  const guide = locationGuide(outline(), anchors(), 'seoul');
  assert.equal(guide.viewBox, '0 0 180 140'); assert.equal(guide.width, 180); assert.equal(guide.height, 140);
  assert.equal(guide.padding, 8); assert.equal(guide.north, '+Y');
  assert.deepEqual(guide.bounds, { minX: -2, minY: -1, maxX: 2, maxY: 1 });
  assert.equal(guide.scale, 41); assert.equal(guide.offsetX, 90); assert.equal(guide.offsetY, 70);
  assert.equal(guide.path, 'M8 111 L172 111 L172 29 L8 29 L8 111 Z M49 70 L131 70');
  assert.deepEqual(guide.anchors.map(a => [a.label, a.name, a.x, a.y]), [[1, '강서구', 49, 70], [2, '노원구', 131, 29], [3, '강남구', 131, 111]]);
  assert.ok(guide.anchors[1].y < guide.anchors[2].y, 'Higher original Y is north on the map');
});

test('guide owns all returned arrays and anchors; optional missing names never create invented positions', () => {
  const source = outline(), supplied = anchors(), before = structuredClone({ source, supplied });
  const first = locationGuide(source, supplied, 'seoul'), second = locationGuide(source, supplied, 'seoul');
  assert.deepEqual(first, second); assert.notEqual(first.anchors, second.anchors);
  for (const anchor of first.anchors) {
    const original = supplied.find(a => a.id === anchor.id);
    assert.deepEqual(anchor.xyz, original.xyz); assert.notEqual(anchor.xyz, original.xyz);
  }
  first.anchors[0].xyz[0] = 100; first.anchors[0].name = 'changed'; first.bounds.minX = -100;
  assert.deepEqual({ source, supplied }, before);
  assert.deepEqual(locationGuide(source, supplied, 'seoul'), second);
  assert.deepEqual(locationGuide(source, [], 'seoul').anchors, []);
  assert.deepEqual(locationGuide(source, undefined, 'seoul').anchors, []);
  const partial = locationGuide(source, [supplied[2], { ...supplied[0], xyz: [999, 0, 0] }], 'seoul');
  assert.deepEqual(partial.anchors.map(a => [a.label, a.name]), [[1, '강남구']]);
});

test('invalid or absent source outlines fail gracefully without fabricated geography', () => {
  for (const source of [null, {}, { outline_points: [], outline_lengths: [] },
    { ...outline(), outline_points: [0, 1, 2] }, { ...outline(), outline_lengths: [5] },
    { ...outline(), outline_lengths: [5, 3] }, { ...outline(), outline_lengths: [5, 1.5] },
    { ...outline(), outline_lengths: [0, 7] }, { ...outline(), outline_points: [NaN, ...outline().outline_points.slice(1)] },
    { outline_points: [1, 0, 1, 1], outline_lengths: [2] },
    { ...outline(), header: { region: 'busan' } }]) assert.equal(locationGuide(source, anchors(), 'seoul'), null);
  for (const region of ['unknown', '__proto__', 'constructor', null]) assert.equal(locationGuide(outline(), anchors(), region), null);
  assert.deepEqual(locationGuide(outline(), [{ id: '11500', name: '강서구', xyz: [0, 0, NaN] }], 'seoul').anchors, []);
});

function packet(path) {
  let bytes = readFileSync(path); if (bytes[0] === 31 && bytes[1] === 139) bytes = gunzipSync(bytes);
  const length = bytes.readUInt32LE(8), start = bytes.readUInt32LE(12), header = JSON.parse(bytes.subarray(16, 16 + length));
  const result = { header };
  for (const [name, spec] of Object.entries(header.arrays)) {
    const Type = { float32: Float32Array, float64: Float64Array, uint32: Uint32Array }[spec.dtype];
    result[name] = new Type(Uint8Array.from(bytes.subarray(start + spec.byte_offset, start + spec.byte_offset + spec.byte_length)).buffer);
  }
  return result;
}

test('all three actual annual/monthly bases preserve every outline and match true district anchors', () => {
  const expected = { seoul: ['강서구', '노원구', '강남구'], busan: ['사하구', '해운대구', '기장군'], jeju: ['제주시', '서귀포시'] };
  let checked = 0;
  for (const edition of ['../dist/', '../dist/recent/']) {
    const root = new URL(edition, import.meta.url), manifest = JSON.parse(readFileSync(new URL('data/manifest.json', root)));
    for (const region of manifest.regions) {
      const fixed = packet(new URL(region.webgl.static_url, root)), before = structuredClone(fixed);
      const guide = locationGuide(fixed, region.webgl.district_anchors, region.id); assert.ok(guide, `${edition} ${region.id}`);
      assert.deepEqual(guide.anchors.map(a => a.name), expected[region.id]);
      assert.equal((guide.path.match(/M/g) || []).length, fixed.outline_lengths.length);
      assert.equal((guide.path.match(/[ML]/g) || []).length, fixed.outline_points.length / 2);
      for (let i = 0; i < fixed.outline_points.length; i += 2) {
        const x = fixed.outline_points[i] * guide.scale + guide.offsetX;
        const y = guide.offsetY - fixed.outline_points[i + 1] * guide.scale;
        assert.ok(x >= 8 - 1e-9 && x <= 172 + 1e-9); assert.ok(y >= 8 - 1e-9 && y <= 132 + 1e-9);
      }
      for (const [index, anchor] of guide.anchors.entries()) {
        const original = region.webgl.district_anchors.find(a => String(a.id) === anchor.id);
        assert.equal(anchor.label, index + 1); assert.deepEqual(anchor.xyz, original.xyz);
        near((anchor.x - guide.offsetX) / guide.scale, original.xyz[0]);
        near((guide.offsetY - anchor.y) / guide.scale, original.xyz[1]);
      }
      assert.deepEqual(fixed, before);
      const frames = region.webgl.frames.absolute.slice(0, 2).map(f => packet(new URL(f.url, root)));
      const actual = createSurfaceSequence(fixed, frames);
      assert.equal(adjacentReading(actual, 0, 'transition'), actual.motions[0]);
      assert.equal(adjacentReading(actual, 1, 'hold'), actual.motions[0]);
      checked++;
    }
  }
  assert.equal(checked, 6);
});
