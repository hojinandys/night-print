import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import vm from 'node:vm';
import { createSurfaceSequence } from '../dist/gallery-surface.mjs';
import { locationGuide } from '../dist/gallery-reading.mjs';
import { prepareDistrictBoundaries, updateDistrictBoundaries } from '../dist/gallery-boundaries.mjs';

const source = readFileSync(new URL('../dist/gallery.js', import.meta.url), 'utf8');
function actualFunction(name) {
  const start = source.search(new RegExp(`^function ${name}\\(`, 'm'));
  assert.ok(start >= 0, `${name} exists in the renderer`);
  const next = source.slice(start + 1).search(/^(?:async )?function /m);
  assert.ok(next >= 0, `${name} has a discoverable function boundary`);
  return source.slice(start, start + 1 + next);
}
const near = (a, b, tolerance = 2e-6) => assert.ok(Math.abs(a - b) <= tolerance, `${a} differs from ${b}`);

class Node {
  constructor() { this.children = []; this.attributes = {}; this.events = {}; this.dataset = {}; this.style = {}; this.classList = { toggle() {} }; }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = nodes; }
  setAttribute(key, value) { this.attributes[key] = String(value); }
  addEventListener(type, callback) { this.events[type] = callback; }
}

function harness(base, region, interaction, sequence) {
  const nodes = new Map(), resources = [], prepares = [], updates = [], removed = [];
  const $ = id => { if (!nodes.has(id)) nodes.set(id, new Node()); return nodes.get(id); };
  // This matches the installed LineSegmentsGeometry.setPositions contract:
  // Float32 input is the instance buffer itself, not an invisible copied array.
  class Geometry {
    constructor() { this.disposed = false; this.attributes = {}; resources.push(this); }
    setPositions(positions) {
      const data = { array: positions, needsUpdate: false, setUsage(usage) { this.usage = usage; return this; } };
      this.attributes.instanceStart = { data }; this.attributes.instanceEnd = { data }; return this;
    }
    dispose() { this.disposed = true; }
  }
  class Material {
    constructor(options) { Object.assign(this, options); this.disposed = false; resources.push(this); }
    dispose() { this.disposed = true; }
  }
  class Line {
    constructor(geometry, material) { Object.assign(this, { geometry, material, visible: true }); }
  }
  const sculpture = {
    children: [], add(item) { this.children.push(item); },
    remove(item) { this.children = this.children.filter(value => value !== item); removed.push(item); },
  };
  const first = sequence.snapshots[0];
  const context = vm.createContext({
    $, document: { createElement: () => new Node(), createElementNS: () => new Node() },
    Float32Array, Map, Set,
    THREE: { DynamicDrawUsage: 'dynamic', Vector3: class {} },
    LineSegmentsGeometry: Geometry, LineMaterial: Material, LineSegments2: Line,
    names: { seoul: '서울', busan: '부산', jeju: '제주' },
    locationGuide,
    prepareDistrictBoundaries(fixed, snapshot, geography) {
      const result = prepareDistrictBoundaries(fixed, snapshot, geography);
      prepares.push({ fixed, snapshot, geography, result }); return result;
    },
    updateDistrictBoundaries(prepared, positions) { updates.push({ prepared, positions }); return updateDistrictBoundaries(prepared, positions); },
    selectDistrict() {}, sculpture, sequence,
    surface: { index: first.indices, body: { geometry: { attributes: { position: { array: first.positions.slice() } } } } },
    player: { phase: 'hold', index: 0 },
    guide: null, guideRegion: null, guideInteraction: null, guidePairKey: null, guideCameraPoint: null,
    markers: [], guidePaths: new Map(), districtLines: [], preparedBoundaries: null,
    pinnedDistrict: null, hoveredDistrict: null, boundaryBase: null, boundaryIndex: null, boundaryCache: new Map(), dirty: false,
  });
  vm.runInContext(['geographicLine', 'emphasizeDistrict', 'setupGuide', 'updateGuideSurface'].map(actualFunction).join('\n'), context);
  context.setupGuide(base, region, interaction);
  const display = (index, { phase = 'hold', motionIndex = index, positions } = {}) => {
    context.player.phase = phase; context.player.index = motionIndex;
    context.surface.index = sequence.snapshots[index].indices;
    context.surface.body.geometry.attributes.position.array = positions || sequence.snapshots[index].positions.slice();
    context.updateGuideSurface();
  };
  return { context, prepares, updates, resources, removed, sculpture, display, $ };
}

