import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { prepareDistrictBoundaries, updateDistrictBoundaries } from '../dist/gallery-boundaries.mjs';
import { createSurfaceSequence } from '../dist/gallery-surface.mjs';

const near = (actual, expected, epsilon = 1e-6) => assert.ok(Math.abs(actual - expected) <= epsilon, `${actual} != ${expected}`);
const base = { xy: new Float64Array([0, 0, 1, 0, 1, 1, 0, 1]), faces: new Uint32Array([0, 1, 2, 3]) };
const surface = createSurfaceSequence(base, [{ z: new Float32Array([3, 4, 6, 5]) }]).snapshots[0];
function interaction(polygons, id = 'a') {
  return { coordinates: { system: 'original_relief_world_xy' }, districts: [{ id, name: '구역', polygons }] };
}
const polygon = (outer, holes = []) => ({ outer, holes });

function verifySegments(prepared, snapshot, originalBase) {
  const triangles = new Set();
  for (let i = 0; i < snapshot.indices.length; i += 3) triangles.add(Array.from(snapshot.indices.slice(i, i + 3)).join('/'));
  for (const district of prepared.districts) {
    assert.equal(district.positions.length, district.segmentCount * 6);
    assert.equal(district.weights.length, district.positions.length);
    assert.equal(district.vertexIndices.length, district.positions.length);
    for (let i = 0; i < district.positions.length; i += 3) {
      const indices = Array.from(district.vertexIndices.slice(i, i + 3)), weights = district.weights.slice(i, i + 3);
      assert.ok(triangles.has(indices.join('/')));
      near(weights.reduce((sum, value) => sum + value, 0), 1, 1e-12);
      assert.ok(weights.every(value => value >= 0 && value <= 1));
      for (const index of indices) assert.equal(snapshot.observed[index], 1);
      const weighted = component => indices.reduce((sum, index, j) => sum + weights[j] * snapshot.positions[index * 3 + component], 0);
      near(district.positions[i], weighted(0)); near(district.positions[i + 1], weighted(1));
      near(district.positions[i + 2], weighted(2) + .04, 2e-6);
      near(district.positions[i], district.sourceXY[i / 3 * 2]); near(district.positions[i + 1], district.sourceXY[i / 3 * 2 + 1]);
      if (i % 6 === 0) {
        assert.deepEqual(district.vertexIndices.slice(i, i + 3), district.vertexIndices.slice(i + 3, i + 6));
        assert.ok(Math.hypot(district.positions[i + 3] - district.positions[i], district.positions[i + 4] - district.positions[i + 1]) <= prepared.maxSegmentLength + 1e-6);
      }
    }
  }
  assert.equal(prepared.vertexCount, originalBase.xy.length / 2);
}

test('known planar heights are sampled exactly, split by triangle and never flatten a boundary', () => {
  const source = interaction([polygon([[.1, .2], [.9, .8]])]);
  const prepared = prepareDistrictBoundaries(base, surface, source);
  assert.ok(prepared); assert.equal(prepared.maxSegmentLength, .5);
  assert.equal(prepared.districts[0].segmentCount, 2);
  verifySegments(prepared, surface, base);
  const positions = prepared.districts[0].positions;
  for (let i = 0; i < positions.length; i += 3) near(positions[i + 2], 3 + positions[i] + 2 * positions[i + 1] + .04);
  near(positions[0], .1); near(positions[1], .2);
  near(positions.at(-3), .9); near(positions.at(-2), .8);
});

test('a boundary crossing a non-planar triangle edge splits at the exact surface crease', () => {
  const crease = createSurfaceSequence(base, [{ z: new Float32Array([0, 0, 4, 0]) }]).snapshots[0];
  const prepared = prepareDistrictBoundaries(base, crease, interaction([polygon([[.05, .3], [.85, .3]])]));
  const positions = prepared.districts[0].positions;
  assert.ok(prepared.districts[0].segmentCount >= 3);
  verifySegments(prepared, crease, base);
  let foundCrease = false;
  for (let i = 0; i < positions.length; i += 3) {
    near(positions[i + 2], 4 * Math.min(positions[i], positions[i + 1]) + .04);
    if (Math.abs(positions[i] - .3) < 1e-6) foundCrease = true;
  }
  assert.ok(foundCrease);
});

test('unobserved triangles clip segments without invented zero heights or bridges', () => {
  const partial = createSurfaceSequence(base, [{ z: new Float32Array([3, 4, 6, NaN]), triangles: new Uint32Array([0, 1, 2]) }]).snapshots[0];
  const source = interaction([polygon([[-.2, .3], [1.2, .3]])]);
  const prepared = prepareDistrictBoundaries(base, partial, source), line = prepared.districts[0].positions;
  assert.ok(line.length); verifySegments(prepared, partial, base);
  for (let i = 0; i < line.length; i += 3) {
    assert.ok(line[i] >= .3 - 1e-6 && line[i] <= 1 + 1e-6); near(line[i + 1], .3);
    near(line[i + 2], 3 + line[i] + 2 * line[i + 1] + .04);
  }
  const absent = prepareDistrictBoundaries(base, partial, interaction([polygon([[.05, .8], [.1, .9]])]));
  assert.equal(absent.districts[0].segmentCount, 0);
});

