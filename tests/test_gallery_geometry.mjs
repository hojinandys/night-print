import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { buildContourRibbons } from '../dist/gallery-geometry.mjs';

const near = (a, b, message = '') => assert.ok(Math.abs(a - b) < 2e-6, `${message}: ${a} != ${b}`);
function fixture(levels = [.22, .44], lengths = levels.map(() => 3)) {
  const p = [];
  levels.forEach((level, curve) => {
    for (let i = 0; i < lengths[curve]; i++) p.push(curve * 10 + i, i % 2, level + .008);
  });
  return { p: new Float32Array(p), n: new Uint32Array(lengths), levels: new Float32Array(levels) };
}

test('ribbons use globally fixed contour levels rather than local ranks or ranges', () => {
  const frame = fixture([.055, .11, .165, .22, .275, .44, .66, .22001, .22004], [3,3,3,3,3,3,3,3,2]);
  const geometry = buildContourRibbons(frame);
  assert.equal(geometry.contours, 4);
  assert.equal(geometry.segments, 8);
  assert.equal(geometry.positions.length, 4 * 3 * 4 * 3);
  const sparse = buildContourRibbons(fixture([.22, .66]));
  assert.equal(sparse.contours, 2, 'The same levels survive when surrounding levels are absent');
  assert.equal(buildContourRibbons(frame, { step: .11 }).contours, 5);
});

test('each ribbon stays within its original contour and every edge follows original neighbours', () => {
  const frame = fixture(), geometry = buildContourRibbons(frame);
  assert.equal(geometry.positions.length / 3, 24);
  assert.equal(geometry.indices.length, 4 * 24 + 2 * 12);
  assert.equal(geometry.edges.length, 4 * 12);
  for (let i = 0; i < geometry.indices.length; i += 3) {
    const curve = Math.floor(geometry.indices[i] / 12);
    for (let j = 1; j < 3; j++) assert.equal(Math.floor(geometry.indices[i + j] / 12), curve);
  }
  for (let i = 0; i < geometry.edges.length; i += 6) {
    assert.ok(Math.abs(geometry.edges[i + 3] - geometry.edges[i]) < 2, 'No spatial shortcut between curves');
  }
});

test('four corners retain every source centreline and the common height scale without mutating observations', () => {
  const frame = fixture(), original = { p: frame.p.slice(), n: frame.n.slice(), levels: frame.levels.slice() };
  const geometry = buildContourRibbons(frame, { width: .08, depth: .04, heightScale: .7 });
  for (let i = 0; i < frame.p.length / 3; i++) {
    for (let c = 0; c < 3; c++) {
      let centre = 0;
      for (let corner = 0; corner < 4; corner++) centre += geometry.positions[(i * 4 + corner) * 3 + c] / 4;
      near(centre, frame.p[i * 3 + c] * (c === 2 ? .7 : 1));
    }
    const at = i * 12;
    near(Math.hypot(geometry.positions[at] - geometry.positions[at + 3], geometry.positions[at + 1] - geometry.positions[at + 4]), .08);
    near(geometry.positions[at + 2] - geometry.positions[at + 8], .04);
  }
  assert.deepEqual(frame, original);
  assert.deepEqual(buildContourRibbons(frame, { width: .08, depth: .04, heightScale: .7 }), geometry);
});

test('only originally closed contours close, and closure has matching end cross-sections', () => {
  const closed = { p: new Float32Array([0,0,.228, 1,0,.228, 1,1,.228, 0,0,.228]), n: [4], levels: [.22] };
  const geometry = buildContourRibbons(closed);
  assert.equal(geometry.segments, 3);
  assert.equal(geometry.indices.length, 3 * 24);
  assert.deepEqual(geometry.positions.slice(0, 12), geometry.positions.slice(-12));
  const open = buildContourRibbons(fixture([.22], [4]));
  assert.equal(open.segments, 3);
  assert.equal(open.indices.length, 3 * 24 + 12);
  for (let i = 0; i < open.indices.length; i += 3) {
    const points = Array.from(open.indices.slice(i, i + 3), vertex => Math.floor(vertex / 4));
    assert.ok(Math.max(...points) - Math.min(...points) <= 1, 'An open contour never joins its endpoints');
  }
});