const square = (a, b, c, d) => [[a, b], [c, b], [c, d], [a, d], [a, b]];
function fixture({ incompatible = false } = {}) {
  const base = { xy: new Float64Array([0, 0, 1, 0, 1, 1, 0, 1]), faces: new Uint32Array([0, 1, 2, 3]),
    outline_points: new Float64Array([0, 0, 3, 0, 3, 3, 0, 3, 0, 0]), outline_lengths: new Uint32Array([5]) };
  const standard = [0, 1, 2, 0, 2, 3], alternate = [0, 1, 3, 1, 2, 3], partial = [0, 1, 2];
  const frame = (z, triangles) => ({ z: new Float32Array(z), triangles: new Uint32Array(triangles) });
  const frames = incompatible ? [frame([0, 0, 4, 0], standard), frame([1, 2, 6, 0], partial), frame([2, 3, 5, 0], partial)] :
    [frame([0, 0, 4, 0], standard), frame([1, 2, 6, 4], alternate)];
  const sequence = createSurfaceSequence(base, frames);
  const interaction = { coordinates: { system: 'original_relief_world_xy' }, districts: [
    { id: 'a', name: '관측 구역', polygons: [{ outer: square(.1, .2, .9, .8), holes: [] }] },
    { id: 'b', name: '관측 제외 구역', polygons: [{ outer: square(2, 2, 3, 3), holes: [] }] },
  ] };
  const region = { id: 'seoul', webgl: { district_anchors: [] } };
  return { base, frames, sequence, interaction, region };
}

function verifyWeights(prepared, snapshot, positions = snapshot.positions) {
  assert.ok(prepared);
  const triangles = new Set();
  for (let i = 0; i < snapshot.indices.length; i += 3) triangles.add(`${snapshot.indices[i]}/${snapshot.indices[i + 1]}/${snapshot.indices[i + 2]}`);
  for (const district of prepared.districts) for (let i = 0; i < district.positions.length; i += 3) {
    const a = district.vertexIndices[i], b = district.vertexIndices[i + 1], c = district.vertexIndices[i + 2];
    assert.ok(triangles.has(`${a}/${b}/${c}`), 'Each cached weight belongs to a triangle currently displayed');
    const w = district.weights;
    near(w[i] + w[i + 1] + w[i + 2], 1, 1e-12);
    assert.ok(w[i] >= 0 && w[i + 1] >= 0 && w[i + 2] >= 0);
    assert.equal(snapshot.observed[a], 1); assert.equal(snapshot.observed[b], 1); assert.equal(snapshot.observed[c], 1);
    for (let axis = 0; axis < 3; axis++) {
      const value = w[i] * positions[a * 3 + axis] + w[i + 1] * positions[b * 3 + axis] + w[i + 2] * positions[c * 3 + axis];
      near(district.positions[i + axis], value + (axis === 2 ? .04 : 0));
    }
  }
}

function verifyLines(h) {
  for (const entry of h.context.districtLines) {
    assert.ok(entry.baseLine?.visible, 'Full administrative context exists even without observed triangles');
    assert.equal(entry.baseLine.geometry.disposed, false);
    const prepared = h.context.preparedBoundaries?.districts.find(district => district.id === entry.id);
    if (!prepared?.positions.length) { assert.equal(entry.line, null); assert.equal(entry.underlay, null); continue; }
    for (const line of [entry.line, entry.underlay]) {
      assert.ok(line?.visible); assert.equal(line.geometry.disposed, false); assert.equal(line.material.disposed, false);
      assert.equal(line.geometry.attributes.instanceStart.data.array, prepared.positions, 'The visible instance buffer shares the updated positions');
      assert.equal(line.geometry.attributes.instanceStart.data.needsUpdate, true);
    }
  }
}

