import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { buildLightMemory } from '../dist/light-memory.mjs';

const base = {
  xy: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1, 5, 5]),
  faces: new Uint32Array([0, 1, 2, 3]),
};
const full = [0, 1, 2, 0, 2, 3];
const frame = (heights, triangles = full) => ({
  z: new Float32Array(typeof heights === 'number' ? [heights, heights, heights, heights, 0] : heights),
  triangles: new Uint32Array(triangles),
});
const near = (a, b, why = '') => assert.ok(Math.abs(a - b) < 1e-6, `${why}: ${a} ≠ ${b}`);

test('first and unchanged observations have no deposited history, regardless of how often they are viewed', () => {
  const original = frame([1, 2, 3, 4, 100]);
  for (const frames of [[original], [original, original], [original, original, original]]) {
    const a = buildLightMemory(frames, base), b = buildLightMemory(frames, base);
    assert.deepEqual(a, b);
    assert.deepEqual([...a.total], [0, 0, 0, 0, 0]);
    assert.deepEqual([...a.floor], [1, 2, 3, 4, 0]);
    assert.deepEqual(a.layers, []);
  }
});

test('successive rises remain as distinct intervals and declines peel off the highest retained intervals first', () => {
  const frames = [1, 2, 3, 2.5, 1.5, .5, 1.25].map(v => frame(v));
  const expected = [0, 1, 2, 1.5, .5, 0, .75];
  for (let end = 0; end < frames.length; end++) {
    const memory = buildLightMemory(frames.slice(0, end + 1), base);
    near(memory.total[0], expected[end], `step ${end}`);
    near(memory.total[0], memory.layers.reduce((sum, layer) => sum + layer.thickness[0], 0));
  }
  const partial = buildLightMemory(frames.slice(0, 4), base);
  assert.deepEqual(partial.layers.map(l => [l.fromIndex, l.toIndex, l.lower[0], l.upper[0], l.thickness[0]]),
    [[0, 1, 1, 2, 1], [1, 2, 2, 2.5, .5]]);
  const moreLoss = buildLightMemory(frames.slice(0, 5), base);
  assert.deepEqual(moreLoss.layers.map(l => [l.fromIndex, l.toIndex, l.lower[0], l.upper[0]]), [[0, 1, 1, 1.5]]);
  const refill = buildLightMemory(frames, base);
  assert.deepEqual(refill.layers.map(l => [l.fromIndex, l.toIndex, l.lower[0], l.upper[0]]), [[5, 6, .5, 1.25]],
    'Refilling is a new layer, not resurrection of old gains');
});

test('deposits follow each observed position independently and never enter unused vertices', () => {
  const frames = [frame([1, 4, 2, 3, 999]), frame([3, 3, 2, 4, 9999]), frame([2, 5, 1, 4.5, 99999])];
  const memory = buildLightMemory(frames, base);
  assert.deepEqual([...memory.total], [1, 2, 0, 1.5, 0]);
  assert.deepEqual([...memory.floor], [1, 3, 1, 3, 0]);
  assert.equal(memory.layers[0].thickness[0], 1);
  assert.equal(memory.layers[0].thickness[1], 0);
  assert.equal(memory.layers[1].thickness[1], 2);
  assert.ok(memory.layers.every(layer => layer.thickness[4] === 0));
});

test('chronological-prefix reconstruction is independent of previous forward, reverse, or direct visits', () => {
  const frames = [2, 1, 2.5, 2.25, 3].map(v => frame(v));
  const snapshots = frames.map((_, i) => buildLightMemory(frames.slice(0, i + 1), base));
  for (const i of [4, 0, 3, 1, 2, 4]) assert.deepEqual(buildLightMemory(frames.slice(0, i + 1), base), snapshots[i]);
  const before = structuredClone({ frames, base });
  const memory = buildLightMemory(frames, base);
  memory.floor.fill(99); memory.total.fill(99);
  for (const layer of memory.layers) { layer.lower.fill(99); layer.upper.fill(99); layer.thickness.fill(99); }
  assert.deepEqual({ frames, base }, before, 'Output arrays never alias original observations');
  assert.deepEqual(buildLightMemory(frames, base), snapshots.at(-1));
});

test('a changed observed footprint resets memory and a returning footprint cannot restore erased history', () => {
  const frames = [frame(1), frame(2), frame(3, [0, 1, 2]), frame(4, [0, 1, 2]), frame(5)];
  const changed = buildLightMemory(frames.slice(0, 3), base);
  assert.equal(changed.resetAt, 2); assert.deepEqual([...changed.total], [0, 0, 0, 0, 0]);
  assert.deepEqual(changed.layers, []);
  const next = buildLightMemory(frames.slice(0, 4), base);
  assert.equal(next.resetAt, 2); assert.deepEqual([...next.total], [1, 1, 1, 0, 0]);
  assert.deepEqual(next.layers.map(l => [l.fromIndex, l.toIndex]), [[2, 3]]);
  const returned = buildLightMemory(frames, base);
  assert.equal(returned.resetAt, 4); assert.deepEqual([...returned.total], [0, 0, 0, 0, 0]);
  const diagonal = buildLightMemory([frame(1), frame(2), frame(3, [0, 1, 3, 1, 2, 3])], base);
  assert.equal(diagonal.resetAt, 0); assert.equal(diagonal.total[0], 2);
});