test('holes and islands stay separate, and an open source ring is never closed', () => {
  const source = interaction([
    polygon([[.1, .1], [.4, .1]], [[[.1, .2], [.4, .2]]]),
    polygon([[.6, .7], [.9, .7]]),
  ]);
  const prepared = prepareDistrictBoundaries(base, surface, source), line = prepared.districts[0].positions;
  const lengths = [.1, .2, .7].map(y => {
    let length = 0;
    for (let i = 0; i < line.length; i += 6) {
      near(line[i + 1], line[i + 4]);
      if (Math.abs(line[i + 1] - y) < 1e-6) length += line[i + 3] - line[i];
    }
    return length;
  });
  lengths.forEach(length => near(length, .3));
  verifySegments(prepared, surface, base);
  // Two observed islands separated by a narrow unobserved strip. Even a dense
  // segment with valid endpoints on both islands must retain that small gap.
  const islands = { xy: new Float64Array([0, 0, .49, 0, .49, 1, 0, 1, .51, 0, 1, 0, 1, 1, .51, 1]), faces: new Uint32Array([0, 1, 2, 3, 4, 5, 6, 7]) };
  const separate = createSurfaceSequence(islands, [{ z: new Float32Array(8).fill(2) }]).snapshots[0];
  const boundary = prepareDistrictBoundaries(islands, separate, interaction([polygon([[0, .5], [1, .5]])]));
  const values = boundary.districts[0].positions;
  for (let i = 0; i < values.length; i += 6) assert.ok(values[i + 3] <= .490001 || values[i] >= .509999);
  verifySegments(boundary, separate, islands);
});

test('updates reuse the same buffers and weights, mutate only Z, and never change source data', () => {
  const source = interaction([polygon([[.1, .2], [.9, .8]])]), original = structuredClone({ base, surface, source });
  const prepared = prepareDistrictBoundaries(base, surface, source), district = prepared.districts[0];
  const buffer = district.positions, weights = district.weights, indices = district.vertexIndices;
  const before = district.positions.slice(), current = surface.positions.slice();
  for (let i = 2; i < current.length; i += 3) current[i] += 2;
  assert.equal(updateDistrictBoundaries(prepared, current), prepared);
  assert.equal(district.positions, buffer); assert.equal(district.weights, weights); assert.equal(district.vertexIndices, indices);
  for (let i = 0; i < before.length; i++) i % 3 === 2 ? near(buffer[i], before[i] + 2) : assert.equal(buffer[i], before[i]);
  assert.deepEqual({ base, surface, source }, original);
  const stable = buffer.slice(); current[2] = NaN;
  assert.equal(updateDistrictBoundaries(prepared, current), null); assert.deepEqual(buffer, stable);
  current[2] = surface.positions[2]; current[0] += .1;
  assert.equal(updateDistrictBoundaries(prepared, current), null); assert.deepEqual(buffer, stable);
});

test('wrong coordinate systems and malformed triangles fail without constructing fictional lines', () => {
  const source = interaction([polygon([[0, 0], [1, 1]])]);
  assert.equal(prepareDistrictBoundaries(base, surface, { ...source, coordinates: { system: 'EPSG:4326' } }), null);
  assert.equal(prepareDistrictBoundaries(base, { ...surface, observed: new Uint8Array(4) }, source), null);
  assert.equal(prepareDistrictBoundaries(base, { ...surface, indices: new Uint32Array([0, 0, 2]) }, source), null);
  assert.equal(prepareDistrictBoundaries(base, surface, { ...source, districts: [source.districts[0], source.districts[0]] }), null);
  assert.equal(prepareDistrictBoundaries(base, surface, interaction([polygon([[0, 0], [NaN, .4], [1, 1]])])).districts[0].segmentCount, 0);
  assert.equal(updateDistrictBoundaries(null, []), null);
});

function packet(path) {
  let bytes = readFileSync(path); if (bytes[0] === 31 && bytes[1] === 139) bytes = gunzipSync(bytes);
  const length = bytes.readUInt32LE(8), start = bytes.readUInt32LE(12), header = JSON.parse(bytes.subarray(16, 16 + length)), result = {};
  for (const [name, spec] of Object.entries(header.arrays)) {
    const Type = { float32: Float32Array, float64: Float64Array, uint32: Uint32Array }[spec.dtype];
    result[name] = new Type(Uint8Array.from(bytes.subarray(start + spec.byte_offset, start + spec.byte_offset + spec.byte_length)).buffer);
  }
  return result;
}

test('actual annual and monthly districts stay on real observed triangles in all three cities', () => {
  let checked = 0;
  for (const edition of ['../dist/', '../dist/recent/']) {
    const root = new URL(edition, import.meta.url), manifest = JSON.parse(readFileSync(new URL('data/manifest.json', root)));
    for (const region of manifest.regions) {
      const fixed = packet(new URL(region.webgl.static_url, root));
      const frame = packet(new URL(region.webgl.frames.absolute[0].url, root));
      const snapshot = createSurfaceSequence(fixed, [frame]).snapshots[0];
      const source = JSON.parse(readFileSync(new URL(region.interaction_url, root))), original = structuredClone(source);
      const prepared = prepareDistrictBoundaries(fixed, snapshot, source);
      assert.ok(prepared, `${edition} ${region.id}`); assert.equal(prepared.districts.length, source.districts.length);
      assert.ok(prepared.districts.reduce((sum, district) => sum + district.segmentCount, 0) > 1000);
      // Some coastline rings lie wholly outside the observation's interior
      // triangles. Preserving that absence is preferable to a fictitious rim.
      if (edition === '../dist/' && region.id === 'busan') assert.equal(prepared.districts.find(district => district.name === '영도구').segmentCount, 0);
      verifySegments(prepared, snapshot, fixed); assert.deepEqual(source, original);
      checked++;
    }
  }
  assert.equal(checked, 6);
});