test('setup retains complete source base boundaries before any surface triangle preparation', () => {
  const f = fixture(), original = structuredClone(f), h = harness(f.base, f.region, f.interaction, f.sequence);
  assert.equal(h.prepares.length, 0); assert.equal(h.context.districtLines.length, 2);
  for (const entry of h.context.districtLines) {
    assert.ok(entry.baseLine?.visible); assert.equal(entry.line, null); assert.equal(entry.underlay, null);
    const expected = f.interaction.districts.find(district => district.id === entry.id).polygons[0].outer;
    const values = entry.baseLine.geometry.attributes.instanceStart.data.array;
    assert.equal(values.length, (expected.length - 1) * 6);
    for (let segment = 0; segment < expected.length - 1; segment++) for (let end = 0; end < 2; end++) {
      const offset = segment * 6 + end * 3;
      near(values[offset], expected[segment + end][0]); near(values[offset + 1], expected[segment + end][1]); near(values[offset + 2], .015);
    }
  }
  h.display(0); verifyLines(h); verifyWeights(h.context.preparedBoundaries, f.sequence.snapshots[0]);
  assert.equal(h.context.districtLines.find(entry => entry.id === 'b').line, null);
  assert.deepEqual(f, original, 'Neither source data nor source snapshot positions are modified');
});

test('changed diagonals rebuild exact weights, dispose old GPU lines and reuse prepared cache on revisit', () => {
  const f = fixture(), h = harness(f.base, f.region, f.interaction, f.sequence);
  assert.equal(f.sequence.motions[0].compatible, true);
  assert.notDeepEqual(f.sequence.snapshots[0].indices, f.sequence.snapshots[1].indices);
  h.display(0); const firstPrepared = h.context.preparedBoundaries;
  const oldLines = h.context.districtLines.flatMap(entry => [entry.line, entry.underlay]).filter(Boolean);
  const bases = h.context.districtLines.map(entry => entry.baseLine);
  h.display(1); const secondPrepared = h.context.preparedBoundaries;
  assert.equal(h.prepares.length, 2); assert.equal(h.prepares[1].snapshot, f.sequence.snapshots[1]);
  assert.notEqual(secondPrepared, firstPrepared); verifyWeights(secondPrepared, f.sequence.snapshots[1]); verifyLines(h);
  for (const line of oldLines) {
    assert.equal(line.geometry.disposed, true); assert.equal(line.material.disposed, true); assert.ok(h.removed.includes(line)); assert.ok(!h.sculpture.children.includes(line));
  }
  assert.deepEqual(h.context.districtLines.map(entry => entry.baseLine), bases);
  const currentLines = h.context.districtLines.flatMap(entry => [entry.line, entry.underlay]).filter(Boolean);
  h.display(0); assert.equal(h.prepares.length, 2); assert.equal(h.context.preparedBoundaries, firstPrepared);
  verifyWeights(firstPrepared, f.sequence.snapshots[0]); verifyLines(h);
  for (const line of currentLines) assert.equal(line.geometry.disposed, true);
});

test('same-index movement updates visible Z without preparing, replacing or reallocating boundary lines', () => {
  const f = fixture(), h = harness(f.base, f.region, f.interaction, f.sequence); h.display(0);
  const prepared = h.context.preparedBoundaries, lines = h.context.districtLines.map(entry => entry.line);
  const buffers = prepared.districts.map(district => district.positions), resourceCount = h.resources.length;
  const positions = f.sequence.snapshots[0].positions.slice();
  for (let i = 2; i < positions.length; i += 3) positions[i] += 1.25;
  h.display(0, { phase: 'transition', motionIndex: 0, positions });
  assert.equal(h.prepares.length, 1); assert.equal(h.resources.length, resourceCount);
  assert.equal(h.context.preparedBoundaries, prepared); assert.deepEqual(h.context.districtLines.map(entry => entry.line), lines);
  prepared.districts.forEach((district, i) => assert.equal(district.positions, buffers[i]));
  verifyWeights(prepared, f.sequence.snapshots[0], positions); verifyLines(h);
});