test('invalid observations or coordinates disable memory instead of treating them as zero', () => {
  for (const invalid of [NaN, Infinity, -Infinity]) {
    assert.equal(buildLightMemory([frame(1), frame([2, 2, invalid, 2, 0])], base), null);
    assert.equal(buildLightMemory([frame(1), frame([2, 2, 2, 2, invalid])], base), null);
  }
  assert.equal(buildLightMemory([{z: new Float64Array([1e40, 1, 1, 1, 0]), triangles: full}], base), null);
  assert.equal(buildLightMemory([frame(1)], { ...base, xy: [NaN, 0, 1, 0, 1, 1, 0, 1, 5, 5] }), null);
  assert.equal(buildLightMemory([frame(1)], { ...base, xy: [0, 1, 2] }), null);
  assert.equal(buildLightMemory([], base), null);
  assert.equal(buildLightMemory([frame(1)], null), null);
  assert.equal(buildLightMemory([frame(1, [0, 0, 2])], base), null);
  assert.equal(buildLightMemory([frame(1, [0, 1, 9])], base), null);
  assert.equal(buildLightMemory([frame(1), {z: new Float32Array([2, 2]), triangles: full}], base), null);
});

function packet(path) {
  let bytes = readFileSync(path);
  if (bytes[0] === 31 && bytes[1] === 139) bytes = gunzipSync(bytes);
  const size = bytes.readUInt32LE(8), start = bytes.readUInt32LE(12), header = JSON.parse(bytes.subarray(16, 16 + size));
  const result = {};
  for (const [name, spec] of Object.entries(header.arrays)) {
    const Type = { float32: Float32Array, float64: Float64Array, uint32: Uint32Array }[spec.dtype];
    result[name] = new Type(Uint8Array.from(bytes.subarray(start + spec.byte_offset, start + spec.byte_offset + spec.byte_length)).buffer);
  }
  return result;
}

test('all real annual and monthly prefixes retain bounded history without changing the original surfaces', () => {
  let prefixes = 0, expected = 0, retained = 0, peeled = 0;
  for (const edition of ['../dist/', '../dist/recent/']) {
    const root = new URL(edition, import.meta.url), manifest = JSON.parse(readFileSync(new URL('data/manifest.json', root)));
    for (const region of manifest.regions) {
      const fixed = packet(new URL(region.webgl.static_url, root));
      const frames = region.webgl.frames.absolute.map(f => packet(new URL(f.url, root)));
      const original = frames.map(f => new Float32Array(f.z));
      expected += frames.length;
      let previous;
      for (let end = 0; end < frames.length; end++) {
        const memory = buildLightMemory(frames.slice(0, end + 1), fixed), current = frames[end];
        assert.ok(memory, `${edition} ${region.id} ${end}`); assert.equal(memory.resetAt, 0);
        const used = new Set(current.triangles || fixed.faces);
        for (let i = 0; i < current.z.length; i++) {
          assert.ok(Number.isFinite(memory.total[i]) && memory.total[i] >= 0);
          if (!used.has(i)) { assert.equal(memory.total[i], 0); continue; }
          near(memory.floor[i], Math.min(...frames.slice(0, end + 1).map(f => f.z[i])));
          near(memory.total[i], current.z[i] - memory.floor[i]);
          let sum = 0;
          for (const layer of memory.layers) {
            const thickness = layer.thickness[i];
            assert.ok(Number.isFinite(thickness) && thickness >= 0);
            if (thickness > 0) {
              assert.ok(layer.lower[i] >= memory.floor[i] - 1e-6);
              assert.ok(layer.upper[i] <= current.z[i] + 1e-6);
              near(thickness, layer.upper[i] - layer.lower[i]); sum += thickness;
            }
          }
          near(memory.total[i], sum);
          if (memory.total[i] > 0) retained++;
          if (previous && memory.total[i] < previous.total[i]) peeled++;
        }
        previous = memory; prefixes++;
      }
      for (let i = 0; i < frames.length; i++) assert.deepEqual(frames[i].z, original[i]);
    }
  }
  assert.equal(prefixes, expected); assert.ok(prefixes > 0);
  assert.ok(retained > 0 && peeled > 0, 'Actual observations contain both surviving and retreating light');
});