test('repeated points produce no invented segment or nonfinite join', () => {
  const frame = { p: [0,0,.228, 1,0,.228, 1,0,.228, 2,0,.228], n: [4], levels: [.22] };
  const geometry = buildContourRibbons(frame);
  assert.equal(geometry.segments, 2);
  assert.ok([...geometry.positions, ...geometry.edges].every(Number.isFinite));
  assert.deepEqual(geometry.positions.slice(12, 24), geometry.positions.slice(24, 36));
  const empty = buildContourRibbons({ p: [0,0,.228, 0,0,.228, 0,0,.228], n: [3], levels: [.22] });
  assert.equal(empty.contours, 0);
  assert.deepEqual(empty.bounds, { min: [0,0,0], max: [0,0,0] });
});

test('invalid packets and options reject as a whole instead of connecting partial observations', () => {
  const valid = fixture([.22]);
  for (const frame of [null, {}, { ...valid, n: [2] }, { ...valid, p: [0,0] }, { ...valid, n: [1.5] },
    { ...valid, levels: [] }, { ...valid, levels: [-.22] }, { ...valid, levels: [NaN] },
    { ...valid, p: [...valid.p.slice(0, -1), Infinity] }, { ...valid, p: [...valid.p.slice(0, -1), 1e40] },
    { ...valid, p: { length: 9 } }]) assert.equal(buildContourRibbons(frame), null);
  for (const options of [null, { step: 0 }, { width: -1 }, { depth: NaN }, { heightScale: Infinity }, { heightScale: 1e40 }]) {
    assert.equal(buildContourRibbons(valid, options), null);
  }
  const empty = buildContourRibbons(fixture([.055]));
  assert.equal(empty.positions.length, 0);
  assert.equal(empty.indices.length, 0);
  assert.equal(empty.edges.length, 0);
});

function packet(path) {
  let bytes = readFileSync(path);
  if (bytes[0] === 31 && bytes[1] === 139) bytes = gunzipSync(bytes);
  const headerSize = bytes.readUInt32LE(8), start = bytes.readUInt32LE(12);
  const header = JSON.parse(bytes.subarray(16, 16 + headerSize));
  const result = {};
  for (const [name, spec] of Object.entries(header.arrays)) {
    const Type = { float32: Float32Array, float64: Float64Array, uint32: Uint32Array }[spec.dtype];
    result[name] = new Type(Uint8Array.from(bytes.subarray(start + spec.byte_offset, start + spec.byte_offset + spec.byte_length)).buffer);
  }
  return result;
}

test('every real annual and monthly observation uses the identical rule and keeps its original curves intact', () => {
  let frames = 0, expectedFrames = 0, totalSegments = 0;
  for (const edition of ['../dist/', '../dist/recent/']) {
    const root = new URL(edition, import.meta.url), manifest = JSON.parse(readFileSync(new URL('data/manifest.json', root)));
    for (const region of manifest.regions) {
      expectedFrames += region.webgl.frames.absolute.length;
      for (const spec of region.webgl.frames.absolute) {
        const frame = packet(new URL(spec.url, root));
        const before = { p: frame.p.slice(), n: frame.n.slice(), levels: frame.levels.slice() };
        const geometry = buildContourRibbons(frame);
        assert.ok(geometry, `${edition} ${region.id} ${spec.year}`);
        let expectedContours = 0, expectedSegments = 0;
        for (let curve = 0; curve < frame.n.length; curve++) {
          if (frame.n[curve] >= 3 && Math.abs(frame.levels[curve] / .22 - Math.round(frame.levels[curve] / .22)) < 1e-4) {
            expectedContours++; expectedSegments += frame.n[curve] - 1;
          }
        }
        assert.equal(geometry.contours, expectedContours);
        assert.equal(geometry.segments, expectedSegments);
        assert.ok(geometry.positions.every(Number.isFinite) && geometry.edges.every(Number.isFinite));
        assert.ok(geometry.indices.every(index => index < geometry.positions.length / 3));
        for (let c = 0; c < 3; c++) assert.ok(geometry.bounds.min[c] <= geometry.bounds.max[c]);
        assert.deepEqual(frame.p, before.p); assert.deepEqual(frame.n, before.n); assert.deepEqual(frame.levels, before.levels);
        totalSegments += geometry.segments; frames++;
      }
    }
  }
  assert.equal(frames, expectedFrames);
  assert.ok(frames > 0);
  assert.ok(totalSegments > 0);
});