test('incompatible transitions hide observed boundaries, retain base context and restore compatible geometry', () => {
  const f = fixture({ incompatible: true }), h = harness(f.base, f.region, f.interaction, f.sequence); h.display(0);
  assert.equal(f.sequence.motions[0].compatible, false); assert.equal(f.sequence.motions[1].compatible, true);
  const bases = h.context.districtLines.map(entry => entry.baseLine), preparedCount = h.prepares.length;
  h.display(0, { phase: 'transition', motionIndex: 0 });
  for (const entry of h.context.districtLines) {
    assert.ok(entry.baseLine.visible); if (entry.line) assert.equal(entry.line.visible, false); if (entry.underlay) assert.equal(entry.underlay.visible, false);
  }
  h.display(1, { phase: 'transition', motionIndex: 0 }); assert.equal(h.prepares.length, preparedCount);
  h.display(1); assert.equal(h.prepares.length, preparedCount + 1); verifyWeights(h.context.preparedBoundaries, f.sequence.snapshots[1]); verifyLines(h);
  h.display(1, { phase: 'transition', motionIndex: 1 }); assert.equal(h.prepares.length, preparedCount + 1); verifyLines(h);
  assert.deepEqual(h.context.districtLines.map(entry => entry.baseLine), bases);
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

for (const edition of ['../dist/', '../dist/recent/']) {
  const root = new URL(edition, import.meta.url), manifest = JSON.parse(readFileSync(new URL('data/manifest.json', root)));
  for (const region of manifest.regions) test(`${edition} ${region.id}: every observed frame retains full boundaries and exact current triangle weights`, () => {
    const base = packet(new URL(region.webgl.static_url, root));
    const frames = region.webgl.frames.absolute.map(frame => packet(new URL(frame.url, root)));
    const sequence = createSurfaceSequence(base, frames), interaction = JSON.parse(readFileSync(new URL(region.interaction_url, root)));
    const h = harness(base, region, interaction, sequence), first = sequence.snapshots[0];
    assert.equal(h.context.districtLines.length, interaction.districts.length);
    const bases = h.context.districtLines.map(entry => entry.baseLine);
    const differentDiagonals = sequence.snapshots.some(snapshot => snapshot.indices.some((index, i) => index !== first.indices[i]));
    assert.equal(differentDiagonals, region.id !== 'seoul', 'These published Busan/Jeju fixtures reproduce the prior all-frame-index failure');
    for (let i = 0; i < sequence.snapshots.length; i++) {
      h.display(i); assert.equal(h.context.boundaryIndex, sequence.snapshots[i].indices);
      assert.equal(h.prepares.at(-1).snapshot, sequence.snapshots[i]);
      assert.ok(h.context.districtLines.some(entry => entry.line), 'Changed diagonal indices must not disable the entire city');
      verifyWeights(h.context.preparedBoundaries, sequence.snapshots[i]); verifyLines(h);
      const previousPrepared = h.context.preparedBoundaries, previousCount = h.prepares.length;
      h.context.updateGuideSurface();
      assert.equal(h.prepares.length, previousCount); assert.equal(h.context.preparedBoundaries, previousPrepared);
      assert.deepEqual(h.context.districtLines.map(entry => entry.baseLine), bases);
    }
    assert.equal(h.prepares.length, frames.length);
    if (edition === '../dist/' && region.id === 'busan') {
      h.display(0);
      const yeongdo = h.context.districtLines.find(entry => entry.id === '26200');
      assert.ok(yeongdo.baseLine.visible); assert.equal(yeongdo.line, null, 'Missing observed coast does not erase its real administrative boundary');
    }
    const count = h.prepares.length; h.display(0);
    assert.equal(h.prepares.length, count); verifyLines(h);
  });
}
